# SF DevKit 2.8.8

- Fix: Access Checker stopped with "Cannot read properties of null (reading 'IsOwnedByProfile')" for some users and objects. Salesforce returns no permission set details for some assignments (permission set group internals, sets tied to other licences); these are now shown as "Permission set (hidden from you)" and the check continues.
- No permission changes.
