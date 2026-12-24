# Building the Android app

The React app runs inside a native Android shell (Capacitor). `app/android/` is part of the repo, so an APK needs only:

- **Node 22+**
- **JDK 17** (comes with Android Studio)
- **Android SDK**: Platform 34 and Build-Tools 34 (Android Studio → Settings → SDK Manager)

## Build

```bash
cd app
npm install
npm run build          # web app → dist/
npx cap sync android   # copies it into the Android project
cd android
./gradlew assembleRelease      # Windows: .\gradlew assembleRelease
```

The APK is in `app/android/app/build/outputs/apk/release/attendance-tracker-<version>-release.apk`.
Copy it to the phone, open it and allow "Install unknown apps".

To run on a connected phone while developing: `npx cap open android`, then Run ▶.

Tests of the Android side (dates, times, reminders, check schedule): `./gradlew testDebugUnitTest`.

## Signing: always use the same key

Android installs an update over the old app only if both are signed with the **same key**. With another key the old app
has to be uninstalled first, and its data goes with it (export a backup before: Settings → Backup & data).
Gmail sign-in also depends on the key: its SHA-1 is registered in Google Cloud ([GMAIL_SETUP.md](GMAIL_SETUP.md)).

1. Create the key once, and back it up somewhere safe — it can't be recovered:
   ```bash
   cd app/android
   keytool -genkeypair -v -keystore attendancetracker.keystore -alias attendancetracker -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Tell Gradle about it:
   ```bash
   cp app/signing.properties.example app/signing.properties   # then fill in your passwords
   ```

Both files are ignored by git; never commit or share them. Without `signing.properties`, the release build is signed with
that computer's debug key — fine for a try, but every computer has a different one.

## New version

Raise `versionCode` (always) and `versionName` in `app/android/app/build.gradle`, and `version` in `app/package.json`,
add an entry to [docs/PROGRESS.md](docs/PROGRESS.md), then build.
