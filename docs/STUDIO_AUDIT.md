# Studio audit (2026-10-21)

The **Studio** is the detailed working portal of the app: a left-hand menu of 26 screens (overview, workflow automation, treasury, company finance and general ledger, project tracking, employees, employee portal, payroll, commission settings, contractors, time, loans, partner payouts, connected banks, emergency fund, cap table, client portal, clients, RFIs and bids, proposals, invoices, messages, documents and contracts, audit and API keys). It is opened from the demo company ("Refay Management LLC") in the company workspace.

It was checked in a real browser: every screen was opened and every button on each screen was pressed.

## Result in one paragraph

All 26 screens open and show content, and no screen crashed. The Studio is a **front-end prototype on sample data**, not yet a working system of record. What a person creates in it works, and (since the corrections below) is kept across a reload **in that browser only**; it was originally lost on every reload. Most of it is not connected to the company's real records, with a few exceptions listed below.

## Found and fixed

- **Loan screen asked the server for the company's members at a URL that does not exist** (`/api/entity/...`, 404; the real route is `/api/entities/...`). The "Authorized Approvers" list therefore always read "None configured". Fixed in `LoanManagementView.tsx`.

## Corrected afterwards (the same day)

- **A notice at the top of every Studio screen** says it is sample data kept only in this browser, with a **Reset sample data** button.
- **What is added now survives a reload** in this browser (bids, RFIs, clients, transactions, employees, payroll runs, loans, partners, reminders and the rest of the Studio's lists). It is stored under `bid_exact_studio:` keys (`src/utils/studioStorage.ts`), is never shared, and is **wiped on sign-out**.
- **The misleading LIVE labels are gone.** The menu and header say SAMPLE. The bank screen says "Sample balances", and its button is "Refresh sample balances": it only changes the "last refreshed" time and no longer marks any account as connected.
- Browser checks for all of this are part of the regular browser test ("studio:").

Still true: the Studio is a preview on sample data. It is not shared, not secured by company permissions, and not on the company's real records.

## Found and not changed (the demo company was to be left as it is)

| Finding | Detail |
|---|---|
| Work is not saved (now kept in this browser; still not shared) | New bids, clients, RFIs and the rest live in the page's memory (`useState` initialised from `src/data/*`). Reloading brings back the sample data. Checked for a new bid and a new client. Only the connected-bank accounts and transfer requests are kept in the browser's local storage, which is per browser and per person, not shared |
| Not shared and not secured | Two people see different data. The company's permissions and audit trail do not apply to Studio actions |
| "LIVE" labels on sample features (corrected: now labelled SAMPLE) | The menu item "Wise, Payoneer & Mercury" is badged **LIVE**, and "Sync Live Balances" only marks the sample accounts as connected with a new time (`handleRefreshBalances` in `App.tsx`: "Simulate real-time API sync"). No such connection exists. The real, tested way in is **Payments & Bank Feeds** in the company workspace |
| Export buttons | "Export ..." buttons (cash flow, GL, 1099 ledger, timesheets, cap table, proposals, AR matrix, audit log) trigger downloads of the sample data; they were not opened or validated |
| Buttons that changed nothing visible | Mostly filters that were already selected (All Time, All (4)), downloads and "Reveal secret" toggles, and the phone numbers on RFI cards (call links). None threw an error |
| A few real calls | While visiting the finance screens the Studio does call the real API: sign-in check, memberships, company invoices, payments, invoiceable deliverables and accounts. Everything else is sample data |

## What this means for the plan

The Studio's structure is the same for any services company: client, opportunity (bid), proposal, contract, project with deliverables, client questions (RFIs and change requests), invoices and payments. Much of that already exists as real, shared, permissioned and audited data in the company workspace (clients, leads, quotations, projects, deliverables, invoices, payments, service catalog and templates). Not yet built as real data: **contracts** (document, terms, dates) and **client requests / RFIs**.

Direction agreed in conversation: make the Studio generic (wording configurable per company, not pre-construction specific), rebuild its screens on the real data one area at a time, starting with contracts and client requests, and keep the demo company until that is done.

## Update (2026-10-21): the Studio for a real company is now live

- **A real company opens its own Studio on its own records.** From the company workspace, "Studio" opens `LiveStudio` (`src/components/studio/LiveStudio.tsx`). Nothing in it is sample data. The demo company ("Refay Management LLC") still opens the sample Studio described above.
- **Needs attention (the first screen):** active projects, late projects, deliverables still to do, RFIs waiting on you, approvals waiting on you, and the list of projects in delivery with open tasks and deliverables. Work done by employees in the project screens appears here by itself (it refreshes every 30 seconds).
- **RFIs are now real** (`server/projects/rfis.ts`, table `app_project_rfis`): either the client asks the company or the company asks the client. Each has a number per project, a responder, a respond-by date, and notifications. The list shows what is waiting on the signed-in person, and what is overdue. Only the named responder (or a project manager) answers a client question; only a client user on the project answers a company question; clients see only their own projects. Raising, answering and closing are in the audit trail.
- **Money areas** (expenses and advances, loans, payments and bank feeds, budgets and ledger, partners, payroll, approvals) open the same live panels as the company workspace.
- **Expense and personal finance:** when a claim is reimbursed, the person also gets an income entry in their personal finance (their first active personal account in that currency, once; nothing is invented if they have none).
- **Company loan to an owner:** already in both places (the company's loans, and the owner's personal liabilities, linked and kept in step on repayment).
- **Contracts are now real** (`server/projects/contracts.ts`, table `app_contracts`): title, client, project, value, dates and terms; draft, sent, signed (with who signed), active, completed or terminated, in that order only; a signed contract is not edited; contracts ending soon or past their end date show on the overview. Audited.
- **Clients answer in their portal:** RFIs the company asks them, and questions they raise, are in the client portal.
- **Wording per company (new):** Studio > Wording lets a person who can configure projects choose the company's own words for project, deliverable, client, RFI and contract (starting points: Standard, Consulting, Software, Agency, then any word can be changed). The menu and the overview use them. Stored per company (`app_project_settings.terminology`), audited, reset with one click.
- **Where the sample Studio's other screens live now:** ownership and cap table are in Partners; commission settings are in Clients & sales (Commissions); workflow automation is in Budgets & ledger (Automations); the client portal is what the client sees when they sign in. Their sample versions remain only in the demo company.


## End-to-end journey check (2026-10-21)

`server/testing/journey.int.test.ts` runs one customer journey through the real API: quotation, client acceptance, project, smart and manual assignment, messages and chat, notifications, RFIs, a deliverable reviewed and delivered and accepted, reminders, invoice and payment, an expense claim, and a loan to a team member (with the borrower's personal liability). After each step it checks who was told and that people who should not see it cannot.

It found and fixed two real gaps:

- **Quotations told nobody.** Sending a quotation did not tell the client in the app, and a client accepting or declining did not tell the people who wrote it, approved it or own the lead. Both now do.
- **Reminders never fired when due.** A reminder was announced when created but nothing happened at its due time. A new scheduled check (`reminders`) now tells each addressed person who has not marked it done, once, when it falls due (in the app, and by email if email is on). It looks back 7 days only.

Follow-up (same day): the reminder email is now checked against a real mail server (the person who set it and the person it was addressed to each get exactly one), and the client portal is checked in a real browser: a quotation sent to the client shows in their portal, they accept it there, and the team is notified. The client's buttons now say "Accept quotation" and "Accept delivery" (both used to say just "Accept", which was ambiguous on a page showing both).

## Notifications: who receives what, and the inbox (2026-10-21)

- **Who receives a notice is now enforced in one place** (`notifyUsers`). A notice has an audience: staff (the default), client, or any. Staff notices never reach a client; client notices never reach staff (so finance does not receive client-portal notices); and only active members of that company receive anything. Client-facing sites (a new quotation, a delivery ready for review, a message from the team) say so explicitly; RFIs go to whoever asked or must answer.
- **Every portal has an inbox:** the employee portal, the client portal (new), and the Studio (new menu item "Inbox", with an unread count). Opening a notice takes you to the project, quotation, approval, expense, loan or RFI it is about.
- **The inbox is organised:** grouped under Today / Yesterday / Earlier this week / Older, with a chip per kind (Approvals, Projects & work, Messages, Sales, Money, Reminders, Security & access) showing how many are unread, an "Unread only" switch, and "Mark [kind] read" besides "Mark all read".
- Tested in `journey.int.test.ts` (finance and uninvolved staff receive none of the project, quotation, RFI or delivery notices; a client receives only client-facing ones; non-members receive nothing; one kind can be cleared alone) and in the browser (client portal inbox, Studio inbox and chips).

## Finance and the emergency fund (2026-10-21)

- **Cash & runway** (Studio > Money): per currency (never added together) the cash in the company's accounts, what clients owe and what is overdue, what the company has agreed to pay, loans outstanding, money in and out for each of the last three months (moves between your own accounts are not counted), and how many months the cash lasts at the recent rate. Real data (`server/finance/overview.ts`, finance rights only).
- **Emergency fund** (`server/reserve/`, tables `app_reserve_funds`, `app_reserve_drawdowns`): a real company account set aside as the safety net, with a target and a minimum measured in months of running cost (worked out from the last 90 days of money paid out, or a figure the company sets). The balance is that account's real balance.
  - **Money in** is a transfer from another account in the same currency, at once, posted to the ledger and the account histories.
  - **Money out** is an approval (request type `reserve_drawdown`, decided under the company's own policy); nothing moves until it is approved, the amount cannot be requested twice while pending, and the approved move is carried out once and recorded.
  - **A warning** goes to the people who manage finance, once a month, when the fund is below its target or below its minimum.
  - Shown on the Needs attention page too.
- Tested in `server/reserve/reserve.int.test.ts` (permissions, validation, status bands, deposits and ledger balance, two-approver drawdown, rejection, monthly warning without duplicates, company separation, the overview) and in the browser.
- Note for setup: a company needs an approval policy for `reserve_drawdown` before anyone can ask to use the fund, like every other approval type.

## Reports (2026-10-21)

`server/reports/routes.ts`, shown in Studio > Reports. Six reports on the real records: cash movements, what clients owe (ageing), expense claims, project delivery, RFIs, and contracts. Each needs the rights the underlying records need (finance reports: finance rights; project, RFI and contract reports: report, project or client rights); a client never sees them. Dates are checked (real dates, end not before start, at most about two years); moves between the company's own accounts are not counted as money in or out; each currency is totalled separately. Each report can be read on screen, printed or saved as a PDF from the print window, or downloaded as a CSV file. The CSV is spreadsheet-safe (text that starts with = + - @ is marked as plain text so it cannot run as a formula; commas, quotes and line breaks are escaped; opens correctly in Excel). Downloading a file is recorded in the audit trail (who, which report, which dates, how many rows); looking on screen is not. Tests: `server/reports/reports.int.test.ts` and browser checks.

## Services in quotations (2026-10-21)

A quotation line can now be priced from the service catalog (the "Price from the service catalog" choice on the draft-quotation form, and `serviceId` on the quotation API). The description and price default to the service's own and can be changed on the line; a line typed by hand works as before. The service must belong to the company, be active, and be priced in the quotation's currency (otherwise the line is refused with the reason). The link is kept when a draft is edited. When the accepted quotation becomes a project, the project templates of the services sold arrive with it (their tasks and deliverables, dated from the start), once each; a service with no template, or a template that cannot be applied, never undoes the conversion and is reported instead. Audited as `project.templates_from_quote`. Tests: `server/sales/catalogQuote.int.test.ts` and a browser check.

Housekeeping: the database files (`schema.sql`, the upgrade script) for the emergency fund and for this change were missing from the earlier commits for the emergency fund and reports; they are included now.
