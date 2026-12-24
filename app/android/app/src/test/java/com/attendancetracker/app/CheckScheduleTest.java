package com.attendancetracker.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CheckScheduleTest {
    private static final long MIN = CheckSchedule.MINUTE;
    private static final long NOW = 1_800_000_000_000L;

    @Test
    public void nextCheckIsAnHourAfterTheLastOne() {
        assertEquals(NOW + 40 * MIN, CheckSchedule.nextAt(NOW - 20 * MIN, 0, NOW));
        assertEquals(NOW + 50 * MIN, CheckSchedule.nextAt(NOW - 300 * MIN, NOW - 10 * MIN, NOW)); // failed try 10 min ago
    }

    @Test
    public void openingTheAppAgainAndAgainDoesNotPushItAway() {
        long first = CheckSchedule.nextAt(NOW, NOW, NOW);
        for (int m = 1; m < 59; m++) assertEquals(first, CheckSchedule.nextAt(NOW, NOW, NOW + m * MIN));
    }

    @Test
    public void overdueOrNeverCheckedRunsWithinAMinute() {
        assertEquals(NOW + MIN, CheckSchedule.nextAt(NOW - 22 * 60 * MIN, 0, NOW));
        assertEquals(NOW + MIN, CheckSchedule.nextAt(0, 0, NOW));
    }

    @Test
    public void alarmAndBackupJobDontCheckTwice() {
        assertFalse(CheckSchedule.isDue(NOW - 5 * MIN, NOW));
        assertTrue(CheckSchedule.isDue(NOW - 60 * MIN, NOW));
        assertTrue(CheckSchedule.isDue(0, NOW));
    }

    @Test
    public void aClockMovedBackDoesNotStopTheChecks() {
        assertTrue(CheckSchedule.isDue(NOW + 600 * MIN, NOW));
        assertEquals(NOW + MIN, CheckSchedule.nextAt(NOW + 600 * MIN, NOW + 600 * MIN, NOW));
    }
}
