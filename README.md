# 📅 Attendance Tracker

A personal attendance tracker that works offline, for college students. Import your timetable, mark classes as you go, and the app does the maths — your percentage in every subject, how many classes you can still skip, what you must attend this month, and every deadline and holiday from your college messages.

Built with **React + Vite + TypeScript**, wrapped as a native Android app with **Capacitor 6**. No backend and no account: your data is on the phone (Gmail and AI are optional, see Privacy).

## ✨ Features

**Attendance**
- Percentage per subject, "can skip" / "must attend", and a plan for each month up to the semester end.
- Count the whole semester (unmarked classes at a set %) or only from a day you choose; optionally "unmarked = present".
- Holidays, exam days, cancelled classes, swapped lectures, 2-period labs as one class, your batch only, a target per subject.
- The college's own (ERP) totals up to a chosen day; later classes are added from your marks.

**Timetable & syllabus**
- Import from the college PDF: offline **Standard** reader, or **Smart (AI)** with Google Gemini and your own free key. Or add classes by hand.
- A changed timetable can replace the old one from a chosen day; past attendance stays.
- Syllabus import (AI): units, topics, outcomes, practicals, books and links per subject.

**Deadlines & email**
- Paste a college message, connect Gmail, or type them in. Date **and exact time** are read; without a time a deadline counts as 11:59 PM the day before.
- **Reminders 10, 7, 3 and 1 days, 12, 6 and 2 hours and 10 minutes before**, until ticked off. Several at the same time come as one.
- **Gmail every hour, also with the app closed**: Gemini reads each new email once (with attached PDFs and photos of college emails). Exams, submissions, official forms and college events are added; scholarships, internships and other mail wait for review.
- Repeated notices aren't added twice; "extended to 5 Feb" changes the old deadline. Everything can be edited.
- "Tomorrow's classes" and an evening "mark your attendance" reminder.

**Locker** — per subject: notes, files (PDFs and photos open in the app) and course links with completion ticks.

**Also** — first-run setup and tour, CGPA planner, backup and restore, semester archive, light and dark themes.

## 📱 Install (Android)

1. Get the latest `attendance-tracker-<version>-release.apk`.
2. Open it on the phone → allow "Install unknown apps".
3. After opening it: Settings → College email → **Allow** background checks, if asked.

Build it yourself: [ANDROID_BUILD.md](ANDROID_BUILD.md). Optional: Gmail — [GMAIL_SETUP.md](GMAIL_SETUP.md); AI — step-by-step guide in the app under Settings → Smart import (AI).

## 🧱 Project layout

```
app/
  src/logic/         the rules, without screens, each with its tests:
                       attendance, projection        percentages, monthly plan
                       timetableImport, newTimetable PDF reader, switching timetables
                       deadlines, dateText, timeText, holidays, smartDeadlines   reading messages
                       due, reminders, sameDeadline  when it's due, notifications, repeats
                       emailCheck, gmail, gmailNative, gemini   email and AI
  src/components/    screens
  src/data/          data model, storage (+ repairs of older saves), app state
  android/           native project; java/…: Gmail sign-in, hourly check, Gemini, reminders
  samples/, scripts/ sample timetable PDFs and the tool that turns them into test fixtures
docs/                PROGRESS.md (what changed) · REQUIREMENTS.md (what it does)
```

## 🚀 Develop

```bash
cd app
npm install
npm run dev        # web preview at localhost:5173
npm test           # all tests, incl. simulated semesters checked against a logbook
npm run build      # type-check + production web bundle
```

Every push and pull request runs the tests, type-check and build on GitHub Actions (`.github/workflows/ci.yml`).

Many more simulated students: `SEEDS=200 npx vitest run src/logic/semesterSimulation.test.tsx`.

## 🔒 Privacy

No backend, no accounts, no analytics; data stays on the phone. The network is used only for what you turn on: Gmail (read-only, your own Google Cloud project) and Gemini (your own key, kept on the phone and not in exports). With both on, the text of each new email, and PDFs or photos attached to college emails, is sent to Google's Gemini once. More in [GMAIL_SETUP.md](GMAIL_SETUP.md).

## 📄 Status

Version 1.8 — see [docs/PROGRESS.md](docs/PROGRESS.md).
