# SF DevKit 2.7.2 – Security fixes + small improvements

## Security
- Metadata API (SOAP) calls now go through the same strict same-org HTTPS validator as REST calls, with redirects disabled. The session id travels in the SOAP body, so a redirect could otherwise have carried it to another address.
- Platform Event / CDC streaming (CometD) requests use the same validator and also refuse redirects.
- New company policy `requireAIPreview` (chrome.storage.managed): users always see exactly what is sent to the AI provider and must click Send; "Don't show this again" is removed and the AI Assistant toggle is locked.
- AI source lookup accepts only valid Apex class/trigger names before building the Tooling query.

## Improvements
- Menu workspace switch: All / Dev / Admin. Dev shows Build, Debug & Quality, Release, Data & Schema; Admin shows Data & Schema, Security & Access, Org. It only filters the menu; Ctrl+K still finds every tool, and Favourites always show.
- Users: "Not logged in 90+ days" filter (internal users, never or >90 days), works without a search term, oldest first, up to 200 rows — for licence clean-up.

## Validation
`node --experimental-default-type=module --test tests/security.test.js` → 7 tests pass.
Test before publishing: a deploy / retrieve (SOAP), Event Monitor subscribe, AI send, menu switch, Users filter.
