# Company loans on the approval engine

Code: `server/loans/` (service, routes, `loanApproval.int.test.ts`), plus small additions in `server/finance/routes.ts`. Screen: company workspace > **Loans & Repayments**. The older finance screen (`LoanManagementView`) still works; for a company with a loan policy its "approve" button now returns a clear message to use Approvals.

## Opt-in per company

If a company has an active approval policy of type `loan`, every **new** loan application is also submitted to the approval engine (policy valid at submission governs). The applicant is the requester **and** beneficiary, so they can never approve their own loan; the policy decides who must approve and how many (single, n-of-m, unanimous, sequential...), with deadlines, delegation and audit as for every other request. If nobody could approve it (for example 2 approvals needed but 1 eligible person) the application is refused and nothing is recorded.

A company **without** a loan policy keeps the older single finance decision; nothing changes for it silently. (That flow now also creates a schedule.) Recommendation: create a loan policy.

## From approval to money

1. Approvers approve in Approvals. This does not pay anything.
2. Finance (`finance.manage`) chooses the disbursement account (`PUT /api/loans/applications/:id/account`, or the screen).
3. The executor re-checks eligibility, then in one transaction: debits the account (never below zero), creates the loan, the borrower's personal-finance liability and the ledger entry, and **generates the installment schedule**. Until the account is chosen, or if funds are short, the application stays pending and the approval shows "failed/blocked" with the reason; it completes on retry. Created once, whatever the retries.
4. If the applicant no longer meets the loan policy: allowed as a deliberate exception only if the eligibility policy permits admin overrides (the approval itself is then recorded as the override); otherwise execution fails with that reason.

## Schedules and repayments

- Equal principal in whole cents, the last installment absorbs the remainder (1000 over 3 = 333.33, 333.33, 333.34); interest on the declining balance if the loan has a rate (today's loans have 0%). Due dates are one month apart counted from the start date.
- Repayments (`POST /api/finance/company/loans/:id/payments`) accept an `Idempotency-Key` header (or `idempotencyKey`): the same key records **once**, even with simultaneous requests (replay returns the original, status 200); the same key with a different amount is refused. A repayment is applied to the oldest unpaid installments first; a larger payment pays ahead.
- Overdue: a scan reminds the borrower 3 days before a due date and tells the borrower and finance managers once when one is overdue.
- Older loans with no schedule: finance can generate one once (`POST /api/loans/:id/schedule/generate`).

## Restructuring

The borrower (or finance) asks to change the term (`POST /api/loans/:id/restructure`). It is decided under the same loan policy, by amount = outstanding balance. On approval, unpaid installments are marked **superseded (never deleted)** and a new schedule version covers the current balance over the new term starting from today. Rejected or cancelled requests change nothing. Both versions stay visible.

## Honest limits

- Loans are recorded in USD only (the existing liability code assumes it).
- The repayment endpoint still takes the principal/interest split from the caller (default: all principal); it does not compute interest.
- No late fees, grace periods, rate changes, write-offs or forgiveness workflow yet.
- Existing loan records created before this are not given schedules automatically.
- The old LoanManagementView still contains demo/hard-coded identities (FND-09); not changed here.

## Currency (changed)

Loans are no longer USD-only. Each loan application and loan has a currency (default: the company currency; the applicant may choose another). The paying account and repayment accounts must be in the loan's currency, the borrower's liability is recorded in it, and approval policies with amount limits match by currency. Eligibility limits are in the company currency, so a loan in a different currency is flagged for an approved exception. Loan disbursements and repayments are posted to the double-entry ledger.
