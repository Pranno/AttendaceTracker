package com.attendancetracker.app;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** Backup for EmailCheckAlarm: an hourly job, and the retry once the phone is online again. */
public class GmailCheckWorker extends Worker {
    public GmailCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        // (missing = scheduled by a version that didn't save the switch yet)
        if (!GmailCheck.prefs(ctx).getBoolean(GmailCheck.KEY_ENABLED, true)) return Result.success();
        GmailCheck.run(ctx, 5 * 60_000L);
        EmailCheckAlarm.armNext(ctx); // puts back an alarm the phone dropped
        return Result.success();
    }
}
