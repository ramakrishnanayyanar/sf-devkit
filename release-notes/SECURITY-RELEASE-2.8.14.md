# SF DevKit 2.8.14 (next release after published 2.8.13)

Look:
- Wood sidebar with orange accent, rounded cards with soft shadows, smooth light/dark switch. The sidebar follows the theme (maple in light, walnut in dark).
- The Kit menu on Salesforce pages uses the same look and follows the theme setting.
- Motion is turned off for users who ask for reduced motion.

Easier to find things:
- New Home page (opens first): org health cards (API calls, data and file storage, failed async jobs, last deployment), your tools (pinned, most used), and records you viewed last in Salesforce.
- Menu: Home link, "Recent" (last 5 tools), Favourites (☆), and a narrow icons-only mode (⇤).
- Coloured strip at the top: red = production, blue = sandbox, green = developer org.
- Press ? for keyboard shortcuts.
- Every results table: show/hide columns, compact/comfortable rows, drag a column edge to resize. Headers stay on top while scrolling.
- Click any record Id → Quick view: the record's fields in a side panel without leaving the table.
- Loading shows placeholder rows; empty results show a short, friendlier message.
- Orange logo and Kit mascot, matching the new look.
- Data Cleanup: a backup CSV downloads before every mass update (old values, ready for Data Import) and before every merge (all groups).

SOQL editor:
- New "Up to" row limit next to Run: 50,000 (default), 200,000, 500,000 or all rows. The choice is remembered. The table still shows the first 2,000 rows; CSV and Excel exports include every fetched row. When a query stops at the limit, the message says how to get the rest. (Feedback from a user.)

Setup Audit Trail:
- Filters run in Salesforce: last 1/7/30/90/180 days or a custom date range, changed-by user, setup section, Login-as changes only.
- Search box and risk filter: Access, Security, Users, Code, Data, or "access, security & users only".
- Summary cards, changes per day (click a bar for that day), counts by user and by section (click to drill in).
- Each change tagged with its risk area; Login-as shown under the user. CSV export of what is shown.

Data Cleanup (new tool, Data group):
- Find duplicates on any object: match on up to 3 fields, each with a rule (exact, company name ignoring Inc/LLC/Ltd, name, email, phone digits, email/website domain). Optional SOQL filter; scans up to 100,000 records.
- Pick the record to keep (oldest, most recently changed, most fields filled, or by hand), export the groups to CSV.
- Merge selected groups for Account, Contact, Lead and Case (anonymous Apex Database.merge, 2 records per call, each merge tried on its own). Afterwards it checks which records are really gone and reports any that failed. Merged records go to the Recycle Bin.
- Mass update: set one field on up to 10,000 records matching a SOQL filter, with a preview first and an errors CSV.
- All writes ask for confirmation (in production the org name must be typed) and are blocked by the read-only production policy.

Production lock and company policy:
- New Settings item (Ctrl+K → "Production lock"): Off, Read-only in production, or Block production orgs. Read-only allows reading, queries, exports and check-only validation but no saves, deletes, deploys or anonymous Apex. Block refuses production orgs entirely; sandboxes and developer orgs are not affected.
- New company (managed) policies for IT admins: nonProductionOnly (refuse production orgs, users cannot turn it off) and allowedOrgIds (work only in listed org IDs). Existing readOnlyProduction, disableAI, requireAIPreview unchanged.
- Users can only make the company policy stricter, never weaker. The lock is enforced in the app, the in-page navigator/API-name lookups and scheduled quick deploys.

Firefox:
- Firefox build from the same code: event-page background, gecko id, data collection declared as none. The optional AI assistant asks Firefox's consent before sending page content to the provider the user picks.
- Field API names: shadow DOM lookup falls back to Firefox's own property.

No new permissions.
