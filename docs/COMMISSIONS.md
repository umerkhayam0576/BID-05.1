# Commission engine

Code: `server/commissions/` (`engine.ts` math and accrual, `routes.ts` API), UI `src/components/employee/live/LiveCommissions.tsx` (shown under the sales portal). Tests: `engine.test.ts` (math), `commissions.int.test.ts` (20 tests on real PostgreSQL, full chain from lead to payout).

These are the documented defaults chosen on 2026-10-19 because the owner delegated the decision. Each is changeable; none is hard-coded to a company or rate.

## Rules

| Topic | Rule |
|---|---|
| Rates | Configured per company in policies. **Nothing is seeded**: with no policy, no commission accrues. 10% new / 1% repeat appear only as "example rate" suggestions that must be saved explicitly. |
| Basis | `collected_net_of_tax`: the money actually received on a *recorded* payment, minus the invoice's tax share (`payment x subtotal / total`). An issued or unpaid invoice earns nothing. Invoiced-revenue and margin bases are **not implemented** and are rejected. |
| Rounding | Integer cents and thousandths of a percent (BigInt), half up. No floating point. |
| Who wins a client | Recorded once, at the first conversion of an accepted quote for a *new* client (`app_client_acquisitions`). The credited person is whoever owned the lead when it was entered. Reassigning a lead does not move credit. |
| New vs repeat | Payments on the client's **first project** earn the new-client rate, paid to the acquirer. Payments on any later project earn the repeat rate, paid to the account manager (defaults to the acquirer; changeable, affects only future payments). A second "new client" commission can never be created for the same client. |
| One payee | One commission per payment and kind (database unique key). Retries, duplicate events and re-runs cannot pay twice. |
| Review hold | If any ownership change on the lead (reassign or merge of leads with different owners) was flagged `review_required`, commissions for that client are created as `pending_eligibility` and cannot be approved until a manager confirms who is credited (`POST /acquisitions/:id/resolve`). |
| Policy history | Policies are never edited. A new policy closes the current one on its start date and must start later than the previous one. Every commission copies the rate and policy id it used, so history never changes. The policy applied is the one in force on the **payment date**. |
| Repeat window | Optional: stop paying the repeat commission N months after the client was acquired. |
| Legacy clients | Clients without an acquisition record (created by hand, or before this engine) earn nothing and the payment is listed in `GET /unaccrued`. No guessing. |

## Lifecycle

`estimated` (accrued, awaiting approval) -> `approved` -> `payable` -> `paid`; side states `pending_eligibility` (held), `disputed`, `reversed`.

| Step | Permission | Other rules |
|---|---|---|
| estimated -> approved | `commissions.approve` | cannot approve your own commission |
| approved -> payable | `commissions.approve` | |
| payable -> paid | `commissions.pay` | cannot pay your own commission; payout reference required. **Records that a payout happened; it does not move money or post to the ledger.** |
| -> disputed / -> reversed | `commissions.manage` | note required |
| disputed -> approved | `commissions.approve` | note required, not your own |

A status change only succeeds from the status that was read (row lock + conditional update), so simultaneous actions produce one winner. Every change is stored in `app_commission_events` and the audit log, and the recipient is notified. A **paid commission is final** in this version (clawbacks are not modelled).

Everyone can see their own commissions; seeing everyone's needs `commissions.view`. Owner and Admin hold all four commission permissions; Finance holds view and pay.

## Known limits

- Payments are currently full-payment only and there is no refund feature, so there is no automatic reversal: a refund must be followed by a manual **Reverse**.
- Manual invoices not linked to a project (`POST /company/invoices`) cannot be attributed; invoice from an accepted deliverable instead.
- Tax is not calculated anywhere in the application yet (tax amount is always 0), so the tax exclusion is implemented and unit-tested but not exercised by real invoices.
- Payment processing fees are not deducted from the base.
- Payout is not connected to the ledger or payroll (HR-07 / FIN gaps).
- Team splits and referral commissions are not modelled (one payee per kind).
- UI is compiled but not browser-tested.
