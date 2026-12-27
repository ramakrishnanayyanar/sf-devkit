# SF DevKit 2.8.21

- 🐙 Push to Git › Open a pull request: commit to a new branch (deploy-<org>-<time>) and open a PR (GitHub) or merge request (GitLab) into the chosen branch, with DEPLOYMENT.md as the description. Branch names with "/" now work.
- 🐙 Deploy from Git › changed since: the commit messages go into DEPLOYMENT.md ("From Git", "What changed") when the deployed package is downloaded or pushed.
- 🐙 Deploy from Git › "Also delete in the org what was deleted in Git" (off by default): adds destructiveChangesPost.xml for components whose every file was removed (a file removed from a component that still exists is a change, not a delete). The deploy screen shows the list in red before anything runs.
- 🐙 GitLab (gitlab.com) for Push to Git and Deploy from Git, from this browser with a token. Manifest: optional host permission https://gitlab.com/* (asked only when used).
- Permission Manager: ↩ Undo these permission changes, after a save (system, object and field permissions go back to what they were before the save).
- Bulk Assign: ↩ Undo after a run (removes what was added, adds back what was removed, gives users their old profile/role back).
- Home: "I mostly work as" Admin / Developer / Release manager picks the starting tools on Home (your favourites and most used tools still come first).
- Fix: help paragraphs with code or links inside (Push to Git setup note and others) no longer break into columns. My Changes shows tool names instead of ids.
- ⚡ Faster on big orgs: object describes (schema only, no record data) are kept in this browser's IndexedDB for 30 minutes, so tools open without asking Salesforce again; ⟳ (re-detect orgs) clears them.
- 🔄 Session expired: when Salesforce answers 401, SF DevKit takes the org's current session from the browser and retries the call once, instead of failing (after logging in again, or a new session in another tab).
- Debug Logs: 🧹 Delete old logs… deletes everyone's debug logs older than the days you choose (2,000 per click), with the org-name confirmation in production; listed in My Changes.
- 🛎 Retirement Radar (new tool, Org): read-only scan for what Salesforce is retiring: OAuth Username-Password flow logins (last 30 days, by connected app), Salesforce to Salesforce connections, standard-volume platform events, Workflow Rules and Process Builder, Apex at API v30 or earlier; each with what to do.
- Home › release card: links to the org's Release Updates page and to the Retirement Radar.
- Data Cleanup › Find & merge duplicates: each record shows its related records (Contacts, Opportunities, Cases, Tasks, custom child objects …, up to 15 kinds), each group says what moves to the kept record, the merge confirmation lists it, and after the merge the kept records' related records are read back and shown.
- Sharing Settings: ✏️ Edit defaults: change the internal and external organization-wide defaults per object (only the values the object allows; external never wider than internal; objects that follow a parent stay read-only), then 💾 Save with the org-name confirmation: standard objects by a small Metadata deploy of just the sharing settings, custom objects through the Tooling API; failures listed per object; listed in My Changes.
- Sharing Settings › after Save: the new values show at once, marked ⏳ recalculating, and the page reads Salesforce again every 5 seconds (up to 2 minutes) until it shows them (Salesforce reports the new default only after its sharing recalculation).

### More in 2.8.21
- Sharing rules: create (form or XML), edit (retrieved XML), delete (destructive deploy). Every write asks for the org name.
- Custom-object duplicate merge: child lookups move to the kept record, then duplicates are deleted. One Apex batch is all-or-nothing (savepoint + rollback), so a failed move never lets a cascade delete remove children. Files, notes and attachments are not moved.
- Retirement Radar: old API versions in Visualforce, Aura and Flows; certificates expiring within 60 days; Classic email templates (info only). Read-only.
- My Changes: ♻️ Restore / ↩ Undo in tool links. The log now stores the tool's tab id.
- Access Trace: per-record "why" (owner, role hierarchy, OWD, share rows with RowCause through the user's groups and role groups). Read-only. Nested groups are not followed.
