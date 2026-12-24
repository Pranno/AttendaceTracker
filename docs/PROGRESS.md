# Progress

Chronological log of what has been built. Newest first. See [REQUIREMENTS.md](REQUIREMENTS.md) for the feature matrix and current gaps.

## 2026-12 — v1.8: AI email reading, exact deadlines, reliable reminders
- **Settings** tidied: seven sections of at most one screen; rare options are folded away. The second paste box is gone (home screen and + have it).
- **Clean-up**: unused `xlsx` package, code and styles removed; one Android guide instead of two; no known vulnerabilities in the packages.
- **Semester end**: no classes are scheduled, counted or announced after the semester end date; Today says the semester is finished.
- **Monthly plan**: past classes nobody marked are no longer "left" — they count like on the subject card (assumed %, or present); finished months show the percentage they ended on; a two-period lab marked once is one class.
- **Reminders**: archiving, deleting all data or restoring cancels the old deadlines' reminders; ones left behind by older versions are cleaned up at start.
- **Email**: dates that are over are ignored (a missing year is worked out from the day the email was sent); emails the background check added from are read in full by the app, so every date gets in; deleted / dismissed / undone deadlines stay away after "Clear history"; only one check runs at a time.
- **Hourly check that really runs hourly**: an "allow while idle" alarm (`EmailCheckAlarm`) instead of only a background job, which Android can hold back to about once a day; re-armed after reboot / update, retried when back online, rejected tokens renewed, a notification when Google wants a new sign-in. "Last check" counts background checks, updates by itself and shows errors; one tap lifts Android's battery limits.
- **Gemini reads every email, once**: with a key saved, each new email goes to Gemini exactly once — in the app or, with the app closed, in the hourly background check (`GeminiReader.java`), which hands its answers over. No new email, no request. If the limit is reached or there is no internet, the simple reader fills in and Gemini's answer replaces its finds at a later check. PDFs and photos attached to college emails are read along (can be switched off).
- **Semester simulation** (`semesterSimulation.test.tsx`): random students use the app day by day and an independent logbook checks classes, attendance, the monthly plan and reminders every day. More students: `SEEDS=200 npx vitest run src/logic/semesterSimulation.test.tsx`. It found a reminder bug: quick edits while the phone was busy could cancel the new reminders.
- **Attendance numbers that agree**: typed college totals have an "up to" day and later classes count on top (card and monthly plan); editing a class keeps that day's mark (marks lost that way are found again on load); importing a changed timetable can replace the old one from a chosen day (`newTimetable.ts`); a hand-added lecture asks whether it runs since the start or from today.
- **Storage full** is shown on every screen instead of failing silently; archiving then changes nothing.
- **Repeated deadlines** (`sameDeadline.ts`): the same notice again is not added twice; "extended to 5 Feb" offers to change the old deadline's date. Reminders at the same time are one notification.
- **Deadlines have an exact time** (`logic/due.ts`): without one, a deadline counts as 11:59 PM the day before its date. Both readers and the background check read the time ("5 pm", "17:00", "10 am to 5 pm", "12 noon"). One form (`DeadlineForm.tsx`) to add and edit title, date, time, subject and notes, from the deadlines list, home screen, calendar and quick add.
- **Reminders 10, 7, 3 and 1 days, 12, 6 and 2 hours and 10 minutes before**, until ticked off; exact alarms that also fire while the phone sleeps; deadlines added in the background get theirs at once. "Tomorrow's classes" has its own switch and time, and class notifications are planned a month ahead.
- **Only college deadlines are added**: Gemini's category is checked against the app's own word list and the whole email (a "scholarship form" is not an official form); Gemini now sees the sender and gets clear rules; with a personal Gmail only college-type senders count, or the domain typed in Settings.
- **Background check**: reads line by line with the app's own word lists ("Feedback" is not a fee, holiday notices are not deadlines); date reading moved to `EmailDates.java` with unit tests.
- **Dates**: `6-Jan-2027`, `6th of January`, `January 6, 2027`; "10 marks" is no longer 10 March (`dateText.ts`).

## 2026-11 — v1.6 → v1.7: automatic email deadlines
- Important deadlines from email are added automatically (hourly, also with the app closed), with notifications, review reasons and undo.

## 2026-11 — v1.2 → v1.5: bug sweep, Locker, Smart import, Gmail on Android
- **Bug sweep**: timetable grid parser rewritten around label-centred period boxes (Div A read exactly; afternoon times in 24 h; no cross-period duplicates; staggered lunch cells; continuation pages); attendance fixes (today's unmarked classes no longer count as missed, "start counting from today" anchored to its start date, edited classes no longer doubled, imported classes start at the semester start, re-imports don't duplicate); reminders (one-shot daily notifications instead of Android's broken repeat, evening nudge only when needed); store/deadline/date-parsing fixes; old saved data repaired on load.
- **Locker** tab (replaced Study): per-subject notes, files (in-app PDF/image viewer, open with / share) and course links.
- **Smart import (Gemini, user's own key)**: timetable, full syllabus per subject, and deadlines + holidays in pasted messages and email; retries / falls back when Gemini is busy.
- **Deadlines & holidays**: every kind of deadline, holiday notices from pasted messages, all-deadlines list, email notifications + automatic Gmail check.
- **Gmail in the Android app**: native Google sign-in (GmailAuthPlugin) — the old redirect never worked on Android.
- **UX**: new onboarding (setup + tour), Settings grouped into 7 sections, home screen tidied (paste bar, day actions, can-skip tags).
- **Repo**: single `main` branch, unused screens / store actions / fixtures / template tests removed, sample PDFs moved to `app/samples/`, CI added.

## 2026-10-31 — Repo cleanup & docs
- Removed scratch files (raw requirement dumps, extraction scripts), sample timetable/syllabus uploads from history-tracked paths.
- Added `docs/REQUIREMENTS.md` (feature matrix with per-item status) and this progress doc.
- Verified: TypeScript compiles clean, `vite build` succeeds.

## 2026-10-31 — Native feel + Today screen fixes
- Removed duplicate timetable header.
- Sticky day strip on Today screen — only content below it scrolls vertically now.
- Removed Subjects section from Today (dedicated Subjects tab is the single source).
- Status-bar tinting via Capacitor; disabled pinch-zoom, browser bounce, tap highlights/text selection.

## 2026-10-31 — Swipe between tabs
- Horizontal swipe anywhere on screen switches main tabs (Today → Subjects → …).
- Gesture guards: vertical scrolling wins over swipes; horizontal scrollers (day strip) consume their own gestures; buttons/inputs/interactive controls never trigger tab changes.

## 2026-10-31 — Android release APK pipeline (Path 1 distribution)
- Release signing wired in `android/app/build.gradle` via gitignored `signing.properties` (falls back to debug signing if absent).
- Keystore generation guide (`android/RELEASE_APK.md`), output renamed `attendance-tracker-<version>-release.apk`.
- Bumped versionCode 2 / versionName 1.1. First shareable signed APK built and installed successfully on device.

## 2026-10-30 — Lecture day-picker rework
- Unified "Days" chip row when adding a lecture: selected days highlighted live.
- Duplicate-aware: days that already contain the lecture are marked (green ✓); tapping one removes the lecture from that day (history-safe removal for past slots, hard delete for future).
- Guards against accidental double-adds.

## 2026-10-30 — Study screen components
- Course cards per subject (`CourseParts.tsx`).
- Marks entry/display panel (`MarksPanel.tsx`).
- CGPA planner (`CgpaPlanner.tsx`) reusing study/attendance logic.
- Wired into `Study.tsx`, store, styles.

## Earlier milestones
- Timetable PDF + CSV import with parser tests.
- Attendance math: per-subject %, bunk calculator, must-attend warnings; lab double-periods count as one session.
- Month calendar view with scheduled lectures.
- Paste-box deadline extraction + Gmail OAuth inbox integration (token encrypted at rest).
- Monthly projection card.
- Local notifications for low attendance.

## Known gaps

| Item | Notes |
|------|-------|
| Week view | |
| Reminder times per subject | |
| Gmail asks to sign in again about weekly | While your Google project is in "Testing"; you get a notification |
| Phone brands that stop background apps | The app shows what to switch on; it can't do it itself |
