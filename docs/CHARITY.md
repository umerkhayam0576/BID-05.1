# Charity requests and recurring mandates

Code: `server/charity/` (service, routes, `charity.int.test.ts`). Screen: company workspace > **Charity & Giving**.

## What it does

- **Donation request**: anyone with `approvals.request` proposes a donation (recipient, purpose, amount, currency). It becomes an approval request of type `charity`, decided under the company's policy (policies can differ by amount; the requester can never approve their own). With no matching policy, nothing is recorded.
- **Recurring mandate**: a donation repeated weekly, monthly, quarterly or yearly. **It is always limited** (1 to 240 payments, or an end date). The approval covers the **total commitment** (amount x number of payments), so a long mandate cannot slip under a per-payment limit. Schedule dates are counted from the start date (no month-end drift: 31 Jan, 28 Feb, 31 Mar).
- To change the amount, recipient or schedule: cancel and submit a new mandate (new approval). Pause, resume and cancel reduce exposure, so they need no new approval and are audited. Payments that fall due while a mandate is paused are **skipped on resume, never paid as a lump sum**.

## Approval is not payment

1. The approval engine approves. 2. The executor marks the donation approved. 3. **Finance chooses the paying account** (`finance.manage`; the requester cannot). 4. The payment is recorded as an outflow in the company ledger (`category charity_donation`) and the account balance is reduced.

- **Recorded once**: one payment per request and one per mandate date (database unique keys + row locks), however many times jobs, scans or retries run, even from two servers.
- **Never overdraws**: if the account lacks money, is missing, inactive or in another currency, the payment stays *blocked* with a stated reason; the creator is notified once per change of reason; it is paid on a later scan or retry once fixed.
- A due mandate payment is posted by the scheduler scan `charity-mandates` (every minute) and when the mandate is activated.
- Audit events (with the approval request id as correlation id): `charity.account_chosen`, `charity.payment_recorded`, `charity.mandate_activated`, `charity.mandate_payment_recorded` (source `automation`), `charity.mandate_paused/resumed/cancelled`.

## Honest limits

- **No real money moves.** "Paid" means "recorded in the company ledger". Making the actual bank transfer, and matching it to the bank statement, is done outside this system.
- No receipts/tax-deductibility records, no check of the recipient being a registered charity, no per-category annual budget cap yet (budgets are a later phase).
- A donation by a partner from personal funds (not company money) is out of scope here.
- Catch-up: after downtime the scanner pays up to 12 missed due dates per mandate per scan, one by one.

## Track record and currencies (added)

- Each donation and mandate has a **track record** (`GET /api/charity/requests/:id/record`, `.../mandates/:id/record`; "Track record" button): requester, rule, every approver and decision, who chose the account, each payment, the ledger entry, and all audit events in order.
- Donations are in any currency. A dollar donation is paid from a USD account and a rupee donation from a PKR account; `GET /api/charity/summary` totals each currency separately. Donations are posted to the double-entry ledger (see FINANCE_GOVERNANCE.md).
