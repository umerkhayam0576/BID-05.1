# Refay Management desktop app (Windows and Mac)

The company portal in its own window, with desktop alerts. It shows the live portal, so it is always the current version and
sign-in, two-step codes, roles and permissions work exactly as in the browser. Nothing is stored or computed here.

## How people use it (one app for every company)

1. Install the same app on any computer. If no portal address is set, the first start asks: **"Connect to your company"**.
2. The company owner types the portal address they were given. A new employee, salesperson, HR person or service person instead
   **pastes the invitation link from their email**: the app connects to the right company and opens their invitation.
3. They sign in (or create their account) with **their own email address**. The portal decides what they see from their role in
   that company; the app itself holds no company data.
4. Next time the app opens straight into the company, still signed in. **File > Change company or server...** connects it elsewhere.

Everything is live on the one server, so a record added on the website, the phone or the desktop shows on all of them.
The app is pre-pointed at **https://refaymanagement.com** (`portalUrl` in `app.config.json`; one server serves every company), so
staff normally never type an address. Pasting an invitation link, or File > Change company or server, still connects it elsewhere
(for example to a test server), and `BIDEXACT_PORTAL_URL` overrides it when starting.
Anything on the internet must be `https://`; plain `http://` is accepted only for `localhost`.

## Run it while developing

    cd desktop-app
    npm install
    npm start          # the server (npm run dev in the main folder) must be running

## Build the installers

    npm run dist:win   # release/Refay Management Setup 1.0.0.exe  (build this on Windows)
    npm run dist:mac   # release/Refay Management-1.0.0.dmg        (build this on a Mac)

Both are unsigned until you add a code-signing certificate (Windows) and an Apple Developer ID (Mac); without them Windows
SmartScreen and macOS Gatekeeper warn on first run. Add a 512x512 `build/icon.png` (and `icon.ico` / `icon.icns`) for your logo.

## What it does and does not do

- Opens only the portal in the window; any other link opens in the normal browser.
- No access to files or the system from the page; only desktop alerts and copy-to-clipboard are allowed.
- Shows a "Can't reach Refay Management" page with a Try again button when offline.
- Remembers window size and position; one window at a time.
- Downloads (statements, reports) use the normal save dialog.
- No automatic updates yet: the portal itself updates immediately, the shell only needs a new install when it changes.

## Checks

    npm test           # address rules (what may be shown in the window)
    npm run smoke      # starts the app on its connect page and checks the page can only reach the safe bridge
    (main folder) npx vite build && npx tsx scripts/desktopJourney.ts   # full journey against a real server
