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

## Payment and bank feeds (added 2026-10-20)

Code: `server/payments/feeds/` (`adapters.ts`, `statementImport.ts`, `service.ts`, `routes.ts`), tests `feeds.int.test.ts`. Screen: company workspace > **Payments & Bank Feeds**.

### What it is for

Every payment or bank line that reaches a company is stored once, as a **movement**: evidence of what happened at the provider (amount, currency, method, counterparty, reference, when, and how it arrived). A movement reaches the books only when someone with finance rights **matches or records it**, and each step is written to the tamper-evident audit trail. Partners and finance staff can open any movement and see **how it was paid** (provider, method, source, the provider's own reference, an evidence fingerprint), **who handled it and when**, **how it was approved** (for money going out: the approved payment request with its rule and every approver's decision; for money coming in: the invoice it settled), **the ledger entry** it produced, and **every audit event** about it. Partners can also run the audit-chain check themselves.

This system **records** money. It never moves it, and it never initiates a payment at any provider.

### Which providers are really connected

| Provider | How money gets in | Authenticity | Status |
|---|---|---|---|
| Stripe | Signed webhook (`payment_intent.succeeded`) | Stripe's own library: signature and a 5 minute tolerance | Built to Stripe's documentation; tested with signed simulated events; **not yet run against a live Stripe account**. The payment event does not carry the fee, so the fee is 0 until entered or imported. Refunds, disputes and payouts are not read from webhooks |
| Airwallex | Signed webhook (`payment_intent.succeeded`) | HMAC-SHA256 (hex) of the `x-timestamp` value immediately followed by the raw body, header `x-signature`, 5 minute tolerance | Built to the scheme as described in several independent guides; tested with simulated deliveries; **not run against Airwallex** |
| Signed webhook (any source) | Our own format, below | HMAC-SHA256, timestamp, 5 minute tolerance | Fully tested. Use it for Mercury, Wise, PayPal, Payoneer and bank-feed services through an automation tool or relay until a native connection exists |
| Mercury, Wise, PayPal, Payoneer, banks | **Statement import (CSV)** or manual entry | n/a | **No live connection.** Mercury's and Wise's webhook signing schemes could not be confirmed from their own documentation, PayPal verifies webhooks through an authenticated API call that needs real credentials, and a bank feed needs an open-banking provider. A guessed scheme would either reject real events or accept forged ones, so none was written |

### Security

- Secrets (Stripe's and Airwallex's signing secrets, our generated secret) are **AES-256-GCM encrypted** with `INTEGRATION_ENCRYPTION_KEY`, never returned by any API, and shown **once** when created or replaced. Without that key, webhook connections are refused; statement import still works.
- The webhook address contains a 256-bit random token. Only its **SHA-256** is stored. The address is shown once; replacing it (and, for our format, the secret) stops the old one working immediately.
- A delivery is accepted only if the address is right **and** the signature over the exact body verifies **and** the timestamp is fresh. Anything else gets a plain refusal and writes only a short error note on the connection. The endpoint is rate limited.
- A repeated or replayed delivery changes nothing: each movement is unique per connection and provider id. A movement still pending may move forward to its final status; one that has been handled is never changed.
- Amounts are exact (cents), amounts and dates are validated strictly, and currencies with three decimal places are refused because the books keep two.

### Our signed-webhook format (for relays and automation tools)

`POST` JSON to the connection's webhook address, with headers `x-timestamp` (Unix seconds or milliseconds) and `x-signature` = lowercase hex of `HMAC-SHA256(secret, timestamp + "." + rawBody)`. Body: one movement, or `{ "movements": [ ... up to 100 ] }`:

    { "id": "provider-unique-id", "direction": "in", "amount": "250.00", "currency": "USD",
      "occurredAt": "2026-03-31T10:00:00Z", "status": "succeeded", "method": "wire_transfer",
      "counterparty": "Acme Ltd", "reference": "INV-1001", "description": "March retainer", "fee": "0.00" }

`direction` is `in` or `out`; `status` is `pending`, `succeeded`, `failed` or `refunded` (default `succeeded`); `kind` is optional (`payment`, `refund`, `payout`, `transfer`, `fee`, `adjustment`). Node example:

    const ts = String(Math.floor(Date.now() / 1000))
    const signature = require('crypto').createHmac('sha256', SECRET).update(ts + '.' + body).digest('hex')

### Statement import (CSV)

Needs a **Date**, an **Amount** (negative means money out) or **Debit** and **Credit** columns, and a **Currency** column (or tell the screen which currency the file is in). Optional: id, description, counterparty, reference, fee, method, direction. Common header spellings are understood. Dates must be ISO (`2026-03-31`): ambiguous formats such as `03/04/2026` are refused rather than guessed. Up to 5,000 lines and 2 MB per file. **If any line is wrong the whole file is refused, with the line numbers, and nothing is stored.** A line without its own id is fingerprinted from its content, so importing the same file twice adds nothing, while genuinely identical lines in one file are kept as separate movements.

### Putting a movement into the books (finance.manage)

| What it is | Action | Effect |
|---|---|---|
| Money in that pays an invoice | Payment of an invoice | The same path as a manually recorded invoice payment (invoice marked paid, ledger entry, commission accrual), using the provider's **real fee** when it reported one. The amount must equal the invoice total |
| Other money in | Other income | Ledger: debit the bank by the net amount, debit fees, credit other income. The company account balance is updated |
| Money out that an approved payment request explains | Approved payment request | Link only: the request's own payment step already posts the ledger entry. The request must be approved or paid, in the same currency and for the same amount, and used once |
| Money out with no payment request | Expense without a request | Needs a written reason and enough money in the account; recorded and **flagged "no approval on record"** so partners can see it |
| Test or duplicate lines | Ignore | Needs a reason; final |

### Suggestions and the accountant's export

- **Suggestions** (a hint, never an action): a waiting payment in is matched to the unpaid invoice whose number equals its reference, otherwise to the only unpaid invoice for exactly that amount and currency; a waiting payment out is matched to the approved or paid payment request for exactly that amount (the payee must agree when several share an amount) that is not already explaining another payment. When it would be a guess, nothing is suggested. Finance still checks and records it.
- **Export CSV** (the screen's "Export CSV", or `GET /api/payment-feeds/export.csv` with the same filters): one row per movement with the date, direction, amount, fee, provider, method, counterparty, reference, provider reference, how it arrived, whether it is in the books, the invoice or payment request behind it, the approval status, who handled it and when, their note, and the evidence fingerprint. Opens in Excel (UTF-8 with a byte-order mark); a cell that would be read as a spreadsheet formula (beginning with = + - or @) is made plain text. Limited to 20,000 rows per file; every export is written to the audit trail.

### Not built

Live bank, Wise, Mercury, PayPal and Payoneer connections; reading Stripe/Airwallex refunds, disputes and payouts; part payments of invoices; currency conversion; comparing the provider's balance with the company account automatically; sending or approving payments at a provider.
