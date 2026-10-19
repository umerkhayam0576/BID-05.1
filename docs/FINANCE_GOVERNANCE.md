# Payments, budgets, distributions, ledger, currencies and support access

Code: `server/payments/`, `server/distributions/`, `server/ledger/`, `server/support/`, `server/approvals/record.ts`. Screen: company workspace > **Payments, Budgets & Ledger** (and "Track record" buttons in Charity). Tests: `payments.int.test.ts`, `distributions.int.test.ts`, `ledger.int.test.ts`, `support.int.test.ts`, plus additions in the charity and loan tests.

## Currencies (read this first)

- Every amount carries its own currency (three letters: USD, PKR, EUR...). **Dollars are totalled with dollars, rupees with rupees. Currencies are never added together, compared, or converted.** Every report, summary and budget is per currency; there is no combined figure anywhere.
- A paying/receiving account holds one currency, and a payment, donation, distribution or loan can only use an account in its own currency (the system refuses otherwise, with the reason).
- Approval policies with amount limits must name the currency those limits are written in ("1000" means different things in USD and PKR). A request in another currency does not match them. A company that deals in rupees creates a PKR policy next to its USD one. A policy with no limits applies to any currency.
- Loans have a currency (the company currency unless the applicant chooses another). Eligibility limits are written in the company currency, so a loan in another currency is flagged as needing an approved exception.
- **Not built:** exchange rates, converting between currencies, multi-currency consolidated totals. If you need a group total you would add it later with an explicit, dated rate.

## Payment requests and budgets

- A payment request (payee, amount, currency, category, cost centre, purpose) is approved under the company's `payment` policy for its amount and currency.
- A **budget** limits spending in one currency for a period, optionally for a category/cost centre. The most specific matching budget applies. Pending, approved and paid requests all count, with the budget row locked, so simultaneous requests cannot together overspend. A request that would exceed the budget is refused unless the requester gives a reason; then it is flagged "over budget" and the approvers are shown the excess and the reason.
- Changing a limit is an approval (`budget_change`), and never below what is already committed.
- **Approval is not payment.** Finance chooses the paying account; the payment is then recorded once (expense in the ledger + a ledger transaction), never overdrawing the account.

## Partner distributions

Proposed by finance or governance managers for a total amount in one currency. Shares are taken from the profit-share percentages at that moment and frozen with the proposal; they must total exactly 100%. The split is in whole cents (largest remainder: the parts always add up exactly). Decided under the `partner_distribution` policy (partners are typically all required); then paid once: one ledger entry and one ledger transaction per partner. Distributing from profit that does not exist is not checked (only the account balance is).

## Double-entry ledger

- Chart of accounts is created as needed: a bank account per company finance account, Loans receivable, Interest income, Operating expenses, Charitable donations, Owner distributions, Opening balances, Unallocated receipts (each per currency).
- One entry = one currency; debits equal credits to the cent; at least two lines; accounts of the same company and currency. **Enforced by database triggers**, not only by the application. Entries and lines cannot be updated, deleted or truncated; a mistake is corrected by a **reversing entry** (once). Reports: trial balance, per-currency report, reconciliation, entry list.
- Posted automatically by every flow that changes a company account balance: payment requests, charity donations and mandates, partner distributions, loan disbursements and repayments (principal, interest, anything unclassified), **invoice payments** (revenue credited, processing fee as an expense, bank gets the net) and **manual transactions** (income to "Other income", adjustments to "Other adjustments"). Each posting is idempotent and happens in the same database transaction as the balance change, so they cannot disagree.
- **Honest limits:** a bank account that existed before the ledger started enters it at its balance on first use (an opening-balance entry), so earlier history is not reconstructed. Expenses and payroll that are recorded without changing an account balance are not journaled. Manual journal entries are not offered yet (they should go through approval). The reconciliation screen shows any bank-versus-ledger difference.

## Platform support access

No standing or hidden access. Support people are listed by the operator in the `PLATFORM_SUPPORT_USER_IDS` setting (comma-separated user ids). They ask for 1-24 hours; the **company decides** through its own `support_access` approval policy (with no such policy support cannot get in); the clock starts at approval; access shows **technical diagnostics only** (background job status, scheduler health, audit-chain integrity, headcount; no customer, employee, financial, document or message content); the company can end it at any moment; it ends by itself on time; every use is in the company's audit trail with source "admin". This is not an impersonation or "log in as user" feature, and none exists.

## Track record

Every approved item (donation, mandate, payment, distribution, loan, budget change...) has a record: who asked, the rule and version, every eligible approver with their decision, time and comment (and whether a delegate acted), the account choice, the ledger entry, and every audit event in order (`GET .../record` on each module, `GET /api/approvals/requests/:id/record` generally).
