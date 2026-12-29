# SF DevKit 2.8.24

## Data Import
- **Live mapping check:** each column shows ✅ (mapped), ➖ (skipped) or ❌ (unknown field). A box above the mapping lists the columns the action still needs, as you type.
- **Template (Excel):** after you pick the object and action, download a sheet with exactly the columns your data needs.
- **Lookup by Name:** map a column to `Account.Name` (any Relationship.Field) and the parent Id is found for you. A row whose value matches no record, or more than one, is marked Failed with the reason and is not sent. Lookups that point to several object types (such as Owner) still need the Id.
- **Values fixed for you:** picklist values in any case or by their label become the exact value; multi-select accepts `;` or `,`; Yes/No, Y/N, 1/0, X count as true/false; Excel-style dates as before.
- **Field access helper (🔐):** pick an object, its fields, profiles and permission sets, and Read only, Read & Edit or No access. Existing FieldPermissions are updated, missing ones are added, "No access" removes them. Read-only fields (formula, auto number…) get Read only.
- **Recent imports (🕘):** the last 10 runs with object, action, rows, succeeded and failed. "Load failed rows" puts the failed rows back in the box to fix and run again.
- **Production safety:** deleting 1,000 or more records in production first downloads a CSV backup of every field of those records. If the backup cannot be made, nothing is deleted.

## Other tools
- **Deploy:** a failed deploy or validation now starts with a 🧰 Fix list: every failing component and test, its line, what the error means in plain words, and an Open link to the file. 📋 Copy all copies every problem as text.
- **Sharing Settings:** 🔢 How many records match? counts the records a new criteria rule would share, before you deploy it.
- **Error Explainer:** 🕘 Recent errors keeps the last 20 errors you explained (this browser only), and a repeat says you have seen it before and when.
- **Search (Ctrl+Shift+K):** type a user's name for **Login as** (or Login as in an incognito window); type a `SELECT … FROM …` query to run it in SOQL or open it in Data Export.
- **On-page menu, record card:** Copy as JSON (every field), as a `WHERE Id` query, or as an import row (header and values of the fields you can set).
- **Code Editor:** 🔗 Find usages opens Where Is This Used? for the open class, trigger, page or component.
- **Flow Visualizer:** two new checks: a decision outcome that is not connected (the flow ends there), and an outcome with no conditions.

## New in this round
- **Deploy preview: missing dependencies.** The preview now reads the Apex, triggers, flows and LWC in the zip and lists custom objects and fields they use that are neither in the zip nor in the target org, so you fix the package before the deploy fails.
- **🛡 Validation Rule Tester (new tool).** Type a record Id (or paste its URL) and the changes to try. The record is saved for real and rolled back, and you see which validation rule, required field, trigger or flow would block the save, with every active rule marked ✅ or ❌. Nothing is kept.
- **Code Editor: 🧪 Make test class.** For any non-test Apex class: an @isTest class with @TestSetup and one test per public method with sample arguments, ready for your asserts. Copy it, or create it in the org.
- **On-page record card: 🕘 Last changes.** The last 5 tracked field changes (who, when, old → new) without leaving the page.
- **Access Studio: Who has this access?** Any system permission, object access (Read … Modify All) or field access (Read / Edit): every active user who has it, and the profile, permission set or group that gives it. CSV download.
- **⏰ Scheduled Data Export.** Run a saved export every day or week. When it is due and you are logged in to the org, SF DevKit opens a background tab, saves the CSV or Excel file to Downloads, and closes the tab.

## Security and privacy
- No new permissions or hosts. Lookups and the sharing-rule count are read-only queries to your own org. Login as from search uses the same checks as the Users tab.
- Recent errors keep the error text in this browser only; Clear removes them.
- Scheduled exports use the alarms permission the extension already has (no new permission). They run only while you are logged in to that org, and only export; a schedule can be removed at any time.
- The Validation Rule Tester and the Test run roll back everything they save.
- Recent imports keep counts, and up to 500 failed rows per run, in this browser only (chrome.storage.local). Clear history removes them.
- The Field access helper and every import still ask for confirmation first (org name typed in production).
