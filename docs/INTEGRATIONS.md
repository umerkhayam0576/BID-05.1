# Integrations

Status vocabulary: **verified** = exercised against the real provider; **documented** = built to the provider's public docs and tested with simulated deliveries; **not connected** = no credentials or no API.

## Telephony

Code: `server/telephony/` (adapters, routes, crypto), tests `telephony.int.test.ts`. Secrets are AES-256-GCM encrypted (`INTEGRATION_ENCRYPTION_KEY`); webhook URLs contain an unguessable token (only its SHA-256 is stored, shown once, rotatable). Connections need `integrations.manage`.

| Provider | Inbound call events | Authenticity | Placing calls | Status |
|---|---|---|---|---|
| Quo (OpenPhone) | `call.ringing`, `call.completed`, `call.recording.completed` webhooks | HMAC-SHA256, Standard Webhooks headers, `whsec_` secret, 5 min tolerance | Dial link only (no API call-placing found in docs) | documented, not verified with a real account |
| CallHippo | "Call Status" webhook (JSON: callSid, from, to, callType, status, duration, startTime, endTime, recordingUrl) | None documented; secret URL only | Dial link only | partially documented, not verified |
| Google Voice | None (no public API) | n/a | Dial link only; calls are logged by hand | manual only |
| Generic webhook | Our own JSON contract (see setup steps in the UI/API `GET /api/telephony/providers`) | Optional HMAC `x-signature-sha256` | Dial link only | documented |
| Manual | none | n/a | Dial link only | n/a |

Behaviour guarantees: a dial link records an attempt as `initiated` and never claims the call connected; duplicate or concurrent deliveries create one call; a late `ringing` event cannot reopen a finished call; recordings and error details are visible only to the call owner or holders of `sales.calls.view_all`; numbers on the do-not-call list cannot be dialed.

Adding a provider (including our own): implement `TelephonyAdapter` in `server/telephony/adapters.ts` and add it to `ADAPTERS` and the two provider CHECK lists in `app-schema.ts`. Server-initiated calling (Twilio-style) needs a new `placeCall` capability and verified credentials first.

Lead matching: an inbound call is attached to a lead when exactly one non-merged lead in that company has the caller's saved E.164 number (two leads sharing a number are left unassigned for a person to resolve). Dialing a lead without a number given uses its saved phone.

UI: sales portal > "Phone providers & do-not-call" (connection management is shown only to people with `integrations.manage`; the do-not-call list to everyone in sales, removal only to integration managers). Known gaps: UI not browser-tested; no SMS; no retention policy for recordings.
