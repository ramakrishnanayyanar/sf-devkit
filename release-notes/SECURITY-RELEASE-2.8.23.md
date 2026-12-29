# SF DevKit 2.8.23

## Fixes
- Data Import: objects such as FieldPermissions and ObjectPermissions now appear and can be picked. Every object in the org is listed, and an API name typed by hand is accepted even when it is not in the list.
- Sharing Settings: sharing rules opened under an object now show as a tidy tree grouped by type (criteria / record owner), one rule per line, instead of running across the next column.

## Data Import, new layout
- Steps 1-4: API type, Object, Action, Data.
- API type: Enterprise (default), Tooling or Metadata, as in Salesforce Inspector.
  - Tooling: insert, update or delete setup objects one row per call; no Bulk API and no undo for Tooling updates.
  - Metadata: Custom Metadata (__mdt) types only, with Upsert Metadata (deploy by DeveloperName) or Delete Metadata (by DeveloperName; deleted records cannot be restored from here). Enterprise no longer lists __mdt types.
- Custom headers (Options): extra REST headers, one per line as Name: value.
- "Columns your data needs" box: after you pick an object and action it lists the columns that must be in your data and why (required fields for Insert, Id for Update/Delete, the external Id for Upsert).
- Batch size, threads, blank-to-null, assignment rules and duplicate options moved under "Options".

## Security
- No new permissions, hosts or remote code. Tooling and Metadata calls go only to the org you are signed in to, after the same write confirmation as before. Metadata values are XML-escaped.
