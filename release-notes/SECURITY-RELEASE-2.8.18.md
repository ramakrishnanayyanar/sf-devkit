# SF DevKit 2.8.18

## Field Creator redesign
- One card per field. Picking a type shows only the settings that type uses, required ones marked *, with hints and ranges (e.g. Text length 1–255, Long/Rich text 256–131,072, Number total digits ≤ 18).
- Required is a checkbox, shown only for types Salesforce lets be required.
- New types: Text Area (Rich), Auto Number (display format), Formula (return type, formula, decimals, blank handling). New options: Unique, External ID, visible lines, restricted / sorted picklists, lookup related-list label and delete behaviour.
- Bug fixes: a required Lookup no longer silently means "block deletion" for optional lookups (delete behaviour is now its own setting; required lookups use Restrict as Salesforce requires); Checkbox formulas no longer get a default value; formula and auto number fields get read-only field access (edit access is rejected by Salesforce); typing in a field is no longer lost when the object's fields finish loading.
- Status per field (Ready or the problem), clone and remove per card, Reset fields.
- Import fields from CSV or Excel (.xlsx), Export fields to CSV, and an Example template with one row per type. Pasted/imported type names such as "Rich text" or "Multi-select picklist" are understood. Old templates still work (the first 11 columns keep their order).
- New object: typing the label fills plural label, API name and record name until you edit them.
- Same deploy path as before (Metadata API deploy, Check = validate only); no new permissions or hosts.

## Field Creator: several objects and page layouts
- Pick one or more objects (chips): every field is created on each of them in one deploy. A field that already exists on any picked object is flagged with the object's name.
- 🚀 Create fields… opens a review box: fields × objects count, who gets access, and each object's page layouts with checkboxes (the "<Object> Layout" is ticked by default). ✔ Check only validates without creating anything.
- After the deploy, the fields are added to the ticked layouts (Tooling API Layout Metadata: first section, spread over its columns; Required fields as Required, formula and auto number as Read only; fields already on the layout are skipped). Layout or access failures are shown per field and do not undo the fields.
- Results table per object × field (created, field access, page layouts) with ⬇ Download results (re-importable template columns plus results).
- Create asks for the org name first. A confirm box now opens on top of the dialog instead of closing it (util.modal stack option).

## Field Creator: table layout
- Fields are now rows of one table (Label, API name, Type, Required, Settings for the type, Help text, Description, Status, copy/remove), with a coloured edge for ready / problem rows.
- Settings cell shows only what the row's type uses, required ones marked *, hints on hover.
- Type is suggested from the label until you pick one ("… Date" → Date, "… Email" → Email, "Is …" → Checkbox, "%" → Percent, "Amount/Price" → Currency, "Notes" → Long text), marked "✨ suggested from the label".
- Enter in a Label moves to the next field (adds one at the end). Empty API name placeholder no longer shows "X__c".
