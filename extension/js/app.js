import { findSessions, orgIdForHost, toApiHost, SFConnection, clearDescribeCache } from './sf.js';
import { $, esc, load, save, spinner, errorBox, toast, modal, mdLite, cellKey } from './util.js';
import { SETUP_PAGES } from './setup-pages.js';
import { askClaude, fetchSource, SF_SYSTEM, setAiConn } from './ai.js';
import { loadIndex, getIndex, searchIndex, INDEX_MAX_AGE, TYPE_ICON, TYPE_LABEL } from './mdindex.js';
import { openArgFor } from './errors.js';
import { getPolicy, LOCKS } from './policy.js';

const TABS = [
  { id: 'home', label: 'Home', icon: '🏠', load: () => import('./tabs/home.js'), group: 'home', keys: 'dashboard start org health overview' },
  { id: 'recyclebin', label: 'Recycle Bin', icon: '♻️', load: () => import('./tabs/recyclebin.js'), group: 'org', keys: 'recycle bin deleted records restore undelete trash' },
  { id: 'deployments', label: 'Deployments', icon: '🚀', load: () => import('./tabs/deployments.js'), group: 'release', keys: 'history report' },
  { id: 'deploy', label: 'Validate & Deploy', icon: '✔️', load: () => import('./tabs/deploy.js'), group: 'release', keys: 'zip upload quick deploy check only schedule' },
  { id: 'codeedit', label: 'Code Editor', icon: '✏️', load: () => import('./tabs/codeedit.js'), group: 'build', keys: 'edit apex class trigger lwc aura visualforce save compile test editor code' },
  { id: 'vrtest', label: 'Validation Rule Tester', icon: '🛡', load: () => import('./tabs/vrtest.js'), group: 'build', keys: 'validation rule test save rollback why fails required error' },
  { id: 'formula', label: 'Formula Editor', icon: '🧮', load: () => import('./tabs/formula.js'), group: 'build', keys: 'formula field validation rule function syntax check calculated' },
  { id: 'flowviz', label: 'Flow Visualizer', icon: '🌊', load: () => import('./tabs/flowviz.js'), group: 'build', keys: 'flow diagram process builder automation loop fault version compare mermaid' },
  { id: 'pkgbuilder', label: 'Package Builder', icon: '🧩', load: () => import('./tabs/pkgbuilder.js'), group: 'release', keys: 'retrieve list metadata changed' },
  { id: 'compare', label: 'Org Compare', icon: '⚖️', load: () => import('./tabs/compare.js'), group: 'release', keys: 'diff sandbox production metadata' },
  { id: 'explainer', label: 'Error Explainer', icon: '💡', load: () => import('./tabs/explainer.js'), group: 'debug', offline: true, keys: 'error fix' },
  { id: 'testrunner', label: 'Test Runner', icon: '🧪', load: () => import('./tabs/testrunner.js'), group: 'debug', keys: 'run tests apex test class failures stack trace async coverage' },
  { id: 'coverage', label: 'Code Coverage', icon: '✅', load: () => import('./tabs/coverage.js'), group: 'debug', keys: 'test' },
  { id: 'jobs', label: 'Async Apex Jobs', icon: '⏱', load: () => import('./tabs/jobs.js'), group: 'debug', keys: 'batch queueable future scheduled cron asyncapexjob abort job' },
  { id: 'events', label: 'Event Monitor', icon: '📡', load: () => import('./tabs/events.js'), group: 'debug', keys: 'platform event change data capture cdc streaming cometd subscribe __e' },
  { id: 'audit', label: 'Setup Audit Trail', icon: '🕵️', load: () => import('./tabs/audit.js'), group: 'org', keys: 'changes who' },
  { id: 'soql', label: 'SOQL Query', icon: '🔍', load: () => import('./tabs/soql.js'), group: 'data', keys: 'query tooling' },
  { id: 'apex', label: 'Anonymous Apex', icon: '⚡', load: () => import('./tabs/apex.js'), group: 'build', keys: 'execute' },
  { id: 'logs', label: 'Debug Logs', icon: '📜', load: () => import('./tabs/logs.js'), group: 'debug', keys: 'trace' },
  { id: 'unused', label: 'Unused Code', icon: '🧹', load: () => import('./tabs/unused.js'), group: 'debug', keys: 'unused dead code cleanup delete classes not referenced dependency' },
  { id: 'codescan', label: 'Apex Code Analyzer', icon: '🔬', load: () => import('./tabs/codescan.js'), group: 'debug', keys: 'pmd lint static analysis soql in loop dml best practice code review quality' },
  { id: 'search', label: 'Org-wide Search', icon: '🔦', load: () => import('./tabs/search.js'), group: 'debug', keys: 'find code text grep' },
  { id: 'whereused', label: 'Where Used', icon: '🔗', load: () => import('./tabs/whereused.js'), group: 'debug', keys: 'dependency references field' },
  { id: 'tester', label: 'Template & Callout Tester', icon: '📧', load: () => import('./tabs/tester.js'), group: 'build', keys: 'email template preview render merge fields named credential callout http test' },
  { id: 'rest', label: 'REST Explorer', icon: '🌐', load: () => import('./tabs/rest.js'), group: 'build', keys: 'api' },
  { id: 'agentforce', label: 'Agentforce Tester', icon: '🤖', load: () => import('./tabs/agentforce.js'), group: 'build', keys: 'agentforce agent bot topic action prompt template genai einstein copilot test' },
  { id: 'lwcpreview', label: 'LWC Preview', icon: '🧩', load: () => import('./tabs/lwcpreview.js'), group: 'build', keys: 'lwc preview component test open standalone lightning web component api recordid' },
  { id: 'ai', label: 'AI Assistant', icon: '✨', load: () => import('./tabs/ai.js'), group: 'build', keys: 'claude test class generate explain' },
  { id: 'aiusage', label: 'Agentforce Usage', icon: '📈', load: () => import('./tabs/aiusage.js'), group: 'build', keys: 'agentforce einstein ai tokens usage daily monthly requests credits budget digital wallet llm' },
  { id: 'schema', label: 'Schema Studio', icon: '🗺', load: () => import('./tabs/schema.js'), group: 'data', keys: 'erd diagram data model relationships field definitions export excel' },
  { id: 'objects', label: 'Object Explorer', icon: '🗂️', load: () => import('./tabs/objects.js'), group: 'data', keys: 'fields describe metadata' },
  { id: 'record', label: 'Record Inspector', icon: '🧾', load: () => import('./tabs/record.js'), group: 'data', keys: 'view edit id' },
  { id: 'reccompare', label: 'Record Compare', icon: '⚖️', load: () => import('./tabs/reccompare.js'), group: 'data', keys: 'compare two records diff side by side fields related org' },
  { id: 'fieldusage', label: 'Field Usage', icon: '🧹', load: () => import('./tabs/fieldusage.js'), group: 'data', keys: 'unused fields clean up empty field fill rate data quality delete' },
  { id: 'recordcopy', label: 'Copy Records', icon: '📤', load: () => import('./tabs/recordcopy.js'), group: 'data', keys: 'copy records between orgs migrate seed sandbox data parent child clone transfer' },
  { id: 'export', label: 'Data Export', icon: '📤', load: () => import('./tabs/export.js'), group: 'data', keys: 'csv download excel' },
  { id: 'cleanup', label: 'Data Cleanup', icon: '🧹', load: () => import('./tabs/cleanup.js'), group: 'data', keys: 'duplicates dedupe merge mass update cleanup' },
  { id: 'automation', label: 'Automation Control', icon: '🎛️', load: () => import('./tabs/automation.js'), group: 'data', keys: 'validation rule flow trigger disable deactivate turn off automation bypass data load rollback' },
  { id: 'flowclean', label: 'Flow Cleanup', icon: '🧽', load: () => import('./tabs/flowclean.js'), group: 'data', keys: 'flow versions obsolete delete old api version paused failed interviews cleanup' },
  { id: 'customsettings', label: 'Custom Settings', icon: '⚙️', load: () => import('./tabs/customsettings.js'), group: 'data', keys: 'custom setting hierarchy list org default profile user values' },
  { id: 'fieldcreator', label: 'Field Creator', icon: '➕', load: () => import('./tabs/fieldcreator.js'), group: 'data', keys: 'create fields bulk new custom field picklist lookup mass field creation' },
  { id: 'files', label: 'Files & Attachments', icon: '📎', load: () => import('./tabs/files.js'), group: 'data', keys: 'files attachments download upload contentversion documents zip' },
  { id: 'dataimport', label: 'Data Import', icon: '📥', load: () => import('./tabs/dataimport.js'), group: 'data', keys: 'csv insert update upsert delete load' },
  { id: 'multiload', label: 'Multi-Object Load', icon: '🗂️', load: () => import('./tabs/multiload.js'), group: 'data', keys: 'excel workbook sheets related records parent child load insert accounts contacts reference' },
  { id: 'changes', label: 'My Changes', icon: '📒', load: () => import('./tabs/changes.js'), group: 'org', offline: true, keys: 'my changes log history audit what did devkit change approved writes' },
  { id: 'retire', label: 'Retirement Radar', icon: '🛎', load: () => import('./tabs/retire.js'), group: 'org', keys: 'retirement retire deprecated end of life username password oauth salesforce to salesforce platform events workflow process builder api version release' },
  { id: 'backup', label: 'Org Backup', icon: '📸', load: () => import('./tabs/backup.js'), group: 'org', keys: 'backup snapshot metadata zip compare what changed history weekly' },
  { id: 'health', label: 'Org Health', icon: '🩺', load: () => import('./tabs/health.js'), group: 'org', keys: 'health score audit limits security risk admins best practice check' },
  { id: 'orgs', label: 'Org Switcher', icon: '🔀', load: () => import('./tabs/orgs.js'), group: 'org', keys: 'switch org login bookmark sandbox production colour color session' },
  { id: 'users', label: 'Users', icon: '👤', load: () => import('./tabs/users.js'), group: 'sec', keys: 'login as user search' },
  { id: 'access', label: 'Access Studio', icon: '🧭', load: () => import('./tabs/access.js'), group: 'sec', keys: 'profile permission set group compare migrate psg muting risky audit effective custom permission manager assign users public groups queues members roles access' },
  { id: 'bugreport', label: 'Bug Report', icon: '🐞', load: () => import('./tabs/bugreport.js'), group: 'debug', keys: 'bug report screenshot jira slack email issue ticket defect qa tester' },
  { id: 'testdata', label: 'Test Data Generator', icon: '🧪', load: () => import('./tabs/testdata.js'), group: 'data', keys: 'test data generator sample fake records sandbox seed populate' },
  { id: 'guides', label: 'Walkthrough Guides', icon: '📘', load: () => import('./tabs/guides.js'), group: 'org', keys: 'walkthrough guide tour training onboarding tooltip help in-app' },
  { id: 'pageexplorer', label: 'Page Explorer', icon: '📄', load: () => import('./tabs/pageexplorer.js'), group: 'data', keys: 'lightning record page assignment flexipage app record type profile org default dynamic actions forms visibility filter' },
  { id: 'useraccess', label: 'User Access Summary', icon: '📋', load: () => import('./tabs/useraccess.js'), group: 'sec', keys: 'user access summary view summary compare two users permissions groups queues permission set assignment' },
  { id: 'perms', label: 'Access Checker', icon: '🛡', load: () => import('./tabs/perms.js'), group: 'sec', keys: 'access fls profile permission set record sharing owd can user see edit why' },
  { id: 'sharing', label: 'Sharing Settings', icon: '🤝', load: () => import('./tabs/sharing.js'), group: 'sec', keys: 'owd organization wide defaults sharing rules private public read write' },
  { id: 'bulkassign', label: 'Bulk Assign', icon: '👥', load: () => import('./tabs/bulkassign.js'), group: 'sec', keys: 'assign permission set group license many users bulk remove' },
  { id: 'limits', label: 'Org Limits', icon: '📊', load: () => import('./tabs/limits.js'), group: 'org', keys: 'api storage' },
  { id: 'licenses', label: 'License Usage', icon: '🎫', load: () => import('./tabs/licenses.js'), group: 'org', keys: 'license unused idle inactive users last login free licenses' },
  { id: 'loginhistory', label: 'Login History', icon: '🔐', load: () => import('./tabs/loginhistory.js'), group: 'org', keys: 'login history logins inactive idle users last login failed ip profile monitoring' },
  { id: 'eventlogs', label: 'Event Log Files', icon: '📒', load: () => import('./tabs/eventlogs.js'), group: 'org', keys: 'event monitoring log files login history api usage csv download' },
  { id: 'apistats', label: 'API Statistics', icon: '📶', load: () => import('./tabs/apistats.js'), group: 'org', keys: 'api calls requests slow errors timing rest soap tooling statistics' },
  { id: 'apexsize', label: 'Apex Size', icon: '📏', load: () => import('./tabs/apexsize.js'), group: 'debug', keys: 'apex character limit code size unused classes free space 6000000 12000000' },
  { id: 'apexdeps', label: 'Apex Dependencies', icon: '🕸', load: () => import('./tabs/apexdeps.js'), group: 'debug', keys: 'apex class dependency graph callers uses references impact' },
  { id: 'sandbox', label: 'Sandbox Refresh Checklist', icon: '🧰', load: () => import('./tabs/sandbox.js'), group: 'org', keys: 'sandbox refresh invalid email scheduled jobs named credentials post refresh' },
  { id: 'privileged', label: 'Privileged Access', icon: '🔑', load: () => import('./tabs/privileged.js'), group: 'sec', keys: 'modify all data view all admin security least privilege unused permission sets' },
  { id: 'reportclean', label: 'Reports Cleanup', icon: '🗑', load: () => import('./tabs/reportclean.js'), group: 'data', keys: 'reports dashboards unused stale folders cleanup' },
  { id: 'releasenotes', label: 'Release Notes', icon: '📝', load: () => import('./tabs/releasenotes.js'), group: 'release', keys: 'release notes changelog what changed components date range' },
  { id: 'multiorg', label: 'All Orgs', icon: '🌐', load: () => import('./tabs/multiorg.js'), group: 'org', keys: 'multi org dashboard sandboxes production storage api compare' },
];

// Company policy can remove AI; hide the AI tab and every AI button.
const POLICY = await getPolicy();
if (POLICY.disableAI) {
  TABS.splice(TABS.findIndex((t) => t.id === 'ai'), 1);
  document.documentElement.classList.add('no-ai');
}
// Outside AI providers were removed in 2.8.18: drop any API key an older version kept.
try {
  chrome.storage.session?.remove?.(['aiKey:claude', 'aiKey:openai', 'aiKey:gemini'])?.catch?.(() => {});
  chrome.storage.local.remove(['aiKey', 'aiKey:claude', 'aiKey:openai', 'aiKey:gemini', 'aiProvider'])?.catch?.(() => {});
} catch { /* cleanup only: never stop the app from starting */ }

// Safety net: an error no tool caught shows as a message instead of a button that silently does nothing.
window.addEventListener('unhandledrejection', (e) => { toast(`Something went wrong: ${e.reason && e.reason.message ? e.reason.message : e.reason}`, 'bad'); });
window.addEventListener('error', (e) => { if (e.message) toast(`Something went wrong: ${e.message}`, 'bad'); });

// Menu groups, in the order shown. Tools are listed under their group whatever their order in TABS.
const GROUPS = [
  { id: 'build', icon: '🛠', label: 'Build', ws: ['dev'] },
  { id: 'debug', icon: '🐞', label: 'Debug & Quality', ws: ['dev'] },
  { id: 'release', icon: '🚀', label: 'Release', ws: ['dev'] },
  { id: 'data', icon: '🗃', label: 'Data & Schema', ws: ['dev', 'admin'] },
  { id: 'sec', icon: '🔐', label: 'Security & Access', ws: ['admin'] },
  { id: 'org', icon: '🏢', label: 'Org', ws: ['admin'] },
];
const groupLabel = (id) => (GROUPS.find((g) => g.id === id) || { label: id }).label;

const state = { sessions: [], conn: null, active: null, mounted: {}, loading: {}, prefilled: new Set(), pageRecord: null };
const nav = $('#nav');
const panes = $('#panes');
const orgSelect = $('#orgSelect');
const orgInfo = $('#orgInfo');
const openOrg = $('#openOrg');
const params = new URLSearchParams(location.search);

// ---------- Theme ----------
const THEMES = ['auto', 'light', 'dark'];
const THEME_ICON = { auto: '🌓', light: '☀️', dark: '🌙' };
async function applyTheme(t) {
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  $('#themeBtn').textContent = THEME_ICON[t];
  $('#themeBtn').title = `Theme: ${t} (click to change)`;
}
$('#themeBtn').addEventListener('click', async () => {
  const cur = await load('theme', 'auto');
  const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
  await save('theme', next);
  applyTheme(next);
});
load('theme', 'auto').then(applyTheme);

// ---------- Menu style: the left menu's surface (wood by default). Colours, logo and the rest stay the same. ----------
// To add a style later: one entry here and one ":root[data-menu=…]" line in app.css.
const MENU_STYLES = [
  { id: 'wood', name: 'Wood', hint: 'Warm oak (default)' },
  { id: 'walnut', name: 'Walnut', hint: 'Dark wood' },
  { id: 'bamboo', name: 'Bamboo', hint: 'Light and fresh' },
  { id: 'marble', name: 'Marble', hint: 'White stone' },
  { id: 'slate', name: 'Slate', hint: 'Grey stone' },
  { id: 'leather', name: 'Leather', hint: 'Stitched brown leather' },
  { id: 'carbon', name: 'Carbon', hint: 'Carbon fibre weave' },
  { id: 'glass', name: 'Glass', hint: 'Frosted, see-through' },
  { id: 'metal', name: 'Metal', hint: 'Brushed aluminium' },
  { id: 'linen', name: 'Linen', hint: 'Soft woven cloth' },
  { id: 'frosted', name: 'Frosted Rose', hint: 'Tinted glass, soft blur' },
  { id: 'skeuo', name: 'Skeuo', hint: 'Raised espresso leather' },
  { id: 'midnight', name: 'Midnight', hint: 'Deep navy night' },
  { id: 'ocean', name: 'Ocean', hint: 'Calm blue waves' },
  { id: 'forest', name: 'Forest', hint: 'Deep green leaves' },
  { id: 'sunset', name: 'Sunset', hint: 'Warm evening sky' },
  { id: 'aurora', name: 'Aurora', hint: 'Northern lights' },
  { id: 'graphite', name: 'Graphite', hint: 'Modern dark grey' },
  { id: 'lavender', name: 'Lavender', hint: 'Soft purple' },
  { id: 'mint', name: 'Mint', hint: 'Fresh light green' },
  { id: 'rosegold', name: 'Rose Gold', hint: 'Shiny pink gold' },
  { id: 'sand', name: 'Sand', hint: 'Desert beige' },
];
// "Auto by org": the style follows the org type, so Production never looks like a sandbox.
// shortcut: fixed mapping; let people pick their own per type if asked.
const AUTO_STYLE = { prod: 'sunset', sbx: 'ocean', dev: 'forest' };
let menuChoice = 'wood';
const applyMenuStyle = (id) => {
  const real = id === 'auto' ? (AUTO_STYLE[state.conn?.envKind] || 'wood') : id;
  if (!real || real === 'wood') document.documentElement.removeAttribute('data-menu'); else document.documentElement.setAttribute('data-menu', real);
};
load('menuStyle', 'wood').then((id) => { menuChoice = id; applyMenuStyle(id); });
async function pickStyle() {
  const cur = await load('menuStyle', 'wood');
  const body = modal('🎨 Style', `<p class="muted">Pick a style: it changes the menu and tints the whole screen to match. The orange accent and logo stay the same; 🌓 still switches light / dark.</p>
    <div class="style-top">
      <label class="style-auto"><input type="checkbox" data-auto ${cur === 'auto' ? 'checked' : ''}> 🏷 Auto by org: <b>Production</b> → Sunset, <b>Sandbox</b> → Ocean, <b>Developer</b> → Forest</label>
      <button class="btn sm" data-surprise>🎲 Surprise me</button>
      <span class="grow"></span>
      <button class="btn sm ghost" data-backup title="Saved queries, favourites, mappings, style… to a file (AI keys are left out)">💾 Back up settings</button>
      <button class="btn sm ghost" data-restore title="Load a settings file from another computer or browser">📥 Restore</button>
    </div>
    <div class="style-grid">${MENU_STYLES.map((s) => `<button class="style-opt${s.id === cur ? ' on' : ''}" data-menustyle="${s.id}">
      <span class="pv" data-menu-preview="${s.id}"></span><b>${esc(s.name)}</b><br><span class="muted mini">${esc(s.hint)}</span></button>`).join('')}</div>`, { wide: false });
  // Each preview shows the real surface: the style is switched on for a moment to read its CSS values.
  body.querySelectorAll('[data-menu-preview]').forEach((pv) => {
    const html = document.documentElement; const was = html.getAttribute('data-menu');
    applyMenuStyle(pv.dataset.menuPreview);
    const cs = getComputedStyle(html);
    pv.style.background = cs.getPropertyValue('--wood'); pv.style.color = cs.getPropertyValue('--nav-text');
    pv.innerHTML = '<span class="pv-item">🔍 SOQL</span><span class="pv-item on">🚀 Deploy</span><span class="pv-item">🧪 Tests</span>';
    if (was) html.setAttribute('data-menu', was); else html.removeAttribute('data-menu');
  });
  const pick = async (id) => {
    menuChoice = id; applyMenuStyle(id); await save('menuStyle', id);
    body.querySelector('[data-auto]').checked = id === 'auto';
    body.querySelectorAll('.style-opt').forEach((x) => x.classList.toggle('on', x.dataset.menustyle === id));
  };
  body.addEventListener('change', (e) => { if (e.target.matches('[data-auto]')) pick(e.target.checked ? 'auto' : (document.documentElement.getAttribute('data-menu') || 'wood')); });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-backup]')) return exportSettings();
    if (e.target.closest('[data-restore]')) return importSettings();
    if (e.target.closest('[data-surprise]')) {
      const now = document.documentElement.getAttribute('data-menu') || 'wood';
      const others = MENU_STYLES.filter((x) => x.id !== now);
      const s = others[Math.floor(Math.random() * others.length)];
      await pick(s.id); toast(`🎲 ${s.name}`, 'info'); return;
    }
    const b = e.target.closest('[data-menustyle]'); if (b) pick(b.dataset.menustyle);
  });
}
$('#styleBtn').addEventListener('click', pickStyle);

// ---------- Navigation ----------
// ws: workspace shown in the menu (all | dev | admin). Only filters the menu; Ctrl+K still finds every tool.
const navPrefs = { collapsed: [], favs: [], ws: 'all', recent: [], usage: {}, compact: false };
function navItem(t, inFav = false) {
  const fav = navPrefs.favs.includes(t.id);
  return `<a href="#${t.id}" data-tab="${t.id}" title="${esc(t.label)}"><span class="ico">${t.icon}</span><span class="lbl">${esc(t.label)}</span><span class="star ${fav ? 'on' : ''}" data-fav="${t.id}" title="${fav ? 'Remove from' : 'Add to'} favourites">${fav ? '★' : '☆'}</span></a>`;
}
function navSection(id, icon, label, items, { fixed = false } = {}) {
  const collapsed = !fixed && navPrefs.collapsed.includes(id);
  return `<div class="nav-sec ${collapsed ? 'collapsed' : ''}" data-sec="${id}">
    <button class="nav-group" data-g="${id}" ${fixed ? 'disabled' : ''}><span class="car">▾</span><span class="gi">${icon}</span><span class="gl">${esc(label)}</span><span class="cnt">${items.length}</span></button>
    <div class="nav-items">${items.join('')}</div></div>`;
}
function drawNav() {
  const q = (nav.querySelector('.nav-filter') || {}).value || '';
  const ql = q.trim().toLowerCase();
  const match = (t) => !ql || `${t.label} ${t.keys} ${groupLabel(t.group)}`.toLowerCase().includes(ql);
  let html = '';
  const favs = navPrefs.favs.map((id) => TABS.find((t) => t.id === id)).filter((t) => t && match(t));
  const homeTabs = TABS.filter((t) => t.group === 'home');
  if (!ql) html += `<div class="nav-sec nav-home">${homeTabs.map((t) => navItem(t)).join('')}</div>`;
  else if (homeTabs.slice(1).some(match)) html += `<div class="nav-sec nav-home">${homeTabs.slice(1).filter(match).map((t) => navItem(t)).join('')}</div>`;
  const recent = navPrefs.recent.map((id) => TABS.find((t) => t.id === id)).filter((t) => t && t.group !== 'home' && !navPrefs.favs.includes(t.id)).slice(0, 5);
  if (recent.length && !ql) html += navSection('recent', '🕘', 'Recent', recent.map((t) => navItem(t)), { fixed: true });
  if (favs.length && !ql) html += navSection('fav', '⭐', 'Favourites', favs.map((t) => navItem(t, true)), { fixed: true });
  for (const g of GROUPS) {
    if (navPrefs.ws !== 'all' && !g.ws.includes(navPrefs.ws)) continue;
    const items = TABS.filter((t) => t.group === g.id && match(t));
    if (items.length) html += navSection(g.id, g.icon, g.label, items.map((t) => navItem(t)));
  }
  if (!html) html = '<div class="nav-hint">No tool matches.</div>';
  const box = nav.querySelector('.nav-body');
  box.innerHTML = html;
  if (ql) box.querySelectorAll('.nav-sec').forEach((s) => s.classList.remove('collapsed'));
  for (const a of nav.querySelectorAll('a')) a.classList.toggle('active', a.dataset.tab === state.active);
  for (const w of nav.querySelectorAll('[data-ws]')) { const on = w.dataset.ws === navPrefs.ws; w.classList.toggle('on', on); w.setAttribute('aria-selected', on); }
  const allCollapsed = GROUPS.every((g) => navPrefs.collapsed.includes(g.id));
  const b = nav.querySelector('[data-navall]');
  if (b) { b.textContent = allCollapsed ? '⊞' : '⊟'; b.title = allCollapsed ? 'Expand all groups' : 'Collapse all groups'; }
}
function buildNav() {
  nav.innerHTML = `<div class="nav-ws" role="tablist" aria-label="Workspace">${[['all', 'All'], ['dev', '💻 Dev'], ['admin', '🛡 Admin']].map(([id, l]) => `<button role="tab" data-ws="${id}">${l}</button>`).join('')}</div><div class="nav-tools"><input class="nav-filter" placeholder="Filter tools…" spellcheck="false"><button class="nav-all" data-navall title="Collapse all groups">⊟</button><button class="nav-all" data-navcompact title="Narrow menu (icons only)" aria-label="Narrow menu">⇤</button></div>
    <div class="nav-body"></div><div class="nav-hint">Press <kbd>Ctrl</kbd> + <kbd>K</kbd> to search everything · ☆ pins a tool to Favourites</div>`;
  panes.innerHTML = TABS.map((t) => `<section class="pane" id="pane-${t.id}" hidden></section>`).join('');
  drawNav();
  load('navPrefs', null).then((p) => {
    if (p) {
      navPrefs.collapsed = (p.collapsed || []).filter((id) => GROUPS.some((g) => g.id === id)); navPrefs.favs = (p.favs || []).filter((id) => TABS.some((t) => t.id === id)); navPrefs.ws = ['all', 'dev', 'admin'].includes(p.ws) ? p.ws : 'all';
      navPrefs.recent = (p.recent || []).filter((id) => TABS.some((t) => t.id === id)).slice(0, 8);
      navPrefs.usage = p.usage && typeof p.usage === 'object' ? p.usage : {};
      navPrefs.compact = !!p.compact;
    }
    document.body.classList.toggle('nav-compact', navPrefs.compact);
    drawNav();
  }).catch(() => {});
}
const saveNav = () => save('navPrefs', navPrefs).catch(() => {});

function resetPanes() {
  for (const [id, api] of Object.entries(state.mounted)) {
    try { if (api && api.destroy) api.destroy(); } catch (e) { /* ignore */ }
    $(`#pane-${id}`).innerHTML = '';
  }
  state.mounted = {}; state.loading = {};
}

const ctx = {
  get conn() { return state.conn; },
  get tabs() { return TABS; },
  get navPrefs() { return navPrefs; },
  get recentRecords() { return state.recent || []; },
  // Recent work for Ctrl+K: code opened, queries run. {icon, label, hint, tab, payload}; kept per org (last 15).
  async remember(item) {
    if (!state.conn || !item || !item.label) return;
    const key = `recentWork:${state.conn.orgId}`;
    const list = (await load(key, []).catch(() => [])).filter((x) => x.label !== item.label);
    state.recentWork = [{ ...item, at: Date.now() }, ...list].slice(0, 15);
    await save(key, state.recentWork).catch(() => {});
  },
  async go(tabId, payload) {
    if (location.hash.slice(1) !== tabId) history.replaceState(null, '', '#' + tabId);
    await show(tabId);
    const api = state.mounted[tabId];
    if (payload && api && api.receive) api.receive(payload);
  },
};

/** SOQL for the record the app was opened from. */
const recordQuery = (r) => `SELECT FIELDS(ALL) FROM ${r.object} WHERE Id = '${r.id}' LIMIT 1`;
/** First time SOQL or Data Export opens after coming from a record page: write that record's query in (not run). */
async function prefillRecord(id) {
  if (!state.pageRecord || state.prefilled.has(id)) return;
  state.prefilled.add(id);
  await state.loading[id];
  ctx.go(id, { query: recordQuery(state.pageRecord) });
}

function show(tabId) {
  const tab = TABS.find((t) => t.id === tabId) || TABS[0];
  state.active = tab.id;
  if (tab.id !== 'home' && navPrefs.recent[0] !== tab.id) {
    navPrefs.recent = [tab.id, ...navPrefs.recent.filter((x) => x !== tab.id)].slice(0, 8);
    navPrefs.usage[tab.id] = (navPrefs.usage[tab.id] || 0) + 1;
    saveNav();
    if (!nav.querySelector('.nav-filter')?.value) drawNav();
  }
  if (navPrefs.collapsed.includes(tab.group) && !navPrefs.favs.includes(tab.id)) { navPrefs.collapsed = navPrefs.collapsed.filter((g) => g !== tab.group); saveNav(); drawNav(); }
  for (const a of nav.querySelectorAll('a')) a.classList.toggle('active', a.dataset.tab === tab.id);
  for (const t of TABS) $(`#pane-${t.id}`).hidden = t.id !== tab.id;
  const pane = $(`#pane-${tab.id}`);
  if (!state.mounted[tab.id]) {
    if (!state.conn && !tab.offline) { pane.innerHTML = noOrgHtml(); return; }
    if (!state.loading[tab.id]) {
      pane.innerHTML = spinner(`Opening ${tab.label}…`);
      const conn = state.conn;
      state.loading[tab.id] = tab.load().then((mod) => {
        if (state.conn !== conn) return; // org switched while loading
        pane.innerHTML = '';
        try { state.mounted[tab.id] = mod.mount(pane, ctx) || {}; } catch (e) { pane.innerHTML = errorBox(e); }
      }).catch((e) => { pane.innerHTML = errorBox(e); }).finally(() => { delete state.loading[tab.id]; });
    }
    if (['soql', 'export'].includes(tab.id)) prefillRecord(tab.id);
    return state.loading[tab.id];
  }
}

function noOrgHtml() {
  return `<div class="welcome">
    <h2>No Salesforce org connected</h2>
    <ol>
      <li>Log in to your Salesforce org (production, sandbox or scratch org) in this Chrome browser.</li>
      <li>Click <b>⟳</b> at the top to detect it, then pick it from the list.</li>
    </ol>
    <p class="muted">SF DevKit uses your existing browser session. No passwords are stored and no data leaves your browser except calls to your own org.</p>
  </div>`;
}

// ---------- Org name and colour of your own ("Nissan QA", red for prod) ----------
async function drawOrgNick(conn) {
  const box = document.getElementById('orgNick'); if (!box) return;
  const n = (await load('orgNicks', {}))[conn.orgId];
  const top = document.querySelector('header.topbar');
  top.style.boxShadow = n?.color ? `inset 0 -3px 0 ${n.color}` : '';
  box.innerHTML = n?.name ? `<button class="org-nick" style="--nc:${esc(n.color || '#ea580c')}" title="Your name for this org · click to change">${esc(n.name)}</button>`
    : '<button class="btn sm ghost" title="Give this org your own name and colour">🏷 Name this org</button>';
  box.firstElementChild.onclick = () => nameOrg(conn);
}
async function nameOrg(conn) {
  const all = await load('orgNicks', {}); const n = all[conn.orgId] || {};
  const COLORS = ['#c23934', '#ea580c', '#d4a017', '#2e844a', '#0b5cab', '#7c3aed', '#db2777', '#4b5563'];
  const body = modal('🏷 Name this org', `<p class="muted">Only on this computer. Shown in the top bar and the org list, with a coloured line under the top bar.</p>
    <label>Name <input class="input" data-n maxlength="30" placeholder="e.g. Nissan QA" value="${esc(n.name || '')}"></label>
    <div class="nick-cols">${COLORS.map((c) => `<button class="nick-col${c === n.color ? ' on' : ''}" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>
    <div class="row"><button class="btn primary" data-save>Save</button> ${n.name ? '<button class="btn ghost" data-clear>Remove</button>' : ''}</div>`, { wide: false });
  let color = n.color || COLORS[1];
  body.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-c]');
    if (c) { color = c.dataset.c; body.querySelectorAll('.nick-col').forEach((x) => x.classList.toggle('on', x === c)); return; }
    if (e.target.closest('[data-save], [data-clear]')) {
      const name = body.querySelector('[data-n]').value.trim();
      if (e.target.closest('[data-clear]') || !name) delete all[conn.orgId]; else all[conn.orgId] = { name, color };
      await save('orgNicks', all); body.closest('.modal').remove();
      drawOrgNick(conn);
      const opt = orgSelect.querySelector(`option[value="${conn.orgId}"]`); const s = state.sessions.find((x) => x.orgId === conn.orgId);
      if (opt && s) opt.textContent = all[conn.orgId] ? `${all[conn.orgId].name} · ${orgLabel(s)}` : orgLabel(s);
    }
  });
}

const orgLabel = (s) => s.host.replace(/\.my\.salesforce\.com$/, '').replace(/\.salesforce\.com$/, '');

async function detectSessions(preferHost) {
  orgSelect.innerHTML = '<option>Detecting orgs…</option>';
  state.sessions = await findSessions();
  if (!state.sessions.length) {
    orgSelect.innerHTML = '<option value="">No logged-in org found</option>';
    orgInfo.innerHTML = '';
    state.conn = null; setAiConn(null);
    setEnv(null);
    resetPanes();
    show(state.active);
    return;
  }
  let pick = null;
  if (preferHost) {
    const orgId = await orgIdForHost(preferHost);
    pick = state.sessions.find((s) => s.orgId === orgId) || state.sessions.find((s) => s.host === toApiHost(preferHost));
  }
  if (!pick) {
    const last = await load('lastOrg', null);
    pick = state.sessions.find((s) => s.orgId === last) || state.sessions[0];
  }
  const nicks = await load('orgNicks', {});
  orgSelect.innerHTML = state.sessions.map((s) => `<option value="${esc(s.orgId)}" ${s === pick ? 'selected' : ''}>${esc(nicks[s.orgId]?.name ? `${nicks[s.orgId].name} · ${orgLabel(s)}` : orgLabel(s))}</option>`).join('');
  await connect(pick);
}

function setEnv(kind) {
  if (menuChoice === 'auto') applyMenuStyle('auto');
  document.body.classList.toggle('env-prod', kind === 'prod');
  document.body.classList.toggle('env-sbx', kind === 'sbx');
  document.body.classList.toggle('env-dev', kind === 'dev');
  $('#prodBanner').hidden = kind !== 'prod';
  if (POLICY.readOnlyProduction) $('#prodBanner').textContent = `🔒 PRODUCTION ORG — read-only (${POLICY.lockedByCompany ? 'company policy' : 'your Production lock'}). Reading and check-only validation still work.`;
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-limitx]')) { document.getElementById('limitAlert').innerHTML = ''; }
  if (e.target.closest('[data-limits]')) { e.preventDefault(); ctx.go('limits', {}); }
});

async function connect(session) {
  resetPanes();
  const la = document.getElementById('limitAlert'); if (la) la.innerHTML = '';
  state.conn = null; setAiConn(null);
  orgInfo.innerHTML = spinner('Connecting…');
  const conn = new SFConnection(session);
  try {
    await conn.init();
    state.conn = conn;
    setAiConn(conn);
    // BAL-2: metadata index for the palette; refreshed in the background once a day.
    state.mdIdx = null;
    loadIndex(conn.orgId).then((i) => {
      if (state.conn !== conn) return;
      state.mdIdx = i;
      if (!i || Date.now() - i.at > INDEX_MAX_AGE) getIndex(conn, { refresh: true }).then((x) => { if (state.conn === conn) state.mdIdx = x; }).catch(() => {});
    }).catch(() => {});
    save('lastOrg', session.orgId);
    state.recentWork = [];
    load(`recentWork:${session.orgId}`, []).then((l) => { if (state.conn === conn) state.recentWork = l; }).catch(() => {});
    const kind = conn.envKind;
    setEnv(kind);
    orgInfo.innerHTML = `<span id="orgNick"></span>
      <span class="env ${kind}">${({ sbx: 'Sandbox', dev: 'Developer', prod: 'Production' })[kind]}</span>
      <span title="${esc(conn.user?.Username || '')}">${esc(conn.user?.Name || '')}</span>
      <span class="muted">· ${esc(conn.org?.Name || session.host)} · API v${esc(conn.apiVersion)}</span>`;
    drawOrgNick(conn);
    openOrg.href = conn.lightningUrl + '/lightning/page/home';
    document.title = `SF DevKit · ${orgLabel(session)}`;
    conn.describeGlobal().catch(() => {});
    // Limits nearly used up: strip under the top bar + "!" on the toolbar icon.
    import('./limitalert.js').then(({ checkLimits, alertHtml }) => checkLimits(conn).then((list) => {
      if (state.conn !== conn) return;
      let box = document.getElementById('limitAlert');
      if (!box) { box = document.createElement('div'); box.id = 'limitAlert'; document.querySelector('header.topbar').after(box); }
      box.innerHTML = alertHtml(list);
      if (list.length) { chrome.action?.setBadgeBackgroundColor?.({ color: '#c23934' }); chrome.action?.setBadgeText?.({ text: '!' }); }
    })).catch(() => {});
  } catch (e) {
    setEnv(null);
    orgInfo.innerHTML = `<span class="err-n">⚠ ${esc(e.message)}</span>`;
    toast(e.message, 'bad');
  }
  show(state.active);
  const rec = params.get('record');
  if (rec && state.conn) { params.delete('record'); ctx.go('record', { id: rec }); }
  const arg = params.get('arg');
  if (arg && state.conn) {
    params.delete('arg');
    const rec = arg.match(/^(rec|page):(\w+):([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)$/)?.slice(1); // from the page: rec|page:Object:Id
    const kind = rec?.[0]; if (rec) rec[0] = 'rec'; // rec[1] object, rec[2] Id, as before
    if (rec && rec[1] === 'Record') { // console tab URLs carry only the Id
      try { rec[1] = (await state.conn.describeGlobal()).sobjects.find((o) => o.keyPrefix && rec[2].startsWith(o.keyPrefix))?.name || 'Record'; } catch (e) { /* keep */ }
    }
    if (rec && rec[1] !== 'Record') state.pageRecord = { object: rec[1], id: rec[2] }; // so SOQL / Data Export opened later start with this record
    if (kind === 'page') { if (['soql', 'export'].includes(state.active)) prefillRecord(state.active); }
    else if (rec && state.active === 'soql' && state.pageRecord) { state.prefilled.add('soql'); ctx.go('soql', { query: recordQuery(state.pageRecord), autorun: true }); }
    else if (rec && state.active === 'export' && state.pageRecord) { state.prefilled.add('export'); ctx.go('export', { query: recordQuery(state.pageRecord) }); }
    else if (rec && state.active === 'pageexplorer') ctx.go('pageexplorer', { object: rec[1], recordId: rec[2] });
    else if (rec && state.active === 'perms') ctx.go('perms', { recordId: rec[2], userId: state.conn.user?.Id, autorun: true }); // start with the logged-in user
    else if (state.active === 'useraccess' && /^user:005\w{12}(\w{3})?$/.test(arg)) ctx.go('useraccess', { userId: arg.slice(5) });
    else if (['soql', 'export'].includes(state.active) && arg === 'q:mini') { // a query typed in the on-page menu
      const { miniQuery } = await chrome.storage.local.get('miniQuery').catch(() => ({}));
      chrome.storage.local.remove('miniQuery').catch(() => {});
      if (miniQuery) ctx.go(state.active, state.active === 'soql' ? { query: String(miniQuery).slice(0, 20000), autorun: true } : { query: String(miniQuery).slice(0, 20000) });
    }
    else ctx.go(state.active, { arg });
  }
}

// ---------- Command palette (Ctrl/Cmd + K) ----------
const pal = $('#palette');
const palIn = $('#paletteInput');
const palList = $('#paletteList');
let palItems = [];
let palSel = 0;

function paletteItems(q) {
  const items = [];
  const t = q.trim();
  if (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(t) && /\d/.test(t)) items.push({ icon: '🧾', label: `Inspect record ${t}`, run: () => ctx.go('record', { id: t }) });
  if (/^select\s/i.test(t)) items.push({ icon: '🔍', label: `Run SOQL: ${t.slice(0, 70)}`, run: () => ctx.go('soql', { query: t, autorun: true }) });
  // Navigator-style commands: count lead, new case, list account, fields account
  const cmd = /^(count|c|new|n|list|li|fields|f)\s+(.+)$/i.exec(t);
  const gd = state.conn && state.conn.globalData;
  if (cmd && gd) {
    const v = cmd[1].toLowerCase()[0] === 'c' ? 'count' : cmd[1].toLowerCase().startsWith('n') ? 'new' : cmd[1].toLowerCase().startsWith('l') ? 'list' : 'fields';
    const w = cmd[2].trim().toLowerCase();
    const objs = gd.sobjects.filter((o) => (v === 'new' ? o.createable : o.queryable) && o.layoutable && `${o.name} ${o.label} ${o.labelPlural}`.toLowerCase().includes(w))
      .sort((a, b) => (a.name.toLowerCase() === w || a.label.toLowerCase() === w ? -1 : 0) - (b.name.toLowerCase() === w || b.label.toLowerCase() === w ? -1 : 0) || a.label.length - b.label.length).slice(0, 5);
    const lx = state.conn.lightningUrl;
    for (const o of objs) {
      if (v === 'count') items.push({ icon: '🔢', label: `Count ${o.labelPlural || o.label}`, hint: o.name, run: () => ctx.go('soql', { query: `SELECT COUNT() FROM ${o.name}`, autorun: true }) });
      if (v === 'new') items.push({ icon: '➕', label: `New ${o.label}`, hint: o.name, run: () => window.open(`${lx}/lightning/o/${o.name}/new`, '_blank') });
      if (v === 'list') items.push({ icon: '📋', label: `${o.labelPlural || o.label} list view`, hint: o.name, run: () => window.open(`${lx}/lightning/o/${o.name}/list`, '_blank') });
      if (v === 'fields') items.push({ icon: '🏷️', label: `Fields of ${o.label}`, hint: o.name, run: () => window.open(`${lx}/lightning/setup/ObjectManager/${o.name}/FieldsAndRelationships/view`, '_blank') });
    }
  }
  if (/^\/services\//.test(t)) items.push({ icon: '🌐', label: `GET ${t}`, run: () => { ctx.go('rest'); setTimeout(() => { const p = document.querySelector('#pane-rest [data-el="path"]'); if (p) { p.value = t; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); } }, 50); } });
  const ql = t.toLowerCase();
  // Empty box: the records you looked at last in this org.
  // Recent work (code, queries) first; typing filters it too.
  for (const r of (state.recentWork || []).filter((x) => !t || `${x.label} ${x.hint || ''}`.toLowerCase().includes(t.toLowerCase())).slice(0, t ? 5 : 10)) {
    items.push({ icon: r.icon || '🕘', label: r.label, hint: `Recent · ${r.hint || ''}`, run: () => ctx.go(r.tab, r.payload) });
  }
  if (!t && state.recent && state.recent.length) {
    for (const r of state.recent) items.push({ icon: '🕘', label: r.Name || r.Id, hint: `Recently viewed ${r.Type || ''}`.trim(), run: () => ctx.go('record', { id: r.Id }) });
  }
  if (state.conn && state.mdIdx) {
    const c = state.conn;
    for (const m of searchIndex(state.mdIdx, t, 8)) {
      const arg = openArgFor(m.t, m.n);
      const run = arg ? () => ctx.go('codeedit', { arg })
        : m.t === 'Flow' ? () => window.open(`${c.lightningUrl}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(m.id)}`, '_blank', 'noopener')
          : () => window.open(`${c.lightningUrl}/lightning/setup/ObjectManager/${encodeURIComponent(m.n)}/Details/view`, '_blank', 'noopener');
      items.push({ icon: TYPE_ICON[m.t] || '•', label: m.label && m.label !== m.n ? `${m.n} (${m.label})` : m.n, hint: TYPE_LABEL[m.t], run });
    }
  }
  for (const tab of TABS) {
    if (!ql || `${tab.label} ${tab.keys}`.toLowerCase().includes(ql)) items.push({ icon: tab.icon, label: tab.label, hint: groupLabel(tab.group), run: () => ctx.go(tab.id) });
  }
  for (const s of state.sessions) {
    if (!ql || ('switch org ' + orgLabel(s)).toLowerCase().includes(ql)) items.push({ icon: '🔁', label: `Switch org: ${orgLabel(s)}`, run: () => { orgSelect.value = s.orgId; connect(s); } });
  }
  const extra = [
    { icon: '🌓', label: 'Toggle theme (auto / light / dark)', run: () => $('#themeBtn').click() },
    { icon: '🎲', label: 'Surprise me: random style', run: () => { const o = MENU_STYLES.filter((x) => x.id !== (document.documentElement.getAttribute('data-menu') || 'wood')); const p = o[Math.floor(Math.random() * o.length)]; menuChoice = p.id; applyMenuStyle(p.id); save('menuStyle', p.id); toast(`🎲 ${p.name}`, 'info'); } },
    { icon: '🎨', label: 'Change menu style (wood, walnut, bamboo, marble, slate, leather, carbon, glass, metal, linen, frosted, skeuo, midnight, ocean, forest, sunset…)', run: () => pickStyle() },
    { icon: '🔗', label: 'Find endpoints that still point to production (named credentials, remote sites)', hint: 'after a sandbox refresh', run: () => ctx.go('sandbox') },
    { icon: '📸', label: 'Store screenshot of this screen (1280 × 800, for Chrome / Edge / Firefox)', run: storeShotDialog },
    { icon: '💾', label: 'Export settings (saved queries, favourites, mappings) to a file', run: exportSettings },
    { icon: '📥', label: 'Import settings from a file', run: importSettings },
    { icon: '🗂', label: 'Refresh metadata search index for this org', run: async () => { if (!state.conn) return; toast('Refreshing the metadata index…', 'info'); try { state.mdIdx = await getIndex(state.conn, { refresh: true }); toast(`Indexed ${state.mdIdx.items.length.toLocaleString()} names`, 'ok'); } catch (e) { toast(e.message, 'bad'); } } },
    { icon: '🏷', label: 'Toggle field API names on Salesforce record pages', run: async () => { const v = !(await load('apiOverlay', false)); await save('apiOverlay', v); toast(`Field API names ${v ? 'on' : 'off'}`, 'ok'); } },
    { icon: '⌨️', label: 'Toggle the Ctrl+Shift+K navigator on Salesforce pages', run: async () => { const v = !(await load('pagePalette', true)); await save('pagePalette', v); toast(`In-page navigator ${v ? 'on' : 'off'} — reload Salesforce tabs`, 'ok'); } },
    { icon: '🎨', label: 'Toggle org colours (favicon + [PROD]/[SBX] tab label) on Salesforce pages', run: async () => { const v = !(await load('orgIdentity', true)); await save('orgIdentity', v); toast(`Org colours ${v ? 'on' : 'off'} — reload Salesforce tabs`, 'ok'); } },
    { icon: '🔒', label: `Production lock: ${LOCKS[POLICY.prodLock] || 'Off'}${POLICY.lockedByCompany ? ' · company policy is ' + LOCKS[POLICY.lockedByCompany] : ''}`, hint: 'protect production orgs from changes', run: prodLockDialog },
    { icon: '🔘', label: 'Floating DevKit button (Kit) on Salesforce pages: show / hide', run: async () => { const v = !(await load('showFloat', true)); await save('showFloat', v); toast(`Floating DevKit button ${v ? 'shown' : 'hidden'} on Salesforce pages (refresh the page)`, 'ok'); } },
    { icon: '↗', label: 'Open org in new tab', run: () => openOrg.click() },
    { icon: '🛠', label: 'Open Setup', run: () => state.conn && window.open(state.conn.lightningUrl + '/lightning/setup/SetupOneHome/home', '_blank') },
  ];
  for (const x of extra) if (!ql || x.label.toLowerCase().includes(ql)) items.push(x);
  if (ql && state.conn) {
    for (const [label, path] of SETUP_PAGES) if (`setup ${label}`.toLowerCase().includes(ql)) items.push({ icon: '⚙️', label: `Setup: ${label}`, run: () => window.open(`${state.conn.lightningUrl}/lightning/setup/${path}`, '_blank') });
    const g = state.conn.globalData; // filled once describeGlobal has resolved
    if (g && ql.length >= 3) for (const o of g.sobjects) if (`${o.label} ${o.name}`.toLowerCase().includes(ql) && o.layoutable) items.push({ icon: '🗂️', label: `Object Manager: ${o.label}`, hint: o.name, run: () => window.open(`${state.conn.lightningUrl}/lightning/setup/ObjectManager/${o.name}/Details/view`, '_blank') });
    if (ql.length >= 3) items.push({ icon: '🔦', label: `Search org code for "${t}"`, run: () => ctx.go('search', { q: t }) });
  }
  return items.slice(0, 18);
}
function drawPalette() {
  palItems = paletteItems(palIn.value);
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  palList.innerHTML = palItems.map((it, i) => `<div class="pal-item ${i === palSel ? 'sel' : ''}" data-i="${i}"><span class="ico">${it.icon}</span>${esc(it.label)}${it.hint ? `<span class="muted"> · ${esc(it.hint)}</span>` : ''}</div>`).join('')
    || '<div class="pal-item muted">No match. Tip: paste a record Id, a SELECT query or a /services/ path, or type count lead, new case, list account, fields opportunity.</div>';
}
function openPalette() { pal.hidden = false; palIn.value = ''; palSel = 0; drawPalette(); palIn.focus(); loadRecent(); }
// Recently viewed records (RecentlyViewed), refreshed each time the palette opens.
function loadRecent() {
  const c = state.conn;
  if (!c) return;
  c.query('SELECT Id, Name, Type FROM RecentlyViewed WHERE Type != null ORDER BY LastViewedDate DESC LIMIT 12')
    .then((r) => { if (state.conn === c) { state.recent = r.records.filter((x) => /^[a-zA-Z0-9]{15,18}$/.test(x.Id)); if (!pal.hidden && !palIn.value.trim()) drawPalette(); } })
    .catch(() => {});
}

// Production lock: the user's own guard. Company policy (managed storage) can only be tightened, never loosened.
function prodLockDialog() {
  const rank = { off: 0, readonly: 1, block: 2 };
  const min = rank[POLICY.lockedByCompany] || 0;
  const help = { off: 'SF DevKit works normally in every org.', readonly: 'In production orgs you can read, query, export and validate, but nothing can be changed (no saves, deletes, deploys or anonymous Apex).', block: 'SF DevKit does not work in production orgs at all. Sandboxes and developer orgs are not affected.' };
  const body = modal('🔒 Production lock', `
    <p>Protects production orgs from accidental changes. Applies to every production org you open.</p>
    ${Object.entries(LOCKS).map(([k, v]) => `<label class="field" style="display:block;margin:8px 0;${rank[k] < min ? 'opacity:.5' : ''}"><input type="radio" name="pl" value="${k}" ${k === POLICY.prodLock || (rank[k] === min && rank[POLICY.prodLock] < min) ? 'checked' : ''} ${rank[k] < min ? 'disabled' : ''}> <b>${esc(v)}</b><br><small class="muted">${esc(help[k])}</small></label>`).join('')}
    ${min ? `<p class="note">Your company set <b>${esc(LOCKS[POLICY.lockedByCompany])}</b>, so weaker options are not available.</p>` : ''}
    <div class="toolbar"><span class="grow"></span><button class="btn primary" data-ok>Save</button></div>`, { wide: false });
  body.querySelector('[data-ok]').addEventListener('click', async () => {
    const v = body.querySelector('input[name="pl"]:checked')?.value || 'off';
    await save('prodLock', v);
    toast(`Production lock: ${LOCKS[v]}. Reloading…`, 'ok');
    setTimeout(() => location.reload(), 600);
  });
}

// Settings backup: saved queries, favourites, mappings and preferences. API keys and caches are left out.
const SKIP_KEY = (k) => /^aiKey/.test(k) || /^mdIndex:/.test(k);
async function exportSettings() {
  const all = await chrome.storage.local.get(null);
  const out = Object.fromEntries(Object.entries(all).filter(([k]) => !SKIP_KEY(k)));
  const blob = new Blob([JSON.stringify({ app: 'SF DevKit', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), settings: out }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `sf-devkit-settings_${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`Exported ${Object.keys(out).length} settings (AI keys are not included)`, 'ok');
}
function importSettings() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    try {
      const j = JSON.parse(await inp.files[0].text());
      if (!j || j.app !== 'SF DevKit' || typeof j.settings !== 'object') throw new Error('This is not an SF DevKit settings file.');
      const keys = Object.keys(j.settings).filter((k) => !SKIP_KEY(k));
      if (!confirm(`Import ${keys.length} settings? Settings with the same name are replaced; others stay as they are.`)) return;
      await chrome.storage.local.set(Object.fromEntries(keys.map((k) => [k, j.settings[k]])));
      toast('Settings imported. Reloading…', 'ok'); setTimeout(() => location.reload(), 800);
    } catch (e) { toast(e.message, 'bad'); }
  };
  inp.click();
}
// 📸 Store screenshot: caption or plain, then the screen is drawn without the dialog.
function storeShotDialog() {
  const tab = TABS.find((t) => t.id === state.active) || TABS[0];
  const body = modal('📸 Store screenshot', `<p class="muted">Draws this screen at 1280 × 800, the size the Chrome, Edge and Firefox stores take. Org names and data on screen are in the picture: use a demo org.</p>
    <label>Caption (leave empty for a plain screenshot)<input class="input" data-cap value="${esc(`${tab.icon} ${tab.label}: `)}" style="width:100%"></label>
    <div class="toolbar"><span class="grow"></span><button class="btn primary" data-shot>📸 Save PNG</button></div>`, { wide: false });
  body.querySelector('[data-shot]').addEventListener('click', async () => {
    const cap = body.querySelector('[data-cap]').value.trim();
    body.closest('.modal').remove();
    await new Promise((r) => setTimeout(r, 250));
    try {
      const { storeShot } = await import('./storeshot.js');
      const png = await storeShot(cap.replace(/:\s*$/, '') === `${tab.icon} ${tab.label}` ? '' : cap);
      const a = document.createElement('a'); a.href = URL.createObjectURL(png); a.download = `sf-devkit_${tab.id}_1280x800.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('Screenshot saved (1280 × 800)', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
  });
}
function closePalette() { pal.hidden = true; }
function runPal(i) { const it = palItems[i]; closePalette(); if (it) it.run(); }

// ---------- every results table: sort by clicking a header, filter box, copy error ----------
document.addEventListener('click', (e) => {
  const th = e.target.closest('table.grid thead th');
  if (th && !e.target.closest('input,button,select,a') && th.textContent.trim()) {
    const tbl = th.closest('table');
    const tb = tbl.tBodies[0];
    if (!tb || tb.querySelector('td[colspan]')) return; // tables with detail rows keep their order
    const idx = [...th.parentNode.children].indexOf(th);
    const dir = th.dataset.dir === 'asc' ? 'desc' : 'asc';
    th.parentNode.querySelectorAll('th').forEach((x) => delete x.dataset.dir);
    th.dataset.dir = dir;
    const rows = [...tb.rows].map((r, i) => ({ r, i, k: cellKey(r.cells[idx]?.textContent) }));
    rows.sort((a, b) => {
      if (a.k === null || b.k === null) return a.k === b.k ? a.i - b.i : a.k === null ? 1 : -1;
      const c = typeof a.k === 'number' && typeof b.k === 'number' ? a.k - b.k : String(a.k).localeCompare(String(b.k), undefined, { numeric: true });
      return (dir === 'asc' ? c : -c) || a.i - b.i;
    });
    rows.forEach((x) => tb.appendChild(x.r));
    return;
  }
  const ce = e.target.closest('[data-copyerr]');
  if (ce) { const m = ce.closest('.error-box')?.querySelector('.emsg'); if (m) navigator.clipboard.writeText(m.textContent.replace(/^⚠️\s*/, '')).then(() => toast('Error copied', 'ok')); }
});
document.addEventListener('input', (e) => {
  if (!e.target.classList.contains('tfilter')) return;
  const q = e.target.value.trim().toLowerCase();
  const wrap = e.target.closest('.tfilter-wrap').nextElementSibling;
  wrap?.querySelectorAll('tbody tr').forEach((r) => { r.hidden = !!q && !r.textContent.toLowerCase().includes(q); });
});
// Show a table's filter box only on screens that do not already have their own filter.
new MutationObserver(() => {
  document.querySelectorAll('.tfilter-wrap[hidden]:not([data-seen])').forEach((w) => {
    w.dataset.seen = '1';
    const scope = w.closest('.pane, .modal') || document.body;
    const own = [...scope.querySelectorAll('input[placeholder^="Filter"]')].some((i) => !i.classList.contains('tfilter'));
    if (!own) w.hidden = false;
  });
}).observe(document.body, { childList: true, subtree: true });

// Id menu: clicking a record Id in any results table offers Show all data, Query record, View in Salesforce and Copy Id.
// Ctrl / ⌘ / middle click still opens the record directly.
function closeIdMenu() { document.querySelectorAll('.id-menu').forEach((m) => m.remove()); }
document.addEventListener('click', async (e) => {
  const a = e.target.closest('a.idlink');
  if (!e.target.closest('.id-menu')) closeIdMenu();
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0 || !state.conn) return;
  const id = a.dataset.id || '';
  if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id)) return;
  e.preventDefault();
  const menu = document.createElement('div');
  menu.className = 'id-menu';
  menu.innerHTML = `<button data-im="peek">👁 Quick view <small>fields in a side panel</small></button>
    <button data-im="all">📋 Show all data <small>view and edit every field</small></button>
    <button data-im="query">🔎 Query record</button>
    <button data-im="sf">☁️ View in Salesforce</button>
    <button data-im="copy">📄 Copy Id</button>`;
  const r = a.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, window.innerWidth - 240)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  document.body.appendChild(menu);
  if (r.bottom + menu.offsetHeight + 8 > window.innerHeight) menu.style.top = `${Math.max(8, r.top - menu.offsetHeight - 4)}px`;
  menu.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-im]');
    if (!b) return;
    closeIdMenu();
    const conn = state.conn;
    if (b.dataset.im === 'peek') quickView(id);
    if (b.dataset.im === 'all') ctx.go('record', { id });
    if (b.dataset.im === 'sf') window.open(conn.recordUrl(id), '_blank', 'noopener');
    if (b.dataset.im === 'copy') navigator.clipboard.writeText(id).then(() => toast('Copied', 'ok'));
    if (b.dataset.im === 'query') {
      try {
        const g = await conn.describeGlobal();
        const o = (g.sobjects || []).find((x) => x.keyPrefix === id.slice(0, 3));
        if (!o) { toast('Could not tell which object this Id belongs to', 'info'); return; }
        ctx.go('soql', { query: `SELECT FIELDS(ALL) FROM ${o.name} WHERE Id = '${id}' LIMIT 1`, autorun: true });
      } catch (err) { toast(err.message, 'bad'); }
    }
  });
});
// Quick view: a record's filled-in fields beside the results, so you don't lose your place in the table.
async function quickView(id) {
  document.querySelector('.drawer')?.remove();
  const d = document.createElement('aside');
  d.className = 'drawer';
  d.setAttribute('aria-label', 'Record quick view');
  d.innerHTML = `<div class="drawer-head"><b>Record</b><button class="btn sm ghost" data-dclose aria-label="Close">✕</button></div><div class="drawer-body">${spinner('Reading record…')}</div>`;
  document.body.appendChild(d);
  d.addEventListener('click', (e) => { if (e.target.closest('[data-dclose]')) d.remove(); });
  const conn = state.conn;
  try {
    const g = await conn.describeGlobal();
    const o = (g.sobjects || []).find((x) => x.keyPrefix === id.slice(0, 3));
    if (!o) throw new Error('Could not tell which object this Id belongs to.');
    const [rec, desc] = await Promise.all([conn.rest(`/sobjects/${o.name}/${id}`), conn.describe(o.name)]);
    const label = Object.fromEntries(desc.fields.map((f) => [f.name, f.label]));
    const rows = Object.entries(rec).filter(([k, v]) => k !== 'attributes' && v !== null && v !== '' && v !== false).sort((a, b) => (label[a[0]] || a[0]).localeCompare(label[b[0]] || b[0]));
    d.querySelector('.drawer-head b').textContent = `${o.label}: ${rec.Name || rec.Subject || rec.CaseNumber || id}`;
    d.querySelector('.drawer-body').innerHTML = `<div class="toolbar"><button class="btn sm" data-dall>📋 All fields & edit</button><a class="btn sm" target="_blank" rel="noopener" href="${esc(conn.recordUrl(id))}">Open in Salesforce ↗</a></div>
      <dl class="kv">${rows.map(([k, v]) => `<dt title="${esc(k)}">${esc(label[k] || k)}</dt><dd>${typeof v === 'object' ? `<code>${esc(JSON.stringify(v))}</code>` : /^[a-zA-Z0-9]{18}$/.test(String(v)) ? `<a class="idlink" data-id="${esc(v)}" href="${esc(conn.recordUrl(v))}">${esc(v)}</a>` : esc(v)}</dd>`).join('')}</dl>
      <div class="note">Empty and false fields are hidden.</div>`;
    d.querySelector('[data-dall]').addEventListener('click', () => { d.remove(); ctx.go('record', { id }); });
  } catch (e) { d.querySelector('.drawer-body').innerHTML = errorBox(e); }
}

// Table tools: show/hide columns, density, column width (every results table).
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-tdense]')) {
    const v = !document.body.classList.contains('dense');
    document.body.classList.toggle('dense', v);
    save('dense', v);
    return;
  }
  const btn = e.target.closest('[data-tcols]');
  document.querySelectorAll('.col-menu').forEach((m) => { if (!m.contains(e.target)) m.remove(); });
  if (!btn) return;
  const table = btn.closest('.tbl-tools').nextElementSibling?.querySelector('table');
  if (!table) return;
  const ths = [...table.tHead.rows[0].cells];
  const menu = document.createElement('div');
  menu.className = 'col-menu id-menu';
  menu.innerHTML = ths.map((th, i) => `<label><input type="checkbox" data-ci="${i}" ${th.hidden ? '' : 'checked'}> ${esc(th.textContent)}</label>`).join('');
  const r = btn.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, window.innerWidth - 260)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  document.body.appendChild(menu);
  menu.addEventListener('change', (ev) => {
    const i = Number(ev.target.dataset.ci);
    for (const row of table.rows) if (row.cells[i]) row.cells[i].hidden = !ev.target.checked;
  });
});
document.addEventListener('mousedown', (e) => {
  const h = e.target.closest('.col-rs');
  if (!h) return;
  e.preventDefault();
  const th = h.parentElement;
  const x0 = e.clientX;
  const w0 = th.offsetWidth;
  const move = (ev) => { const w = Math.max(48, w0 + ev.clientX - x0); th.style.width = th.style.minWidth = th.style.maxWidth = `${w}px`; };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
load('dense', false).then((v) => document.body.classList.toggle('dense', !!v));

// "?" lists the keyboard shortcuts (not while typing).
document.addEventListener('keydown', (e) => {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
  e.preventDefault();
  const keys = [
    ['Ctrl / ⌘ + K', 'Search tools, records, Setup; paste an Id, SOQL or /services/ path'],
    ['?', 'This list, and your own Alt + 1…9 tool shortcuts'],
    ['Esc', 'Close a dialog, menu or the search'],
    ['↑ ↓ then Enter', 'Move through search results and open one'],
    ['Ctrl / ⌘ + Enter', 'Run the query (SOQL) or the code (Anonymous Apex)'],
    ['Ctrl / ⌘ + S', 'Save in the Code Editor'],
    ['Click a record Id', 'Quick view, all fields, query or copy it'],
    ['On Salesforce pages: Ctrl / ⌘ + Shift + K', 'Search from any Salesforce page'],
    ['On Salesforce pages: Alt + Shift + B', 'Bug report with a screenshot'],
  ];
  load('toolKeys', {}).then((tk) => {
    const opts = (cur) => `<option value="">—</option>${TABS.map((t) => `<option value="${t.id}" ${t.id === cur ? 'selected' : ''}>${esc(t.icon + ' ' + t.label)}</option>`).join('')}`;
    const body = modal('⌨️ Keyboard shortcuts', `<table class="grid"><tbody>${keys.map(([k, v]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
      <h4>Your tool shortcuts</h4><p class="muted mini">Pick a tool for each key. Saved on this computer.</p>
      <div class="fd-grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<label><span><kbd>Alt</kbd> + <kbd>${n}</kbd></span><select class="input" data-tk="${n}">${opts(tk[n])}</select></label>`).join('')}</div>`, { wide: false });
    body.addEventListener('change', async (ev) => {
      const k = ev.target.dataset.tk; if (!k) return;
      const all = await load('toolKeys', {}); if (ev.target.value) all[k] = ev.target.value; else delete all[k];
      await save('toolKeys', all); toast('Saved', 'ok');
    });
  });
});
// Alt + 1…9 opens the tool the user picked for that key (not while typing in a field that uses Alt).
document.addEventListener('keydown', async (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || !/^Digit[1-9]$/.test(e.code)) return;
  const id = (await load('toolKeys', {}))[e.code.slice(5)];
  if (id && TABS.some((t) => t.id === id)) { e.preventDefault(); location.hash = id; }
});

window.addEventListener('scroll', closeIdMenu, true);
window.addEventListener('blur', closeIdMenu);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeIdMenu();
}, true);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (pal.hidden) openPalette(); else closePalette(); }
  if (pal.hidden) return;
  if (e.key === 'Escape') closePalette();
  if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palSel + 1, palItems.length - 1); drawPalette(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(palSel - 1, 0); drawPalette(); }
  if (e.key === 'Enter' && document.activeElement === palIn) { e.preventDefault(); runPal(palSel); }
});
palIn.addEventListener('input', () => { palSel = 0; drawPalette(); });
palList.addEventListener('click', (e) => { const it = e.target.closest('[data-i]'); if (it) runPal(Number(it.dataset.i)); });
pal.addEventListener('click', (e) => { if (e.target === pal) closePalette(); });
$('#searchBtn').addEventListener('click', openPalette);

// ---------- AI fix (any 🤖 button) ----------
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ai-fix]');
  if (!b) return;
  const { type, name, line, msg } = b.dataset;
  const body = modal(`🤖 AI fix${name ? ': ' + name : ''}`, spinner('Asking Claude… (10–40 seconds)'));
  try {
    const src = state.conn && name ? await fetchSource(state.conn, type, name) : null;
    const prompt = `A Salesforce deployment/test failed.\nComponent: ${type || 'unknown'} ${name || ''}${line ? ` (line ${line})` : ''}\nError:\n${msg}\n\n`
      + (src ? `Current version of ${name} in the target org (the deployed version may differ):\n\`\`\`apex\n${src.slice(0, 60000)}\n\`\`\`\n\n` : '')
      + 'Explain the root cause in 2-3 sentences, then give the exact fix. If code must change, show the corrected code (only the changed method(s) if the class is long). If the fix is metadata/config (missing field, permission, test data), list the steps.';
    body.innerHTML = `<div class="ai-answer">${mdLite(await askClaude(SF_SYSTEM, prompt))}</div><div class="note">AI suggestions can be wrong — review before deploying.</div>`;
  } catch (err) {
    body.innerHTML = `${errorBox(err)}<div class="toolbar"><button class="btn" data-goai>Open AI setup</button></div>`;
    const g = body.querySelector('[data-goai]');
    if (g) g.addEventListener('click', () => { body.closest('.modal').remove(); ctx.go('ai'); });
  }
});

// ---------- Wiring ----------
orgSelect.addEventListener('change', () => {
  const s = state.sessions.find((x) => x.orgId === orgSelect.value);
  if (s) connect(s);
});
$('#refreshOrgs').addEventListener('click', () => { clearDescribeCache().catch(() => {}); detectSessions(); }); // ⟳ also forgets kept describes (new fields show)
window.addEventListener('hashchange', () => show(location.hash.slice(1)));
nav.addEventListener('click', (e) => {
  if (e.target.closest('[data-navcompact]')) {
    navPrefs.compact = !navPrefs.compact;
    document.body.classList.toggle('nav-compact', navPrefs.compact);
    saveNav(); return;
  }
  const star = e.target.closest('[data-fav]');
  if (star) {
    e.preventDefault(); e.stopPropagation();
    const id = star.dataset.fav;
    navPrefs.favs = navPrefs.favs.includes(id) ? navPrefs.favs.filter((x) => x !== id) : [...navPrefs.favs, id];
    saveNav(); drawNav(); return;
  }
  const g = e.target.closest('[data-g]');
  if (g) {
    const id = g.dataset.g;
    navPrefs.collapsed = navPrefs.collapsed.includes(id) ? navPrefs.collapsed.filter((x) => x !== id) : [...navPrefs.collapsed, id];
    saveNav(); drawNav(); return;
  }
  const w = e.target.closest('[data-ws]');
  if (w) { navPrefs.ws = w.dataset.ws; saveNav(); drawNav(); return; }
  if (e.target.closest('[data-navall]')) {
    const all = GROUPS.every((x) => navPrefs.collapsed.includes(x.id));
    navPrefs.collapsed = all ? [] : GROUPS.map((x) => x.id).filter((id) => !TABS.some((t) => t.id === state.active && t.group === id));
    saveNav(); drawNav(); return;
  }
  const a = e.target.closest('a[data-tab]');
  if (a) { e.preventDefault(); location.hash = a.dataset.tab; }
});
nav.addEventListener('input', (e) => { if (e.target.classList.contains('nav-filter')) drawNav(); });
nav.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('nav-filter')) return;
  if (e.key === 'Escape') { e.target.value = ''; drawNav(); }
  if (e.key === 'Enter') { const first = nav.querySelector('.nav-body a[data-tab]'); if (first) location.hash = first.dataset.tab; }
});

buildNav();
state.active = location.hash.slice(1) || (params.get('record') ? 'record' : 'home');
detectSessions(params.get('from')).catch((e) => { orgInfo.innerHTML = errorBox(e); });

// ---------- feedback and first-run tour ----------
// Each browser's own store page for reviews; bugs and ideas go to GitHub issues (same place for every browser).
const UA = navigator.userAgent;
const BROWSER = /Firefox\//.test(UA) ? 'Firefox' : /\bEdg\//.test(UA) ? 'Edge' : 'Chrome';
const STORE = {
  Chrome: { page: 'https://chromewebstore.google.com/detail/jknfnlpmfigoalnicgdcdbigjmcbajmo', reviews: '/reviews' },
  Edge: { page: 'https://microsoftedge.microsoft.com/addons/detail/sf-devkit-deployments-/mfnepionepbdkiiepahjllfjenkgnfam', reviews: '' },
  Firefox: { page: 'https://addons.mozilla.org/firefox/addon/sf-devkit-deploy-soql-apextool/', reviews: 'reviews/' },
}[BROWSER];
const REPO = 'https://github.com/ramakrishnanayyanar/sf-devkit';
const rateUrl = STORE.page + STORE.reviews;
const issueUrl = (kind) => `${REPO}/issues/new?labels=${kind === 'bug' ? 'bug' : 'enhancement'}&title=${encodeURIComponent(kind === 'bug' ? 'Bug: ' : 'Idea: ')}&body=${encodeURIComponent(kind === 'bug' ? `**What I clicked:**\n\n**What happened:**\n\n**What I expected:**\n\n---\n${diagInfo()}` : `**What would save you time:**\n\n---\n${diagInfo()}`)}`;
function diagInfo() {
  const v = chrome.runtime.getManifest().version;
  const c = state.conn;
  return `SF DevKit ${v} · ${BROWSER} ${(UA.match(BROWSER === 'Firefox' ? /Firefox\/([\d.]+)/ : BROWSER === 'Edge' ? /Edg\/([\d.]+)/ : /Chrome\/([\d.]+)/) || [])[1] || ''} · ${navigator.platform}`
    + (c ? ` · API v${c.apiVersion} · ${c.envKind || ''} org` : ' · no org') + ` · tab: ${state.active || ''}`;
}
$('#feedbackBtn').addEventListener('click', () => {
  const body = modal('💬 Feedback', `
    <p>Thank you for using SF DevKit! Your rating and ideas decide what comes next.</p>
    <div class="fb-grid">
      <a class="fb-card" href="${esc(rateUrl)}" target="_blank" rel="noopener"><b>⭐ Rate SF DevKit</b><span>A short review on the ${esc(BROWSER === 'Firefox' ? 'Firefox Add-ons' : BROWSER === 'Edge' ? 'Edge Add-ons' : 'Chrome Web Store')} page helps other Salesforce people find it.</span></a>
      <a class="fb-card" href="${esc(issueUrl('bug'))}" target="_blank" rel="noopener"><b>🐞 Report a bug</b><span>Opens a GitHub issue with the details below already filled in. Say what you clicked and what happened.</span></a>
      <a class="fb-card" href="${esc(issueUrl('idea'))}" target="_blank" rel="noopener"><b>💡 Suggest a feature</b><span>What would save you time every day? (GitHub issue)</span></a>
    </div>
    <p class="muted">Details to paste in a bug report (no org data, no personal data):</p>
    <div class="toolbar"><code data-el="diag">${esc(diagInfo())}</code><button class="btn sm" data-copydiag>📋 Copy</button></div>`, { wide: false });
  body.querySelector('[data-copydiag]').addEventListener('click', () => navigator.clipboard.writeText(diagInfo()).then(() => toast('Copied', 'ok')));
});

const TOUR = [
  ['👋 Welcome to SF DevKit', 'Developer and admin tools for the Salesforce org you are logged in to. It uses your browser session: no passwords, and nothing leaves your browser except calls to your own org. Even AI questions are answered by your org’s own Agentforce.'],
  ['🗂 Tools are grouped', 'The menu on the left has groups: Build, Debug & Quality, Release, Data & Schema, Security & Access and Org. Click a group name to open or close it, and the ☆ next to a tool to pin it to Favourites.'],
  ['🔎 Find anything fast', 'Press <kbd>Ctrl K</kbd> here to jump to any tool or to an Apex class, trigger, LWC, flow or object by name, or paste a record Id, a SELECT query or a /services/ path.'],
  ['⚡ On every Salesforce page', 'Press <kbd>Ctrl Shift K</kbd> (<kbd>⌘ ⇧ K</kbd> on Mac) on any Salesforce page: search objects, classes, flows and records, switch org on the same page, show field API names, inspect LWCs, or clear the Lightning cache.'],
  ['🆕 New in 2.8.19', 'Tap a name to try it. <a href="#" data-go="codeedit">✏️ Code Editor</a> for life after the Developer Console: open any file (Ctrl/⌘+Shift+O), New…, go to definition, code suggestions, run one test, LWC/VF preview · <a href="#" data-go="apex">⚡ Execute Anonymous</a>: run the highlighted lines, snippets and history · <a href="#" data-go="logs">📜 Debug Logs</a>: new trace flag, 🔴 Live, ⏯ step through a log · <a href="#" data-go="recyclebin">♻️ Recycle Bin</a>: restore, export, empty · <a href="#" data-go="backup">📸 Org Backup</a>: snapshot and compare · <a href="#" data-go="unused">🧹 Unused Code</a> · <a href="#" data-go="tester">📧 Template &amp; Callout Tester</a> · 👥 Clone user and ⧉ clone permission set.'],
  ['🆕 New in 2.8.18', '<b>Styles</b>: 🎨 picks one of 22 looks (or Auto by org: Production, Sandbox and Developer look different) · <b>AI runs only in your org</b> (its own Agentforce, no API keys) with 📈 Agentforce Usage · <b>Agentforce Tester</b>: chat with an agent and run test cases · <b>Flow Visualizer</b>: flow types at a glance and ▶ Debug with inputs like Flow Builder, also for screen flows (path drawn live), with saved test cases · <b>Deploy</b>: risk score and a rollback zip before you deploy · <b>Code</b>: find and replace across Apex · <b>Org Compare</b>: drift score · ⌨️ your own Alt+1…9 tool shortcuts (press ?).'],
  ['🆕 New in 2.8', 'Bug Report: Alt+Shift+B on any Salesforce page gives a screenshot plus org, user, profile, record, page errors and the latest debug log, ready for Jira, Slack or email · Test Data Generator for sandboxes · Page speed check and Walkthrough guides from the Ctrl+Shift+K navigator · Data Import switches to Update when your data has Ids and groups errors by cause.'],
  ['🆕 New in 2.6', 'Data Import: paste from Excel, the object and Id column are found for you, each row gets __Status / __Id / __Action / __Errors, Copy (Excel) back, Retry failed, Undelete, assignment and duplicate rules · Package Builder in 4 columns with Retrieve to a deployable zip · Schema Studio shows only the objects you pick, parent to child · Prompt templates load their inputs like Prompt Builder, with record search · SOQL query tabs, SOSL (FIND) and Format.'],
];
function showTour(step = 0) {
  const [title, text] = TOUR[step];
  const body = modal(title, `<p>${text}</p>
    <div class="tour-dots">${TOUR.map((_, i) => `<span class="${i === step ? 'on' : ''}"></span>`).join('')}</div>
    <div class="toolbar"><button class="btn ghost" data-close>Skip</button><span class="grow"></span>
      ${step ? '<button class="btn" data-prev>‹ Back</button>' : ''}
      <button class="btn primary" data-next>${step === TOUR.length - 1 ? 'Done' : 'Next ›'}</button></div>`, { wide: false });
  body.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (!g) return; e.preventDefault(); body.closest('.modal').remove(); show(g.dataset.go); });
  body.querySelector('[data-next]').addEventListener('click', () => { body.closest('.modal').remove(); if (step < TOUR.length - 1) showTour(step + 1); });
  const prev = body.querySelector('[data-prev]');
  if (prev) prev.addEventListener('click', () => { body.closest('.modal').remove(); showTour(step - 1); });
}
$('#tourBtn').addEventListener('click', () => showTour(0));
// ⭐ Ask once for a review after real use (5 deploys or 10 queries); "Later" asks again much later, never after Rate or "Don't ask".
import('./more.js').then(({ reviewStep }) => window.addEventListener('sfdk-win', async (e) => {
  const { reviewAsk } = await chrome.storage.local.get('reviewAsk').catch(() => ({}));
  const { state: s, ask } = reviewStep(reviewAsk, e.detail);
  await chrome.storage.local.set({ reviewAsk: s }).catch(() => {});
  if (!ask || document.querySelector('.review-ask')) return;
  const box = document.createElement('div');
  box.className = 'review-ask card';
  box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:50;max-width:340px;box-shadow:0 6px 24px rgba(0,0,0,.18)';
  box.innerHTML = `<b>⭐ Is SF DevKit saving you time?</b><p class="muted" style="margin:6px 0">A one-line review on the ${esc(BROWSER === 'Firefox' ? 'Firefox Add-ons' : BROWSER === 'Edge' ? 'Edge Add-ons' : 'Chrome Web Store')} page helps other Salesforce people find it. It stays free.</p>
    <div class="toolbar"><a class="btn primary sm" data-r="rate" href="${esc(rateUrl)}" target="_blank" rel="noopener">⭐ Rate</a><button class="btn sm" data-r="later">Later</button><button class="btn sm" data-r="never">Don't ask again</button></div>`;
  box.addEventListener('click', async (ev) => {
    const r = ev.target.closest('[data-r]')?.dataset.r; if (!r) return;
    await chrome.storage.local.set({ reviewAsk: r === 'later' ? { ...s, next: s.next + 1 } : { ...s, done: true } }).catch(() => {});
    box.remove();
  });
  document.body.appendChild(box);
}));

document.querySelectorAll('[data-store-link]').forEach((x) => { x.href = x.dataset.storeLink === 'reviews' ? rateUrl : `${REPO}/issues`; });
load('tourSeen', '').then((seen) => {
  const v = chrome.runtime.getManifest().version;
  if (seen === v) return;
  save('tourSeen', v).catch(() => {});
  setTimeout(() => showTour(seen ? TOUR.findIndex((t) => t[0].startsWith('🆕')) : 0), 600); // returning users only see the newest "What's new"
}).catch(() => {});

