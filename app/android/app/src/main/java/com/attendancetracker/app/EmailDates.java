package com.attendancetracker.app;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Finds deadline dates in an email for the background check. No Android
 * classes in here, so it can be unit tested (EmailDatesTest).
 *
 * Follows the same rules as the app's own reader (src/logic/deadlines.ts and
 * dateText.ts): line by line, a date only counts on a line that names a task,
 * day before month, a missing year means the date nearest to now — not always
 * the next one coming up ("held on 5 Nov" is not 5 Nov next year).
 */
final class EmailDates {
    private EmailDates() {}

    private static final String[] MONTHS = {"jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"};
    // forgives typos ("Janaury") but not other words ("10 marks" is not 10 March)
    private static final String MON =
        "(?:jan[aury]*|feb[ruay]*|mar(?:ch|hc|c|rch)?|apr[il]*|may|june?|july?|aug[ust]*|sep[tembr]*|oct[ober]*|nov[embr]*|dec[embr]*)\\b";
    private static final String ORD = "(?:st|nd|rd|th)?";
    private static final int CI = Pattern.CASE_INSENSITIVE;

    /** 6 Jan, 6th of January, 6-Jan-2027, 06/Jan/27 */
    private static final Pattern DAY_FIRST = Pattern.compile("\\b(\\d{1,2})" + ORD + "(?:\\s+of\\s+|\\s*[-/.]\\s*|\\s*)(" + MON
        + ")(?:\\.?\\s*[-/.,'\u2019]?\\s*(20\\d{2})\\b|[-/.'\u2019](\\d{2})\\b(?!\\s*[:.]\\d|\\s*[ap]\\.?m))?", CI);
    /** Jan 6, 2027 */
    private static final Pattern MONTH_FIRST = Pattern.compile("\\b(" + MON + ")\\.?\\s*[-/]?\\s*(\\d{1,2})" + ORD
        + "\\b(?!\\s*:\\s*\\d)(?:\\s*[-/,]?\\s*(20\\d{2})\\b)?", CI);
    /** 6/1, 06.01.2027 — but not the time "9.10 am" or "9.10 - 10.10" */
    private static final Pattern NUMERIC = Pattern.compile("\\b(\\d{1,2})\\s*[/.]\\s*(\\d{1,2})(?:[/.](\\d{2,4}))?\\b"
        + "(?!\\s*(?:am|pm|a\\.m|p\\.m|hrs?|hours|o'?clock)\\b)(?!\\s*[-\u2013]\\s*\\d{1,2}[.:]\\d{2})", CI);
    /** 6-1-2027 — with a hyphen only with a year ("10-12" is a time, "1-5" are units) */
    private static final Pattern HYPHEN = Pattern.compile("\\b(\\d{1,2})\\s*-\\s*(\\d{1,2})\\s*-\\s*(\\d{2,4})\\b");

    private static final Pattern TASK_WORDS = Pattern.compile(
        "\\b(due|deadline|last date|final date|submit(?:ted)?|submissions?|assignments?|registrations?|register|enrol(?:l)?(?:ment)?|apply|applications?"
            + "|forms?|fill|fees?|pay|payments?|on or before|before|by|closes?|ends?|upload|download|exams?|examinations?|tests?|quiz(?:zes)?|viva|orals?"
            + "|practicals?|journals?|reports?|projects?|presentations?|seminars?|mid[- ]?sems?|end[- ]?sems?|hall ticket|admit card"
            + "|event|fest|meeting|orientation|scheduled|held on|will be)\\b", CI);

    static final class Found {
        /** yyyy-MM-dd, earliest first, no repeats. */
        final List<String> dates;
        /** "HH:MM" the first of them is due, or "" if no time is written. */
        final String time;
        /** It moves a date ("extended to…"): the app asks whether to change the old deadline. */
        final boolean moved;
        /** The lines they were on. */
        final String lines;

        Found(List<String> dates, String time, String lines) {
            this.dates = dates;
            this.time = time;
            this.moved = isMoved(lines);
            this.lines = lines;
        }
    }

    /**
     * Dates from today on that something is due.
     * @param holiday lines announcing days off are skipped …
     * @param task    … unless they also name a task. Both may be null.
     */
    static Found upcoming(String text, Calendar now, Pattern holiday, Pattern task) {
        Calendar today = midnight(now);
        String from = iso(today);
        TreeSet<String> dates = new TreeSet<>();
        Map<String, String> times = new HashMap<>();
        StringBuilder lines = new StringBuilder();
        String[] all = text.split("\\r?\\n");
        for (int i = 0; i < all.length; i++) {
            String line = all[i];
            if (!TASK_WORDS.matcher(line).find()) continue;
            if (holiday != null && holiday.matcher(line).find() && (task == null || !task.matcher(line).find())) continue;
            boolean any = false;
            List<String> onLine = datesIn(line, today);
            String time = readTime(line);
            // "Time: 5 pm" is often on a line of its own below the date
            if (time.isEmpty() && i + 1 < all.length && TIME_LINE.matcher(all[i + 1]).find() && datesIn(all[i + 1], today).isEmpty()) time = readTime(all[i + 1]);
            for (String d : onLine) {
                if (d.compareTo(from) < 0) continue; // already over
                if (d.equals(from) && !time.isEmpty() && time.compareTo(clockOf(now)) <= 0) continue; // earlier today
                dates.add(d);
                if (!time.isEmpty() && !times.containsKey(d)) times.put(d, time);
                any = true;
            }
            if (any) lines.append(line).append('\n');
        }
        String first = dates.isEmpty() || !times.containsKey(dates.first()) ? "" : times.get(dates.first());
        return new Found(new ArrayList<>(dates), first, lines.toString());
    }

    // ---- times: the same rules as src/logic/timeText.ts ----

    /** CHANGE_RE in src/logic/sameDeadline.ts */
    private static final Pattern MOVED = Pattern.compile("\\b(?:extended|extension|postponed|preponed|re-?scheduled|revised|shifted|pushed|new (?:date|deadline))\\b", CI);
    private static final Pattern TIME_LINE = Pattern.compile("^\\W*(?:time|timings?|at|by|before|till|until|latest)\\b", CI);
    private static final String T = "(\\d{1,2})(?:\\s?[:.]\\s?([0-5]\\d))?";
    private static final String MER = "(a\\.?m\\b\\.?|p\\.?m\\b\\.?|noon\\b|midnight\\b)";
    private static final Pattern RANGE = Pattern.compile("(?<![\\d./:-])" + T + "\\s*" + MER + "?\\s*(?:-|\u2013|\u2014|to|till|until|and)\\s*" + T + "\\s*" + MER + "?(?![\\d/:])", CI);
    private static final Pattern SINGLE = Pattern.compile("(?<![\\d./:])" + T + "\\s*" + MER, CI);
    private static final Pattern HOURS24 = Pattern.compile("(?<![\\d./:-])([01]?\\d|2[0-3]):([0-5]\\d)(?![\\d:])|\\b([01]\\d|2[0-3])([0-5]\\d)\\s*(?:hrs?|hours)\\b", CI);
    private static final Pattern WORDS = Pattern.compile("\\b(noon|midnight|end of (?:the )?day|eod)\\b|\\b(\\d{1,2})\\s*o['\u2019]?\\s?clock\\b", CI);
    private static final Pattern LAST_MOMENT = Pattern.compile("\\b(?:by|before|till|until|up ?to|latest|closes?(?: at)?|ends?(?: at)?)\\W*$", CI);
    private static final Pattern HAND_IN = Pattern.compile("submi|upload|regist|\\bforms?\\b|\\bfees?\\b|\\bpay|\\bapply|enrol|\\bfill|collect|hand ?in", CI);

    /** {start, end, from, to} — to = -1 if it isn't a range; times in minutes. */
    private static void addTime(List<int[]> out, int start, int end, int from, int to) {
        for (int[] x : out) if (start < x[1] && end > x[0]) return;
        out.add(new int[]{start, end, from, to});
    }

    /** Minutes since midnight, or -1 if it isn't a time. */
    private static int mins(int h, int m, String mer) {
        if (mer != null) {
            String k = mer.toLowerCase(Locale.ROOT);
            if (k.startsWith("midnight")) return h == 12 ? 23 * 60 + 59 : -1;
            if (k.startsWith("noon")) return h == 12 ? 12 * 60 + m : -1;
            boolean pm = k.charAt(0) == 'p';
            if (h < 1 || h > 12) return h <= 23 && h > 12 && pm ? h * 60 + m : -1;
            return (h % 12 + (pm ? 12 : 0)) * 60 + m;
        }
        if (h > 23) return -1;
        return (h >= 1 && h <= 6 ? h + 12 : h) * 60 + m; // nothing at college is due at 5 in the morning
    }

    private static int minute(String s) {
        return s == null ? 0 : num(s);
    }

    /** The time something on this line is due, "HH:MM", or "" if none is written. */
    static String readTime(String line) {
        List<int[]> all = new ArrayList<>();
        Matcher r = RANGE.matcher(line);
        while (r.find()) {
            int h1 = num(r.group(1)), m1 = minute(r.group(2)), h2 = num(r.group(4)), m2 = minute(r.group(5));
            String mer1 = r.group(3), mer2 = r.group(6);
            boolean looksLikeTime = mer1 != null || mer2 != null
                || (r.group(2) != null && r.group(5) != null && (r.group().contains(":") || (m1 % 15 == 0 && m2 % 15 == 0)));
            if (!looksLikeTime) continue;
            int to = mins(h2, m2, mer2);
            if (to < 0) continue;
            int from = mins(h1, m1, mer1);
            if (mer1 == null && mer2 != null) {
                int same = mins(h1, m1, mer2.toLowerCase(Locale.ROOT).startsWith("p") ? "pm" : "am");
                from = same >= 0 && same <= to ? same : mins(h1, m1, "am");
            }
            if (from >= 0) addTime(all, r.start(), r.end(), from, to);
        }
        Matcher s = SINGLE.matcher(line);
        while (s.find()) {
            int v = mins(num(s.group(1)), minute(s.group(2)), s.group(3));
            if (v >= 0) addTime(all, s.start(), s.end(), v, -1);
        }
        Matcher c = HOURS24.matcher(line);
        while (c.find()) {
            int v = c.group(1) != null ? mins(num(c.group(1)), num(c.group(2)), null) : num(c.group(3)) * 60 + num(c.group(4));
            if (v >= 0) addTime(all, c.start(), c.end(), v, -1);
        }
        Matcher w = WORDS.matcher(line);
        while (w.find()) {
            int v = w.group(2) != null ? mins(num(w.group(2)), 0, null) : w.group(1).toLowerCase(Locale.ROOT).startsWith("noon") ? 12 * 60 : 23 * 60 + 59;
            if (v >= 0) addTime(all, w.start(), w.end(), v, -1);
        }
        int[] best = null;
        boolean last = false;
        for (int[] x : all) {
            boolean l = LAST_MOMENT.matcher(line.substring(0, x[0])).find();
            if (best == null || (l && !last) || (l == last && x[0] < best[0])) {
                best = x;
                last = l;
            }
        }
        if (best == null) return "";
        int v = best[3] >= 0 && (last || HAND_IN.matcher(line).find()) ? best[3] : best[2];
        return String.format(Locale.ROOT, "%02d:%02d", v / 60, v % 60);
    }

    private static String clockOf(Calendar c) {
        return String.format(Locale.ROOT, "%02d:%02d", c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE));
    }

    private static List<String> datesIn(String line, Calendar today) {
        List<String> out = new ArrayList<>();
        Matcher n = NUMERIC.matcher(line);
        while (n.find()) add(out, today, num(n.group(1)), num(n.group(2)), n.group(3));
        Matcher h = HYPHEN.matcher(line);
        while (h.find()) add(out, today, num(h.group(1)), num(h.group(2)), h.group(3));
        List<int[]> taken = new ArrayList<>();
        Matcher a = DAY_FIRST.matcher(line);
        while (a.find()) {
            taken.add(new int[]{a.start(), a.end()});
            add(out, today, num(a.group(1)), month(a.group(2)), a.group(3) != null ? a.group(3) : a.group(4));
        }
        Matcher b = MONTH_FIRST.matcher(line);
        while (b.find()) {
            boolean overlaps = false; // "5 Jan 10 am" is 5 Jan, not also Jan 10
            for (int[] t : taken) if (b.start() < t[1] && b.end() > t[0]) overlaps = true;
            if (!overlaps) add(out, today, num(b.group(2)), month(b.group(1)), b.group(3));
        }
        return out;
    }

    private static void add(List<String> out, Calendar today, int day, int month, String yearText) {
        if (month < 1 || month > 12 || day < 1 || day > 31) return;
        int year = today.get(Calendar.YEAR);
        if (yearText != null) {
            year = num(yearText);
            if (year < 100) year += 2000;
        }
        Calendar c = date(year, month, day);
        if (c == null) return;
        if (yearText == null) {
            Calendar halfYearAgo = (Calendar) today.clone();
            halfYearAgo.add(Calendar.DAY_OF_MONTH, -183);
            if (c.before(halfYearAgo)) c = date(year + 1, month, day); // "5 Jan" read in December
            if (c == null) return;
        }
        // more than a year away: an id or a phone number, not a deadline
        Calendar limit = (Calendar) today.clone();
        limit.add(Calendar.YEAR, 1);
        if (!c.after(limit)) out.add(iso(c));
    }

    /** A real calendar date, or null ("31/2"). */
    private static Calendar date(int year, int month, int day) {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.setLenient(false);
        try {
            c.set(year, month - 1, day);
            c.getTimeInMillis();
            return c;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static Calendar midnight(Calendar now) {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(now.get(Calendar.YEAR), now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH));
        return c;
    }

    private static String iso(Calendar c) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(c.getTime());
    }

    static boolean isMoved(String text) {
        return MOVED.matcher(text).find();
    }

    /** "Name <x@college.ac.in>" → "x@college.ac.in": the address, not one written in the name. */
    static String address(String from) {
        int a = from.lastIndexOf('<'), b = from.lastIndexOf('>');
        return a >= 0 && b > a ? from.substring(a + 1, b) : from;
    }

    static int count(Pattern p, String text) {
        int n = 0;
        Matcher m = p.matcher(text);
        while (m.find()) n++;
        return n;
    }

    private static int num(String s) {
        return Integer.parseInt(s);
    }

    private static int month(String s) {
        String k = s.toLowerCase(Locale.ROOT).substring(0, 3);
        for (int i = 0; i < 12; i++) if (MONTHS[i].equals(k)) return i + 1;
        return 0;
    }
}
