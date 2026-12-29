// SF DevKit background worker:
//  - opens the app (toolbar icon / floating Inspect button)
//  - runs scheduled Quick Deploys (best effort, via chrome.alarms)
//  - answers read-only API calls for the in-page navigator and API-name overlay
import { SETUP_PAGES } from './js/setup-pages.js';
import { getPolicy, orgBlockReason, hostEnvKind } from './js/policy.js';
import { isSalesforceApiHost, isValidValidationId } from './js/security.js';
import { isCountQuery } from './js/bulkquery.js';

// Opens this feedback form in a new tab when someone uninstalls SF DevKit. Empty = no page.
const UNINSTALL_FORM = 'https://form.jotform.com/263458109157058';
{
  // version and browser fill the form's hidden fields (Jotform pre-fills by field name)
  const ua = navigator.userAgent;
  const browser = /Firefox\//.test(ua) ? 'Firefox' : /\bEdg\//.test(ua) ? 'Edge' : 'Chrome';
  const url = `${UNINSTALL_FORM}?version=${encodeURIComponent(chrome.runtime.getManifest().version)}&browser=${browser}`;
  try { Promise.resolve(chrome.runtime.setUninstallURL(url)).catch(() => {}); } catch { /* not supported: no form */ }
}

const SF_PAGE_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:salesforce\.com|force\.com|salesforce-setup\.com)$/i;
const TAB_RE = /^[a-z]{2,20}$/;

function openApp(from, record, index, tab, arg) {
  const p = new URLSearchParams();
  if (from) p.set('from', from);
  if (record) p.set('record', record);
  if (arg && /^[\w:.-]{1,120}$/.test(arg)) p.set('arg', arg);
  const q = p.toString();
  const hash = tab && TAB_RE.test(tab) ? tab : record ? 'record' : '';
  const url = chrome.runtime.getURL('app.html') + (q ? '?' + q : '') + (hash ? '#' + hash : '');
  chrome.tabs.create({ url, index });
}

function apiHostOf(host) {
  return host
    .replace(/\.lightning\.force\.com$/i, '.my.salesforce.com')
    .replace(/\.my\.salesforce-setup\.com$/i, '.my.salesforce.com')
    .replace(/--c\.(sandbox\.|scratch\.|develop\.)?vf\.force\.com$/i, '.$1my.salesforce.com');
}
const versions = new Map();
async function sfGet(from, path) {
  const host = apiHostOf(String(from || ''));
  if (!isSalesforceApiHost(host)) throw new Error('Not a trusted Salesforce API host.');
  const c = await chrome.cookies.get({ url: `https://${host}/`, name: 'sid' });
  if (!c || !c.value) throw new Error('Not logged in to this org.');
  const why = orgBlockReason(await getPolicy(), { orgId: String(c.value).split('!')[0], envKind: hostEnvKind(host) });
  if (why) throw new Error(why);
  const headers = { Authorization: `Bearer ${c.value}`, Accept: 'application/json' };
  if (!versions.has(host)) {
    const r = await fetch(`https://${host}/services/data/`, { headers, credentials: 'omit' });
    const list = r.ok ? await r.json() : [];
    versions.set(host, (list[list.length - 1] || {}).version || '62.0');
  }
  const full = path.replace('{v}', 'v' + versions.get(host));
  const res = await fetch(`https://${host}${full}`, { headers, credentials: 'omit' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((Array.isArray(data) && data[0] && data[0].message) || `HTTP ${res.status}`);
  return data;
}

async function loginAs(from, userId, incognito, tab) {
  const host = apiHostOf(String(from || ''));
  if (!isSalesforceApiHost(host)) throw new Error('Not a trusted Salesforce API host.');
  const c = await chrome.cookies.get({ url: `https://${host}/`, name: 'sid' });
  if (!c || !c.value) throw new Error('Not logged in to this org.');
  const orgId = String(c.value).split('!')[0];
  const why = orgBlockReason(await getPolicy(), { orgId, envKind: hostEnvKind(host) });
  if (why) throw new Error(why);
  const su = `/servlet/servlet.su?oid=${orgId}&suorgadminid=${userId}&retURL=${encodeURIComponent('/lightning/setup/ManageUsers/home')}&targetURL=${encodeURIComponent('/lightning/page/home')}`;
  if (!incognito) { await chrome.tabs.create({ url: `https://${host}${su}`, index: tab ? tab.index + 1 : undefined }); return; }
  try { await chrome.windows.create({ url: `https://${host}/secur/frontdoor.jsp?sid=${encodeURIComponent(c.value)}&retURL=${encodeURIComponent(su)}`, incognito: true }); } catch (e) {
    throw new Error('Could not open an incognito window. Open SF DevKit → Details in chrome://extensions (or edge://extensions) and turn on "Allow in Incognito".');
  }
}

chrome.action.onClicked.addListener((tab) => {
  let from = '';
  try {
    const u = new URL(tab.url || '');
    if (SF_PAGE_HOST_RE.test(u.hostname)) from = u.hostname;
  } catch (e) { /* not a normal URL */ }
  chrome.action.setBadgeText({ text: '' });
  // On a record page, the app remembers the record, so SOQL and Data Export open with it already written.
  const rec = from && /\/lightning\/r\/(\w+)\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)\//.exec(new URL(tab.url).pathname);
  openApp(from, null, (tab.index ?? 0) + 1, undefined, rec ? `page:${/^\w{15,18}$/.test(rec[1]) && /\d/.test(rec[1]) ? 'Record' : rec[1]}:${rec[2]}` : undefined);
});

// ---------- bug report: screenshot + page details, handed to the Bug Report tab ----------
const clip = (v, n) => String(v ?? '').slice(0, n);
function cleanPage(p = {}) {
  return {
    title: clip(p.title, 300),
    recordId: /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(p.recordId || '') ? p.recordId : '',
    object: /^\w{1,80}$/.test(p.object || '') ? p.object : '',
    errors: Array.isArray(p.errors) ? p.errors.slice(0, 10).map((e) => clip(e, 500)) : [],
    viewport: clip(p.viewport, 20), ua: clip(p.ua, 400), lang: clip(p.lang, 20), tz: clip(p.tz, 60),
  };
}
async function startBugReport(tab, page) {
  let host = '';
  try { host = new URL(tab.url).hostname; } catch (e) { /* ignore */ }
  if (!SF_PAGE_HOST_RE.test(host)) return;
  let img = '';
  let imgError = '';
  // Works with activeTab (shortcut) and, on newer Chrome, with the Salesforce host permission.
  try { img = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 85 }); } catch (e) { imgError = e.message || 'Screenshot not allowed'; }
  await chrome.storage.session.set({ bugReport: { img, imgError, url: clip(tab.url, 2000), host, page: cleanPage(page), at: new Date().toISOString() } });
  openApp(host, null, (tab.index ?? 0) + 1, 'bugreport');
}
chrome.commands?.onCommand.addListener((cmd, tab) => {
  if (cmd !== 'bug-report' || !tab) return;
  chrome.tabs.sendMessage(tab.id, { type: 'sfdk-bug-collect' }, (page) => { void chrome.runtime.lastError; startBugReport(tab, page || {}); });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'sfdk-bug' && sender.tab) { startBugReport(sender.tab, msg.page); return; }
  if (msg.type === 'sfdk-open') {
    const from = SF_PAGE_HOST_RE.test(msg.from || '') ? msg.from : '';
    const record = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(msg.record || '') ? msg.record : null;
    openApp(from, record, sender.tab ? sender.tab.index + 1 : undefined, msg.tab, msg.arg);
    return;
  }
  if (msg.type === 'sfdk-setup-pages') { reply(SETUP_PAGES); return; }
  if (msg.type === 'sfdk-orgs') { listOrgs().then(reply, () => reply({ sessions: [], saved: [] })); return true; }
  if (msg.type === 'sfdk-loginas') {
    // Login As from the on-page menu: same as the Users tab. Incognito signs in with this session there (frontdoor), so this window keeps its own user.
    const tabHost = (() => { try { return new URL(sender.tab.url).hostname; } catch (e) { return ''; } })();
    if (!tabHost || !SF_PAGE_HOST_RE.test(tabHost) || !/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(msg.userId || '')) { reply({ ok: false, error: 'Blocked request' }); return; }
    loginAs(tabHost, msg.userId, !!msg.incognito, sender.tab).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'sfdk-get') {
    // Read-only: GET on the REST/Tooling API of the org the calling tab is on.
    const tabHost = (() => { try { return new URL(sender.tab.url).hostname; } catch (e) { return ''; } })();
    const path = String(msg.path || '');
    if (!tabHost || !SF_PAGE_HOST_RE.test(tabHost) || !path.startsWith('/services/data/{v}/') || path.includes('..') || path.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(path)) { reply({ ok: false, error: 'Blocked request' }); return; }
    sfGet(tabHost, path).then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: e.message }));
    return true;
  }
});

// ---------- logged-in orgs (from the sid cookies; no passwords) ----------
function hostScore(h) {
  if (h.endsWith('.my.salesforce.com')) return 3;
  if (/^[a-z]{2,4}\d+(-s)?\.salesforce\.com$/.test(h)) return 2;
  return 0;
}
async function listOrgs() {
  const cookies = await chrome.cookies.getAll({ name: 'sid' });
  const byOrg = new Map();
  for (const c of cookies) {
    const host = c.domain.replace(/^\./, '').toLowerCase();
    if (!c.value || !c.value.includes('!')) continue;
    const score = hostScore(host);
    if (!score) continue;
    const orgId = c.value.split('!')[0];
    const prev = byOrg.get(orgId);
    if (!prev || score > prev.score) byOrg.set(orgId, { orgId, host, sid: c.value, score });
  }
  const { orgNames = {}, orgNick = {}, savedOrgs = [] } = await chrome.storage.local.get(['orgNames', 'orgNick', 'savedOrgs']);
  let dirty = false;
  await Promise.all([...byOrg.values()].filter((s) => !orgNames[s.orgId]).map(async (s) => {
    try {
      const v = await fetch(`https://${s.host}/services/data/`, { credentials: 'omit', headers: { Authorization: `Bearer ${s.sid}` } }).then((r) => r.json());
      const ver = (v[v.length - 1] || {}).version || '62.0';
      const r = await fetch(`https://${s.host}/services/data/v${ver}/query/?q=${encodeURIComponent('SELECT Name, IsSandbox, OrganizationType FROM Organization')}`, { credentials: 'omit', headers: { Authorization: `Bearer ${s.sid}` } }).then((x) => x.json());
      const o = (r.records || [])[0];
      if (o) { orgNames[s.orgId] = { name: o.Name, isSandbox: o.IsSandbox, type: o.OrganizationType }; dirty = true; }
    } catch (e) { /* expired session: show host only */ }
  }));
  if (dirty) chrome.storage.local.set({ orgNames }).catch(() => {});
  const sessions = [...byOrg.values()].map((s) => {
    const n = orgNames[s.orgId] || {};
    return { orgId: s.orgId, host: s.host, lightning: s.host.replace(/\.my\.salesforce\.com$/i, '.lightning.force.com'), name: orgNick[s.orgId] || n.name || s.host.split('.')[0], isSandbox: n.isSandbox, type: n.type || '' };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { sessions, saved: savedOrgs };
}

const xmlEsc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith('sfdk-qd-')) return;
  const { scheduled = [] } = await chrome.storage.local.get('scheduled');
  const job = scheduled.find((j) => j.alarm === alarm.name);
  if (!job || job.status !== 'Scheduled') return;
  try {
    if (!isSalesforceApiHost(job.host)) throw new Error('Invalid Salesforce API host.');
    if (!isValidValidationId(job.validationId)) throw new Error('Invalid validation ID.');
    if (job.production && (job.productionConfirmed !== true || job.confirmedOrgName !== job.orgName)) throw new Error('Production schedule is missing its explicit confirmation.');
    if (!/^\d{2,3}\.0$/.test(String(job.apiVersion))) throw new Error('Invalid API version.');
    const policy = await getPolicy();
    const isProduction = job.production === true || (job.production == null && hostEnvKind(job.host) === 'prod');
    const blocked = orgBlockReason(policy, { orgId: job.orgId, envKind: isProduction ? 'prod' : 'sbx' });
    if (blocked) throw new Error(blocked);
    if (policy.readOnlyProduction && isProduction) throw new Error('Read-only in production: this scheduled deploy was blocked (company policy or your Production lock).');
    const c = await chrome.cookies.get({ url: `https://${job.host}/`, name: 'sid' });
    if (!c || !c.value) throw new Error('Not logged in to the org at the scheduled time.');
    if (String(c.value).split('!')[0] !== String(job.orgId)) throw new Error('The active Salesforce session does not match the org selected when this job was scheduled.');
    const env = '<?xml version="1.0" encoding="utf-8"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:met="http://soap.sforce.com/2006/04/metadata">'
      + `<env:Header><met:SessionHeader><met:sessionId>${xmlEsc(c.value)}</met:sessionId></met:SessionHeader></env:Header>`
      + `<env:Body><met:deployRecentValidation><met:validationId>${xmlEsc(job.validationId)}</met:validationId></met:deployRecentValidation></env:Body></env:Envelope>`;
    const res = await fetch(`https://${job.host}/services/Soap/m/${job.apiVersion}`, {
      method: 'POST', credentials: 'omit', redirect: 'error', headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: '""' }, body: env,
    });
    const txt = await res.text();
    const fault = txt.match(/<faultstring>([\s\S]*?)<\/faultstring>/);
    if (fault || !res.ok) throw new Error(fault ? fault[1] : `HTTP ${res.status}`);
    const id = (txt.match(/<(?:\w+:)?result>([^<]+)<\/(?:\w+:)?result>/) || [])[1];
    job.status = 'Started';
    job.deployId = id || '';
  } catch (e) {
    job.status = 'Failed';
    job.error = e.message;
  }
  job.ranAt = Date.now();
  await chrome.storage.local.set({ scheduled });
  chrome.action.setBadgeBackgroundColor({ color: job.status === 'Started' ? '#2e844a' : '#c23934' });
  chrome.action.setBadgeText({ text: job.status === 'Started' ? '✓' : '!' });
});

// ---------- SOQL watches: a saved COUNT() query run every few hours; a change lights the toolbar badge ----------
// Read-only (one COUNT() query per watch). The app lists the watches and clears the flag when they are seen.
const WATCH_ALARM = 'sfdk-watch';
async function ensureWatchAlarm() {
  const { watches = [] } = await chrome.storage.local.get('watches');
  if (watches.length) chrome.alarms.create(WATCH_ALARM, { periodInMinutes: 60 });
  else chrome.alarms.clear(WATCH_ALARM);
}
chrome.runtime.onStartup?.addListener(() => { ensureWatchAlarm().catch(() => {}); });
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.watches) ensureWatchAlarm().catch(() => {}); });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCH_ALARM) return;
  const { watches = [] } = await chrome.storage.local.get('watches');
  let changed = false;
  for (const w of watches) {
    if (!isCountQuery(w.soql) || Date.now() - (w.ranAt || 0) < (w.hours || 24) * 3600e3 - 60e3) continue;
    try {
      const r = await sfGet(w.host, `/services/data/{v}/query/?q=${encodeURIComponent(w.soql)}`);
      const n = Number(r.totalSize) || 0;
      if (w.count != null && n !== w.count) { w.changed = true; w.prev = w.count; changed = true; }
      w.count = n; w.error = '';
    } catch (e) { w.error = e.message; }
    w.ranAt = Date.now();
  }
  await chrome.storage.local.set({ watches });
  if (changed) { chrome.action.setBadgeBackgroundColor({ color: '#0b5cab' }); chrome.action.setBadgeText({ text: '●' }); }
});

// ---------- ⏰ Scheduled Data Export: a saved export re-run every day or week ----------
// The file is made by the app page (it opens in a background tab, exports, then closes), so no download permission is needed.
const EXPORT_ALARM = 'sfdk-exports';
async function ensureExportAlarm() {
  const { exportSchedules = [] } = await chrome.storage.local.get('exportSchedules');
  if (exportSchedules.length) chrome.alarms.create(EXPORT_ALARM, { periodInMinutes: 30 });
  else chrome.alarms.clear(EXPORT_ALARM);
}
chrome.runtime.onStartup?.addListener(() => { ensureExportAlarm().catch(() => {}); });
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.exportSchedules) ensureExportAlarm().catch(() => {}); });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== EXPORT_ALARM) return;
  const { exportSchedules = [] } = await chrome.storage.local.get('exportSchedules');
  let changed = false;
  for (const s of exportSchedules) {
    if (!isSalesforceApiHost(s.host) || Date.now() - (s.ranAt || 0) < (s.hours || 24) * 3600e3 - 60e3) continue;
    const c = await chrome.cookies.get({ url: `https://${s.host}/`, name: 'sid' }).catch(() => null);
    changed = true;
    if (!c || !c.value) { s.error = 'Not logged in to the org when the export was due; it runs when you log in again.'; continue; }
    s.ranAt = Date.now(); s.error = '';
    chrome.tabs.create({ url: chrome.runtime.getURL(`app.html?from=${encodeURIComponent(s.host)}&arg=${encodeURIComponent(`xsched:${s.id}`)}#export`), active: false });
  }
  if (changed) await chrome.storage.local.set({ exportSchedules });
});

