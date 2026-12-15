# SF DevKit 2.8.9

- Page Explorer is faster: the page you see is shown as soon as the org default and your current app are read. Other Lightning apps (classic apps are skipped) load afterwards, 4 at a time, with progress and an estimated time left.
- Page Explorer actions: now lists the actions Salesforce really shows you on the record (UI API), merged with the page's Dynamic Actions filters. Actions hidden by a filter are listed as "hidden".
- Page Explorer no longer stops when the object's metadata can't be read (custom objects); it continues without the org default.
- New read-only call: GET /ui-api/actions/record/{id}. No permission changes.
