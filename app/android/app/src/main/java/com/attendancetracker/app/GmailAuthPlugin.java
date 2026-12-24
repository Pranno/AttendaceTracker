package com.attendancetracker.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.GoogleAuthException;
import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.UserRecoverableAuthException;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Task;

import java.io.IOException;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native Gmail sign-in for the Android app (Google Play Services).
 *
 * The web build signs in with an OAuth redirect, which can't come back into
 * the Android app. Here the phone's own Google account picker is used with
 * the gmail.readonly scope, and fresh access tokens come from
 * GoogleAuthUtil. Google recognises the app by its package name + signing
 * certificate SHA-1, registered as an "Android" OAuth client in the user's
 * Google Cloud project — so no client ID has to be typed into the app.
 */
@CapacitorPlugin(name = "GmailAuth")
public class GmailAuthPlugin extends Plugin {
    static final String GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    /** The app is on screen: it checks email itself, the background check stays out of it. */
    static volatile boolean inFront;

    @Override
    protected void handleOnResume() {
        inFront = true;
    }

    @Override
    protected void handleOnPause() {
        inFront = false;
    }

    @Override
    protected void handleOnDestroy() {
        inFront = false;
    }

    private GoogleSignInClient client() {
        GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestEmail()
            .requestScopes(new Scope(GMAIL_SCOPE))
            .build();
        return GoogleSignIn.getClient(getActivity(), gso);
    }

    /** Package name + signing SHA-1: what to register in Google Cloud. */
    @PluginMethod
    public void signingInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("packageName", getContext().getPackageName());
        ret.put("sha1", signingSha1());
        call.resolve(ret);
    }

    /** Is a Google account connected with Gmail read access? */
    @PluginMethod
    public void status(PluginCall call) {
        GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(getContext());
        JSObject ret = new JSObject();
        boolean ok = account != null && account.getAccount() != null
            && GoogleSignIn.hasPermissions(account, new Scope(GMAIL_SCOPE));
        ret.put("connected", ok);
        ret.put("email", ok ? account.getEmail() : null);
        call.resolve(ret);
    }

    /** Show the account picker; resolves with a Gmail access token. */
    @PluginMethod
    public void signIn(PluginCall call) {
        startActivityForResult(call, client().getSignInIntent(), "onSignInResult");
    }

    @ActivityCallback
    private void onSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(result.getData());
        try {
            GoogleSignInAccount account = task.getResult(ApiException.class);
            fetchToken(call, account, true);
        } catch (ApiException e) {
            call.reject(messageFor(e.getStatusCode()), "SIGN_IN_" + e.getStatusCode());
        }
    }

    /** A fresh access token for the signed-in account (asks again for consent if Google needs it). */
    @PluginMethod
    public void getToken(PluginCall call) {
        GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(getContext());
        if (account == null || account.getAccount() == null) {
            call.reject("Gmail is not connected.", "NOT_SIGNED_IN");
            return;
        }
        fetchToken(call, account, true);
    }

    /** Forget a token Google rejected (e.g. expired) so the next getToken fetches a new one. */
    @PluginMethod
    public void clearToken(PluginCall call) {
        final String token = call.getString("token", "");
        executor.execute(() -> {
            try {
                if (!token.isEmpty()) GoogleAuthUtil.clearToken(getContext(), token);
            } catch (Exception ignored) {
                // nothing to clear
            }
            call.resolve();
        });
    }

    /** Disconnect: revoke the app's Gmail access and sign out. */
    @PluginMethod
    public void signOut(PluginCall call) {
        final GoogleSignInClient c = client();
        c.revokeAccess().addOnCompleteListener(getActivity(), t -> c.signOut().addOnCompleteListener(getActivity(), t2 -> call.resolve()));
    }

    /** Turn the ~hourly background check of college email on or off. */
    @PluginMethod
    public void scheduleBackgroundCheck(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String pattern = call.getString("pattern", "");
        String sender = call.getString("sender", "");
        String exclude = call.getString("exclude", "");
        String holiday = call.getString("holiday", "");
        String task = call.getString("task", "");
        android.content.SharedPreferences prefs = GmailCheck.prefs(getContext());
        prefs.edit().putBoolean(GmailCheck.KEY_ENABLED, enabled)
            .putString(GmailCheck.KEY_PATTERN, pattern).putString(GmailCheck.KEY_SENDER, sender == null ? "" : sender)
            .putString(GmailCheck.KEY_EXCLUDE, exclude == null ? "" : exclude)
            .putString(GmailCheck.KEY_HOLIDAY, holiday == null ? "" : holiday).putString(GmailCheck.KEY_TASK, task == null ? "" : task)
            .putString(GmailCheck.KEY_DAY_TIME, call.getString("dayTime", "18:00")).apply();
        getContext().getSharedPreferences(GmailCheck.AI_PREFS, Context.MODE_PRIVATE).edit().putString("config", call.getString("ai", "")).apply();
        if (enabled) EmailCheckAlarm.start(getContext());
        else EmailCheckAlarm.stop(getContext());
        call.resolve();
    }

    /** The app itself just read these emails: the background check needn't report
     *  them, and its next check is an hour from now. */
    @PluginMethod
    public void noteAppCheck(PluginCall call) {
        java.util.List<String> ids = new java.util.ArrayList<>();
        com.getcapacitor.JSArray arr = call.getArray("ids", new com.getcapacitor.JSArray());
        for (int i = 0; i < arr.length(); i++) ids.add(arr.optString(i));
        android.content.SharedPreferences prefs = GmailCheck.prefs(getContext());
        synchronized (GmailCheck.STORE) {
            android.content.SharedPreferences.Editor ed = prefs.edit();
            GmailCheck.addNotified(prefs, ids, ed);
            // Gemini has read these, except the ones it couldn't
            java.util.Set<String> waiting = new java.util.HashSet<>(prefs.getStringSet(GmailCheck.KEY_AI_WAITING, new java.util.HashSet<>()));
            waiting.removeAll(ids);
            com.getcapacitor.JSArray later = call.getArray("waiting", new com.getcapacitor.JSArray());
            for (int i = 0; i < later.length(); i++) waiting.add(later.optString(i));
            ed.putStringSet(GmailCheck.KEY_AI_WAITING, waiting);
            ed.apply();
        }
        GmailCheck.noteSuccess(prefs, "app", "");
        if (prefs.getBoolean(GmailCheck.KEY_ENABLED, false)) EmailCheckAlarm.armNext(getContext());
        call.resolve();
    }

    /** When email was last checked in the background, and whether Android lets it run on time. */
    @PluginMethod
    public void backgroundStatus(PluginCall call) {
        call.resolve(statusOf());
    }

    private JSObject statusOf() {
        Context ctx = getContext();
        android.content.SharedPreferences prefs = GmailCheck.prefs(ctx);
        JSObject ret = new JSObject();
        ret.put("okAt", prefs.getLong(GmailCheck.KEY_OK_AT, 0));
        ret.put("okBy", prefs.getString(GmailCheck.KEY_OK_BY, ""));
        ret.put("okText", prefs.getString(GmailCheck.KEY_OK_TEXT, ""));
        ret.put("tryAt", prefs.getLong(GmailCheck.KEY_TRY_AT, 0));
        ret.put("problem", prefs.getString(GmailCheck.KEY_PROBLEM, ""));
        ret.put("unrestricted", batteryUnrestricted(ctx) && !backgroundBlocked(ctx));
        ret.put("maker", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase(java.util.Locale.ROOT));
        return ret;
    }

    private static boolean batteryUnrestricted(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return true;
        android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm == null || pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    /** "Restricted" battery use, chosen for this app in the phone's settings. */
    private static boolean backgroundBlocked(Context ctx) {
        if (Build.VERSION.SDK_INT < 28) return false;
        android.app.ActivityManager am = (android.app.ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
        return am != null && am.isBackgroundRestricted();
    }

    /** Android's own "let this app run in the background?" question; resolves with the new status. */
    @PluginMethod
    public void allowBackground(PluginCall call) {
        Context ctx = getContext();
        if (batteryUnrestricted(ctx) || Build.VERSION.SDK_INT < 23) {
            openAppSettings(call); // only the phone's per-app switch is left
            return;
        }
        try {
            Intent ask = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                android.net.Uri.parse("package:" + ctx.getPackageName()));
            startActivityForResult(call, ask, "onBackgroundAnswer");
        } catch (android.content.ActivityNotFoundException e) {
            openAppSettings(call);
        }
    }

    /** This app's page in the phone's settings (battery, autostart…). */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            startActivityForResult(call, new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.parse("package:" + getContext().getPackageName())), "onBackgroundAnswer");
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("Open your phone’s settings → Apps → Attendance to change this.");
        }
    }

    @ActivityCallback
    private void onBackgroundAnswer(PluginCall call, ActivityResult result) {
        if (call != null) call.resolve(statusOf());
    }

    @PluginMethod
    public void pendingCount(PluginCall call) {
        android.content.SharedPreferences prefs = GmailCheck.prefs(getContext());
        JSObject ret = new JSObject();
        ret.put("count", prefs.getInt(GmailCheck.KEY_REVIEW_PENDING, 0));
        call.resolve(ret);
    }

    /** Deadlines the background check added while the app was closed; cleared once handed over. */
    @PluginMethod
    public void takeAdded(PluginCall call) {
        executor.execute(() -> {
            // A background check that is still running finishes first: otherwise the
            // app would send the same emails to Gemini a second time.
            boolean waited = false;
            try {
                waited = GmailCheck.RUNNING.tryLock(60, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            try {
                android.content.SharedPreferences prefs = GmailCheck.prefs(getContext());
                String q;
                synchronized (GmailCheck.STORE) {
                    q = prefs.getString(GmailCheck.KEY_ADDED, "[]");
                    prefs.edit().putString(GmailCheck.KEY_ADDED, "[]").apply();
                }
                JSObject ret = new JSObject();
                ret.put("items", q);
                call.resolve(ret);
            } finally {
                if (waited) GmailCheck.RUNNING.unlock();
            }
        });
    }

    /** Ids the background check notified about; the app won't notify about these again. */
    @PluginMethod
    public void takeNotified(PluginCall call) {
        android.content.SharedPreferences prefs = GmailCheck.prefs(getContext());
        java.util.Set<String> ids = prefs.getStringSet(GmailCheck.KEY_NOTIFIED, new java.util.HashSet<>());
        prefs.edit().putInt(GmailCheck.KEY_REVIEW_PENDING, 0).apply(); // the app has now read them
        JSObject ret = new JSObject();
        ret.put("ids", new com.getcapacitor.JSArray(ids));
        call.resolve(ret);
    }

    private void fetchToken(final PluginCall call, final GoogleSignInAccount account, final boolean allowConsent) {
        executor.execute(() -> {
            try {
                String token = GoogleAuthUtil.getToken(getContext(), account.getAccount(), "oauth2:" + GMAIL_SCOPE);
                JSObject ret = new JSObject();
                ret.put("accessToken", token);
                ret.put("email", account.getEmail());
                call.resolve(ret);
            } catch (UserRecoverableAuthException e) {
                Intent consent = e.getIntent();
                if (allowConsent && consent != null) {
                    getActivity().runOnUiThread(() -> startActivityForResult(call, consent, "onConsentResult"));
                } else {
                    call.reject("Google needs you to allow Gmail access again — tap Connect.", "CONSENT_NEEDED");
                }
            } catch (GoogleAuthException e) {
                call.reject("Google refused the sign-in: " + e.getMessage()
                    + ". Check the Android client (package name + SHA-1) in Google Cloud.", "GOOGLE_AUTH");
            } catch (IOException e) {
                call.reject("Couldn’t reach Google. Check your internet connection.", "NETWORK");
            }
        });
    }

    @ActivityCallback
    private void onConsentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("Gmail access wasn’t allowed.", "CONSENT_DENIED");
            return;
        }
        GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(getContext());
        if (account == null) {
            call.reject("Gmail is not connected.", "NOT_SIGNED_IN");
            return;
        }
        fetchToken(call, account, false);
    }

    private static String messageFor(int code) {
        switch (code) {
            case 12501: // SIGN_IN_CANCELLED
                return "Sign-in was cancelled.";
            case CommonStatusCodes.DEVELOPER_ERROR: // 10
                return "Google doesn’t recognise this app yet. In Google Cloud, create an OAuth client of type Android with the package name and SHA-1 shown in Settings, and add your Gmail as a test user.";
            case CommonStatusCodes.NETWORK_ERROR: // 7
                return "Couldn’t reach Google. Check your internet connection.";
            default:
                return "Google sign-in failed (code " + code + ").";
        }
    }

    @SuppressWarnings("deprecation")
    private String signingSha1() {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            Signature[] sigs;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                sigs = info.signingInfo.hasMultipleSigners()
                    ? info.signingInfo.getApkContentsSigners()
                    : info.signingInfo.getSigningCertificateHistory();
            } else {
                sigs = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures;
            }
            if (sigs == null || sigs.length == 0) return "";
            byte[] digest = MessageDigest.getInstance("SHA-1").digest(sigs[sigs.length - 1].toByteArray());
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) sb.append(':');
                sb.append(String.format("%02X", digest[i]));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }
}
