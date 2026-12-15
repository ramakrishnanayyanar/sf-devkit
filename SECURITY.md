# Security Policy

## Reporting a vulnerability

Please report security problems privately. Do not open a public issue.

- Email: ramakrishnanayyanar@gmail.com with the subject "SF DevKit security"
- Include: the version, the browser, steps to reproduce, and what an attacker could do

What to expect:

| Step | Target time |
|---|---|
| Reply confirming the report | 3 days |
| First assessment | 7 days |
| Fix released for a confirmed high-severity issue | 14 days |

These are best-effort targets from an independent maintainer, not a paid SLA. You will be credited in the changelog unless you ask not to be.

## Supported versions

Only the latest version on each store gets security fixes. Browsers update extensions automatically.

## How SF DevKit protects your data

- **No backend.** All calls go from your browser directly to your own Salesforce org. There is no SF DevKit server.
- **No collection.** No analytics, telemetry or tracking.
- **No stored credentials.** It reuses your existing Salesforce browser session and never saves it.
- **Salesforce security applies.** You see only what your Salesforce user may see.
- **AI is opt-in.** It needs your own API key, kept only for the browser session. You review the full text before anything is sent, and text containing secrets is blocked.
- **Same-org requests only.** Every Salesforce call is checked to go to your own org over HTTPS; redirects never carry your session.
- **Strict CSP, Manifest V3.** No remote code, no `eval`.
- **Export safety.** CSV and Excel exports guard against formula injection.

## Enterprise controls

| Policy | Effect |
|---|---|
| `disableAI` | Removes all AI features. Nothing can be sent to any AI provider. |
| `requireAIPreview` | Users always see exactly what is sent to AI and must click Send. |
| `readOnlyProduction` | Blocks every change in production orgs (data, deploys, anonymous Apex). Reading and check-only validation still work. |
| `nonProductionOnly` | Refuses production orgs entirely. |
| `allowedOrgIds` | Works only in the org IDs listed. |

Set them with Chrome or Edge enterprise policy (`3rdparty.extensions.<extension id>`). Details are in the README.

## Auditing updates

Every release is listed in [CHANGELOG.md](CHANGELOG.md), with full security notes for each version in `release-notes/`. The source of each release is in this repository, tagged by version. Teams can pin or allowlist the extension and review each update before rolling it out.
