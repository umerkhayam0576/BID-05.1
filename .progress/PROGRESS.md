# BidExact progress cache
READ THIS FIRST for any new prompt. Do not scan the whole codebase; open only the files named here for the task. After every update, append a dated entry to "Update log" and refresh "Status" / "Next steps".

## Layout (where things are)
- Website/Studio: `src/` (React, Vite). Notifications UI: `src/components/notifications/` (NotificationBell, NotificationSettings, pulse.ts, desktopAlerts.ts). Live data helper: `src/components/employee/live/liveApi.ts`.
- Server: `server/` (Express + drizzle). Notices/pulse/prefs: `server/communications/{routes,pulse,preferences}.ts`. RFIs: `server/projects/rfis.ts`.
- Phone app (Expo/React Native): `mobile-app/src/` — screens in `app/`, `core/` (api, session, lock, pins, pulse), `state/` (auth, lock, workspace, live), `hooks/useLoad.ts` (takes 3rd arg = areas to auto-reload on), `platform/` (push, biometrics, pinning).
- Tests: server+web `npm test` (vitest); browser `npm run test:browser` (scripts/browserSmoke.ts); phone `cd mobile-app && npm test` (vitest core + jest screens), `npx tsc --noEmit`.
- Branch: snapshot/business-os-2026-10-19. Untracked non-code to leave alone: `.vscode/`, `smoke-screenshots/`.

## Status (approx.)
- Website/Studio ~90% (left: configurable sales stages/leave types, HR-09..11, live Documents area)
- Server for phone ~95% (left: real-service testing)
- Phone app ~85% (notification settings + live refresh DONE; left: run on simulator/phone, screens: create/edit projects, upload deliverables, sales/calls, HR/payroll admin)
- Real-service testing 0% (Stripe, Airwallex, Mercury/Wise, Plaid, Google, Microsoft, push, backup/restore, upgrade script, cert pinning) — deferred to the end by the user
- Store release ~35%: build config (eas.json), release guide, listing text, privacy policy draft written. Still needs user's Apple/Google/Expo accounts, real icons/screenshots, legal review, live server URL + cert pins, `eas init` project id

## Next steps (in order)
1. [DONE] Notification work.
2. [BLOCKED, partly done] Run phone app on a simulator/device. Done: `expo export --platform android` bundles cleanly (3.2 MB); Android SDK at %LOCALAPPDATA%\Android\Sdk with AVD Pixel_6 boots (emulator.exe -avd Pixel_6). Blocked: `expo start --android` cannot download Expo Go (TLS error ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC under Node v26.8.1); a dev build needs JDK 17 (installed: JDK 25) and Gradle; and sign-in needs the server + a database + a test user reachable at http://10.0.2.2:3000. Options: install Node 22 LTS + JDK 17 then `npx expo run:android`; or sideload Expo Go APK manually with adb; or test on a real phone.
3. Phone CLIENT experience (replaces employee screens): server DONE; phone screens IN PROGRESS: Files (download + email on), My money (invoices/payments), Connected email for clients, client More menu. Then web client portal parity (ClientProjectsPortal.tsx): files + share + finance + connect email. Employee screens: DROPPED by user.
4. Pre-deploy testing with real accounts (user asked for last).
5. Store submission (needs user's accounts).

## Update log (newest first)
- 2026-10-21 — DIRECTION CHANGE from user: NO employee screens on the phone (sales/calls, HR/payroll admin dropped). Focus on the CLIENT: notifications, files, send files on by email (own Gmail/Outlook), automatic delivery email WITH the file, client finance (view only for now; online paying to be discussed). Server done + tested: `server/clientPortal/routes.ts` (mounted /api/client-portal: GET /files, POST /files/share {deliverableId,to[],subject?,message?,accountId|company}, GET /finance), tests `server/clientPortal/clientPortal.int.test.ts` (7). Connected apps now open to clients for email only (export-report stays staff-only; clients forced to features=['email']); `sendEmail` in connectedApps/actions.ts supports attachments (Gmail multipart ≤20MB, Outlook ≤3MB). Delivery email (quality/gates.ts + jobs/handlers.ts `deliveredFile`) now attaches the delivered file when ≤10MB (jobs/email.ts MAX_EMAIL_ATTACHMENT_BYTES; SMTP supports attachments + replyTo). Old test in quality.int.test.ts updated to the new rule. Sharing is audited as `client.file_shared` (recipients + file name, never message text); NO delivery-event type added (DB check constraint would need a migration). Integration tests run with `npx vitest run --config vitest.integration.config.ts <paths>`.
- 2026-10-21 — Phone: project management (screen `app/project-new.tsx`, `components/ProjectManage.tsx`: edit name/due/status, add task, add deliverable, `UploadVersion` file upload via expo-document-picker; New project button on Work > Projects; `core/validate.ts` form checks). Store scaffolding: `mobile-app/eas.json` (development/preview/production + submit; placeholders to fill), app.json (description, blocked permissions, extra.eas.projectId empty), `docs/STORE_RELEASE.md` (step-by-step), `docs/store/STORE_LISTING.md` (text, privacy answers), `docs/store/PRIVACY_POLICY.md` (draft). Tests: phone vitest + 17 jest pass, tsc clean. User said: do NOT test on emulator/phone yet; build first.
- 2026-10-21 — Step 2 attempt: bundle check passes, emulator boots, Expo Go download fails (see Next steps #2). Nothing in app code changed.
- 2026-10-21 c67949a — Notification work finished and committed. Browser test fix: the live-update RFI test left a 2nd open RFI, so "Nothing is waiting on you" failed; now answered via API before the RFI screen check (scripts/browserSmoke.ts). Phone: `core/pulse.ts` (changedAreas + listeners), `state/live.tsx` (15s poll while signed in/unlocked/foreground), `useLoad` refreshOn, screens wired to areas, `app/notification-settings.tsx` (+ link in More), tests (phone 21 vitest + 14 jest pass; browser 240/240 pass; tsc clean). Note: one browser run hit a flaky "Node is either not clickable" harness error; rerun was clean.
- 2026-10-21 — Created this cache file; user rule: read this file instead of the whole app, and log every update here.
