# SF DevKit 2.8.2 – Field API names fix

- Fix: "Field API names" on record pages showed nothing on newer Lightning pages. It now reads the API name straight from each Lightning field (exact, even when the label on the page differs from the field label), looks inside native shadow DOM, and ignores hidden help text and required (*) marks when matching labels.
- Tested on a sample record page with a renamed label, hidden help text, and a field inside native shadow DOM.
- No permission changes.
