# SF DevKit 2.8.0 – Bug Report, Test Data Generator, Page Speed, Walkthrough Guides

## New
- 🐞 Bug Report: press Alt+Shift+B on any Salesforce page (or Ctrl+Shift+K → "Report a bug"). Screenshot, page, record (with its name), error messages shown on the page, org, user, profile, role, browser and the errors from your latest debug log, ready to copy for Slack/Teams, Jira or email. Copy or download the screenshot, download the log. If no screenshot could be taken, paste one.
- 🧪 Test Data Generator (sandboxes and developer orgs only): realistic records for any object; required fields, picklists including dependent ones, lookups to existing records, record types; Auto / Fixed / Skip per field; failures grouped by reason; delete everything you created with one click.
- ⏱ Page speed (Ctrl+Shift+K → "Page speed"): time for the Lightning page to settle, network and Apex calls, components, related lists, iframes, slowest requests, and tips. "Reload & measure" for a clean run.
- 📘 Walkthrough guides: record step-by-step guides on any page (Ctrl+Shift+K → "Record a walkthrough guide"), play them from the 📘 button, and share them as JSON files from the new Walkthrough Guides tab.
- Data Import: switches to Update when your pasted data has record Ids, marks the Id column, shows result columns first, and groups failed rows by error with the spreadsheet row numbers.

## Permissions
- Added `activeTab` (no install warning) and the Alt+Shift+B shortcut, used only to take the bug report screenshot of the Salesforce tab you are on.

## Security review
- Screenshots are taken only for Salesforce tabs, kept in session storage (not readable by web pages), and never sent anywhere.
- Page details from the content script are checked and trimmed in the background worker (record Id format, lengths).
- Imported guide files are validated: page pattern format, tag names, text lengths, at most 50 steps; guide text is shown with textContent only.
- Test data cannot be created in production; inserts and deletes ask for confirmation and follow the company policies.
- All new screen text is escaped; no new outside services.

## Validation
`node --experimental-default-type=module --test tests/*.test.js` → 14 tests pass.
