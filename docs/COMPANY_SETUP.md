# Setting up a company

The system is not built for one line of business. Refay Management (the pre-construction estimating firm) is only a demo company used for testing; its sample screens belong to that demo entity alone and a company you register gets none of them. A new company starts **blank**: nothing about construction, farming, logistics or any other trade is created for it. Each company describes itself and names its own departments, services and rules.

## What happens when you register a company

1. **Name, legal structure, country and tax number.** The country sets the company's currency (the 12 countries listed in the form).
2. **Industry.** Choose the closest sector, and describe the business in your own words ("Boat building and repair"). The description is **required** when you choose *Other*, optional otherwise, up to 80 characters, and it is what the company is called everywhere in the app.
3. **Set up your company** (right after registering). Add the **departments** and **services** the company really has. The chips under each field are *suggestions for the chosen sector* that fill in the box for you to edit or ignore. Nothing is created unless you add it. You can skip this and do it later.
4. **Invite a partner** (optional).

The company's owner gets full rights. Roles and permissions are created from the standard set, and can be changed (Settings & Organization).

What is created automatically, besides roles: two default **loan eligibility policies** (employee and partner), because the loan workflow needs a rule to start from. They are ordinary settings; change them in the loans screen. **No departments, services, clients, leads, projects, templates or payment connections are created.**

## Everything a company can configure

| Area | Where | Notes |
|---|---|---|
| Company profile, industry description | registration | |
| Departments | Settings & Organization, or the setup step | Names, codes, managers; archive instead of delete |
| Roles and permissions | Settings & Organization | Custom roles; the role portal simulator previews them |
| Services, service categories, internal prices | Services & Templates | Archive instead of delete; prices are never shown to clients |
| Project templates (tasks and deliverables with day offsets) | Services & Templates | Applying one copies its items into a project |
| **Accepted file types** for project deliverables | Project Operations > Rules | Choose from groups (documents, images, archives, data files, drawings and models) or type extensions. Programs, scripts and pages that run in a browser (for example .exe, .bat, .js, .html, .svg) are **never** accepted. Without a choice, a standard list applies (office documents, images, archives, and drawing files) |
| Project start rule, working days, holidays, time zone | Project Operations > Rules | |
| Review standards, delivery and acceptance policy | Project Operations > Quality & delivery | |
| Approval policies (who approves what, by amount and type) | Approvals & Audit | |
| Commission policies | Sales portal > Commissions | None exist until a manager creates them |
| Leave allowances and carry-over | People & Access > Leave policies | A type without an allowance is not tracked |
| Payroll, advances, expense claims | their own screens | |
| Payment and bank connections | Payments & Bank Feeds | |
| Automations (reminders, escalations) | System Health / Automation settings | |

## What is still fixed in code

These are the same for every company today. They are candidates for becoming configurable if a company needs different ones:

- **Sectors** are a fixed list (Services, Construction Management, Agriculture, Logistics, Manufacturing, Other); the description makes any business expressible.
- **Countries** (and so currencies) are the 12 supported by the registration form. A company can still hold accounts and invoices in other currencies.
- **Legal structures** (LLC, corporation, partnership, sole proprietorship, other).
- **Leave types**: annual, sick, unpaid, other.
- **Sales pipeline stages**: new, qualified, discovery, proposal, negotiation, won, lost.
- **Project, task and deliverable statuses**, and the **pricing units** of a service (fixed, hour, day, item, unit).
- Quotation line items are free text; they do not yet pick from the service catalog.

## For developers

Do not add built-in lists of departments, services, categories or similar business content for a company. Where a default is genuinely needed, make it an ordinary editable setting for that company, create it only when a person asks for it, and say so here. The browser test (`scripts/browserSmoke.ts`, "register:" checks) and `server/settings/genericCompany.int.test.ts` fail if a new company starts with preset departments, services or other content.
