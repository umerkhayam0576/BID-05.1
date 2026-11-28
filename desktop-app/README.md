# BidExact desktop app (Windows and Mac)

The company portal in its own window, with desktop alerts. It shows the live portal, so it is always the current version and
sign-in, two-step codes, roles and permissions work exactly as in the browser. Nothing is stored or computed here.

## Set the portal address

Edit `app.config.json` before building (`"portalUrl": "https://portal.yourcompany.com"`), or set `BIDEXACT_PORTAL_URL` when starting.
A built (packaged) app only accepts an `https://` address. `http://localhost:3000` works only while developing.

## Run it while developing

    cd desktop-app
    npm install
    npm start          # the server (npm run dev in the main folder) must be running

## Build the installers

    npm run dist:win   # release/BidExact Setup 1.0.0.exe  (build this on Windows)
    npm run dist:mac   # release/BidExact-1.0.0.dmg        (build this on a Mac)

Both are unsigned until you add a code-signing certificate (Windows) and an Apple Developer ID (Mac); without them Windows
SmartScreen and macOS Gatekeeper warn on first run. Add a 512x512 `build/icon.png` (and `icon.ico` / `icon.icns`) for your logo.

## What it does and does not do

- Opens only the portal in the window; any other link opens in the normal browser.
- No access to files or the system from the page; only desktop alerts and copy-to-clipboard are allowed.
- Shows a "Can't reach BidExact" page with a Try again button when offline.
- Remembers window size and position; one window at a time.
- Downloads (statements, reports) use the normal save dialog.
- No automatic updates yet: the portal itself updates immediately, the shell only needs a new install when it changes.

## Checks

    npm test           # address rules (what may be shown in the window)
    npm run smoke      # starts the app on its offline page and checks the page can only reach the safe bridge
