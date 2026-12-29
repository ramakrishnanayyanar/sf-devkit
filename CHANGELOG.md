# Changelog

Every SF DevKit release, newest first. Full notes for each release are in the `release-notes/` folder.
Each entry is marked **Added**, **Changed**, **Fixed** or **Security**. Dates are when the build was finished.

---

## 2.8.24 – 29 December 2026
- **Added:** Data Import: live ✅/❌ mapping with the columns still needed, Excel template, lookup by Name (Account.Name → AccountId), picklist / yes-no / date values fixed for you, recent imports with "Load failed rows".
- **Added:** Field access helper: Read only, Read & Edit or No access for many fields, profiles and permission sets at once.
- **Added:** Deploy fix list; sharing-rule record count before deploy; Error Explainer recent errors ("seen before"); Login as and SOQL from search; record Copy as JSON / WHERE / import row; Code Editor Find usages; flow checks for unconnected or empty decision outcomes.
- **Added:** Deploy preview lists missing custom objects/fields; Validation Rule Tester; Code Editor test class skeleton; record card Last changes; Access Studio "Who has this access?"; scheduled Data Export (daily / weekly).
- **Security:** Deleting 1,000+ records in production downloads a CSV backup first; no backup, no delete.
- Full notes: release-notes/SECURITY-RELEASE-2.8.24.md

## 2.8.23 – 29 December 2026
- **Fixed:** Data Import lists every object (FieldPermissions, ObjectPermissions…) and accepts an API name typed by hand.
- **Fixed:** Sharing Settings: sharing rules show as a tree grouped by criteria / record owner, one rule per line.
- **Added:** Data Import: API type (Enterprise, Tooling, or Metadata for Custom Metadata __mdt with Upsert / Delete Metadata), custom headers, numbered steps, and a "Columns your data needs" box that says which columns are required and why. Options moved under one fold.
- Full notes: release-notes/SECURITY-RELEASE-2.8.23.md

## 2.8.22 – 28 December 2026
- 2.8.21 was already published on the Chrome Web Store, so this round ships as 2.8.22. Full notes: release-notes/SECURITY-RELEASE-2.8.22.md

## 2.8.21 – 28 December 2026
- **Added:** On-page menu Quick tabs: Object (record type, owner, created/modified), Users (Login as, incognito), Query, Org. Smaller page button; menu fits small screens; search opens on the side.
- **Added:** Data Export: searchable multi-select field picker for objects with hundreds of fields, filter builder with AND / OR / custom logic, Run shows rows full width, readable dates, SOQL → Data Export button.
- **Added:** Sharing Settings: edit org-wide defaults; create, edit and delete sharing rules. Access Trace explains why a user can see a record.
- **Added:** Field Creator: Master-Detail type; Read only or Read & edit per profile and permission set.
- **Added:** Error Explainer: errors split with the stack folded, Ask AI, web search. The AI review box can be edited before sending.
- **Added:** Retirement Radar, duplicate merge for custom objects (all-or-nothing), My Changes with Restore / Undo links, Git pull/merge requests and GitLab, undo for Permission Manager and Bulk Assign, role picker on Home, delete old debug logs.
- **Changed:** Object describes cached for 30 minutes; session refresh and one retry on 401.
- **Security:** Optional host permission gitlab.com, asked only when used. Every write asks for confirmation (org name in production). Secrets are checked again in an edited AI question.
- Full notes: release-notes/SECURITY-RELEASE-2.8.21.md

## 2.8.20 – 22 December 2026
- **Added:** Deployed package download (zip + DEPLOYMENT.md), Push to Git and Deploy from Git (GitHub, metadata and SFDX source format), My Changes log, record-aware SOQL and Data Export, Org Backup reminder.
- **Changed:** Org Compare deploy to production unlocks only after a successful validation; Recycle Bin restore confirm lists triggers and records.
- **Fixed:** Permission Manager save with placeholder Ids; changes are read back after save.
- **Security:** Optional host permission api.github.com, asked only when used. Write callouts in Template & Callout Tester ask for the org name.
- Full notes: release-notes/SECURITY-RELEASE-2.8.20.md

## 2.8.19 – 19 December 2026
- **Added:** Code Editor for life after the Developer Console: open resource, New…, go to definition, outline, format, run selection, code suggestions for Apex, LWC, Aura, Visualforce and CSS, LWC/VF preview, run one test method.
- **Added:** Execute Anonymous: debug log returned with the run, run highlighted lines, snippets and history, AI fix next to errors.
- **Added:** Recycle Bin (restore, export, empty), Files & Attachments preview/rename/delete, Clone user, new trace flag dialog, live Debug Logs.
- **Added:** AI Assistant chat for any Salesforce question; Home release card.
- **Fixed:** "No debug log found" in Execute Anonymous; Permission Manager messages when a permission set gives no object access.
- Full notes: release-notes/SECURITY-RELEASE-2.8.19.md

## 2.8.18 – 15 December 2026
- **Changed:** Field Creator redesign: one card per field, only the settings each type uses, ranges and hints, status per field.
- **Added:** Field Creator: Rich Text, Auto Number and Formula fields; Unique, External ID, restricted/sorted picklists, lookup delete behaviour; import from CSV/Excel, export, example template.
- **Fixed:** Field Creator: optional lookups no longer default to "block deletion"; formula and auto number fields get read-only access; typing no longer lost while fields load.
- **Security:** No new permissions or hosts. Licensed under GPL-3.0 (LICENSE and TRADEMARK.md added).

## 2.8.17 – 12 December 2026
- **Added:** Apex Code Analyzer with six engines: PMD-style Apex rules (43), copy-paste detection, regex checks, LWC lint, vulnerable JS library detection, Flow Scanner. Pick what to scan; export to Excel, CSV, HTML, PDF.
- **Added:** Flow Visualizer: visual version compare, XML diff, debug log replay, field trace, where used, version timeline, documentation export, compare with another org.
- **Added:** New tools: Apex Dependencies, Sandbox Refresh Checklist, Privileged Access, Reports Cleanup, Release Notes, All Orgs.
- **Added:** Access Studio: Permission Manager (view and edit profiles, permission sets, groups, custom permissions) and Groups & Queues.
- **Added:** Data Export: progress card with Stop, and Bulk API 2.0 CSV export for large data. Delete matching records from SOQL results and Data Export.
- **Added:** SOQL: row selection with set field, delete, undelete; very long field lists are split automatically.
- **Added:** Data Import: check rows before saving, undo a run, duplicate-rule details.
- **Added:** Test Runner: select tests for recently changed Apex, flaky test detection. Org Health trend and Excel snapshot.
- **Changed:** Org Limits shows only numbers Salesforce shows in Setup.
- **Fixed:** Record Inspector clone with duplicate rules; Custom Settings list settings; Custom Settings rows on some orgs.
- **Security:** Uninstall feedback form opens on uninstall; it receives only the extension version and browser name. Bulk query jobs count as reads under the read-only production policy; Bulk ingest stays blocked.

## 2.8.16 – 10 December 2026
- **Added:** SOQL: all rows in pages, sort across every row, column stats (Analyze), query library with history, folders and team sharing.
- **Added:** Login History (logins, by user, not logged in; freeze or deactivate users), Record Compare across orgs, Evaluate formula with a record's values.
- **Added:** Org Compare shows who changed each component and when. Query Builder tabs for fields, parents and related lists.
- **Changed:** Record Inspector redesign.
- **Fixed:** FIELDS(ALL) queries without LIMIT; "Up to" limit ignored with a query LIMIT; menu and Query Builder overlap.
- **Security:** No new permissions, hosts or remote code.

## 2.8.15 – 9 December 2026
- **Added:** SOQL column filters (text, picklist, number, date, checkbox) and a three-column SOQL Query Builder.
- **Added:** New tools: Automation Control (turn validation rules, flows and triggers on/off with rollback, save order), Field Creator, Files & Attachments, Multi-Object Load, Flow Cleanup, Custom Settings, Sharing Settings, Bulk Assign, License Usage.
- **Added:** Data Import with Bulk API 2.0 for big loads. Package Builder: add to change set. Event Monitor: publish a test event.
- **Changed:** Org-wide Search with many more sources and "Where used". New look for Record Inspector, Bug Report (markup and blur), Org Compare and Data Cleanup.
- **Security:** Every change goes through the production lock and company policies.

## 2.8.14 – 7 December 2026
- **Added:** Home page, recent tools, icon-only menu, coloured org strip (production/sandbox/developer), keyboard shortcuts, table column controls, record quick view.
- **Added:** SOQL "Up to" row limit. Setup Audit Trail filters and risk tags. Data Cleanup (duplicates, merge, mass update) with automatic backup CSV.
- **Added:** Firefox build.
- **Security:** Production lock setting (off, read-only, block). New company policies `nonProductionOnly` and `allowedOrgIds`. Users can make policy stricter, never weaker.

## 2.8.13 – 5 December 2026
- **Fixed:** Access Checker opened from a record left the object empty.

## 2.8.12 – 5 December 2026
- **Added:** Page Explorer: pick object and page, view as another user, assignment matrix, unused pages, compare pages, "Why can't I see a field?". Read-only.

## 2.8.11 – 5 December 2026
- **Changed:** Kit menu: "Hide everywhere" removed; "Hide on this page" stays.

## 2.8.10 – 5 December 2026
- **Fixed:** Kit menu on console tabs: Query record and Page Explorer were missing.

## 2.8.9 – 5 December 2026
- **Changed:** Page Explorer is faster and lists the actions Salesforce really shows.
- **Fixed:** Page Explorer no longer stops when object metadata can't be read.

## 2.8.8 – 5 December 2026
- **Fixed:** Access Checker error for some permission set assignments.

## 2.8.7 – 5 December 2026
- **Added:** Page Explorer: which Lightning page you see and why, every assignment, actions, components and Dynamic Forms filters.

## 2.8.6 – 5 December 2026
- **Fixed:** User Access Summary opened empty from Kit or the menu.

## 2.8.5 – 5 December 2026
- **Added:** Kit: "Edit this in Code Editor" on Setup pages that show code.

## 2.8.4 – 5 December 2026
- **Fixed:** "Who can see this record?" opened Access Checker with an empty user.

## 2.8.3 – 5 December 2026
- **Added:** Kit menu record actions. Where Is This Used: autocomplete, more types, both directions.
- **Fixed:** Standard fields and custom-suffix fields not found in Where Is This Used.

## 2.8.2 – 5 December 2026
- **Fixed:** Field API names on newer Lightning record pages.

## 2.8.1 – 5 December 2026
- **Added:** "Kit", the floating helper on Salesforce pages, with a quick menu.
- **Fixed:** Buttons on already-open pages after an update now ask to refresh.

## 2.8.0 – 5 December 2026
- **Added:** Bug Report (Alt+Shift+B), Test Data Generator (sandboxes and developer orgs only), Page speed, Walkthrough guides.
- **Changed:** Data Import switches to Update when data has Ids and groups failures by error.
- **Security:** `activeTab` permission, used only for bug report screenshots of the Salesforce tab. Screenshots stay in session storage and are never sent anywhere.

## 2.7.3 – December 2026
- **Added:** User Access Summary, compare two users, add/remove group and queue membership, debug logs for any user.
- **Security:** New inputs validated and escaped; writes need confirmation and follow the read-only production policy.

## 2.7.2 – December 2026
- **Added:** Menu workspaces (All / Dev / Admin). Users: "not logged in 90+ days" filter.
- **Security:** Metadata API and streaming calls use the strict same-org URL check with redirects off. Company policy `requireAIPreview`.

## 2.7.1 – December 2026
- **Security:** All Salesforce requests checked to go only to the same org over HTTPS; redirects never carry the session.
- **Security:** AI prompts containing secrets are blocked. AI API keys kept only for the browser session.
- **Security:** Scheduled Quick Deploy to production needs the org name typed. Security regression tests added.

## 2.7.0 – 4 December 2026
- **Security:** Company policies `disableAI` and `readOnlyProduction`. CSV and Excel exports protected against formula injection.
- **Changed:** Uncaught errors show a message instead of failing silently.

## 2.6.x – 30 November – 3 December 2026
- **Added:** Test Runner uncovered lines, Apex Code Analyzer drill-down, Custom Metadata copy.
- **Changed:** Data Import and Data Export follow the Salesforce Inspector flow. package.xml Builder with Retrieve Metadata. Schema Studio shows only picked objects.
- **Fixed:** Agentforce Tester prompt template inputs, Event Monitor CDC message, Field Usage speed and errors.

## 2.0 – 2.5 – November 2026
- **Added:** AI Assistant with your own key (Claude, ChatGPT, Gemini), Code Coverage, Org Compare, Field Usage, Schema Studio, Access Studio, Formula Editor, Flow viewer, Where-Used, org-wide search, saved queries, Copy to Excel, multi-org switcher.
- **Added:** Microsoft Edge release (24 November 2026).

## 1.2.0 – 20 November 2026
- **Added:** First public release on the Chrome Web Store: deployment history and reports, package download, Validate and Quick Deploy, SOQL and Tooling queries, deployment error explainer.
