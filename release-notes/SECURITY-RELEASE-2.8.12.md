# SF DevKit 2.8.12

Page Explorer:
- Pick an object and one of its Lightning record pages (no record Id needed).
- View as user: see which page another user gets (their profile, last-used app and the record's type).
- Assignment matrix: app x profile, with record type pages and the app / org fallback.
- Unused pages: record pages of the object not assigned anywhere.
- Compare two pages: actions, components and Dynamic Forms fields with their filters, side by side.
- Why can't I see a field?: checks field-level security (the user's profile and permission sets), Dynamic Forms placement and filters, or the page layout.
- Export CSV of everything shown.

All reads (SOQL, Tooling, Metadata readMetadata, UI API actions). No writes, no permission changes.
