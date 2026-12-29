# SF DevKit 2.8.24

## Data Import
- **Live mapping check:** each column shows ✅ (mapped), ➖ (skipped) or ❌ (unknown field). A box above the mapping lists the columns the action still needs, as you type.
- **Template (Excel):** after you pick the object and action, download a sheet with exactly the columns your data needs.
- **Lookup by Name:** map a column to `Account.Name` (any Relationship.Field) and the parent Id is found for you. A row whose value matches no record, or more than one, is marked Failed with the reason and is not sent. Lookups that point to several object types (such as Owner) still need the Id.
- **Values fixed for you:** picklist values in any case or by their label become the exact value; multi-select accepts `;` or `,`; Yes/No, Y/N, 1/0, X count as true/false; Excel-style dates as before.
- **Field access helper (🔐):** pick an object, its fields, profiles and permission sets, and Read only, Read & Edit or No access. Existing FieldPermissions are updated, missing ones are added, "No access" removes them. Read-only fields (formula, auto number…) get Read only.
- **Recent imports (🕘):** the last 10 runs with object, action, rows, succeeded and failed. "Load failed rows" puts the failed rows back in the box to fix and run again.
- **Production safety:** deleting 1,000 or more records in production first downloads a CSV backup of every field of those records. If the backup cannot be made, nothing is deleted.

## Security and privacy
- No new permissions or hosts. Lookups are read-only queries to your own org.
- Recent imports keep counts, and up to 500 failed rows per run, in this browser only (chrome.storage.local). Clear history removes them.
- The Field access helper and every import still ask for confirmation first (org name typed in production).
