package com.attendancetracker.app;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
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
        /** The lines they were on. */
        final String lines;

        Found(List<String> dates, String lines) {
            this.dates = dates;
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
        StringBuilder lines = new StringBuilder();
        for (String line : text.split("\\r?\\n")) {
            if (!TASK_WORDS.matcher(line).find()) continue;
            if (holiday != null && holiday.matcher(line).find() && (task == null || !task.matcher(line).find())) continue;
            boolean any = false;
            for (String d : datesIn(line, today)) {
                if (d.compareTo(from) < 0) continue; // already over
                dates.add(d);
                any = true;
            }
            if (any) lines.append(line).append('\n');
        }
        return new Found(new ArrayList<>(dates), lines.toString());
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
