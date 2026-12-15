# SF DevKit 2.8.16 — release notes

## SOQL Query: see every row inside the editor
- Results are no longer cut at 2,000 rows. All fetched rows (up to the "Up to" limit, or All rows) open in pages.
- Pager: first / prev / next / last, jump to page, rows per page (100–5,000, remembered).
- Click a column header to sort **all** rows (not just the page on screen); click again for descending, click # to clear.
- Search box, column filters, CSV / Excel / copy now work on the full sorted + filtered set.
- 📊 Analyze: per column — filled, blank, distinct, sum / average / min / max, top 15 values with bars; "Filter" on a value narrows the grid.

## SOQL Query: query library (history + saved queries)
- 📂 Query library with two tabs.
- History (last 300 runs): each run keeps object, rows returned, time taken, date, org and run count. Filter by object, rows (0 / 1–100 / 101–2,000 / more), date (24 h / 7 / 30 days), this org or all orgs; keyword search; Run, Load, ⭐ Save, remove, clear.
- Saved queries in folders: folder list with counts, search by name / query / folder / object, Run, Edit in editor (⭐ Save then offers Update or Save as new), Rename / move, Duplicate, Delete, New, Export / Import JSON to share with the team.
- ⭐ Saved dropdown groups queries by folder. Older saved queries and history carry over.

## Org → 🔐 Login History (new)
- Logins: last 24 h / 7 / 30 / 90 days or a custom date range; filter by profile, status (success / failed) and user, username, IP or app. Totals for logins, failed, users and IPs.
- By user: logins, failed, last successful login and IP count per user.
- Not logged in: active users who have not logged in for 7–365 days (optionally users who never logged in), by profile.
- CSV and Excel export. Read-only (LoginHistory and User queries). Up to the newest 50,000 logins per range.

## Release → Org Compare: who changed what, and when
- New "Modified in A" and "Modified in B" columns (date + user) from the Metadata API listMetadata.
- Filter by user who modified it, since / to dates, quick Today / 7 / 30 days, in Org A, Org B or either.
- Sort by recently modified. CSV / Excel include modified by / date for both orgs.

## SOQL Query Builder: tabs for fields, parent records and related lists
- Column 1 now has three tabs: Fields, ↑ Parent records (each lookup opens its parent's fields) and ↳ Related lists (All / Custom / Standard chips). Each tab shows its count and how many are ticked.
- Search works inside the open tab, so long lists never mix or overlap.

## Data → ⚖️ Record Compare (new)
- Two records of one object, in this org or another logged-in org: every field side by side, Same / Different / Only in A or B.
- Differences only, show / hide system fields, filter, CSV export. Related records tab counts each related list for both records.
- Record Inspector → More → "Compare with another record" opens it with record A filled in.
- Read-only.

## Record Inspector: 🧮 Evaluate formula
- On any formula field, ▾ → "Evaluate formula with this record's values" shows the formula with every field reference swapped for its current value, e.g. UPPER(LastName) → UPPER("Test").
- Works for many references and nested functions; structure, strings and comments stay as written. Cross-object (Account.Name, Owner.Name) and $User fields are looked up too; blank lookups read as NULL.
- Current result, Show the original, Prettify, Copy formula, and a "Values used" table (reference, type, value).

## Record Inspector redesign (built after 2.8.15 was submitted)
- Salesforce Inspector style: orange bar with All / Fields / Relationships / History, Edit, Delete, Clone, Export, More.
- Type column with length and tags, lookup names, row menu, related list counts.
- Fix: More → "Who can see this record?" now fills Access Checker with the record, its object and the logged-in user and runs the check.

## Org Limits: code and schema limits
- Adds rows the Salesforce /limits API does not return: Apex code characters used of 6,000,000, custom objects of the edition maximum, and custom fields per object (top 15) of the edition maximum. Marked "ⓘ worked out"; hover for how.
- Read-only queries (Organization, Tooling ApexClass / ApexTrigger / CustomObject / CustomField).

## More in 2.8.16
- Login History → Not logged in: tick users and ❄️ Freeze (UserLogin.IsFrozen) or ⛔ Deactivate (User.IsActive) them. Confirms first (typed org name in Production); your own user is blocked.
- Home: one ⚠️ card when any org limit is at 80% or more (names and % in the tooltip), linking to Org Limits.
- Record Compare: tick differing fields and ⬅ Copy B → A writes B's values onto record A (editable fields only; lookups are skipped across orgs). Confirms first.
- Query library: 👥 Team queries. ☁ Publish mine to team saves your saved queries in the org as the static resource SFDevKit_SavedQueries (needs Customize Application); ☁ Load team queries merges them for anyone.
- Formula Editor: enter a record Id to preview the formula you are typing with that record's values (and the saved formula's current result).

## Fixes
- SOQL: SELECT FIELDS(ALL) / FIELDS(CUSTOM) without LIMIT (or above 200) failed with MALFORMED_QUERY. LIMIT 200 is now added or lowered automatically before running.
- Record Inspector: Open, Query, Who can see?, Compare, Files, Object Manager and the copy actions now show as buttons in the bar; only the ones that don't fit the screen width move under More ▾ (recomputed when the window is resized).
- SOQL: changing "Up to" did nothing when the query had its own LIMIT (e.g. LIMIT 10). It now rewrites the query's LIMIT (or removes it for "All rows") and re-runs.
- Sidebar: when the menu was scrolled, item names showed through the "Filter tools" row and overlapped. The row now has a solid background.
- Query Builder: on objects with many fields (e.g. Account) the field list spilled over the "Related lists (subqueries)" section and the text overlapped. The list now scrolls with its column.

## Security
- No new permissions, hosts or remote code. All sorting, paging and stats run locally on data already fetched.
