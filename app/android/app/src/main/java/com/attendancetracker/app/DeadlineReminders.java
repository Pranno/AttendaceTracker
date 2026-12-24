package com.attendancetracker.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.capacitorjs.plugins.localnotifications.LocalNotification;
import com.capacitorjs.plugins.localnotifications.LocalNotificationManager;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Sets the reminders of a deadline the background check just added, so they
 * come even if the app isn't opened before. They go through the same scheduler,
 * with the same ids, as the app's own: once opened, the app replaces or cancels them.
 */
final class DeadlineReminders {
    private DeadlineReminders() {}

    static void schedule(Context ctx, String deadlineId, String title, String date, String time, String dayTime) {
        try {
            SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
            iso.setTimeZone(TimeZone.getTimeZone("UTC"));
            long[] times = ReminderTimes.of(date, time, dayTime);
            String body = title + " — due " + ReminderTimes.dueText(date, time);
            List<LocalNotification> list = new ArrayList<>();
            for (int stage = 0; stage < times.length; stage++) {
                if (times[stage] <= System.currentTimeMillis()) continue;
                JSObject when = new JSObject();
                when.put("at", iso.format(new Date(times[stage])));
                when.put("allowWhileIdle", true);
                JSObject n = new JSObject();
                n.put("id", ReminderTimes.id(deadlineId, stage));
                n.put("title", "⏰ " + ReminderTimes.TITLES[stage]);
                n.put("body", body);
                n.put("largeBody", body);
                n.put("schedule", when);
                list.add(LocalNotification.buildNotificationFromJSObject(n));
            }
            if (list.isEmpty()) return;
            NotificationStorage storage = new NotificationStorage(ctx);
            LocalNotificationManager manager = new LocalNotificationManager(storage, null, ctx, CapConfig.loadDefault(ctx));
            manager.createNotificationChannel();
            if (manager.schedule(null, list) != null) storage.appendNotifications(list); // kept over a restart
        } catch (Exception e) {
            // the app sets them when it is opened
        }
    }

    /** Take back reminders set by schedule(). */
    static void cancel(Context ctx, String deadlineId) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        NotificationStorage storage = new NotificationStorage(ctx);
        for (int stage = 0; stage < ReminderTimes.TITLES.length; stage++) {
            int id = ReminderTimes.id(deadlineId, stage);
            // the same PendingIntent as LocalNotificationManager makes
            PendingIntent p = PendingIntent.getBroadcast(ctx, id, new Intent(ctx, TimedNotificationPublisher.class),
                PendingIntent.FLAG_NO_CREATE | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
            if (p != null && am != null) am.cancel(p);
            storage.deleteNotification(String.valueOf(id));
        }
    }
}
