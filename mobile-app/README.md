# Refay Management Mobile (iPhone and Android)

The Refay Management phone app. One code base builds for iPhone/iPad and Android (React Native with Expo). It lives in its own folder (`mobile-app/`) with its own packages, and talks to the same Refay Management server as the website, so what people do on the phone is the same real, shared, permissioned data.

> Status: built and checked on a computer (type-check, 17 logic tests, 12 screen tests that draw each main screen and press its buttons against a stand-in server, and a full build of the Android and iPhone bundles). **It has not yet been run on a real phone or simulator** — that, and the store builds, are done with the steps below.

## What it does today

| Area | For | What you can do |
|---|---|---|
| Today | everyone | What is waiting on you: approvals, RFIs, quotations, unread notices, reminders |
| Inbox | everyone | The same organised inbox as the web: grouped by kind, unread only, mark a kind read |
| Work (staff) | staff | Approve or reject requests, answer RFIs, see projects, deliverables and tasks |
| Projects (client) | clients | Accept or decline quotations, answer questions, follow projects |
| Money | finance, partners | Cash and runway per currency, emergency fund, recent payments (Stripe, banks and other feeds) with how each was paid and approved |
| Time | staff | Clock in and out, project timers (start, pause, stop), send time for approval |
| Leave | staff | Ask for time off and follow your requests |
| Expenses | staff | Claim money you spent, with a photo of the receipt taken or chosen on the phone |
| Reminders | everyone | Set reminders, mark them done; you are told when one falls due |
| Chat | staff | Message your team |
| Reports | staff with report rights | Cash, receivables, projects, RFIs and contracts, read on the phone |
| Bank connections | finance and integration managers | Connect a company bank (open banking) so its transactions arrive as payment history |
| Security | everyone | App lock, the phones signed in to your account, remove a phone, sign out of all others, whether connection pinning is on |
| Connected accounts | staff | Connect your own Google or Microsoft account to send email as you and save reports to Google Sheets or OneDrive |

Screens show only what the person's role allows, because the server decides; the phone never gets data the web would refuse.

## Safety features

- **Sign-in:** a 15-minute access token and a single-use refresh token that is replaced on every use. If an old refresh token is ever replayed (a stolen copy), the whole sign-in ends. A sign-in cannot be kept alive past 90 days. Tokens are stored only as hashes on the server.
- **On the phone:** tokens are kept in the iOS Keychain / Android Keystore (this device only, readable only while unlocked, never backed up). Android backup is switched off.
- **App lock:** fingerprint, face or the phone's passcode when the app opens and after it has been out of sight for the company's limit (default 2 minutes). The phone only answers yes or no; the app never sees biometrics.
- **Privacy:** while signed in, screenshots and screen recording are blocked; the app switcher shows a plain cover instead of company data; push notifications show only "You have a new notification" on a locked screen.
- **Password again for sensitive actions:** deciding an approval or removing a phone asks for the password (valid for 5 minutes).
- **Devices:** every phone is listed on the web and in the app; removing one ends its sign-ins immediately; a password change or reset signs out every phone.
- **Rules from the server:** a minimum app version, and refusing rooted/jailbroken phones (the app reports what it can detect; this is advisory — see Limits).
- **Network:** a release build refuses any server address that is not `https://`; requests time out after 20 seconds; sign-in is rate-limited on the server. **Certificate pinning** is built in: set `EXPO_PUBLIC_API_PINS` (two or more fingerprints) and the app refuses any server whose key does not match, even with a fake certificate (see "Pinning" below).
- **Integrations:** Google and Microsoft sign-in happens in the phone's own secure browser (the app never sees the password), uses PKCE and a one-time state, asks only for the smallest permissions (send mail; files the app itself created), and tokens are encrypted on the server. Disconnecting revokes them.

## Running it

You need Node 20+ and, to see it on a phone, the **Expo Go** app or a development build.

```bash
cd mobile-app
npm install
cp .env.example .env.local        # then set EXPO_PUBLIC_API_URL to your Refay Management server
npx expo start                    # scan the QR code with a phone on the same Wi-Fi
```

Checks:

```bash
npm run typecheck     # types
npm test              # logic tests (vitest) and screen tests (jest)
npx expo export --platform all    # proves both the Android and iPhone bundles build
```

Expo Go cannot run everything (Face ID, remote push and some security modules need a **development build**): `npx eas-cli build --profile development --platform all`.

### The server side

The phone app needs these on the Refay Management server (see `docs/MOBILE_APP.md`):

- `APP_URL` (public https address), `INTEGRATION_ENCRYPTION_KEY`
- optional: `MOBILE_MIN_APP_VERSION`, `MOBILE_IDLE_LOCK_SECONDS`, `MOBILE_BLOCK_COMPROMISED`, `MOBILE_PUSH_SHOW_DETAILS`
- for Google / Microsoft: `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_CLIENT_ID` / `MICROSOFT_OAUTH_CLIENT_SECRET`, with `https://<your server>/api/connected-apps/oauth/callback` registered as the redirect address.

## Pinning

Pinning ties the app to your server's public key. Get the fingerprint of the server's current certificate (and one backup key you control, such as the next certificate or a backup key pair), then put both in `EXPO_PUBLIC_API_PINS` as a comma-separated list:

```bash
echo | openssl s_client -servername YOUR.HOST -connect YOUR.HOST:443 2>/dev/null | openssl x509 -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl enc -base64
```

Always include a backup pin and a way to ship an app update before the primary key changes, or the app will refuse to connect. Pinning works in development and store builds, not in Expo Go (the Security screen says which state the build is in).

## Building for the stores

1. `npx eas-cli init` (creates the EAS project id; add it under `expo.extra.eas.projectId` — push notifications need it).
2. `npx eas-cli build --platform all --profile production` (set `EXPO_PUBLIC_API_URL` as an EAS secret).
3. `npx eas-cli submit` to App Store Connect and Google Play. You will need an Apple Developer account, a Google Play developer account, a privacy policy URL, and the store questionnaires (the app uses sign-in, notifications, biometrics, and optional Google/Microsoft accounts; it does not track users).

## Limits (read before release)

- **Not yet run on a device.** Expect a first round of small fixes when it is.
- **Pinning is built but off until you give it fingerprints**, and has not been tried against a real server certificate.
- **Rooted/jailbroken checks are advisory.** Android uses Expo's experimental root check; iPhone jailbreak detection is not included. Real device attestation needs Apple App Attest and Google Play Integrity (store accounts).
- **Push notifications** go through Expo's push service, so they need the EAS project id and a development/production build (not Expo Go on Android).
- **Bank connections** (Plaid hosted sign-in) are built to Plaid's documentation and tested against a stand-in; they have not been run against Plaid's sandbox, which needs a free Plaid account.
- **Two-step sign-in (one-time codes)** does not exist on the web yet, so it is not in the app either.
- Google, Microsoft, Plaid and push connections have been tested against stand-ins for those services, not against the real ones.
- Not on the phone yet: creating or editing projects and tasks, uploading deliverable files, sales and calls, HR and payroll administration. Use the website for those.
- The icons and splash image are the starter ones; replace them with Refay Management artwork before a store build.
