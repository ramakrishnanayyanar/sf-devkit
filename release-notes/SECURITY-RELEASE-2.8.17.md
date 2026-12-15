# SF DevKit 2.8.17 — release notes

## Apex Code Analyzer: six engines, like Salesforce Code Analyzer
- PMD-style Apex rules: 43 rules in 7 categories (Security, Performance, BestPractices, Design, ErrorProne, CodeStyle, Documentation), named after the PMD rules they follow: SOQL injection, insecure endpoints, hard-coded crypto keys, open redirects, URL-parameter XSS, dangerous methods, DML in constructors, email/callout/publish in loops, describe in loops, unbounded queries, test runAs and assert messages, global modifier, long/complex methods, deep nesting, too many parameters/fields, empty blocks, Trigger.new[0], equals without hashCode, naming, braces, ApexDoc, plus the earlier SOQL/DML-in-loop, sharing, SeeAllData and Id checks.
- CPD: finds blocks of 12+ lines copied between Apex files.
- Regex: trailing whitespace, TODO/FIXME, API version below 50, terms with implicit bias, getHeapSize in loops.
- ESLint (LWC): console, debugger, eval, innerHTML, document.querySelector, timers, == / !=, var, assigning to @api properties.
- RetireJS: JavaScript static resources with vulnerable or end-of-life jQuery, jQuery UI, Lodash, Underscore, Moment, Bootstrap, Handlebars, DOMPurify, AngularJS.
- Flow Scanner: the Flow Visualizer checks run over every active flow (first 300).
- Pick engines (remembered), filter results by engine, category and severity; CSV and report include engine and category. Salesforce Graph Engine is not included (it needs a Java server).

## Flow Visualizer: visual version compare
- ⇆ Latest vs previous, or compare with any version.
- Side by side: both versions drawn next to each other, scrolling together. New elements green (NEW), removed red (GONE), edited orange (EDIT); new connectors thick green, removed ones dashed red. Click an element to see each property before and after.
- Changes list: every change with Before / After, including outcomes and conditions in plain words, connectors and flow settings (API version, trigger, entry conditions…).

## Security
- No new permissions or hosts. Static resources are read through the org's own REST API; everything is checked in the browser.

## Code Analyzer: pick what to scan, and exports
- New 3-column picker: choose Apex classes, triggers, Lightning Web Components, flows and JS static resources one by one (search, tick all shown), then "Scan N selected". "Scan everything" still scans all in scope.
- Each issue shows its metadata Type (Class, Trigger, LWC, Flow, Static resource), name, and line. Flow issues show the element name. New Type filter.
- Exports: Excel, CSV, HTML report, and PDF (the browser's Save as PDF from the print dialog).
- Read-only: scans use SOQL/Tooling queries only; nothing is written to the org.

## Flow compare fixes
- A fault path that ends now shows as its own red dashed "Fault" line to an End box. Before, it was hidden under the main path's End.
- End markers are no longer marked NEW/GONE, and "goes to End" vs "no connector" is not counted as a change (both end the path).
- New "🧾 XML diff" view: both versions as Flow XML (.flow-meta.xml), line by line, with downloads. Element positions are left out.

## Flow Visualizer additions
- 🐞 Replay a debug log: pick a recent log (or paste one); the path the run took is drawn in blue with step numbers, the failing element in red, plus decision outcomes and values set. Reads ApexLog only.
- 🔍 Trace a field / variable: highlights every element that sets or reads it.
- 🔗 Where used: what the flow uses (subflows, Apex/actions, objects, fields) and what uses it (MetadataComponentDependency).
- 🕒 Version timeline: every version with date, user, description and change counts against the version before; one-click compare.
- 📄 Document: steps in plain English, variables, uses and issues; HTML, PDF, Markdown (with Mermaid). Optional ✨ AI summary sends only the step list to the AI the user set up.
- 🌐 Compare with another org: the same flow in another org you are logged in to, using the visual compare.
- 🎯 Focus, ⊟ Collapse and a minimap for big flows.
- 🩺 Health of all flows (Excel/CSV) and 🧭 Order of execution per object (flows with Trigger Order, Apex triggers, validation rules).
- All read-only: nothing is written to the org.

## Improvements to existing tools
- Code Analyzer: ✏️ on each issue opens the Code Editor at that line.
- Debug Logs: 🌊 button for each flow in the log opens the Flow Visualizer and replays the run.
- Deploy: code check of the Apex in the zip (Code Analyzer rules) before you validate; a warning, not a block.
- Org Health: score trend (one per day, last 30, kept in this browser) and ⬇ Org snapshot (Excel, one sheet per area: checks, limits, licenses, active users, flows, Apex classes, sharing defaults, record counts). Excel writer now supports several sheets.
- Test Runner: 🎯 select the tests for Apex changed in the last 1/3/7/30 days (from earlier coverage and test names); 🎲 flaky tests (passed and failed in the last 10 runs, kept in this browser).
- Data Import: 🔍 Check rows first (required fields, lengths, numbers, dates, emails, Ids, restricted picklists; nothing saved) and ↩ Undo this run (deletes inserted records, writes back old values after an update — values are read before the update, up to 10,000 rows — or undeletes deleted records). Undo asks for confirmation like every other write.

## Record Inspector: Clone and duplicate rules
- A clone always matches the original, so duplicate rules fired (DUPLICATES_DETECTED) and nothing was saved. Now: if the rule is set to Alert, you are asked and the copy is saved with the duplicate-rule header (allowSave=true). If the rule is set to Block, you are asked for a new Name (or LastName/Email) for the copy and it is saved with that.

## New tools
- 🕸 Apex Dependencies: what uses a class or trigger and what it uses (MetadataComponentDependency), as a graph; click to move; CSV/SVG. Read-only.
- 🧰 Sandbox Refresh Checklist: ".invalid" user emails (fix selected), scheduled jobs (abort selected via System.abortJob), named credentials and remote sites that may point to production, manual steps with Setup links (ticks kept in this browser). Warns if the org is not a sandbox. Both fixes ask for confirmation.
- 🔑 Privileged Access: active users with Modify All Data, View All Data, Manage Users, Author Apex and other powerful permissions, and the profile or permission set that gives each; permission sets assigned to nobody; Excel. Read-only.
- 🗑 Reports Cleanup: reports not run in 3–24 months, dashboards running as inactive users or not opened, empty folders; delete selected reports (Recycle Bin, asks first); Excel.
- 📝 Release Notes: components changed between two dates (classes, triggers, flows, LWC, pages, objects, fields, validation rules, permission sets) with who; Markdown/Excel; optional AI summary sends only component names.
- 🌐 All Orgs: every logged-in org side by side (type, storage, API use, last deployment, last health score).
- Test Data Generator: 🧩 Apex test factory class for the object and its required-lookup parents.

## Uninstall feedback form
- background.js calls chrome.runtime.setUninstallURL with a Jotform feedback form (https://form.jotform.com/263458109157058). The URL carries only the extension version and the browser name (Chrome/Edge/Firefox) — no org, user or usage data. No new permission.

## Data Import: duplicate-rule details
- DUPLICATES_DETECTED rows now show the rule name, whether it is Alert or Block, and the matching record Ids when Salesforce returns them; a panel lists the object's active duplicate rules (read-only query), links the matching records, explains Alert vs Block, and offers "Retry failed, saving duplicates anyway" (same duplicate-rule header as the existing checkbox).
- "Check rows first" warns when Insert is used on rows that already have a record Id.

## Access Studio: Permission Manager and Groups & Queues (new sub-tabs)
- Permission Manager: switch All / Profiles / Permission Sets / Permission Set Groups / Custom Permissions, searchable list.
  - What it allows: object access, field access (per object, All Read / All Edit), user & system permissions, apps / Apex classes / Visualforce pages / custom permissions / connected apps, tab settings (view), record types (visible + profile default), page layout assignments and login IP ranges (profiles).
  - Edit… only for custom profiles and custom unmanaged permission sets (standard profiles, managed sets and group aggregates are read-only; Edit is disabled with the reason, also when the user lacks Manage Profiles and Permission Sets). Dependencies are kept valid (Edit needs Read, Modify All needs View All + Edit + Delete, field Edit needs Read). Changes stay pending (outlined) until Save; Save continues past failures and lists them.
  - Assigned users (remove; profiles: move users to another profile), Assign to users (search by name/username, profile, role, public group; optional expiry date), Permission sets in group (add/remove components).
  - Custom permissions: Given by (grant/revoke via SetupEntityAccess) and Users (who has it and through what).
  - + New permission set, permission set group or custom permission (Metadata API createMetadata), optionally granting the new custom permission at once.
  - Record types, layouts and login IP ranges are read with readMetadata and saved with updateMetadata containing only those settings.
- Groups & Queues: public groups and queues with members (users, groups, roles, roles and subordinates), queue objects, add/remove members, "Who is in it" expanding nested groups and role hierarchies (cycles marked).
- Every change in these two sub-tabs asks for the org name to be typed, in every org (confirmWrite typeName option).

## SOQL: very long field lists (HTTP 431)
- A query whose URL would be too long (e.g. hundreds of fields) is split into several queries: the first runs as written with part of the fields, the rest are read with WHERE Id IN (…) in batches of 200, and rows are joined by Id. Only plain field lists are split (no subqueries, functions or GROUP BY). Applies to every tool that queries.

## Custom Settings: list settings shown as hierarchy
- List custom settings also have a SetupOwnerId field, so they were treated as hierarchy settings and their rows were not shown. The type now comes from the setting's metadata (customSettingsType, Tooling API); without access to that, a required Name field means List.

## Data Export: progress
- Export shows a progress card: step (reading records / reading more fields part k of n / building the file), bar with %, rows done, rows per second, time left, elapsed time, and a Stop button (AbortSignal passed to conn.query; nothing is downloaded when stopped). The finish message shows rows × columns, file name and time.

## Data Export: ⚡ Bulk CSV (large)
- New button runs the query as a Bulk API 2.0 query job (POST /jobs/query; queryAll when "Include deleted" is ticked), polls it, and downloads the CSV in pages of 50,000 rows (Sforce-Locator). In Chrome/Edge the file is written straight to disk (File System Access save picker), so rows are not held in memory; Firefox gathers the pages and downloads at the end. UTF-8 BOM for Excel. Stop aborts the Salesforce job (PATCH state Aborted) and discards the file.
- The production read-only policy treats Bulk API query jobs (/jobs/query create and abort) as reads; ingest jobs are still blocked.
- Normal exports over 50,000 rows show a hint to use Bulk CSV.
- Custom Settings: rows are read without the polymorphic SetupOwner relationship (it returned no rows on some orgs); owner names come from Profile/User lookups and rows are sorted Org → Profile → User in the browser. An empty list now says that Protected (managed) settings are not returned by the API.

## Faster exports and delete buttons
- Data Export counts the rows first (SELECT COUNT()). CSV exports over 10,000 rows (or over 2,000 with a very long field list) and Excel exports over 100,000 rows offer "⚡ Export CSV with Bulk API" (a click is needed so Chrome can open the save dialog); "Export the normal way anyway" is still available. Bulk downloads use 100,000-row pages when writing straight to disk.
- Split queries (very long field lists) read the extra field groups 4 requests at a time instead of one by one.
- 🗑 Delete in SOQL results (the rows shown after filters; needs the Id column; not for Tooling) and 🗑 Delete matching in Data Export (every record the query's WHERE/LIMIT matches, up to 50,000; bigger deletes point to Data Import's Bulk path). Both ask for the org name in every org, show progress with Stop, list failures with a CSV download, and send records to the Recycle Bin (sObject Collections DELETE, 200 per call, 4 at a time).
- Custom Settings: "Applies to" column shows again (the table hid it because the rows had no value under that key); each value has ⧉ Clone (new value prefilled with its fields; pick another org/profile/user, or a new Name for list settings) and ↗ to open it in Salesforce.

## SOQL: row selection, progress and smarter export
- Checkbox column on results (header ticks the page; Shift+click ticks a range; selection kept across pages, sort and filters). A selection bar offers Select all / Clear / Invert, ✏️ Set a field (adds pending edits you review, save and undo), 🗑 Delete, ♻ Undelete (queryAll rows with IsDeleted=true), CSV/Excel of the selection, Copy Ids, Open (up to 10).
- Every delete, update and undelete asks for the org name. The toolbar 🗑 Delete uses the ticked rows, or every row shown when none are ticked.
- Running a query shows a progress card (rows fetched of total, rows/s, time left, ⏹ Stop).
- ⬇ CSV / Excel: when the query matched more rows than were fetched, a dialog shows the counts and offers ⚡ Bulk CSV of every row (Bulk API 2.0, with progress and Stop); Excel over 100k rows suggests CSV. Tooling, subquery and GROUP BY queries are never sent to the Bulk API.
- The progress card is now shared with Data Export (js/progresscard.js).

## Org Limits: only numbers Salesforce shows in Setup
- Apex code (characters): read from Setup → Apex Classes (GET /01p with the browser's own Salesforce sign-in; read-only). Shown only when that page can be read.
- Custom fields per object: Max and Remaining from Tooling EntityLimit (Type = CustomFields), the same numbers as Object Manager → Object Limits, so raised limits show correctly.
- Removed every "worked out" row (edition-based custom object / field maximums and the Apex estimate), because they could be wrong. Rows from Setup are marked "✓ from Setup".
- Data Export: clicking Export Excel / CSV / Bulk / Delete while another export is running now says so (toast) instead of doing nothing.
- Data Export: counting shows a "Counting matching rows…" card with Stop and blocks other clicks; the size (rows × fields = cells, estimated browser memory) is shown before exporting. Exports too big for the browser (over ~1.5 GB, or Excel over ~5M cells) are not started and point to ⚡ Bulk CSV. Out-of-memory errors get a clear message. The Bulk job card shows the job Id and expected rows; a 0-row Bulk result says so.
- Org Limits: Setup numbers (Apex code, custom fields per object) in their own "From Setup" table above the /limits table; no duplicate rows when Refresh is clicked again or an object matches twice.
- Org Limits: From Setup lists every object with custom fields (was the top 15).
