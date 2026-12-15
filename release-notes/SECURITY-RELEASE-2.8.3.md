# SF DevKit 2.8.3 – Kit menu and Where Is This Used

## Kit menu (on Salesforce pages)
- This record: Copy link, Query record (opens SOQL with SELECT FIELDS(ALL) for this record), Who can see this record? (Access Checker), object docs (standard objects open the Salesforce Object Reference page for that object) and Object Manager.
- Tools: Code Editor added; Play guide removed (the 📘 button still appears on pages that have a guide).
- This page: Flow Builder shows "Open Flow Visualizer"; Setup pages show "Open this Setup page in another org".

## Where Is This Used?
- Autocomplete for every kind: type an object and a dot to pick its custom fields, or pick classes, triggers, LWC, Aura, flows, Visualforce pages and components, static resources and custom labels.
- New kinds: Lightning web component, Aura component, Flow, Visualforce page, Visualforce component, static resource, custom label.
- New "Both directions" view: where it is used and what it uses, together.
- Fixed: standard fields and objects said "not found"; now explained (Salesforce does not track them) with a one-click code text search.
- Fixed: fields on custom metadata (__mdt), platform event (__e) and other custom suffixes, and namespaced names, were not found.
- Click a type card to show only that type; CSV export includes the direction; a warning when Salesforce's 2,000-row limit is reached.

No permission changes.
