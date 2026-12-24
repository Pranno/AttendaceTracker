package com.attendancetracker.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import org.junit.Test;

/** Same expectations as src/logic/due.test.ts. */
public class ReminderTimesTest {
    private static String[] times(String time) {
        long[] t = ReminderTimes.of("2027-01-30", time, "18:00");
        String[] out = new String[t.length];
        for (int i = 0; i < t.length; i++) out[i] = new SimpleDateFormat("MM-dd HH:mm", Locale.ROOT).format(new Date(t[i]));
        return out;
    }

    @Test
    public void withATime() {
        assertArrayEquals(new String[]{"01-20 17:00", "01-23 17:00", "01-27 17:00", "01-29 17:00", "01-30 05:00", "01-30 11:00", "01-30 15:00", "01-30 16:50"}, times("17:00"));
        assertEquals("30 Jan, 5:00 PM", ReminderTimes.dueText("2027-01-30", "17:00"));
    }

    @Test
    public void withoutATime() {
        assertArrayEquals(new String[]{"01-19 18:00", "01-22 18:00", "01-26 18:00", "01-28 18:00", "01-29 11:59", "01-29 17:59", "01-29 21:59", "01-29 23:49"}, times(""));
        assertEquals("30 Jan · finish by 29 Jan, 11:59 PM", ReminderTimes.dueText("2027-01-30", ""));
    }

    @Test
    public void sameIdsAsTheApp() {
        // notifIdFor('dl_sug_18c2f9a7b_bg', 0) and (…, 7) in reminders.ts
        assertEquals(1894742432, ReminderTimes.id(ReminderTimes.deadlineId("18c2f9a7b"), 0));
        assertEquals(1894742439, ReminderTimes.id(ReminderTimes.deadlineId("18c2f9a7b"), 7));
    }
}
