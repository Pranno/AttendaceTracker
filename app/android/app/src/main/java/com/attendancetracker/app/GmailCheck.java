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
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collection;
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
 * with a notification right away (only the first date of an email — the app
 * then reads that email in full and adds the rest). Other emails with a date
 * are counted as "need review" — only new ones, each email is reported once.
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

    enum Outcome { DONE, SKIPPED, OFFLINE, SIGN_IN, FAILED }

    private static final ReentrantLock RUNNING = new ReentrantLock();
    /** Guards the queue and the reported ids, which the app reads and clears. */
    static final Object STORE = new Object();

    private GmailCheck() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Check now, unless email was checked a short while ago or a check is running. */
    static Outcome run(Context ctx, long budgetMs) {
        if (!RUNNING.tryLock()) return Outcome.SKIPPED;
        try {
            SharedPreferences prefs = prefs(ctx);
            long now = CheckSchedule.now();
            if (!CheckSchedule.isDue(prefs.getLong(KEY_OK_AT, 0), now)) return Outcome.SKIPPED;
            GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(ctx);
            if (account == null || account.getAccount() == null) return Outcome.SKIPPED; // disconnected
            prefs.edit().putLong(KEY_TRY_AT, now).apply();
            try {
                String text = check(ctx, prefs, account.getAccount(), now, now + budgetMs);
                noteSuccess(prefs, "background", text);
                return Outcome.DONE;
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

    private static String check(Context ctx, SharedPreferences prefs, Account account, long now, long deadline) throws Exception {
        String scope = "oauth2:" + GmailAuthPlugin.GMAIL_SCOPE;
        String token = GoogleAuthUtil.getToken(ctx, account, scope);
        try {
            return read(ctx, prefs, token, now, deadline);
        } catch (TokenRejected e) {
            // Play Services keeps handing out the old token until it is told to forget it
            GoogleAuthUtil.clearToken(ctx, token);
            try {
                return read(ctx, prefs, GoogleAuthUtil.getToken(ctx, account, scope), now, deadline);
            } catch (TokenRejected again) {
                throw new Exception("Google refused access to Gmail (401)");
            }
        }
    }

    private static String read(Context ctx, SharedPreferences prefs, String token, long now, long deadline) throws Exception {
        // first run ever: start with the last hour, older mail is read by the app
        long since = prefs.getLong(KEY_SINCE, 0);
        if (since == 0) since = now - CheckSchedule.EVERY;
        String q = "after:" + (since / 1000) + " -in:sent -in:chats -in:spam";
        JSONObject list = get(API + "?maxResults=25&q=" + URLEncoder.encode(q, "UTF-8"), token);
        JSONArray msgs = list.optJSONArray("messages");
        Set<String> notified = new HashSet<>(prefs.getStringSet(KEY_NOTIFIED, new HashSet<>()));
        JSONArray queue = new JSONArray();
        List<String> readNow = new ArrayList<>();
        IOException cutOff = null; // connection lost or out of time: keep what was read so far
        Pattern important = patternOf(prefs, KEY_PATTERN);
        Pattern exclude = patternOf(prefs, KEY_EXCLUDE);
        Pattern holiday = patternOf(prefs, KEY_HOLIDAY);
        Pattern task = patternOf(prefs, KEY_TASK);
        Pattern sender = patternOf(prefs, KEY_SENDER);
        List<String> added = new ArrayList<>();
        List<String[]> remind = new ArrayList<>();
        int review = 0;
        if (msgs != null) {
            for (int i = 0; i < msgs.length(); i++) {
                String id = msgs.getJSONObject(i).getString("id");
                if (notified.contains(id)) continue;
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
                    continue;
                }
                String subject = header(m, "Subject").replaceAll("(?i)^\\s*((re|fwd?|fw)\\s*:\\s*)+", "").trim();
                String fromRaw = header(m, "From");
                String body = bodyText(m.optJSONObject("payload"));
                if (body.isEmpty()) body = m.optString("snippet", "");
                if (body.length() > 6000) body = body.substring(0, 6000);
                EmailDates.Found found = EmailDates.upcoming(subject + "\n" + body, Calendar.getInstance(), holiday, task);
                readNow.add(id);
                if (found.dates.isEmpty()) continue; // nothing with a date to act on
                String due = found.dates.get(0); // the app reads the email in full when it opens
                int more = found.dates.size() - 1;
                boolean college = sender == null || sender.matcher(EmailDates.address(fromRaw)).find();
                // scholarships, internships, competitions…: named where it matters, or what the email is about
                boolean junk = exclude != null
                    && (exclude.matcher(subject + "\n" + found.lines).find() || EmailDates.count(exclude, body) >= 2);
                boolean wanted = important != null && important.matcher(subject).find();
                if (wanted && college && !junk && !found.moved) {
                    String title = subject.isEmpty() ? "Email deadline" : (subject.length() > 90 ? subject.substring(0, 90) : subject);
                    JSONObject item = new JSONObject();
                    item.put("messageId", id);
                    item.put("title", title);
                    item.put("dueDate", due);
                    item.put("dueTime", found.time);
                    item.put("from", fromRaw);
                    item.put("snippet", m.optString("snippet", ""));
                    queue.put(item);
                    remind.add(new String[]{id, title, due, found.time});
                    added.add(title + " (" + due.substring(8) + "/" + due.substring(5, 7)
                        + (found.time.isEmpty() ? "" : ", " + found.time)
                        + (more > 0 ? " +" + more + " more date" + (more == 1 ? "" : "s") : "") + ")");
                } else {
                    review++;
                }
            }
        }
        synchronized (STORE) {
            JSONArray all = new JSONArray(prefs.getString(KEY_ADDED, "[]"));
            for (int i = 0; i < queue.length(); i++) all.put(queue.get(i));
            SharedPreferences.Editor ed = prefs.edit().putString(KEY_ADDED, all.toString())
                .putInt(KEY_REVIEW_PENDING, prefs.getInt(KEY_REVIEW_PENDING, 0) + review);
            addNotified(prefs, readNow, ed);
            if (cutOff == null) ed.putLong(KEY_SINCE, now); // else the rest is read next time
            ed.apply();
        }
        String dayTime = prefs.getString(KEY_DAY_TIME, "18:00");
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
        return "checked " + readNow.size() + " new email" + (readNow.size() == 1 ? "" : "s")
            + (added.isEmpty() ? "" : " — " + added.size() + " added") + (review == 0 ? "" : " — " + review + " to review");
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
