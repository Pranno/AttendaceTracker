package com.attendancetracker.app;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** Backup for EmailCheckAlarm: an hourly job, and the retry once the phone is online again. */
public class GmailCheckWorker extends Worker {
    /** Input: run only because emails still wait for Gemini. */
    static final String AI_RETRY = "aiRetry";

    public GmailCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        // (missing = scheduled by a version that didn't save the switch yet)
        if (!GmailCheck.prefs(ctx).getBoolean(GmailCheck.KEY_ENABLED, true)) return Result.success();
        GmailCheck.run(ctx, 4 * 60_000L, 8 * 60_000L, getInputData().getBoolean(AI_RETRY, false));
        EmailCheckAlarm.armNext(ctx); // puts back an alarm the phone dropped
        return Result.success();
    }
}
