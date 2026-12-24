package com.attendancetracker.app;

import java.util.Calendar;

/**
 * When a deadline's reminders come — the same rules, titles and notification
 * ids as src/logic/due.ts and reminders.ts, for deadlines the background check
 * adds while the app is closed. No Android classes, so it can be unit tested.
 *
 * Without a time a deadline is due at 11:59 PM the day before its date.
 */
final class ReminderTimes {
    static final int[] MINUTES = {10 * 1440, 7 * 1440, 3 * 1440, 1440, 720, 360, 120, 10};
    static final String[] TITLES = {"10 days left", "7 days left", "3 days left", "1 day left", "12 hours left", "6 hours left", "2 hours left", "10 minutes left"};

    private ReminderTimes() {}

    /** @param time "HH:MM" or empty; @param dayTime when the "days left" ones come if there is no time */
    static long[] of(String date, String time, String dayTime) {
        boolean timed = isTime(time);
        Calendar due = at(date, timed ? time : "23:59");
        if (!timed) due.add(Calendar.DAY_OF_MONTH, -1);
        long[] out = new long[MINUTES.length];
        for (int i = 0; i < MINUTES.length; i++) {
            if (MINUTES[i] < 1440) {
                out[i] = due.getTimeInMillis() - MINUTES[i] * 60_000L;
                continue;
            }
            Calendar c = (Calendar) due.clone();
            c.add(Calendar.DAY_OF_MONTH, -MINUTES[i] / 1440);
            if (!timed) {
                String t = isTime(dayTime) ? dayTime : "18:00";
                c.set(Calendar.HOUR_OF_DAY, hour(t));
                c.set(Calendar.MINUTE, minute(t));
            }
            out[i] = c.getTimeInMillis();
        }
        return out;
    }

    /** notifIdFor() in reminders.ts: h = h * 31 + char, unsigned 32 bit — which is String.hashCode(). */
    static int id(String deadlineId, int stage) {
        return (int) (((deadlineId + "#" + stage).hashCode() & 0xffffffffL) % 2_000_000_000L) + 1;
    }

    /** The id the app gives a deadline this check adds from an email (importBackgroundAdds). */
    static String deadlineId(String messageId) {
        return "dl_sug_" + messageId + "_bg";
    }

    /** … and for the n-th deadline Gemini found in it. */
    static String deadlineId(String messageId, int n) {
        return "dl_sug_" + messageId + "_bga" + n;
    }

    /** "30 Jan, 5:00 PM" / "30 Jan · finish by 29 Jan, 11:59 PM" */
    static String dueText(String date, String time) {
        Calendar c = at(date, "12:00");
        if (isTime(time)) return day(c) + ", " + clock(time);
        String written = day(c);
        c.add(Calendar.DAY_OF_MONTH, -1);
        return written + " · finish by " + day(c) + ", 11:59 PM";
    }

    private static final String[] MONTHS = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};

    private static String day(Calendar c) {
        return c.get(Calendar.DAY_OF_MONTH) + " " + MONTHS[c.get(Calendar.MONTH)];
    }

    private static String clock(String t) {
        int h = hour(t), m = minute(t);
        return (h % 12 == 0 ? 12 : h % 12) + ":" + (m < 10 ? "0" : "") + m + (h < 12 ? " AM" : " PM");
    }

    static boolean isTime(String t) {
        return t != null && t.matches("([01]\\d|2[0-3]):[0-5]\\d");
    }

    private static int hour(String t) {
        return Integer.parseInt(t.substring(0, 2));
    }

    private static int minute(String t) {
        return Integer.parseInt(t.substring(3, 5));
    }

    static Calendar at(String date, String time) {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(Integer.parseInt(date.substring(0, 4)), Integer.parseInt(date.substring(5, 7)) - 1, Integer.parseInt(date.substring(8, 10)), hour(time), minute(time));
        return c;
    }
}
