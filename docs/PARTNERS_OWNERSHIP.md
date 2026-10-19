# Partner invitations and ownership

Code: `server/entity/routes.ts` (invitations), `server/approvals/ownership.ts` (ownership changes), `server/ownership-legal/routes.ts` (ownership API). Screen: company workspace > **Partners & Ownership**. Tests: `server/entity/partners.int.test.ts`.

## Invitation lifecycle

`pending` -> `accepted` | `declined` | `revoked` | `expired`. (`draft` is allowed by the database but not used yet.)

- Owners and admins invite by email. One pending invitation per address (database-enforced). A person who is already a member is refused.
- The link is a one-time token. Only its hash is stored. The email is queued as a background job with the link carried encrypted and erased once sent (same design as client-portal invitations). If SMTP or `APP_URL` is not configured, the job is **blocked**, not "sent": System Health shows it, and the owner can copy the link from the screen.
- **Resend** issues a new link and expiry; the old link stops working immediately. **Revoke** stops it. Expired invitations show as expired, cannot be accepted, and can be resent.
- The invitee must be signed in with the invited email address, and chooses **Accept** or **Decline** (a signed-in person is never joined automatically). Simultaneous acceptances: exactly one succeeds.
- Every step is audited; the inviter is notified of accept and decline.
- **Accepting gives membership only.** The ownership percentage on an invitation is an offer for information. Ownership is zero until an approved ownership change.

## Ownership changes

Ownership is separate from roles. A change is a proposal:

1. Owner/admin proposes a full split (ownership, profit share, voting), an effective date (today or later) and a reason.
2. Validation (exact, in units of 0.0001%, no floating point): each column totals exactly 100%, each person once, every person an active non-client member of this company, no past dates, only one open change at a time.
3. It becomes an approval request of type `ownership_change`, decided under the company's policy (separation of duties apply: the proposer cannot approve). **With no policy, the proposal is refused** and nothing is recorded.
4. Approval marks the change *approved*. The split changes only on the effective date (a scheduler scan applies due changes; same-day changes apply when the approval job runs). Applying is transactional and happens once: it re-validates membership, closes the previous history rows, writes new history rows, updates the current ownership, and writes an `ownership.change_applied` audit event linked to the approval.
5. Rejected, sent-back, cancelled or expired requests record that state on the change and leave ownership untouched.

## Honest limits

- No decline/accept screen for people not yet signed in (they sign in or create an account first, then choose).
- A "sent back for changes" proposal cannot be resubmitted; create a new one.
- Profit-share and voting must also total 100% (a deliberate rule; a different policy per company is not configurable yet).
- Whether a specific approval policy (for example unanimous among partners) is right for a given company is the company's decision; none is created automatically.
- Invitations to the same address in different companies are independent.
- Not built: charity requests and mandates, loans on the engine, payments/budgets/distributions, double-entry, platform support access.
