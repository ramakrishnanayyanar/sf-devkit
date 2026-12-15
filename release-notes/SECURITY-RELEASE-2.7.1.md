# SF DevKit 2.7.1 – Security hardening

## Changes
- All authenticated Salesforce REST requests now resolve through a strict HTTPS, same-origin URL validator. Cross-origin absolute URLs and protocol-relative URLs are rejected. Redirects are not followed with the session token attached.
- REST Explorer requests use the same URL validation as the core API client.
- AI prompts containing detected Salesforce session IDs, API keys, bearer tokens, Google API keys, or password assignments are blocked before provider requests. The preview Send control is also disabled when detection fires.
- AI provider API keys are stored in `chrome.storage.session`, not persistent local storage. Legacy stored keys are migrated to session storage and their persistent copies removed. Keys are cleared when the browser session ends; users may need to re-enter them after restarting the browser.
- Scheduled Quick Deploy validates the API host, validation ID and current session org ID. Production schedules require an explicit typed org-name confirmation before scheduling and the confirmation is checked again by the background worker.
- Added Node regression tests in `tests/security.test.js`.

## Validation
Run with Node.js 18+: `node --experimental-default-type=module --test tests/security.test.js` (5 tests).

## Limitations
This is static/source-level hardening. Before publishing, test against Salesforce production and sandbox orgs, Chrome MV3 lifecycle behavior, all three AI providers, and Metadata SOAP deployment flows. Secret detection is heuristic and cannot guarantee discovery of every credential format.
