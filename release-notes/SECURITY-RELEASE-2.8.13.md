# SF DevKit 2.8.13

- Fix: Access Checker opened from a record (often custom objects) left Object as "choose object". Two object-list requests raced and the later one cleared the auto-picked object. The object list now loads once and is shared, and the object is picked after the list is filled.
- No permission changes.
