package com.attendancetracker.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;

import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the email check every hour with the app closed.
 *
 * A periodic job alone (the old way) is not enough: Android holds jobs back
 * while the phone sleeps and, for apps that aren't opened much, to about one
 * a day. An "allow while idle" alarm fires during sleep too, so that is the
 * main clock; the hourly job stays as a backup and re-arms a lost alarm.
 * Alarms are forgotten on reboot and app update — this receiver sets them again.
 */
public class EmailCheckAlarm extends BroadcastReceiver {
    static final String ACTION_CHECK = "com.attendancetracker.app.CHECK_EMAIL";
    private static final String JOB = "college-email-check";
    private static final String RETRY = "college-email-retry";
    /** Android gives a broadcast 60 s; stop reading well before that. */
    private static final long BUDGET_MS = 25_000;
    private static final long AI_BUDGET_MS = 48_000;
    private static final long GIVE_UP_MS = 55_000;

    /** Turn the hourly check on. Safe to call often: an alarm already set stays where it is. */
    static void start(Context ctx) {
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(GmailCheckWorker.class, 1, TimeUnit.HOURS)
            .setConstraints(online()).build();
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(JOB, ExistingPeriodicWorkPolicy.KEEP, req);
        armNext(ctx);
    }

    static void stop(Context ctx) {
        WorkManager.getInstance(ctx).cancelUniqueWork(JOB);
        WorkManager.getInstance(ctx).cancelUniqueWork(RETRY);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(intent(ctx));
    }

    /** Set the alarm for the next check (replaces the one before). */
    static void armNext(Context ctx) {
        SharedPreferences p = GmailCheck.prefs(ctx);
        armAt(ctx, CheckSchedule.nextAt(p.getLong(GmailCheck.KEY_OK_AT, 0), p.getLong(GmailCheck.KEY_TRY_AT, 0), CheckSchedule.now()));
    }

    private static void armAt(Context ctx, long at) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        // Exact where allowed: an inexact alarm may be held back while the phone sleeps.
        boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (Build.VERSION.SDK_INT >= 23 && exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent(ctx));
        else if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent(ctx));
        else am.set(AlarmManager.RTC_WAKEUP, at, intent(ctx));
    }

    private static PendingIntent intent(Context ctx) {
        Intent i = new Intent(ctx, EmailCheckAlarm.class).setAction(ACTION_CHECK);
        return PendingIntent.getBroadcast(ctx, 999_410, i,
            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
    }

    private static Constraints online() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        final Context ctx = context.getApplicationContext();
        if (!GmailCheck.prefs(ctx).getBoolean(GmailCheck.KEY_ENABLED, false)) return;
        if (!ACTION_CHECK.equals(intent.getAction())) {
            start(ctx); // phone restarted or app updated
            return;
        }
        // The next one first, so the chain survives even if this check is cut off.
        armAt(ctx, CheckSchedule.now() + CheckSchedule.EVERY);

        final PendingResult result = goAsync();
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        final PowerManager.WakeLock awake = pm == null ? null : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "attendance:email-check");
        if (awake != null) awake.acquire(GIVE_UP_MS);
        final AtomicBoolean finished = new AtomicBoolean();
        final Runnable finish = () -> {
            if (!finished.compareAndSet(false, true)) return;
            if (awake != null && awake.isHeld()) awake.release();
            if (result != null) result.finish();
        };
        new Handler(Looper.getMainLooper()).postDelayed(finish, GIVE_UP_MS);
        new Thread(() -> {
            try {
                GmailCheck.Outcome o = GmailCheck.run(ctx, BUDGET_MS, AI_BUDGET_MS, false);
                if (o == GmailCheck.Outcome.OFFLINE || o == GmailCheck.Outcome.AI_SOON) {
                    // as soon as there is internet again (or Gemini has time), not a whole
                    // hour later; a job may also take longer than this alarm
                    WorkManager.getInstance(ctx).enqueueUniqueWork(RETRY, ExistingWorkPolicy.REPLACE,
                        new OneTimeWorkRequest.Builder(GmailCheckWorker.class).setConstraints(online())
                            .setInputData(new Data.Builder().putBoolean(GmailCheckWorker.AI_RETRY, true).build())
                            .setInitialDelay(o == GmailCheck.Outcome.AI_SOON ? 1 : 0, TimeUnit.MINUTES).build());
                }
                // the app is open and checks by itself: look again later
                if (GmailAuthPlugin.inFront) armAt(ctx, CheckSchedule.now() + 15 * CheckSchedule.MINUTE);
                else armNext(ctx);
            } finally {
                finish.run();
            }
        }, "email-check").start();
    }
}
