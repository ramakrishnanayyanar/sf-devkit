// SF DevKit on the Salesforce page itself:
//  1. Ctrl/Cmd+Shift+K navigator: Setup pages, objects, Apex, triggers, flows, LWC,
//     profiles, permission sets, users, records and DevKit tools, from one search box.
//  2. Field API names next to field labels on record pages (off by default; toggle it
//     from the navigator). It reads field labels on the page to match them to API names.
// Salesforce data comes from the org's own API through the extension's background worker
// (read-only GET requests). Nothing is sent anywhere else.
(() => {
  if (window.top !== window || window.__sfdkNav) return;
  window.__sfdkNav = true;

  const IS_MAC = /Mac/i.test(navigator.platform);
  const KEY_HINT = IS_MAC ? '⌘⇧K' : 'Ctrl+Shift+K';
  const ID_RE = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

  const get = (path) => new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ type: 'sfdk-get', path }, (r) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!r || !r.ok) return reject(new Error((r && r.error) || 'No answer'));
        resolve(r.data);
      });
    } catch (e) { reject(e); }
  });
  const query = (soql, tooling = false) => get(`/services/data/{v}/${tooling ? 'tooling/' : ''}query/?q=${encodeURIComponent(soql)}`).then((d) => d.records || []);
  const esc = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const soqlLike = (s) => s.replace(/[\\'%_]/g, (c) => '\\' + c);

  // ---------- where are we ----------
  let globalCache = null;
  async function sobjects() {
    if (!globalCache) globalCache = get('/services/data/{v}/sobjects/').then((d) => d.sobjects || []).catch((e) => { globalCache = null; throw e; });
    return globalCache;
  }
  async function pageRecord() {
    let m = location.pathname.match(/\/lightning\/r\/(\w+)\/([a-zA-Z0-9]{15,18})\//);
    if (m) return { object: m[1], id: m[2] };
    m = location.pathname.match(/\/lightning\/r\/([a-zA-Z0-9]{15,18})\//) || location.pathname.match(/^\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/);
    if (m && /\d/.test(m[1])) {
      const pre = m[1].slice(0, 3);
      const o = (await sobjects().catch(() => [])).find((s) => s.keyPrefix === pre);
      if (o) return { object: o.name, id: m[1] };
    }
    return null;
  }

  // ---------- navigator ----------
  let pal = null;
  let setupPages = null;
  let orgs = {};
  // A path that makes sense in another org: Setup pages, object homes and app pages keep their path; records don't exist there.
  function samePath() {
    const p = location.pathname + location.search;
    return /^\/lightning\/(setup|o|n|page|app)\//.test(location.pathname) ? p : '/lightning/page/home';
  }
  function lx(path) { return `${location.origin}${path}`; }
  function go(url, newTab) { if (newTab) window.open(url, '_blank', 'noopener'); else location.assign(url); }
  const openTool = (tab, record, arg) => chrome.runtime.sendMessage({ type: 'sfdk-open', from: location.hostname, tab, record, arg });

  const TOOLS = [['deployments', '🚀', 'Deployments'], ['soql', '🔎', 'SOQL Query'], ['pkgbuilder', '🧩', 'package.xml Builder'], ['perms', '🛡', 'Access Checker'],
    ['access', '🧭', 'Access Studio'], ['codescan', '🔬', 'Apex Code Analyzer'], ['schema', '🗺', 'Schema Studio'], ['flowviz', '🌊', 'Flow Visualizer'], ['codeedit', '✏️', 'Code Editor'], ['orgs', '🔀', 'Org Switcher'], ['apex', '⚡', 'Anonymous Apex'], ['logs', '📜', 'Debug Logs'], ['compare', '⚖️', 'Org Compare'], ['testdata', '🧪', 'Test Data Generator'], ['guides', '📘', 'Walkthrough Guides']];

  function staticItems(rec) {
    const items = [];
    items.push({ icon: '🏷', label: `${overlayOn ? 'Hide' : 'Show'} field API names on record pages`, run: () => setOverlay(!overlayOn) });
    if (rec) {
      items.push({ icon: '🧾', label: `Inspect this record in DevKit (${rec.object})`, run: () => openTool('record', rec.id) });
      items.push({ icon: '📋', label: `Copy record Id ${rec.id}`, run: () => copy(rec.id) });
      items.push({ icon: '📋', label: `Copy object API name ${rec.object}`, run: () => copy(rec.object) });
      items.push({ icon: '🛠', label: `Object Manager: ${rec.object} fields`, run: (n) => go(lx(`/lightning/setup/ObjectManager/${rec.object}/FieldsAndRelationships/view`), n) });
    }
    items.push({ icon: '🧩', label: 'Inspect Lightning components on this page (LWC Inspector)', run: () => openInspector() });
    const tools = window.__sfdkTools || {};
    if (tools.bugReport) {
      items.push({ icon: '🐞', label: 'Report a bug on this page (screenshot + details)', sub: `Shortcut: Alt+Shift+B`, run: () => tools.bugReport() });
      items.push({ icon: '⏱', label: 'Page speed: how fast is this page?', sub: 'Load time, server calls, components and tips', run: () => tools.pageSpeed() });
      items.push({ icon: '📘', label: 'Play a walkthrough guide for this page', run: () => tools.pickGuide() });
      items.push({ icon: '⏺', label: 'Record a walkthrough guide on this page', sub: 'Click elements to add steps', run: () => tools.recordGuide() });
    }
    items.push({ icon: '🧹', label: 'Clear Lightning cache & reload this page', sub: 'Use after a deploy when the page still shows old components', run: () => clearCacheReload() });
    const here = location.hostname.split('.')[0].replace(/--c$/, '').toLowerCase();
    for (const o of orgs.sessions || []) {
      if (o.host.split('.')[0].toLowerCase() === here) continue;
      const kind = o.isSandbox ? 'Sandbox' : /developer/i.test(o.type) ? 'Dev' : o.isSandbox === false ? 'Production' : '';
      items.push({ icon: '🔀', label: `Switch org: ${o.name} (same page)`, sub: `${kind} · ${o.host.split('.')[0]}`, run: (n) => go(`https://${o.lightning}${samePath()}`, n) });
      items.push({ icon: '⚙️', label: `Switch org: ${o.name} Setup`, sub: kind, run: (n) => go(`https://${o.lightning}/lightning/setup/SetupOneHome/home`, n) });
    }
    for (const o of orgs.saved || []) {
      if ((orgs.sessions || []).some((x) => o.url && o.url.includes(x.host.split('.')[0]))) continue;
      items.push({ icon: '🔑', label: `Log in: ${o.name}`, sub: o.kind || 'Saved org', run: () => window.open(o.url, '_blank', 'noopener') });
    }
    for (const [tab, icon, label] of TOOLS) items.push({ icon, label: `DevKit: ${label}`, run: () => openTool(tab, undefined, rec ? `${tab === 'soql' ? 'rec' : 'page'}:${rec.object}:${rec.id}` : undefined) });
    for (const [label, path] of setupPages || []) items.push({ icon: '⚙️', label: `Setup: ${label}`, run: (n) => go(lx(`/lightning/setup/${path}`), n) });
    return items;
  }

  function score(label, words) {
    const l = label.toLowerCase();
    if (!words.every((w) => l.includes(w))) return -1;
    const first = l.indexOf(words[0]);
    return (l.split(': ').pop().startsWith(words.join(' ')) ? 100 : 0) + Math.max(0, 50 - first);
  }

  const loginAs = (userId, incognito) => chrome.runtime.sendMessage({ type: 'sfdk-loginas', userId, incognito }, (r) => { void chrome.runtime.lastError; if (!r || !r.ok) alertNote((r && r.error) || 'Login as did not start.'); });
  const alertNote = (m) => { try { window.__sfdkMenu?.note?.(m); } catch (e) { /* menu not open */ } console.info('[SF DevKit]', m); };
  async function dynamicItems(q) {
    const t = q.trim();
    const out = [];
    // A typed query runs in the SOQL tool (or opens in Data Export).
    if (/^select\s.+\sfrom\s+\w+/i.test(t)) {
      const send = (tab) => chrome.storage.local.set({ miniQuery: t }).then(() => chrome.runtime.sendMessage({ type: 'sfdk-open', from: location.hostname, tab, arg: 'q:mini' }));
      out.push({ icon: '▶', label: 'Run this query in SOQL', sub: t.slice(0, 120), run: () => send('soql') }, { icon: '📤', label: 'Open this query in Data Export', sub: 'CSV, Excel or Bulk export', run: () => send('export') });
      return out;
    }
    if (ID_RE.test(t) && /\d/.test(t)) {
      out.push({ icon: '🧾', label: `Open record ${t}`, run: (n) => go(lx(`/${t}`), n) });
      out.push({ icon: '🔍', label: `Inspect record ${t} in DevKit`, run: () => openTool('record', t) });
    }
    const safe = t.replace(/[^\w\s.@-]/g, '').trim();
    if (safe.length < 2) return out;
    const like = `%${soqlLike(safe)}%`;
    const wrap = (p) => p.catch(() => []);
    const objs = wrap(sobjects()).then((list) => list.filter((o) => (o.label + ' ' + o.name).toLowerCase().includes(safe.toLowerCase()) && (o.layoutable || o.custom)).slice(0, 6)
      .flatMap((o) => [
        { icon: '🗃', label: `Object: ${o.label} (${o.name})`, sub: 'Object Manager', run: (n) => go(lx(`/lightning/setup/ObjectManager/${o.name}/Details/view`), n) },
        { icon: '📄', label: `Records: ${o.label}`, sub: 'List view', run: (n) => go(lx(`/lightning/o/${o.name}/list`), n) },
      ]));
    const setupAddr = (page, id) => lx(`/lightning/setup/${page}/page?address=${encodeURIComponent('/' + id)}`);
    const results = await Promise.all([
      objs,
      wrap(query(`SELECT Id, Name, NamespacePrefix FROM ApexClass WHERE Name LIKE '${like}' ORDER BY Name LIMIT 5`, true)).then((r) => r.map((x) => ({ icon: '💻', label: `Apex class: ${x.NamespacePrefix ? x.NamespacePrefix + '__' : ''}${x.Name}`, run: (n) => go(setupAddr('ApexClasses', x.Id), n) }))),
      wrap(query(`SELECT Id, Name, TableEnumOrId FROM ApexTrigger WHERE Name LIKE '${like}' ORDER BY Name LIMIT 5`, true)).then((r) => r.map((x) => ({ icon: '⚡', label: `Trigger: ${x.Name}`, sub: x.TableEnumOrId, run: (n) => go(setupAddr('ApexTriggers', x.Id), n) }))),
      wrap(query(`SELECT ApiName, Label, ActiveVersionId, LatestVersionId, ProcessType FROM FlowDefinitionView WHERE Label LIKE '${like}' OR ApiName LIKE '${like}' ORDER BY Label LIMIT 5`)).then((r) => r.map((x) => ({ icon: '🌊', label: `Flow: ${x.Label}`, sub: x.ProcessType, run: (n) => go(lx(`/builder_platform_interaction/flowBuilder.app?flowId=${x.ActiveVersionId || x.LatestVersionId}`), n) }))),
      wrap(query(`SELECT Id, DeveloperName, NamespacePrefix FROM LightningComponentBundle WHERE DeveloperName LIKE '${like}' ORDER BY DeveloperName LIMIT 5`, true)).then((r) => r.map((x) => ({ icon: '🧩', label: `LWC: ${x.NamespacePrefix ? x.NamespacePrefix + '__' : ''}${x.DeveloperName}`, run: (n) => go(setupAddr('LightningComponentBundles', x.Id), n) }))),
      wrap(query(`SELECT Id, Name FROM Profile WHERE Name LIKE '${like}' ORDER BY Name LIMIT 4`)).then((r) => r.map((x) => ({ icon: '👤', label: `Profile: ${x.Name}`, run: (n) => go(setupAddr('EnhancedProfiles', x.Id), n) }))),
      wrap(query(`SELECT Id, Label FROM PermissionSet WHERE IsOwnedByProfile = false AND Label LIKE '${like}' ORDER BY Label LIMIT 4`)).then((r) => r.map((x) => ({ icon: '🔑', label: `Permission set: ${x.Label}`, run: (n) => go(setupAddr('PermSets', x.Id), n) }))),
      wrap(query(`SELECT Id, Name, Username, IsActive FROM User WHERE Name LIKE '${like}' OR Username LIKE '${like}' ORDER BY IsActive DESC, Name LIMIT 5`)).then((r) => r.flatMap((x) => [
        { icon: x.IsActive ? '🙂' : '💤', label: `User: ${x.Name}`, sub: x.Username, run: (n) => go(setupAddr('ManageUsers', `${x.Id}?noredirect=1`), n) },
        ...(x.IsActive ? [{ icon: '🕶', label: `Login as ${x.Name}`, sub: `${x.Username} · opens a new tab; your admin rights apply`, run: () => loginAs(x.Id, false) },
          { icon: '🕵️', label: `Login as ${x.Name} (incognito)`, sub: 'Private window, so your own session stays as it is', run: () => loginAs(x.Id, true) }] : []),
      ])),
      safe.length >= 2 ? wrap(get(`/services/data/{v}/search/?q=${encodeURIComponent(`FIND {${safe.replace(/[?&|!{}[\]()^~*:\\"'+-]/g, ' ')}*} IN NAME FIELDS RETURNING Account(Id, Name), Contact(Id, Name), Opportunity(Id, Name), Lead(Id, Name) LIMIT 8`)}`))
        .then((d) => (d.searchRecords || []).map((x) => ({ icon: '📇', label: `${x.attributes.type}: ${x.Name}`, sub: 'Record', run: (n) => go(lx(`/lightning/r/${x.attributes.type}/${x.Id}/view`), n) }))) : [],
    ]);
    return out.concat(...results);
  }

  let sel = 0;
  let current = [];
  let seq = 0;
  function render(list) {
    current = list;
    sel = Math.min(sel, Math.max(0, list.length - 1));
    pal.list.innerHTML = list.length ? list.map((it, i) => `<div class="it ${i === sel ? 'on' : ''}" data-i="${i}"><span class="ic">${it.icon}</span><span class="lb">${esc(it.label)}</span>${it.sub ? `<span class="sb">${esc(it.sub)}</span>` : ''}</div>`).join('')
      : '<div class="none">No match. Try an object, class, flow, user, record name or a record Id.</div>';
    const on = pal.list.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }
  async function refresh() {
    const q = pal.input.value;
    const my = ++seq;
    const rec = await pageRecord().catch(() => null);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const stat = staticItems(rec);
    const base = words.length ? stat.map((it) => [it, score(it.label, words)]).filter((x) => x[1] >= 0).sort((a, b) => b[1] - a[1]).map((x) => x[0]).slice(0, 12) : stat.slice(0, 14);
    sel = 0; render(base);
    if (!words.length) return;
    pal.status.textContent = 'Searching the org…';
    const dyn = await dynamicItems(q).catch(() => []);
    if (my !== seq || !pal.open) return;
    pal.status.textContent = '';
    render(base.concat(dyn));
  }
  let timer = 0;
  const debounced = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };

  function buildPalette() {
    const host = document.createElement('div');
    host.id = 'sfdk-nav';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .bg { position: fixed; inset: 0; background: rgba(0,0,0,.35); z-index: 2147483600; display: none; align-items: flex-start; justify-content: center; padding-top: 12vh; font: 13px -apple-system, Segoe UI, Roboto, sans-serif; }
      .bg.open { display: flex; }
      .box { width: min(640px, 92vw); background: #fff; color: #181818; border-radius: 10px; box-shadow: 0 12px 40px rgba(0,0,0,.35); overflow: hidden; }
      input { width: 100%; box-sizing: border-box; border: none; border-bottom: 1px solid #ddd; padding: 14px 16px; font-size: 16px; outline: none; }
      .list { max-height: 52vh; overflow: auto; }
      .it { display: flex; gap: 10px; align-items: center; padding: 8px 16px; cursor: pointer; }
      .it.on, .it:hover { background: #eaf3fd; }
      .ic { width: 20px; text-align: center; } .lb { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sb { color: #747474; font-size: 11px; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .none { padding: 16px; color: #747474; }
      .ft { display: flex; justify-content: space-between; padding: 6px 16px; background: #f6f7f9; color: #747474; font-size: 11px; border-top: 1px solid #eee; }
      /* Opened from the DevKit side menu: docked on the right like the menu, the page stays usable. */
      .bg.side { background: transparent; pointer-events: none; padding: 8px 38px 8px 0; justify-content: flex-end; align-items: stretch; }
      .bg.side .box { pointer-events: auto; width: min(380px, 92vw); display: flex; flex-direction: column; border-radius: 14px; border: 1px solid #e7e2dc; box-shadow: 0 14px 40px rgba(40,20,5,.3); }
      .bg.side .list { max-height: none; flex: 1; } .bg.side .sb { display: none; } .bg.side .ft { flex-wrap: wrap; gap: 4px; }
      .bk { cursor: pointer; color: #ea580c; display: none; } .bg.side .bk { display: inline; }
    </style>
    <div class="bg"><div class="box"><input placeholder="Search Setup, objects, Apex, flows, users, records…" spellcheck="false">
      <div class="list"></div><div class="ft"><span>↑↓ move · Enter open · ${IS_MAC ? '⌘' : 'Ctrl'}+Enter new tab · Esc close</span><span class="st"></span><span class="bk" title="Back to the DevKit menu">← Menu</span><span>🧰 SF DevKit</span></div></div></div>`;
    document.documentElement.appendChild(host);
    const p = { bg: root.querySelector('.bg'), input: root.querySelector('input'), list: root.querySelector('.list'), status: root.querySelector('.st'), open: false };
    p.bg.addEventListener('mousedown', (e) => { if (e.target === p.bg) close(); });
    root.querySelector('.bk').addEventListener('click', () => { close(); window.__sfdkMenu?.(true); });
    // Docked mode does not cover the page, so a click outside closes it.
    document.addEventListener('mousedown', (e) => { if (p.open && p.bg.classList.contains('side') && !e.composedPath().includes(host)) close(); }, true);
    p.input.addEventListener('input', debounced);
    p.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { close(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, current.length - 1); render(current); }
      if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(current); }
      if (e.key === 'Enter') { e.preventDefault(); run(current[sel], e.metaKey || e.ctrlKey); }
    });
    p.list.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (it) run(current[+it.dataset.i], e.metaKey || e.ctrlKey); });
    return p;
  }
  function run(it, newTab) { if (!it) return; close(); try { it.run(newTab); } catch (e) { /* ignore */ } }
  async function openPalette(q = '', { side = false } = {}) {
    if (!pal) pal = buildPalette();
    orgs = await new Promise((r) => chrome.runtime.sendMessage({ type: 'sfdk-orgs' }, (x) => r(chrome.runtime.lastError ? {} : x || {}))).catch(() => ({}));
    if (!setupPages) setupPages = await new Promise((r) => chrome.runtime.sendMessage({ type: 'sfdk-setup-pages' }, (x) => r(chrome.runtime.lastError ? [] : x || []))).catch(() => []);
    pal.open = true; pal.bg.classList.toggle('side', !!side); pal.bg.classList.add('open');
    pal.input.value = typeof q === 'string' ? q : ''; pal.input.focus();
    refresh();
  }
  function close() { if (pal) { pal.open = false; pal.bg.classList.remove('open'); } }

  function copy(text) {
    navigator.clipboard.writeText(text).then(() => flash(`Copied ${text}`), () => flash('Copy failed'));
  }
  // Lightning keeps components and data in browser storage. Clearing it makes the page load fresh
  // after a deploy (like a hard reload). Your login is a cookie, so you stay logged in.
  async function clearCacheReload() {
    flash('Clearing Lightning cache…');
    try { sessionStorage.clear(); } catch (e) { /* ignore */ }
    try { localStorage.clear(); } catch (e) { /* ignore */ }
    try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch (e) { /* ignore */ }
    try { if (indexedDB.databases) for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name); } catch (e) { /* ignore */ }
    const u = new URL(location.href);
    u.searchParams.set('sfdkfresh', Date.now().toString(36));
    setTimeout(() => location.replace(u.toString()), 300);
  }

  function flash(msg) {
    const d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#032d60;color:#fff;padding:7px 14px;border-radius:6px;z-index:2147483601;font:12px -apple-system,Segoe UI,Roboto,sans-serif';
    document.documentElement.appendChild(d);
    setTimeout(() => d.remove(), 1600);
  }

  // ---------- field API names on record pages ----------
  let overlayOn = false;
  const describes = new Map();
  const LABEL_SEL = '.test-id__field-label, records-record-layout-item .slds-form-element__label, .slds-form-element__label, td.labelCol';

  function labelMap(desc) {
    const m = new Map();
    const add = (label, name) => { const k = label.trim().toLowerCase(); if (!k) return; const a = m.get(k) || []; if (!a.includes(name)) a.push(name); m.set(k, a); };
    const prefix = `${String(desc.label || '').toLowerCase()} `;
    for (const f of desc.fields || []) {
      add(f.label, f.name);
      // Standard fields are often labelled "Account Phone" but shown as "Phone" on the page.
      if (prefix.trim() && f.label.toLowerCase().startsWith(prefix)) add(f.label.slice(prefix.length), f.name);
      if (f.type === 'reference' && / ID$/.test(f.label)) { add(f.label.replace(/ ID$/, ''), f.name); add(f.label.replace(/ ID$/, ' Name'), f.name); }
    }
    add(`${desc.label} Owner`, 'OwnerId'); add('Owner', 'OwnerId'); add(`${desc.label} Name`, 'Name');
    add('Created By', 'CreatedById'); add('Last Modified By', 'LastModifiedById');
    return m;
  }

  // chrome.dom.openOrClosedShadowRoot throws for non-HTML elements (Salesforce pages are full of SVG icons).
  const shadowOf = (el) => {
    if (el.shadowRoot) return el.shadowRoot;
    if (!(el instanceof HTMLElement)) return null;
    if (chrome.dom && chrome.dom.openOrClosedShadowRoot) { try { return chrome.dom.openOrClosedShadowRoot(el); } catch (e) { return null; } }
    return el.openOrClosedShadowRoot || el.shadowRoot || null; // Firefox gives content scripts this property instead
  };
  // The document and every shadow root inside it (Salesforce now uses native shadow DOM in many components).
  function allRoots() {
    const out = [document];
    for (let i = 0; i < out.length && out.length < 3000; i++) {
      const w = document.createTreeWalker(out[i], NodeFilter.SHOW_ELEMENT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { const sr = shadowOf(n); if (sr) out.push(sr); }
    }
    return out;
  }
  const deepAll = (roots, sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  function* deepLabels(root) { yield* deepAll(root === document ? allRoots() : [root], LABEL_SEL); }
  // Is el inside box, even through shadow roots?
  function inside(box, el) {
    for (let n = el; n; n = n.getRootNode().host || null) if (box.contains(n)) return true;
    return false;
  }
  // The label's own text, without hidden help text ("Help Account Name") or our badge.
  function labelText(el) {
    let t = '';
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) t += c.textContent; else if (c.nodeType === 1 && !c.matches('.slds-assistive-text, .sfdk-api, button, lightning-helptext, .slds-required, abbr')) walk(c); } };
    walk(el);
    return t.replace(/\u00a0/g, ' ').replace(/^\*\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function tag(el, names) {
    if (el.querySelector('.sfdk-api')) return;
    const b = document.createElement('span');
    b.className = 'sfdk-api';
    b.textContent = names.join(' / ');
    b.title = 'SF DevKit: click to copy the API name';
    b.style.cssText = 'margin-left:6px;padding:0 5px;border-radius:4px;background:#e3f0fd;color:#0b5cab;font:600 10.5px/16px Menlo,Consolas,monospace;cursor:copy;white-space:nowrap;display:inline-block;vertical-align:middle';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); copy(names[0]); }, true);
    el.appendChild(b);
  }

  let pill = null;
  async function decorate() {
    if (!overlayOn || document.hidden) return;
    const rec = await pageRecord().catch(() => null);
    if (!rec) { if (pill) pill.style.display = 'none'; return; }
    if (!describes.has(rec.object)) describes.set(rec.object, get(`/services/data/{v}/sobjects/${encodeURIComponent(rec.object)}/describe/`).then(labelMap).catch(() => new Map()));
    const map = await describes.get(rec.object);
    const roots = allRoots();
    const labels = deepAll(roots, LABEL_SEL).filter((el) => !el.querySelector(LABEL_SEL)); // innermost label elements only
    const done = new Set();
    // 1. Exact: Lightning field containers carry the API name, e.g. sfdc:RecordField.Account.Phone
    for (const box of deepAll(roots, '[data-target-selection-name^="sfdc:RecordField."]')) {
      const api = box.getAttribute('data-target-selection-name').split('.').pop();
      const lab = labels.find((l) => !done.has(l) && inside(box, l));
      if (!lab || !/^\w+$/.test(api)) continue;
      tag(lab, [api]); done.add(lab);
    }
    // 2. Everything else: match the label text to the object's field labels.
    for (const el of labels) {
      if (done.has(el)) continue;
      const names = map.get(labelText(el));
      if (names) { tag(el, names); done.add(el); }
    }
    const tagged = done.size;
    if (!pill) {
      pill = document.createElement('div');
      pill.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483000;background:#032d60;color:#fff;border-radius:16px;padding:5px 12px;font:600 11.5px -apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 3px 10px rgba(0,0,0,.25);display:flex;gap:8px;align-items:center';
      document.documentElement.appendChild(pill);
      pill.addEventListener('click', (e) => { const c = e.target.closest('[data-copy]'); if (c) copy(c.dataset.copy); if (e.target.closest('[data-off]')) setOverlay(false); });
    }
    pill.style.display = 'flex';
    pill.innerHTML = `<span>🏷 ${esc(rec.object)}</span><code data-copy="${esc(rec.object)}" style="cursor:copy;opacity:.85">copy</code><span style="opacity:.6">|</span><code data-copy="${esc(rec.id)}" style="cursor:copy">${esc(rec.id)}</code><span style="opacity:.6">· ${tagged} fields</span><span data-off style="cursor:pointer;opacity:.7" title="Hide API names">✕</span>`;
  }
  function setOverlay(on) {
    overlayOn = on;
    chrome.storage.local.set({ apiOverlay: on }).catch(() => {});
    if (!on) { document.querySelectorAll('.sfdk-api').forEach((b) => b.remove()); for (const el of deepLabels(document)) el.querySelectorAll('.sfdk-api').forEach((b) => b.remove()); if (pill) pill.style.display = 'none'; }
    else { flash(`Field API names on · ${KEY_HINT} to turn off`); decorate(); }
  }
  setInterval(decorate, 2000);


  // ---------- LWC Inspector ----------
  const PLATFORM_NS = /^(lightning|force|records|one|flexipage|forcegenerated|runtime_[a-z_]+|laf|aura|ui|lst|sfa|forcechatter|forceContent|navex|support|setup|builder_[a-z_]+|omnistudio|interop|experience|community_[a-z_]+|dxp|commerce|webruntime|lwr|siteforce|sfdc|slds|emc|wave|analytics|chatter|forcesearch|search_[a-z_]+|tooling|lightningsnapin|embeddedservice|einstein|agentforce|copilot|bot|flowruntime|runtime|lwc|instrumentation|force_[a-z_]+)-/i;
  let insp = null;
  function walkComponents(limit = 25000) {
    const out = [];
    let seen = 0;
    (function walk(node, depth, parentIdx) {
      for (let el = node.firstElementChild; el && seen < limit; el = el.nextElementSibling) {
        seen++;
        let idx = parentIdx;
        let d = depth;
        const tag = el.localName;
        if (tag.includes('-') && !el.closest('#sfdk-nav') && el.id !== 'sfdk-nav' && el.id !== 'sfdk-host') {
          const custom = !PLATFORM_NS.test(tag);
          out.push({ el, tag, depth, parent: parentIdx, custom, base: /^lightning-/.test(tag) });
          idx = out.length - 1; d = depth + 1;
        }
        const sr = shadowOf(el);
        if (sr) walk(sr, d, idx);
        walk(el, d, idx);
      }
    })(document.body || document.documentElement, 0, -1);
    return { list: out, truncated: seen >= limit };
  }
  const bundleOf = (tag) => { const m = tag.match(/^([a-z0-9]+)-(.+)$/); return m ? { ns: m[1], name: m[2].replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()) } : null; };
  function attrs(el) {
    return [...el.attributes].filter((a) => !/^(class|style|lwc:host|data-aura-rendered-by|aria-.*|role|tabindex)$/.test(a.name) && !/^lwc-/.test(a.name)).slice(0, 6)
      .map((a) => `${a.name}${a.value ? `="${a.value.length > 40 ? a.value.slice(0, 39) + '…' : a.value}"` : ''}`).join(' ');
  }
  function outline(el) {
    if (!insp) return;
    const b = insp.box;
    if (!el || !el.getBoundingClientRect) { b.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) { b.style.display = 'none'; return; }
    Object.assign(b.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    b.dataset.tag = el.localName;
    insp.tagLabel.textContent = `${el.localName} · ${Math.round(r.width)}×${Math.round(r.height)}`;
    Object.assign(insp.tagLabel.style, { display: 'block', left: `${Math.max(0, r.left)}px`, top: `${Math.max(0, r.top - 20)}px` });
  }
  function buildInspector() {
    const host = document.createElement('div');
    host.id = 'sfdk-insp';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
      .p { position: fixed; top: 60px; right: 12px; width: 380px; max-height: calc(100vh - 90px); display: flex; flex-direction: column; z-index: 2147483500; background: #fff; color: #181818; border-radius: 10px; box-shadow: 0 10px 34px rgba(0,0,0,.3); font: 12px -apple-system, Segoe UI, Roboto, sans-serif; }
      .h { display: flex; gap: 6px; align-items: center; padding: 8px 10px; background: #032d60; color: #fff; border-radius: 10px 10px 0 0; cursor: move; }
      .h b { flex: 1; } button { font: inherit; border: 1px solid #c9c9c9; background: #fff; border-radius: 5px; padding: 2px 7px; cursor: pointer; }
      .h button { background: transparent; color: #fff; border-color: rgba(255,255,255,.4); } button.on { background: #0b5cab; color: #fff; }
      .t { display: flex; gap: 6px; align-items: center; padding: 6px 10px; border-bottom: 1px solid #eee; flex-wrap: wrap; }
      input[type=text] { flex: 1; min-width: 90px; border: 1px solid #c9c9c9; border-radius: 5px; padding: 3px 6px; font: inherit; }
      .l { overflow: auto; flex: 1; padding: 4px 0; }
      .r { padding: 3px 10px; white-space: nowrap; cursor: pointer; display: flex; gap: 6px; align-items: center; }
      .r:hover, .r.sel { background: #eaf3fd; } .tg { font-family: Menlo, Consolas, monospace; } .c .tg { color: #0b5cab; font-weight: 700; } .b .tg { color: #2e844a; } .o .tg { color: #706e6b; }
      .at { color: #8a8a8a; overflow: hidden; text-overflow: ellipsis; font-family: Menlo, Consolas, monospace; font-size: 10.5px; flex: 1; }
      .ac { opacity: 0; display: flex; gap: 3px; } .r:hover .ac, .r.sel .ac { opacity: 1; } .ac button { padding: 0 5px; font-size: 11px; }
      .s { padding: 6px 10px; border-top: 1px solid #eee; color: #706e6b; font-size: 11px; }
      .box { position: fixed; pointer-events: none; z-index: 2147483400; border: 2px solid #0b5cab; background: rgba(11,92,171,.12); display: none; border-radius: 3px; }
      .lab { position: fixed; pointer-events: none; z-index: 2147483401; background: #0b5cab; color: #fff; font: 600 11px Menlo, Consolas, monospace; padding: 2px 6px; border-radius: 3px; display: none; }
    </style>
    <div class="box"></div><div class="lab"></div>
    <div class="p"><div class="h"><b>🧩 LWC Inspector</b><button data-k="pick" title="Click a part of the page to find its component">🎯 Pick</button><button data-k="refresh" title="Scan again">⟳</button><button data-k="close">✕</button></div>
      <div class="t"><input type="text" placeholder="Filter by tag…"><label><input type="checkbox" data-k="custom" checked> Custom only</label><label><input type="checkbox" data-k="tree" checked> Tree</label></div>
      <div class="l"></div><div class="s"></div></div>`;
    document.documentElement.appendChild(host);
    const q = (s) => root.querySelector(s);
    const st = { host, root, box: q('.box'), tagLabel: q('.lab'), list: q('.l'), status: q('.s'), filter: q('input[type=text]'), custom: q('[data-k=custom]'), tree: q('[data-k=tree]'), panel: q('.p'), data: [], shown: [], picking: false, sel: -1 };
    st.filter.addEventListener('input', () => renderInspector());
    st.custom.addEventListener('change', () => renderInspector());
    st.tree.addEventListener('change', () => renderInspector());
    st.list.addEventListener('mouseover', (e) => { const r = e.target.closest('.r'); if (r) outline(st.data[+r.dataset.i].el); });
    st.list.addEventListener('mouseleave', () => outline(null));
    st.list.addEventListener('click', (e) => {
      const r = e.target.closest('.r'); if (!r) return;
      const it = st.data[+r.dataset.i];
      const act = e.target.closest('[data-x]');
      if (act && act.dataset.x === 'src') { const b = bundleOf(it.tag); openTool('codeedit', null, `lwc:${b.ns === 'c' ? '' : b.ns + '__'}${b.name}`); return; }
      if (act && act.dataset.x === 'copy') { copy(it.tag); return; }
      if (act && act.dataset.x === 'log') { flash('Attributes copied'); copy(attrs(it.el) || it.tag); return; }
      st.sel = +r.dataset.i;
      it.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => outline(it.el), 350);
      renderInspector();
    });
    q('.h').addEventListener('click', (e) => {
      const k = e.target.closest('[data-k]'); if (!k) return;
      if (k.dataset.k === 'close') closeInspector();
      if (k.dataset.k === 'refresh') scanInspector();
      if (k.dataset.k === 'pick') { st.picking = !st.picking; k.classList.toggle('on', st.picking); flash(st.picking ? 'Click any part of the page' : 'Pick off'); }
    });
    // drag
    q('.h').addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const r = st.panel.getBoundingClientRect(); const dx = e.clientX - r.left; const dy = e.clientY - r.top;
      const mv = (ev) => { st.panel.style.left = `${ev.clientX - dx}px`; st.panel.style.top = `${ev.clientY - dy}px`; st.panel.style.right = 'auto'; };
      const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    const pickMove = (e) => { if (!st.picking) return; const t = e.composedPath ? e.composedPath()[0] : e.target; if (t && t.nodeType === 1 && !host.contains(t) && t !== host) outline(nearestComponent(t) || t); };
    const pickClick = (e) => {
      if (!st.picking) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(host)) return;
      e.preventDefault(); e.stopPropagation();
      st.picking = false; q('[data-k=pick]').classList.remove('on');
      const comps = path.filter((n) => n.nodeType === 1 && n.localName && n.localName.includes('-'));
      const firstCustom = comps.find((n) => !PLATFORM_NS.test(n.localName)) || comps[0];
      if (!firstCustom) { flash('No component there'); return; }
      st.custom.checked = PLATFORM_NS.test(firstCustom.localName) ? false : st.custom.checked;
      st.filter.value = '';
      st.sel = st.data.findIndex((d) => d.el === firstCustom);
      if (st.sel < 0) { scanInspector(); st.sel = st.data.findIndex((d) => d.el === firstCustom); }
      renderInspector(true);
      outline(firstCustom);
    };
    window.addEventListener('mousemove', pickMove, true);
    window.addEventListener('click', pickClick, true);
    st.cleanup = () => { window.removeEventListener('mousemove', pickMove, true); window.removeEventListener('click', pickClick, true); };
    return st;
  }
  function nearestComponent(n) {
    for (let x = n; x; x = x.parentNode || x.host) { if (x.nodeType === 1 && x.localName.includes('-')) return x; if (!x.parentNode && !x.host) break; }
    return null;
  }
  function scanInspector() {
    const t0 = performance.now();
    const r = walkComponents();
    insp.data = r.list;
    const c = r.list.filter((x) => x.custom).length;
    const b = r.list.filter((x) => x.base).length;
    insp.status.textContent = `${c} custom · ${b} lightning-* base · ${r.list.length - c - b} platform · ${Math.round(performance.now() - t0)} ms${r.truncated ? ' · page too big, partial scan' : ''}`;
    renderInspector();
  }
  function renderInspector(scrollToSel) {
    const s = insp;
    const f = s.filter.value.trim().toLowerCase();
    const customOnly = s.custom.checked;
    const tree = s.tree.checked;
    // custom-only tree: depth counts only shown ancestors
    const depthOf = (i) => { let d = 0; for (let p = s.data[i].parent; p >= 0; p = s.data[p].parent) if (!customOnly || s.data[p].custom) d++; return d; };
    let rows = s.data.map((x, i) => ({ x, i })).filter(({ x }) => (!customOnly || x.custom) && (!f || x.tag.includes(f)));
    if (!tree) {
      const groups = new Map();
      for (const r of rows) { const g = groups.get(r.x.tag); if (g) g.n++; else groups.set(r.x.tag, { ...r, n: 1 }); }
      rows = [...groups.values()].sort((a, b) => b.n - a.n);
    }
    const html = rows.slice(0, 1500).map(({ x, i, n }) => {
      const b = bundleOf(x.tag);
      const canSrc = x.custom && b;
      return `<div class="r ${x.custom ? 'c' : x.base ? 'b' : 'o'} ${i === s.sel ? 'sel' : ''}" data-i="${i}" style="padding-left:${10 + (tree ? Math.min(depthOf(i), 30) * 12 : 0)}px">
        <span class="tg">&lt;${esc(x.tag)}&gt;</span>${n > 1 ? `<b>×${n}</b>` : ''}<span class="at">${esc(attrs(x.el))}</span>
        <span class="ac">${canSrc ? '<button data-x="src" title="Open the source in the Code Editor">✏️</button>' : ''}<button data-x="copy" title="Copy tag">📋</button><button data-x="log" title="Copy attributes">≡</button></span></div>`;
    }).join('');
    s.list.innerHTML = html || `<div class="r">${customOnly ? 'No custom components found. Untick "Custom only" to see Salesforce components.' : 'No components found.'}</div>`;
    if (scrollToSel) { const sel = s.list.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'center' }); }
  }
  function openInspector() {
    if (!insp) insp = buildInspector();
    insp.host.style.display = '';
    scanInspector();
  }
  function closeInspector() {
    if (!insp) return;
    insp.cleanup(); insp.host.remove(); insp = null;
  }

  // ---------- wiring ----------
  chrome.storage.local.get(['apiOverlay', 'pagePalette']).then((o) => {
    overlayOn = o.apiOverlay === true;
    if (overlayOn) decorate();
    if (o.pagePalette === false) return;
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'K' || e.key === 'k')) {
        e.preventDefault(); e.stopPropagation();
        if (pal && pal.open) close(); else openPalette();
      }
    }, true);
  }).catch(() => {});
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.apiOverlay && ch.apiOverlay.newValue !== overlayOn) { overlayOn = !!ch.apiOverlay.newValue; if (overlayOn) decorate(); else setOverlay(false); }
  });
  window.__sfdkOpenNav = openPalette; // used by the floating button
  window.__sfdkToggleApiNames = () => setOverlay(!overlayOn);
})();
