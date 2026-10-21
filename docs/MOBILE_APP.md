# Mobile app: server side and security design

The phone app lives in `mobile-app/` (see its README for running and building). This note covers what the server does for it.

## Sign-in (`server/mobile/`)

- `POST /api/mobile/auth/login` — email, password and a device description. Returns a 15-minute access token (`bxm_...`) and a 30-day single-use refresh token (`bxr_...`). Refused with a clear code when the app is too old (`upgrade_required`, 426), the phone reports it is rooted/jailbroken (`device_compromised`, 403) or was removed from the account (`device_revoked`, 403). Rate-limited per address and email.
- `POST /api/mobile/auth/refresh` — trades a refresh token for a new pair. The old refresh token is kept only to recognise replay: presenting it again ends the whole sign-in. A sign-in is capped at 90 days.
- `POST /api/mobile/auth/step-up` — the password again; unlocks sensitive actions for 5 minutes. Deciding an approval, removing a device and signing out other devices need it (`step_up_required`, 401). The web is unaffected.
- `GET /api/mobile/devices`, `POST /api/mobile/devices/:id/revoke`, `POST /api/mobile/devices/revoke-others`, `PUT /api/mobile/devices/current/push-token`, `POST /api/mobile/auth/logout`, `GET /api/mobile/policy`.
- Tokens are random, shown once, stored as SHA-256 hashes. Changing or resetting the password on the web ends every phone sign-in. Device sign-ins and removals are in each company's audit trail.
- Tables: `app_mobile_devices`, `app_mobile_sessions`.

## Push notifications (`server/mobile/push.ts`)

Sent through Expo's push service after the in-app notification is saved (a failed push loses nothing). Lock-screen text is generic (`MOBILE_PUSH_SHOW_DETAILS=true` shows the headline). Phones that report the app is gone are forgotten.

## Connected Google and Microsoft accounts (`server/connectedApps/`)

- A person connects their own account: `POST /api/connected-apps/connect` returns the provider's sign-in address (PKCE, one-time state valid 10 minutes, redirect only to this server's callback). The callback sends the person back to the app (`bidexact://connected`) or this site only.
- Permissions asked for: Google `gmail.send` (send only) and `drive.file` (files the app created); Microsoft `Mail.Send` and `Files.ReadWrite.AppFolder`. Never mailbox reading, never the whole drive.
- Tokens are encrypted (AES-256-GCM, `INTEGRATION_ENCRYPTION_KEY`). Expired access tokens are renewed; a connection the provider cancelled is marked "reconnect needed". Disconnecting revokes at the provider and deletes the tokens.
- Actions: send email as the person (max 10 recipients, one-line subject, 30 an hour, the audit trail records recipients and subject, never the body) and save any report the person may open to a new Google Sheet (values stored as plain text, so nothing runs as a formula) or a CSV in the OneDrive app folder.
- Tables: `app_connected_accounts`, `app_oauth_states`.

## Live bank links (`server/bankLinks/`)

`POST /api/bank-links/link-token` (integration rights; a phone sign-in must confirm the password) asks Plaid for a hosted sign-in page; the person finishes at their bank in the phone's secure browser. `POST /api/bank-links/:id/complete` checks how it went, trades the one-time token for lasting access (kept encrypted), creates a payment-history connection and fetches the first transactions. A schedule fetches new ones every few hours; they land in the payment history as evidence (the same as a feed or statement import) and reach the books only when finance matches them. Money out is a positive amount at Plaid and money in is negative; pending items are skipped and the posted version arrives later. A bank that needs a fresh sign-in is marked and finance is told once a day. Disconnecting removes the item at Plaid and deletes the token. Settings: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` (sandbox or production), `PLAID_COUNTRY_CODES`. Built to Plaid's documentation and tested against a stand-in; **not yet run against Plaid** (a free sandbox account is enough).

## Settings

| Setting | Meaning |
|---|---|
| `MOBILE_MIN_APP_VERSION` | Oldest app version allowed to sign in (default 1.0.0) |
| `MOBILE_IDLE_LOCK_SECONDS` | App locks after this long out of sight (default 120) |
| `MOBILE_BLOCK_COMPROMISED` | `false` to allow rooted/jailbroken phones (default: refuse) |
| `MOBILE_PUSH_SHOW_DETAILS` | `true` to show headlines on the lock screen |
| `GOOGLE_OAUTH_CLIENT_ID/SECRET`, `MICROSOFT_OAUTH_CLIENT_ID/SECRET` | Created in the Google Cloud console / Microsoft Entra; redirect `https://<server>/api/connected-apps/oauth/callback` |

## Still to do

Device attestation (Apple App Attest, Google Play Integrity); running and store builds on real devices; live testing of Google/Microsoft sign-in, Plaid, push and sheets against the real services, and trying pinning against the real certificate (held for the pre-deploy testing).
