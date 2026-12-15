# SF DevKit 2.7.3 – User Access Summary, user compare, debug logs for any user

## New
- 📋 User Access Summary (Security & Access): one screen with the user's details, profile, permission sets and permission set groups (with expiry), public groups and queues, object, field, system, Apex/Visualforce/custom permission and tab access, plus admin changes to the user from the Setup Audit Trail. Object and system permissions show which profile or permission set grants them.
- Compare two users: pick a second user to see both side by side; "Only show differences" is on by default. Export CSV for one or two users.
- Add the user to a public group or queue, or remove them, from the summary (confirmation required; production asks for the org name; blocked by the read-only-production policy).
- 👤 Users: new "📋 Access summary" button on every user.
- 📜 Debug Logs: enable debug logs for any active user for 30 min to 24 hours, and see who is being logged now with a Stop button.

## Notes
- Groups and queues list direct membership only (not access through roles or nested groups).
- Field-level history of the User record is not shown; admin changes come from the Setup Audit Trail (last 180 days, needs View Setup).

## Validation
`node --experimental-default-type=module --test tests/*.test.js` → 8 tests pass.

## Security review (2.7.3)
- New SOQL inputs are validated: user Ids (005…), group Ids (00G…), group member Ids (011…), trace flag Ids; usernames and search text are escaped.
- All new screen text goes through esc(); CSV export uses the existing formula-injection guard (safeCell).
- Writes (group/queue add/remove, debug logs for another user) ask for confirmation, need the org name in production, and are blocked by the read-only-production policy.
- No new permissions, hosts or outside services. Nothing new leaves the browser except calls to the user's own org.
- Fixed before release: User Access CSV export called toCSV with the wrong arguments.
