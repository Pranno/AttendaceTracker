package com.attendancetracker.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Hourly background Gmail check (scheduled by GmailAuthPlugin).
 * Important college emails (the kinds ticked in Settings) with a date are
 * ADDED: kept in a queue the app moves into Deadlines the next time it opens,
 * with a notification right away. Other emails with a date are counted as
 * "need review" — only new ones, each email is reported once.
 */
public class GmailCheckWorker extends Worker {
    static final String PREFS = "gmail_background_check";
    static final String KEY_PATTERN = "pattern";
    static final String KEY_EXCLUDE = "exclude";
    static final String KEY_DOMAIN = "domain";
    static final String KEY_SINCE = "sinceMs";
    static final String KEY_NOTIFIED = "notifiedIds";
    static final String KEY_ADDED = "addedQueue";
    static final String KEY_REVIEW_PENDING = "reviewPending";
    private static final String CHANNEL = "college_email";
    private static final String API = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
    private static final Pattern DEADLINE_WORDS = Pattern.compile(
        "(?i)\\b(due|deadline|last date|submit|submission|register|registration|apply|on or before|before|by|exam|test|scheduled|held on|will be)\\b");
    private static final String[] MONTHS = {"jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"};
    private static final String MON = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
    private static final Pattern D_NUM = Pattern.compile("\\b(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{2,4}))?\\b");
    private static final Pattern D_DMY = Pattern.compile("(?i)\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?" + MON + "\\.?,?\\s*(\\d{4})?");
    private static final Pattern D_MDY = Pattern.compile("(?i)\\b" + MON + "\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4})?");

    public GmailCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String pattern = prefs.getString(KEY_PATTERN, "");
        long since = prefs.getLong(KEY_SINCE, 0);
        long now = System.currentTimeMillis();
        if (since == 0) {
            prefs.edit().putLong(KEY_SINCE, now).apply();
            return Result.success();
        }
        GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(ctx);
        if (account == null || account.getAccount() == null) return Result.success();
        try {
            String token = GoogleAuthUtil.getToken(ctx, account.getAccount(), "oauth2:" + GmailAuthPlugin.GMAIL_SCOPE);
            String q = "after:" + (since / 1000) + " -in:sent -in:chats -in:spam";
            JSONObject list = get(API + "?maxResults=25&q=" + URLEncoder.encode(q, "UTF-8"), token);
            JSONArray msgs = list.optJSONArray("messages");
            Set<String> notified = new HashSet<>(prefs.getStringSet(KEY_NOTIFIED, new HashSet<>()));
            JSONArray queue = new JSONArray(prefs.getString(KEY_ADDED, "[]"));
            Pattern important = pattern == null || pattern.isEmpty() ? null : Pattern.compile(pattern);
            String ex = prefs.getString(KEY_EXCLUDE, "");
            Pattern exclude = ex == null || ex.isEmpty() ? null : Pattern.compile(ex);
            String domain = prefs.getString(KEY_DOMAIN, "");
            List<String> added = new ArrayList<>();
            int review = 0;
            if (msgs != null) {
                for (int i = 0; i < msgs.length(); i++) {
                    String id = msgs.getJSONObject(i).getString("id");
                    if (notified.contains(id)) continue;
                    JSONObject m = get(API + "/" + id + "?format=full", token);
                    String subject = header(m, "Subject").replaceAll("(?i)^\\s*((re|fwd?|fw)\\s*:\\s*)+", "").trim();
                    String fromRaw = header(m, "From");
                    String from = fromRaw.toLowerCase(Locale.ROOT);
                    String body = bodyText(m.optJSONObject("payload"));
                    if (body.isEmpty()) body = m.optString("snippet", "");
                    if (body.length() > 6000) body = body.substring(0, 6000);
                    String text = subject + "\n" + body;
                    String due = firstFutureDate(text);
                    notified.add(id);
                    if (due == null || !DEADLINE_WORDS.matcher(text).find()) continue; // nothing with a date to act on
                    boolean college = domain == null || domain.isEmpty() || from.contains("@" + domain) || from.contains("." + domain);
                    boolean junk = exclude != null && exclude.matcher(subject).find();
                    boolean wanted = important != null && important.matcher(subject).find();
                    if (wanted && college && !junk) {
                        String title = subject.isEmpty() ? "Email deadline" : (subject.length() > 90 ? subject.substring(0, 90) : subject);
                        JSONObject item = new JSONObject();
                        item.put("messageId", id);
                        item.put("title", title);
                        item.put("dueDate", due);
                        item.put("from", fromRaw);
                        item.put("snippet", m.optString("snippet", ""));
                        queue.put(item);
                        added.add(title + " (" + due.substring(8) + "/" + due.substring(5, 7) + ")");
                    } else {
                        review++;
                    }
                }
            }
            // keep the list of reported ids small
            if (notified.size() > 600) notified = new HashSet<>(new ArrayList<>(notified).subList(notified.size() - 400, notified.size()));
            prefs.edit().putLong(KEY_SINCE, now).putStringSet(KEY_NOTIFIED, notified).putString(KEY_ADDED, queue.toString())
                .putInt(KEY_REVIEW_PENDING, prefs.getInt(KEY_REVIEW_PENDING, 0) + review).apply();
            if (!added.isEmpty()) {
                String body = String.join(" · ", added.subList(0, Math.min(3, added.size())))
                    + (added.size() > 3 ? " +" + (added.size() - 3) + " more" : "");
                notify(ctx, 999_401, "📬 Added " + added.size() + " deadline" + (added.size() == 1 ? "" : "s") + " from your email", body);
            }
            if (review > 0) {
                notify(ctx, 999_402, "📬 " + review + " new email" + (review == 1 ? "" : "s") + " need review",
                    "Open the app → Settings → College email to add or dismiss " + (review == 1 ? "it" : "them") + ".");
            }
            return Result.success();
        } catch (Exception e) {
            // consent needed / offline / Google refused — try again next hour
            return Result.success();
        }
    }

    /** Earliest date in the text that is today or later, as yyyy-MM-dd. */
    static String firstFutureDate(String text) {
        Calendar today = Calendar.getInstance();
        today.set(Calendar.HOUR_OF_DAY, 0); today.set(Calendar.MINUTE, 0); today.set(Calendar.SECOND, 0); today.set(Calendar.MILLISECOND, 0);
        Calendar best = null;
        List<int[]> found = new ArrayList<>(); // day, month(1-12), year or -1
        Matcher a = D_DMY.matcher(text);
        while (a.find()) found.add(new int[]{Integer.parseInt(a.group(1)), month(a.group(2)), a.group(3) == null ? -1 : Integer.parseInt(a.group(3))});
        Matcher b = D_MDY.matcher(text);
        while (b.find()) found.add(new int[]{Integer.parseInt(b.group(2)), month(b.group(1)), b.group(3) == null ? -1 : Integer.parseInt(b.group(3))});
        Matcher c = D_NUM.matcher(text);
        while (c.find()) {
            int y = -1;
            if (c.group(3) != null) { y = Integer.parseInt(c.group(3)); if (y < 100) y += 2000; }
            found.add(new int[]{Integer.parseInt(c.group(1)), Integer.parseInt(c.group(2)), y}); // Indian order: day/month
        }
        for (int[] f : found) {
            int d = f[0], mo = f[1], y = f[2];
            if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
            Calendar cal = Calendar.getInstance();
            cal.clear();
            cal.setLenient(false);
            int year = y > 0 ? y : today.get(Calendar.YEAR);
            try {
                cal.set(year, mo - 1, d);
                cal.getTimeInMillis();
            } catch (Exception e) { continue; }
            if (y <= 0 && cal.before(today)) cal.add(Calendar.YEAR, 1);
            if (cal.before(today)) continue;
            // ignore dates more than a year away (phone numbers, ids…)
            Calendar limit = (Calendar) today.clone(); limit.add(Calendar.YEAR, 1);
            if (cal.after(limit)) continue;
            if (best == null || cal.before(best)) best = cal;
        }
        if (best == null) return null;
        return String.format(Locale.ROOT, "%04d-%02d-%02d", best.get(Calendar.YEAR), best.get(Calendar.MONTH) + 1, best.get(Calendar.DAY_OF_MONTH));
    }

    private static int month(String s) {
        String k = s.toLowerCase(Locale.ROOT).substring(0, 3);
        for (int i = 0; i < 12; i++) if (MONTHS[i].equals(k)) return i + 1;
        return 0;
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
        if (mime.contains("html")) t = t.replaceAll("(?is)<(script|style)[^>]*>.*?</\\1>", " ").replaceAll("<[^>]+>", " ").replace("&nbsp;", " ");
        return t.replaceAll("\\s+", " ").trim();
    }

    private static JSONObject get(String url, String token) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setConnectTimeout(20_000);
        c.setReadTimeout(20_000);
        int code = c.getResponseCode();
        if (code != 200) throw new Exception("Gmail " + code);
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
