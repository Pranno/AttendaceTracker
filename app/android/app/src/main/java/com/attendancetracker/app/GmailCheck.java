package com.attendancetracker.app;

import android.Manifest;
import android.accounts.Account;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Base64;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.UserRecoverableAuthException;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collection;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * One background check of college email (started by EmailCheckAlarm every hour).
 * Important college emails (the kinds ticked in Settings) with a date are
 * ADDED: kept in a queue the app moves into Deadlines the next time it opens,
 * with a notification right away. Other emails with a date are counted as
 * "need review" — only new ones, each email is reported once.
 *
 * Gemini reads them if there is a key (GeminiReader); every email is sent to it
 * once, and nothing is sent when there is no new email. If it can't be used,
 * fixed rules stand in and the email waits for Gemini until the next check.
 *
 * Every try is written down (time, result, what went wrong), so the app can
 * show when email was really last checked instead of failing in silence.
 */
final class GmailCheck {
    static final String PREFS = "gmail_background_check";
    static final String KEY_PATTERN = "pattern";
    static final String KEY_EXCLUDE = "exclude";
    static final String KEY_HOLIDAY = "holiday";
    static final String KEY_TASK = "task";
    /** Who counts as the college (missing = anyone, "only from my college" is off). */
    static final String KEY_SENDER = "sender";
    static final String KEY_SINCE = "sinceMs";
    static final String KEY_NOTIFIED = "notifiedIds";
    static final String KEY_ADDED = "addedQueue";
    static final String KEY_REVIEW_PENDING = "reviewPending";
    /** When "days left" reminders come for deadlines without a time (Settings). */
    static final String KEY_DAY_TIME = "dayTime";
    /** Emails Gemini couldn't read yet (limit reached, offline): sent to it at a later check. */
    static final String KEY_AI_WAITING = "aiWaiting";
    static final String KEY_ENABLED = "enabled";
    /** Last check that worked: when, by whom ("app" / "background"), what it found. */
    static final String KEY_OK_AT = "okAt";
    static final String KEY_OK_BY = "okBy";
    static final String KEY_OK_TEXT = "okText";
    /** Last background try, and what went wrong with it (missing = nothing). */
    static final String KEY_TRY_AT = "tryAt";
    static final String KEY_PROBLEM = "problem";
    private static final String KEY_ASKED_SIGN_IN = "askedSignIn";
    private static final String CHANNEL = "college_email";
    private static final String API = "https://gmail.googleapis.com/gmail/v1/users/me/messages";

    /** AI_SOON: done, but Gemini was busy — worth another try in a minute. */
    enum Outcome { DONE, AI_SOON, SKIPPED, OFFLINE, SIGN_IN, FAILED }

    static final ReentrantLock RUNNING = new ReentrantLock();
    /** Guards the queue and the reported ids, which the app reads and clears. */
    static final Object STORE = new Object();

    private GmailCheck() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** How to ask Gemini (gmailNative.ts → backgroundAi), in a file of its own that
     *  is left out of phone backups because it holds the key. Null without a key. */
    static final String AI_PREFS = "gemini_background";
    static JSONObject ai(Context ctx) {
        String s = ctx.getSharedPreferences(AI_PREFS, Context.MODE_PRIVATE).getString("config", "");
        try {
            return s == null || s.isEmpty() ? null : new JSONObject(s);
        } catch (JSONException e) {
            return null;
        }
    }

    /** Check now, unless email was checked a short while ago or a check is running.
     *  @param budgetMs time for Gmail; @param aiMs time until Gemini must have answered
     *  @param aiRetry  only because emails still wait for Gemini */
    static Outcome run(Context ctx, long budgetMs, long aiMs, boolean aiRetry) {
        if (GmailAuthPlugin.inFront) return Outcome.SKIPPED; // the open app checks itself
        if (!RUNNING.tryLock()) return Outcome.SKIPPED;
        try {
            SharedPreferences prefs = prefs(ctx);
            long now = CheckSchedule.now();
            boolean waiting = aiRetry && !prefs.getStringSet(KEY_AI_WAITING, new HashSet<>()).isEmpty();
            if (!waiting && !CheckSchedule.isDue(prefs.getLong(KEY_OK_AT, 0), now)) return Outcome.SKIPPED;
            GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(ctx);
            if (account == null || account.getAccount() == null) return Outcome.SKIPPED; // disconnected
            prefs.edit().putLong(KEY_TRY_AT, now).apply();
            try {
                Report rep = check(ctx, prefs, account.getAccount(), now, now + budgetMs, now + aiMs);
                noteSuccess(prefs, "background", rep.text);
                return rep.aiSoon ? Outcome.AI_SOON : Outcome.DONE;
            } catch (UserRecoverableAuthException e) {
                prefs.edit().putString(KEY_PROBLEM, "Google wants you to sign in again").apply();
                if (!prefs.getBoolean(KEY_ASKED_SIGN_IN, false)) {
                    prefs.edit().putBoolean(KEY_ASKED_SIGN_IN, true).apply();
                    notify(ctx, 999_403, "College email checks have stopped",
                        "Google wants you to sign in again. Open the app → Settings → College email.");
                }
                return Outcome.SIGN_IN;
            } catch (IOException e) {
                prefs.edit().putString(KEY_PROBLEM, e instanceof Later ? e.getMessage() : "no internet connection").apply();
                return Outcome.OFFLINE;
            } catch (Exception e) {
                prefs.edit().putString(KEY_PROBLEM, e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()).apply();
                return Outcome.FAILED;
            }
        } finally {
            RUNNING.unlock();
        }
    }

    static void noteSuccess(SharedPreferences prefs, String by, String text) {
        prefs.edit().putLong(KEY_OK_AT, CheckSchedule.now()).putString(KEY_OK_BY, by).putString(KEY_OK_TEXT, text)
            .remove(KEY_PROBLEM).remove(KEY_ASKED_SIGN_IN).apply();
    }

    /** Emails that were read: don't report them (again). */
    static void addNotified(SharedPreferences prefs, Collection<String> ids, SharedPreferences.Editor ed) {
        Set<String> all = new HashSet<>(prefs.getStringSet(KEY_NOTIFIED, new HashSet<>()));
        // keep the list small
        if (all.size() > 600) all = new HashSet<>(new ArrayList<>(all).subList(0, 400));
        all.addAll(ids);
        ed.putStringSet(KEY_NOTIFIED, all);
    }

    /** Google said the token is no good any more (HTTP 401). */
    private static class TokenRejected extends Exception {}

    /** Not now, but it will work later (Gmail busy, out of time). */
    private static class Later extends IOException {
        Later(String message) {
            super(message);
        }
    }

    private static final class Report {
        String text;
        boolean aiSoon;
    }

    private static Report check(Context ctx, SharedPreferences prefs, Account account, long now, long deadline, long aiDeadline) throws Exception {
        String scope = "oauth2:" + GmailAuthPlugin.GMAIL_SCOPE;
        String token = GoogleAuthUtil.getToken(ctx, account, scope);
        try {
            return read(ctx, prefs, token, now, deadline, aiDeadline);
        } catch (TokenRejected e) {
            // Play Services keeps handing out the old token until it is told to forget it
            GoogleAuthUtil.clearToken(ctx, token);
            try {
                return read(ctx, prefs, GoogleAuthUtil.getToken(ctx, account, scope), now, deadline, aiDeadline);
            } catch (TokenRejected again) {
                throw new Exception("Google refused access to Gmail (401)");
            }
        }
    }

    private static Report read(Context ctx, SharedPreferences prefs, String token, long now, long deadline, long aiDeadline) throws Exception {
        // first run ever: start with the last hour, older mail is read by the app
        long since = prefs.getLong(KEY_SINCE, 0);
        if (since == 0) since = now - CheckSchedule.EVERY;
        String q = "after:" + (since / 1000) + " -in:sent -in:chats -in:spam";
        JSONObject list = get(API + "?maxResults=25&q=" + URLEncoder.encode(q, "UTF-8"), token);
        JSONArray msgs = list.optJSONArray("messages");
        Set<String> notified = new HashSet<>(prefs.getStringSet(KEY_NOTIFIED, new HashSet<>()));
        JSONObject ai = ai(ctx);
        // Gemini gets each email once: the new ones, and those it couldn't read before
        Set<String> waited = ai == null ? new HashSet<>() : new HashSet<>(prefs.getStringSet(KEY_AI_WAITING, new HashSet<>()));
        List<String> ids = new ArrayList<>();
        for (int i = 0; msgs != null && i < msgs.length(); i++) {
            String id = msgs.getJSONObject(i).getString("id");
            if (!notified.contains(id)) ids.add(id);
        }
        for (String id : waited) if (!ids.contains(id) && ids.size() < 40) ids.add(id);

        JSONArray queue = new JSONArray();
        List<String> readNow = new ArrayList<>();
        IOException cutOff = null; // connection lost or out of time: keep what was read so far
        Pattern exclude = patternOf(prefs, KEY_EXCLUDE);
        Pattern sender = patternOf(prefs, KEY_SENDER);
        List<GeminiReader.Mail> mails = new ArrayList<>();
        for (String id : ids) {
            JSONObject m;
            try {
                if (CheckSchedule.now() > deadline) throw new Later("it took too long");
                m = get(API + "/" + id + "?format=full", token);
            } catch (IOException e) {
                cutOff = e;
                break;
            } catch (TokenRejected e) {
                throw e;
            } catch (Exception e) {
                readNow.add(id); // deleted meanwhile or unreadable: one email must not block all later checks
                waited.remove(id);
                continue;
            }
            GeminiReader.Mail x = new GeminiReader.Mail();
            x.id = id;
            x.subject = header(m, "Subject").replaceAll("(?i)^\\s*((re|fwd?|fw)\\s*:\\s*)+", "").trim();
            x.from = header(m, "From");
            x.snippet = m.optString("snippet", "");
            x.body = bodyText(m.optJSONObject("payload"));
            if (x.body.isEmpty()) x.body = x.snippet;
            if (x.body.length() > 6000) x.body = x.body.substring(0, 6000);
            x.sent = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new Date(m.optLong("internalDate", now)));
            if (ai != null && ai.optBoolean("attachments") && isCollege(sender, x)) loadFiles(m.optJSONObject("payload"), x, token);
            mails.add(x);
            readNow.add(id);
        }

        // ---- Gemini reads them; the simple reader stands in for what it couldn't ----
        GeminiReader.Result answer = new GeminiReader.Result();
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new Date(now));
        if (ai != null && !mails.isEmpty()) answer = GeminiReader.read(ai, mails, today, aiDeadline);
        List<String> added = new ArrayList<>();
        List<String[]> remind = new ArrayList<>(); // deadline id, title, date, time
        Set<String> replaced = new HashSet<>();
        Set<String> waiting = new HashSet<>(waited);
        Set<String> toldBefore = queuedIds(prefs);
        int review = 0;
        for (GeminiReader.Mail m : mails) {
            JSONArray found = answer.answers.get(m.id);
            if (found != null) {
                waiting.remove(m.id);
                if (waited.contains(m.id)) replaced.add(m.id);
                queue.put(new JSONObject().put("ai", true).put("messageId", m.id).put("subject", m.subject).put("from", m.from).put("date", m.sent)
                    .put("snippet", m.snippet).put("files", !m.files.isEmpty()).put("deadlines", found)
                    .put("body", found.length() == 0 ? "" : m.body.length() > 4000 ? m.body.substring(0, 4000) : m.body));
                boolean asks = false;
                for (int i = 0; i < found.length(); i++) {
                    JSONObject raw = found.optJSONObject(i);
                    GeminiReader.Item it = raw == null ? null : GeminiReader.judge(raw, m, ai, isCollege(sender, m), exclude, Calendar.getInstance());
                    if (it == null) continue;
                    if (!it.add) {
                        asks = true;
                        continue;
                    }
                    remind.add(new String[]{ReminderTimes.deadlineId(m.id, i), it.title, it.date, it.time});
                    if (!toldBefore.contains(m.id)) added.add(label(it.title, it.date, it.time, 0));
                }
                if (asks && !waited.contains(m.id)) review++;
                continue;
            }
            if (ai != null) waiting.add(m.id);
            if (waited.contains(m.id)) continue; // the simple reader had it already
            review += simpleReader(prefs, m, isCollege(sender, m), exclude, queue, remind, added);
        }

        synchronized (STORE) {
            JSONArray before = new JSONArray(prefs.getString(KEY_ADDED, "[]"));
            JSONArray all = new JSONArray();
            // what the simple reader made of an email goes when Gemini has read it
            for (int i = 0; i < before.length(); i++) if (!replaced.contains(before.getJSONObject(i).optString("messageId"))) all.put(before.get(i));
            for (int i = 0; i < queue.length(); i++) all.put(queue.get(i));
            SharedPreferences.Editor ed = prefs.edit().putString(KEY_ADDED, all.toString()).putStringSet(KEY_AI_WAITING, waiting)
                .putInt(KEY_REVIEW_PENDING, prefs.getInt(KEY_REVIEW_PENDING, 0) + review);
            addNotified(prefs, readNow, ed);
            if (cutOff == null) ed.putLong(KEY_SINCE, now); // else the rest is read next time
            ed.apply();
        }
        String dayTime = prefs.getString(KEY_DAY_TIME, "18:00");
        for (String id : replaced) DeadlineReminders.cancel(ctx, ReminderTimes.deadlineId(id));
        for (String[] x : remind) DeadlineReminders.schedule(ctx, x[0], x[1], x[2], x[3], dayTime);
        if (!added.isEmpty()) {
            String body = String.join(" · ", added.subList(0, Math.min(3, added.size())))
                + (added.size() > 3 ? " +" + (added.size() - 3) + " more" : "");
            notify(ctx, 999_401, "📬 Added " + added.size() + " deadline" + (added.size() == 1 ? "" : "s") + " from your email", body);
        }
        if (review > 0) {
            notify(ctx, 999_402, "📬 " + review + " new email" + (review == 1 ? "" : "s") + " need review",
                "Open the app → Settings → College email to add or dismiss " + (review == 1 ? "it" : "them") + ".");
        }
        if (cutOff != null) throw cutOff;
        Report rep = new Report();
        rep.aiSoon = answer.problem != null && answer.problem.soon;
        int byAi = answer.answers.size(), n = mails.size();
        rep.text = (n == 0 ? "no new emails" : byAi > 0 ? "AI read " + byAi + " new email" + (byAi == 1 ? "" : "s") : "simple reader used")
            + (added.isEmpty() ? "" : " — " + added.size() + " added") + (review == 0 ? "" : " — " + review + " to review")
            + (waiting.isEmpty() || answer.problem == null ? "" : ". " + waiting.size() + " waiting for AI (" + answer.problem.getMessage() + ")");
        return rep;
    }

    private static boolean isCollege(Pattern sender, GeminiReader.Mail m) {
        return sender == null || sender.matcher(EmailDates.address(m.from)).find();
    }

    private static String label(String title, String date, String time, int more) {
        return title + " (" + date.substring(8) + "/" + date.substring(5, 7) + (time.isEmpty() ? "" : ", " + time)
            + (more > 0 ? " +" + more + " more date" + (more == 1 ? "" : "s") : "") + ")";
    }

    /** Emails whose finds are already in the queue (you were told about them). */
    private static Set<String> queuedIds(SharedPreferences prefs) throws JSONException {
        Set<String> out = new HashSet<>();
        JSONArray q = new JSONArray(prefs.getString(KEY_ADDED, "[]"));
        for (int i = 0; i < q.length(); i++) out.add(q.getJSONObject(i).optString("messageId"));
        return out;
    }

    /** Without Gemini: fixed rules, the first date of the email. Returns 1 if it needs review. */
    private static int simpleReader(SharedPreferences prefs, GeminiReader.Mail m, boolean college, Pattern exclude,
                                    JSONArray queue, List<String[]> remind, List<String> added) throws JSONException {
        EmailDates.Found found = EmailDates.upcoming(m.text(), Calendar.getInstance(), patternOf(prefs, KEY_HOLIDAY), patternOf(prefs, KEY_TASK));
        if (found.dates.isEmpty()) return 0; // nothing with a date to act on
        // scholarships, internships, competitions…: named where it matters, or what the email is about
        boolean junk = exclude != null
            && (exclude.matcher(m.subject + "\n" + found.lines).find() || EmailDates.count(exclude, m.body) >= 2);
        Pattern important = patternOf(prefs, KEY_PATTERN);
        boolean wanted = important != null && important.matcher(m.subject).find();
        if (!wanted || !college || junk || found.moved) return 1;
        String due = found.dates.get(0);
        String title = m.subject.isEmpty() ? "Email deadline" : (m.subject.length() > 90 ? m.subject.substring(0, 90) : m.subject);
        queue.put(new JSONObject().put("messageId", m.id).put("title", title).put("dueDate", due).put("dueTime", found.time)
            .put("from", m.from).put("snippet", m.snippet));
        remind.add(new String[]{ReminderTimes.deadlineId(m.id), title, due, found.time});
        added.add(label(title, due, found.time, found.dates.size() - 1));
        return 0;
    }

    /** Download an email's PDFs and photos; one that fails is left out. */
    private static void loadFiles(JSONObject payload, GeminiReader.Mail m, String token) {
        List<GeminiReader.Attachment> wanted = new ArrayList<>();
        GeminiReader.collect(payload, wanted);
        for (GeminiReader.Attachment a : wanted) {
            try {
                String data = get(API + "/" + m.id + "/attachments/" + a.id, token).optString("data", "");
                if (data.isEmpty()) continue;
                a.data = data.replace('-', '+').replace('_', '/');
                m.files.add(a);
            } catch (Exception e) {
                // read the email without it
            }
        }
    }

    private static Pattern patternOf(SharedPreferences prefs, String key) {
        String p = prefs.getString(key, "");
        return p == null || p.isEmpty() ? null : Pattern.compile(p);
    }

    private static String bodyText(JSONObject part) {
        if (part == null) return "";
        String mime = part.optString("mimeType", "");
        JSONArray parts = part.optJSONArray("parts");
        if (parts != null) {
            String html = "";
            for (int i = 0; i < parts.length(); i++) {
                JSONObject p = parts.optJSONObject(i);
                if (p == null) continue;
                String t = bodyText(p);
                if (!t.isEmpty() && "text/plain".equals(p.optString("mimeType"))) return t;
                if (html.isEmpty()) html = t;
            }
            return html;
        }
        JSONObject body = part.optJSONObject("body");
        String data = body == null ? "" : body.optString("data", "");
        if (data.isEmpty()) return "";
        String t = new String(Base64.decode(data, Base64.URL_SAFE), StandardCharsets.UTF_8);
        // keep the line breaks: dates are read line by line, like in the app
        if (mime.contains("html")) {
            t = t.replaceAll("(?is)<(script|style)[^>]*>.*?</\\1>", " ").replaceAll("\\s+", " ")
                .replaceAll("(?i)<br\\s*/?>|</(p|div|tr|li|h[1-6])>", "\n").replaceAll("<[^>]+>", " ")
                .replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'").replace("&quot;", "\"");
        }
        return t.replaceAll("[ \\t\\x0B\\f\\u00A0]+", " ").replaceAll("\\s*\\n\\s*", "\n").trim();
    }

    private static JSONObject get(String url, String token) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setConnectTimeout(10_000);
        c.setReadTimeout(10_000);
        int code = c.getResponseCode();
        if (code == 401) throw new TokenRejected();
        if (code == 429 || code >= 500) throw new Later("Gmail is busy (" + code + ")");
        if (code != 200) throw new Exception("Gmail answered with error " + code);
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream()))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
        }
        return new JSONObject(sb.toString());
    }

    private static String header(JSONObject msg, String name) {
        JSONObject payload = msg.optJSONObject("payload");
        JSONArray headers = payload == null ? null : payload.optJSONArray("headers");
        if (headers == null) return "";
        for (int i = 0; i < headers.length(); i++) {
            JSONObject h = headers.optJSONObject(i);
            if (h != null && name.equalsIgnoreCase(h.optString("name"))) return h.optString("value");
        }
        return "";
    }

    private static void notify(Context ctx, int id, String title, String body) {
        if (Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(new NotificationChannel(CHANNEL, "College email", NotificationManager.IMPORTANCE_DEFAULT));
            }
        }
        Intent open = new Intent(ctx, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent tap = PendingIntent.getActivity(ctx, id, open, flags);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(tap)
            .setAutoCancel(true);
        NotificationManagerCompat.from(ctx).notify(id, b.build());
    }
}
