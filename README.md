# SF DevKit – Deployments, SOQL & Apex Tools for Salesforce

A free browser extension for Salesforce developers and admins. Deployments, data, Apex, access and org tools in one place, using your existing Salesforce login.

[![Chrome Web Store](https://img.shields.io/badge/Chrome-Install-4285F4)](https://chromewebstore.google.com/detail/sf-devkit-deployments-soq/jknfnlpmfigoalnicgdcdbigjmcbajmo)
[![Microsoft Edge](https://img.shields.io/badge/Edge-Install-0078D7)](https://microsoftedge.microsoft.com/addons/detail/sf-devkit-deployments-/mfnepionepbdkiiepahjllfjenkgnfam)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25227202.svg)](https://doi.org/10.5281/zenodo.25227202)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

**Free forever. No paid tier, no account, no tracking.**

---

## Features

**Deployments**
- Deployment history with component and test details, package download
- Validate (check-only) and Quick Deploy, scheduled Quick Deploy
- Deployment error explainer with "try this" hints
- package.xml Builder and Retrieve Metadata
- Org-to-org metadata compare

**Data**
- SOQL editor with tabs, saved queries, autocomplete and query plan
- Data Export (CSV, Excel, Copy to Excel) and Data Import (insert, update, upsert, delete)
- Custom Metadata copy between orgs, record copy with child records
- Test Data Generator

**Apex & Code**
- Code editor, anonymous Apex, Test Runner with covered/uncovered lines
- Code Coverage table, Apex Code Analyzer, Debug Logs (any user) with log analyzer
- Formula editor, Flow viewer, Where-Used and org-wide search

**Access & Users**
- Access Studio: profile and permission set compare, PS/PSG analysis
- User Access Summary and two-user compare
- Bulk Assign: permission sets, PSGs, public groups and queues for many users

**Org & Productivity**
- Multi-org switcher with production warning banner
- Field API names on record pages, Setup quick search (Ctrl+K)
- Field Usage finder, Schema Studio, Org Limits, Event Monitor
- Agentforce Tester (prompt templates and actions)
- Lightning Page Speed Analyzer, In-app Walkthrough Builder, one-click bug report
- Optional AI Assistant (Claude, ChatGPT or Gemini) with your own API key

---

## Security & privacy

- **No backend server.** All calls go straight from your browser to your own Salesforce org.
- **No analytics, telemetry or data collection.**
- **No passwords or tokens stored.** It reuses your existing Salesforce browser session.
- **Respects Salesforce security.** You only see what your user is allowed to see.
- **AI is off by default.** It runs only with your own API key, and only after you review exactly what will be sent.
- **Manifest V3 with a strict Content Security Policy:** no remote code, no `eval`.
- **Same-org requests only:** every Salesforce call is checked to go to your own org over HTTPS, and redirects never carry your session.
- **Production lock:** you can make production orgs read-only or block them yourself, even without a company policy.
- **CSV injection protection** on CSV and Excel exports.

### Enterprise controls

IT admins can enforce these through Chrome or Edge policy (users cannot change them):

| Policy | Effect |
|---|---|
| `disableAI` | Removes all AI features. Nothing can be sent to any AI provider. |
| `requireAIPreview` | Users always see exactly what is sent to AI and must click Send. |
| `readOnlyProduction` | Blocks every change in production orgs (data, deploys, anonymous Apex). Reading and check-only validation still work. |
| `nonProductionOnly` | Refuses production orgs entirely. |
| `allowedOrgIds` | Works only in the org IDs listed. |

Windows registry example (Chrome):
```
HKLM\Software\Policies\Google\Chrome\3rdparty\extensions\jknfnlpmfigoalnicgdcdbigjmcbajmo\policy
  disableAI          REG_DWORD 1
  readOnlyProduction REG_DWORD 1
```
For Edge, use `HKLM\Software\Policies\Microsoft\Edge\3rdparty\extensions\mfnepionepbdkiiepahjllfjenkgnfam\policy`. Check it is applied at `chrome://policy` or `edge://policy`.

---

## Install from source

1. Download or clone this repository.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `extension` folder.

To build the store zips (Chrome/Edge and Firefox), run `./build.sh`. The two builds differ only in `manifest.json` (Firefox uses `firefox/manifest.json`).

## Repository layout

| Path | What |
|---|---|
| `extension/` | Extension source (Chrome and Edge manifest) |
| `firefox/manifest.json` | Firefox manifest |
| `release-notes/` | Detailed notes for every release |
| `docs/privacy-policy.html` | Privacy policy |
| `CHANGELOG.md`, `SECURITY.md`, `MAINTENANCE.md` | Release history, security policy, support |
| `LICENSE`, `TRADEMARK.md` | GPL-3.0 license, name and logo policy |
4. Log in to a Salesforce org, then click the SF DevKit icon.

## Report a bug or suggest a feature

Open an [issue](https://github.com/ramakrishnanayyanar/sf-devkit/issues), or use **💬 Feedback** inside the extension.

## Author

Made by Ramki (Ramakrishnan Ayyanar) – [LinkedIn](https://www.linkedin.com/in/ramakrishnanayyanar/) · [Profile](https://ramki-dev-ed.my.site.com/RamkiResume/)

SF DevKit is an independent tool and is not affiliated with or endorsed by Salesforce, Inc.

## Citation

Archived on Zenodo: [10.5281/zenodo.25227202](https://doi.org/10.5281/zenodo.25227202). GitHub's "Cite this repository" button uses `CITATION.cff`.

## License

Copyright (C) 2026 Ramakrishnan Ayyanar (Ramki Soft Solutions).

SF DevKit is free software, licensed under the [GNU General Public License v3.0](LICENSE). You may use, study, share and change it. If you share a changed version, it must stay under GPL-3.0 with its source code available.

The name "SF DevKit" and its logo are not covered by this license. See [TRADEMARK.md](TRADEMARK.md).
