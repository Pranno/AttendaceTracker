package com.attendancetracker.app;

/** When the next background email check is due. No Android classes, so it can be unit tested. */
final class CheckSchedule {
    static final long MINUTE = 60_000L;
    static final long EVERY = 60 * MINUTE;
    /** The alarm and the backup job may both fire — a check this recent is enough. */
    static final long MIN_GAP = 45 * MINUTE;

    private CheckSchedule() {}

    /** The time, in one place so a test can move it. */
    static long now() {
        return System.currentTimeMillis();
    }

    /** Is it time to check again? (Last good check, by the app or in the background.) */
    static boolean isDue(long lastOkAt, long now) {
        return lastOkAt > now // the phone's clock was moved back
            || now - lastOkAt >= MIN_GAP;
    }

    /**
     * Time of the next alarm: an hour after the last check or try. Worked out
     * from the past, never from "now", so opening the app again and again
     * can't keep pushing it away; an overdue check runs within a minute.
     */
    static long nextAt(long lastOkAt, long lastTryAt, long now) {
        long last = Math.max(lastOkAt <= now ? lastOkAt : 0, lastTryAt <= now ? lastTryAt : 0);
        return Math.max(last + EVERY, now + MINUTE);
    }
}
