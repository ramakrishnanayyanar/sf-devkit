# SF DevKit 2.8.7 – Page Explorer

- New: 📄 Page Explorer (Kit on a record page → "Page Explorer", or Data & Schema → Page Explorer with a record Id).
  1. Which Lightning record page you see for this record and why: org default, app default, or app + record type + profile, with the app you are in, the record type, your profile and the page layout. One click opens it in Lightning App Builder.
  2. Every page assignment for the object in one table (all three levels), with the one that applies to you marked.
  3. The page's actions: Dynamic Actions with their visibility filters, or the page layout's actions when Dynamic Actions aren't used.
  4. Components and Dynamic Forms fields with their visibility filters, in plain text (e.g. "Record.Status = Closed").
- The page is worked out from the assignment rules for desktop, in Salesforce's order (most specific wins). Phone assignments are separate.
- Read-only. No permission changes.
