package com.attendancetracker.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Has Gemini read new emails during the background check, with the same
 * instructions as the app (handed over by gmailNative.ts → backgroundAi). The
 * raw answers go to the app, so an email is sent to Gemini only once; here they
 * are only used for the notification and the reminders until the app is opened.
 */
final class GeminiReader {
    private static final String BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
    private static final int CHARS_PER_EMAIL = 4_000;
    private static final int CHARS_PER_REQUEST = 60_000;
    private static final int FILE_CHARS_PER_REQUEST = 9_000_000; // base64; keeps memory low in the background

    private GeminiReader() {}

    static final class Mail {
        String id, subject, from, body, snippet;
        /** yyyy-MM-dd */
        String sent;
        final List<Attachment> files = new ArrayList<>();

        String text() {
            return subject.isEmpty() ? body : subject + "\n" + body;
        }
    }

    static final class Attachment {
        String id, name, mime, data;
    }

    /** Gemini can't be used now; the emails wait for the next check. */
    static final class NotNow extends Exception {
        /** worth trying again in a minute (busy, slow, connection) — not when the limit is used up */
        final boolean soon;

        NotNow(String message, boolean soon) {
            super(message);
            this.soon = soon;
        }
    }

    static final class Result {
        final Map<String, JSONArray> answers = new HashMap<>();
        NotNow problem;
    }

    /** Every mail in `answers` has been read, also if nothing was found (empty array). */
    static Result read(JSONObject cfg, List<Mail> mails, String today, long deadline) {
        Result out = new Result();
        int i = 0;
        while (i < mails.size()) {
            List<Mail> batch = new ArrayList<>();
            int chars = 0;
            long files = 0;
            while (i < mails.size()) {
                Mail m = mails.get(i);
                int c = Math.min(m.text().length(), CHARS_PER_EMAIL);
                long f = 0;
                for (Attachment a : m.files) f += a.data.length();
                if (!batch.isEmpty() && (chars + c > CHARS_PER_REQUEST || files + f > FILE_CHARS_PER_REQUEST)) break;
                batch.add(m);
                chars += c;
                files += f;
                i++;
            }
            try {
                JSONObject answer;
                try {
                    answer = ask(cfg, batch, today, files > 0, deadline);
                } catch (BadRequest e) {
                    // a damaged or protected PDF must not cost us the emails themselves
                    if (files == 0) throw new NotNow(e.getMessage(), false);
                    answer = ask(cfg, batch, today, false, deadline);
                }
                Map<String, JSONArray> found = new HashMap<>();
                JSONArray emails = answer.optJSONArray("emails");
                for (int k = 0; emails != null && k < emails.length(); k++) {
                    JSONObject e = emails.optJSONObject(k);
                    if (e != null && e.optJSONArray("deadlines") != null) found.put(e.optString("id"), e.optJSONArray("deadlines"));
                }
                for (Mail m : batch) out.answers.put(m.id, found.containsKey(m.id) ? found.get(m.id) : new JSONArray());
            } catch (NotNow e) {
                out.problem = e;
                break;
            } catch (BadRequest | JSONException e) {
                out.problem = new NotNow("Gemini’s answer couldn’t be read", false);
                break;
            }
        }
        return out;
    }

    /** HTTP 400 / 413: something in the request itself. */
    private static final class BadRequest extends Exception {
        BadRequest(String message) {
            super(message);
        }
    }

    private static JSONObject ask(JSONObject cfg, List<Mail> batch, String today, boolean withFiles, long deadline) throws NotNow, BadRequest, JSONException {
        JSONArray parts = new JSONArray();
        parts.put(new JSONObject().put("text", cfg.getString("prompt").replace("{{TODAY}}", today)));
        for (Mail m : batch) {
            String t = m.text();
            if (t.length() > CHARS_PER_EMAIL) t = t.substring(0, CHARS_PER_EMAIL);
            parts.put(new JSONObject().put("text", "=== EMAIL id=" + m.id + " sent=" + m.sent + " ===\nFrom: " + m.from + "\n" + t));
            if (!withFiles) continue;
            for (Attachment a : m.files) {
                parts.put(new JSONObject().put("text", "=== ATTACHMENT of EMAIL id=" + m.id + " === " + a.name));
                parts.put(new JSONObject().put("inlineData", new JSONObject().put("mimeType", a.mime).put("data", a.data)));
            }
        }
        JSONObject body = new JSONObject()
            .put("contents", new JSONArray().put(new JSONObject().put("role", "user").put("parts", parts)))
            .put("generationConfig", new JSONObject().put("responseMimeType", "application/json")
                .put("responseJsonSchema", cfg.getJSONObject("schema")).put("temperature", 0));
        JSONObject res = post(BASE + cfg.getString("model") + ":generateContent", cfg.getString("key"), body.toString(), deadline);
        JSONArray candidates = res.optJSONArray("candidates");
        JSONObject first = candidates == null ? null : candidates.optJSONObject(0);
        if (first == null || "MAX_TOKENS".equals(first.optString("finishReason"))) throw new NotNow("Gemini gave no full answer", false);
        JSONObject content = first.optJSONObject("content");
        JSONArray texts = content == null ? null : content.optJSONArray("parts");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; texts != null && i < texts.length(); i++) {
            JSONObject p = texts.getJSONObject(i);
            if (!p.optBoolean("thought")) sb.append(p.optString("text"));
        }
        return new JSONObject(sb.toString());
    }

    private static JSONObject post(String url, String key, String body, long deadline) throws NotNow, BadRequest {
        for (int attempt = 0; ; attempt++) {
            long left = deadline - CheckSchedule.now();
            if (left < 3_000) throw new NotNow("Gemini took too long", true);
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("x-goog-api-key", key);
                c.setConnectTimeout(10_000);
                c.setReadTimeout((int) Math.min(left, 150_000));
                try (OutputStream o = c.getOutputStream()) {
                    o.write(body.getBytes(StandardCharsets.UTF_8));
                }
                int code = c.getResponseCode();
                if (code == 200) return new JSONObject(all(c.getInputStream()));
                String why = all(c.getErrorStream());
                if (code == 429) throw new NotNow("Gemini’s free limit is reached", false);
                if (code >= 500) {
                    if (attempt == 0 && deadline - CheckSchedule.now() > 10_000) {
                        Thread.sleep(2_000);
                        continue;
                    }
                    throw new NotNow("Gemini is busy", true);
                }
                if (code == 401 || code == 403 || why.contains("API_KEY_INVALID") || why.contains("API key")) throw new NotNow("the Gemini key doesn’t work", false);
                if (code == 404) throw new NotNow("the chosen Gemini model isn’t available", false);
                throw new BadRequest("Gemini error " + code);
            } catch (IOException e) {
                throw new NotNow("Gemini couldn’t be reached", true);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new NotNow("the check was stopped", true);
            } catch (JSONException e) {
                throw new NotNow("Gemini’s answer couldn’t be read", false);
            }
        }
    }

    private static String all(InputStream in) throws IOException {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line).append('\n');
        }
        return sb.toString();
    }

    // ---- what the answer means while the app is closed ----

    static final class Item {
        String title, date, time;
        /** goes straight into the deadlines; else it waits for review */
        boolean add;
    }

    /** One deadline of Gemini's answer, or null if there is nothing to act on.
     *  The same checks as the app makes (toExtracted, emailCategory, shouldAutoAdd). */
    static Item judge(JSONObject raw, Mail m, JSONObject cfg, boolean college, Pattern exclude, Calendar now) {
        Item it = new Item();
        it.title = raw.optString("title", "").trim();
        it.date = raw.optString("dueDate", "").trim();
        if (it.title.isEmpty() || !isRealDate(it.date)) return null;
        // no year written: the date nearest the day it was sent, not one a year ahead
        if (raw.has("yearPrinted") && !raw.optBoolean("yearPrinted") && !it.date.endsWith("-02-29")) {
            Calendar limit = ReminderTimes.at(m.sent, "00:00");
            limit.add(Calendar.DAY_OF_MONTH, 183);
            if (ReminderTimes.at(it.date, "00:00").after(limit)) it.date = (Integer.parseInt(it.date.substring(0, 4)) - 1) + it.date.substring(4);
        }
        it.time = raw.optString("dueTime", "").trim();
        if (it.time.length() == 4) it.time = "0" + it.time;
        if (!ReminderTimes.isTime(it.time) || (m.files.isEmpty() && !mentionsTime(m.text()))) it.time = "";
        Calendar over = ReminderTimes.at(it.date, it.time.isEmpty() ? "23:59" : it.time);
        if (!over.after(now)) return null;

        String cat = raw.optString("category", "other");
        String line = raw.optString("sourceLine", "");
        boolean outside = exclude != null && (exclude.matcher(it.title + "\n" + line).find()
            || (!"exam".equals(cat) && exclude.matcher(m.subject).find())
            || (("form".equals(cat) || "event".equals(cat)) && EmailDates.count(exclude, m.body) >= 2));
        Set<String> wanted = new HashSet<>();
        JSONArray cats = cfg.optJSONArray("categories");
        for (int i = 0; cats != null && i < cats.length(); i++) wanted.add(cats.optString(i));
        it.add = college && !outside && !"other".equals(cat) && wanted.contains(cat) && !EmailDates.isMoved(line);
        return it;
    }

    private static boolean mentionsTime(String text) {
        for (String l : text.split("\\r?\\n")) if (!EmailDates.readTime(l).isEmpty()) return true;
        return false;
    }

    private static boolean isRealDate(String d) {
        if (!d.matches("\\d{4}-\\d{2}-\\d{2}")) return false;
        int mo = Integer.parseInt(d.substring(5, 7)), day = Integer.parseInt(d.substring(8, 10));
        if (mo < 1 || mo > 12 || day < 1 || day > 31) return false;
        return ReminderTimes.at(d, "12:00").get(Calendar.DAY_OF_MONTH) == day;
    }

    // ---- attachments ----

    private static final String[][] TYPES = {{"pdf", "application/pdf"}, {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"png", "image/png"}, {"webp", "image/webp"}, {"heic", "image/heic"}};

    /** The PDFs and photos worth reading — not logos and signature pictures. Same rule as collectAttachments in gmail.ts. */
    static void collect(JSONObject part, List<Attachment> out) {
        if (part == null) return;
        JSONArray parts = part.optJSONArray("parts");
        for (int i = 0; parts != null && i < parts.length(); i++) collect(parts.optJSONObject(i), out);
        String name = part.optString("filename", "");
        JSONObject body = part.optJSONObject("body");
        if (name.isEmpty() || body == null || body.optString("attachmentId").isEmpty() || out.size() >= 3) return;
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String mime = null;
        for (String[] t : TYPES) if (t[0].equals(ext)) mime = t[1];
        int size = body.optInt("size", 0);
        if (mime == null || size > 5_000_000) return;
        boolean inline = false;
        JSONArray headers = part.optJSONArray("headers");
        for (int i = 0; headers != null && i < headers.length(); i++) {
            JSONObject h = headers.optJSONObject(i);
            if (h != null && "content-disposition".equalsIgnoreCase(h.optString("name")) && h.optString("value").toLowerCase(Locale.ROOT).startsWith("inline")) inline = true;
        }
        if (mime.startsWith("image/") && (inline || size < 20_000)) return;
        Attachment a = new Attachment();
        a.id = body.optString("attachmentId");
        a.name = name;
        a.mime = mime;
        out.add(a);
    }
}
