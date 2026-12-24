# Gmail setup

The app can read deadlines, exam dates and notices from your Gmail (read-only). Important college deadlines are added to
your list by themselves; everything else waits as a suggestion. You set this up once, in about 10 minutes, with your own
free Google Cloud project — the app has no server of its own.

Don't want to connect an account? Paste any message on the home screen instead.

## Android app (recommended): native sign-in

The Android app signs in with the phone's Google account picker (Google Play
Services) — there is **no Client ID to paste** and no redirect URI.

1. <https://console.cloud.google.com/> → create a project.
2. **APIs & Services → Library** → enable the **Gmail API**.
3. **OAuth consent screen** → External → app name + your email → under
   **Test users** add the Gmail address you will connect.
4. **Credentials → Create credentials → OAuth client ID** → type **Android**:
   - Package name: `com.attendancetracker.app`
   - SHA-1: the fingerprint of the key the installed APK was signed with.
     The app shows it (with a copy button) in **Settings → College
     email → How to set up Gmail**. For your own keystore:
     `keytool -list -v -keystore attendancetracker.keystore -alias attendancetracker`
5. In the app: **Settings → College email → Connect Gmail & fetch** → pick the account → allow read-only access.
6. If it says your phone may delay the hourly check, tap **Allow**. On Xiaomi, Oppo, Realme, OnePlus, Vivo, Samsung,
   Huawei and Honor phones, also follow the extra tip shown there.

### What happens then

- New email is checked **every hour**, also with the app closed or the screen off. If the phone was switched off, the
  check runs about a minute after it is on and unlocked. After "Force stop" nothing runs until you open the app.
- With a Gemini key (Settings → Smart import), **Gemini reads each new email once**, including PDFs and photos attached to
  college emails. No new email, no request. If the free limit is reached, a simple offline reader fills in and Gemini reads
  those emails at a later check. Without a key, the simple reader is used (text only).
- Exams, submissions, official forms and college events from your college's addresses are **added**; scholarships,
  internships, competitions and mail from others wait for **review**. Change this under "What is added, and from whom".
- Connected a personal Gmail? Enter your **College mail domain** there.

Code: `app/android/…/GmailAuthPlugin.java` (sign-in), `EmailCheckAlarm.java` / `GmailCheck.java` / `GeminiReader.java`
(background check), `app/src/logic/gmailNative.ts` (bridge) and `emailCheck.ts` (what becomes a deadline).

| Android symptom | Fix |
|---|---|
| "Google doesn't recognise this app yet" (code 10) | The Android OAuth client is missing, or its package name / SHA-1 doesn't match the installed APK. |
| Sign-in works but access is denied | Add the account under **Test users** on the consent screen. |
| Asked to sign in again after ~a week | Expected while the Google project is in "Testing". You get a notification. |
| "Last check" is hours old | Tap **Allow** in Settings → College email and follow the tip for your phone brand. |
| Worked before, not after installing a new APK | It was signed with another key: add its SHA-1 as another Android client. |

---

## Web build: step-by-step setup

### 1. Create a Google Cloud project
1. Go to <https://console.cloud.google.com/> and sign in with **any** Google
   account (it does not have to be your college one).
2. Tap the project selector (top bar) → **New Project**.
3. Name it e.g. `attendance-tracker` → **Create**, then select it.

### 2. Enable the Gmail API
1. Left menu → **APIs & Services → Library**.
2. Search for **Gmail API** → open it → **Enable**.

### 3. Configure the OAuth consent screen
1. **APIs & Services → OAuth consent screen**.
2. User type: **External** → Create.
3. Fill in the app name (e.g. *Attendance Tracker*) and your support email.
4. Scopes: leave default; the app only requests
   `https://www.googleapis.com/auth/gmail.readonly`.
5. **Test users**: add the email address you will connect in the app
   (your college Gmail). ⚠️ While the app is in "Testing" status, ONLY test
   users can sign in — skipping this causes a `403 access_denied` error.
6. Save.

### 4. Create the OAuth Client ID
1. **APIs & Services → Credentials → + Create Credentials → OAuth client ID**.
2. Application type: **Web application**.
3. Under **Authorized redirect URIs**, add the exact URI shown by the app in
   *Settings → College email → How to set up Gmail*.
   Examples:
   - Local dev: `http://localhost:5173/` (or `:5174/` if 5173 was busy —
     use exactly what the app shows)
   - Hosted web build: `https://your-domain/`
4. **Create** → copy the **Client ID** (the long string ending in
   `.apps.googleusercontent.com`). No secret is needed — PKCE replaces it.

### 5. Connect inside the app
1. Open the app → **Settings → College email → How to set up Gmail**.
2. Paste the Client ID → **Save Client ID**.
3. Tap **Connect Gmail & fetch** → sign in → allow access.
4. The web version checks only while it is open.
5. **Disconnect** any time — this wipes the stored tokens.

---

## Running locally (development)

```bash
git clone https://github.com/Pranno/AttendaceTracker.git
cd AttendaceTracker/app
npm install
npm run dev
```

Then open the URL Vite prints (usually `http://localhost:5173/`) and make sure
that exact origin+path is registered as an Authorized redirect URI in step 4.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `403 access_denied` after sign-in | Your email isn't listed as a **test user** (step 3.5), or consent screen misconfigured. |
| `redirect_uri_mismatch` | The URI registered in Google Console differs from the one the app displays. Copy it exactly (trailing slash matters). |
| Nothing detected | Without a Gemini key only the text of an email is read, by fixed rules. Add a key, or paste the notice on the home screen. |
| Token lost after reinstall | Reconnect; tokens are device-local only. |

## Privacy

- Read-only access, on your own Google project. The app has no server.
- With a Gemini key saved, the text of **every new email in the connected account** — and PDFs or photos attached to college
  emails — is sent to Google's Gemini once. On the free tier Google may use it to improve its products. Remove the key to
  stop this, or switch attachments off.
- Kept on the phone: the deadline, a short snippet and the sender. What the background check read is held until you next open
  the app, then dropped.
- To revoke access: **Disconnect** in the app, or Google Account → Security → third-party access.
