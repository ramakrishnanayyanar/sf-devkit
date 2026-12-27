import { $, esc, spinner, errorBox, empty, modal, toast, load as loadPref, save as savePref, toCSV, download, stamp } from '../util.js';
import { readZip, base64ToBlob } from '../zip.js';
import { downloadXlsx } from '../xlsx.js';
import { diffHtml } from '../diff.js';
import { apexPackage, deployFiles } from '../automation.js';
import { confirmWrite } from '../guard.js';

// Text sources come from SOQL; definitions (pages, flows, objects…) from a Metadata API retrieve of their XML.
const md = (group, label, icon, mdType, folder, link, off = false) => ({ group, label, icon, mdType, folder, link, off });
const SOURCES = {
  apex: { group: 'Code', label: 'Apex classes', icon: '📜', q: 'SELECT Id, Name, Body FROM ApexClass WHERE NamespacePrefix = null', t: true, name: (r) => r.Name, text: (r) => r.Body, edit: (r) => `apex:${r.Name}` },
  trigger: { group: 'Code', label: 'Apex triggers', icon: '⚡', q: 'SELECT Id, Name, Body FROM ApexTrigger WHERE NamespacePrefix = null', t: true, name: (r) => r.Name, text: (r) => r.Body, edit: (r) => `trigger:${r.Name}` },
  vf: { group: 'Code', label: 'Visualforce pages', icon: '🖼', q: 'SELECT Id, Name, Markup FROM ApexPage WHERE NamespacePrefix = null', t: true, name: (r) => r.Name, text: (r) => r.Markup, edit: (r) => `id:${r.Id}` },
  lwc: { group: 'Code', label: 'LWC files', icon: '⚛️', q: 'SELECT Id, FilePath, Source, LightningComponentBundleId FROM LightningComponentResource WHERE LightningComponentBundle.NamespacePrefix = null', t: true, name: (r) => r.FilePath, text: (r) => r.Source, id: (r) => r.LightningComponentBundleId, edit: (r) => `id:${r.LightningComponentBundleId}` },
  aura: { group: 'Code', label: 'Aura files', icon: '🌀', q: 'SELECT Id, DefType, Source, AuraDefinitionBundle.DeveloperName, AuraDefinitionBundleId FROM AuraDefinition WHERE AuraDefinitionBundle.NamespacePrefix = null', t: true, name: (r) => `${r.AuraDefinitionBundle?.DeveloperName} (${r.DefType})`, text: (r) => r.Source, id: (r) => r.AuraDefinitionBundleId, edit: (r) => `id:${r.AuraDefinitionBundleId}` },
  staticres: md('Code', 'Static resources (text)', '📦', 'StaticResource', 'staticresources', () => '/lightning/setup/StaticResources/home', true),
  flex: md('Pages', 'Lightning pages', '📄', 'FlexiPage', 'flexipages', () => '/lightning/setup/FlexiPageList/home'),
  layout: md('Pages', 'Page layouts', '🧱', 'Layout', 'layouts', (n) => `/lightning/setup/ObjectManager/${encodeURIComponent(n.split('-')[0])}/PageLayouts/view`),
  quickaction: md('Pages', 'Quick actions', '⚡', 'QuickAction', 'quickActions', () => '/lightning/setup/GlobalActions/home', true),
  flow: md('Automation', 'Flows (full definition)', '🔀', 'Flow', 'flows', () => '/lightning/setup/Flows/home'),
  vr: { group: 'Automation', label: 'Validation rules', icon: '✅', q: 'SELECT Id, ValidationName, ErrorMessage, Description, EntityDefinition.QualifiedApiName FROM ValidationRule', t: true, name: (r) => `${r.EntityDefinition?.QualifiedApiName}.${r.ValidationName}`, text: (r) => `${r.ValidationName}\n${r.ErrorMessage || ''}\n${r.Description || ''}` },
  email: { group: 'Automation', label: 'Email templates', icon: '✉️', q: 'SELECT Id, Name, DeveloperName, Subject, Body, HtmlValue, Markup FROM EmailTemplate', t: false, name: (r) => r.DeveloperName || r.Name, text: (r) => [r.Subject, r.Body, r.HtmlValue, r.Markup].filter(Boolean).join('\n') },
  object: md('Data', 'Custom objects (fields, formulas, rules)', '🗂️', 'CustomObject', 'objects', (n) => `/lightning/setup/ObjectManager/${encodeURIComponent(n)}/FieldsAndRelationships/view`, true),
  field: { group: 'Data', label: 'Custom fields (names)', icon: '🔤', q: 'SELECT Id, DeveloperName, TableEnumOrId FROM CustomField', t: true, name: (r) => `${r.TableEnumOrId}.${r.DeveloperName}__c`, text: (r) => `${r.DeveloperName}__c` },
  cmdt: md('Data', 'Custom metadata records', '🧾', 'CustomMetadata', 'customMetadata', () => '/lightning/setup/CustomMetadata/home', true),
  label: { group: 'Data', label: 'Custom labels', icon: '🏷️', q: 'SELECT Id, Name, Value FROM ExternalString', t: true, name: (r) => r.Name, text: (r) => `${r.Name}\n${r.Value}` },
  report: { group: 'Reports & access', label: 'Reports (name, description)', icon: '📊', q: 'SELECT Id, Name, DeveloperName, Description FROM Report', t: false, name: (r) => r.Name, text: (r) => `${r.Name}\n${r.DeveloperName}\n${r.Description || ''}` },
  reporttype: md('Reports & access', 'Report types', '🧮', 'ReportType', 'reportTypes', () => '/lightning/setup/CustomReportTypes/home', true),
  permset: md('Reports & access', 'Permission sets', '🔑', 'PermissionSet', 'permissionsets', () => '/lightning/setup/PermSets/home', true),
  namedcred: md('Reports & access', 'Named credentials', '🔐', 'NamedCredential', 'namedCredentials', () => '/lightning/setup/NamedCredential/home', true),
};
const GROUPS = ['Code', 'Pages', 'Automation', 'Data', 'Reports & access'];
const CACHE_HOURS = 24;

/** RegExp from the search options. Throws a readable error for a bad regex. */
export function buildRegex(q, { regex = false, cas = false, word = false } = {}) {
  const pat = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp(word ? `\\b(?:${pat})\\b` : pat, cas ? 'g' : 'gi'); } catch (e) { throw new Error(`Not a valid regular expression: ${e.message}`); }
}
const g = (re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);

/** Search one text: -> {count, lines:[{n, ln}]} or null. */
export function findIn(text, re, maxLines = 6) {
  re.lastIndex = 0;
  if (!text || !re.test(text)) return null;
  const lines = [];
  String(text).split('\n').forEach((ln, i) => { re.lastIndex = 0; if (lines.length < maxLines && re.test(ln)) lines.push({ n: i + 1, ln }); });
  re.lastIndex = 0;
  return { count: (String(text).match(g(re)) || []).length, lines };
}

/** Matching lines with `around` lines of context, merged into blocks. -> [[{n, ln, hit}]] */
export function contextBlocks(text, re, around = 3, maxBlocks = 40) {
  const lines = String(text || '').split('\n');
  const keep = new Map();
  lines.forEach((ln, i) => { re.lastIndex = 0; if (re.test(ln)) for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) keep.set(k, keep.get(k) || k === i); });
  const idx = [...keep.keys()].sort((a, b) => a - b);
  const blocks = [];
  for (const i of idx) {
    if (!blocks.length || i !== blocks[blocks.length - 1].at(-1).n) blocks.push([]);
    blocks[blocks.length - 1].push({ n: i + 1, ln: lines[i], hit: keep.get(i) });
  }
  return blocks.slice(0, maxBlocks);
}

/** Binary files (zips, images) are skipped: they show NUL or many replacement characters. */
export const isBinary = (s) => /\u0000/.test(s) || (s.match(/�/g) || []).length > 20;

/** Items to skip: names containing any of the comma-separated words, and (optionally) Apex tests. */
export function excluded(item, words, skipTests) {
  if (skipTests && item.apex && /@istest/i.test(item.text)) return true;
  const n = item.name.toLowerCase();
  return words.some((w) => n.includes(w));
}

// Per-org cache in IndexedDB, so a new session can search straight away.
const idb = {
  db: null,
  open() {
    this.db ||= new Promise((res, rej) => { const r = indexedDB.open('sfdk-search', 1); r.onupgradeneeded = () => r.result.createObjectStore('src'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return this.db;
  },
  async get(k) { try { const db = await this.open(); return await new Promise((res) => { const r = db.transaction('src').objectStore('src').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); }); } catch { return undefined; } },
  async set(k, v) { try { const db = await this.open(); await new Promise((res) => { const t = db.transaction('src', 'readwrite'); t.objectStore('src').put(v, k); t.oncomplete = res; t.onerror = res; t.onabort = res; }); } catch { /* quota or private mode: keep the memory cache only */ } },
  async clear(prefix) { try { const db = await this.open(); const keys = await new Promise((res) => { const r = db.transaction('src').objectStore('src').getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => res([]); }); await new Promise((res) => { const t = db.transaction('src', 'readwrite'); keys.filter((k) => String(k).startsWith(prefix)).forEach((k) => t.objectStore('src').delete(k)); t.oncomplete = res; t.onerror = res; }); } catch { /* ignore */ } },
};
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

export function mount(root, ctx) {
  const { conn } = ctx;
  const cache = {};     // source -> {at, list}
  let results = [];     // [{key, items, error}]
  let only = '';
  let lastRe = null;
  const org = conn.orgId || conn.host;

  root.innerHTML = `
    <div class="pane-head"><h2>🔦 Org-wide Search</h2><p class="sub">"Find in files" for your whole org: code, Lightning pages, layouts, flows, objects and formulas, email templates, reports, permission sets and more. Use <b>📍 Where used</b> before you change or delete a field.</p></div>
    <div class="srch-bar">
      <span class="srch-ico">🔍</span>
      <input class="input" data-el="q" list="srchHist" placeholder="Search for a field, method, label or text… e.g. Region__c, sendEmail, 'Approved'" autocomplete="off"><datalist id="srchHist"></datalist>
      <label class="chk mini" title="Match upper and lower case exactly"><input type="checkbox" data-el="case"> Aa</label>
      <label class="chk mini" title="Whole word only"><input type="checkbox" data-el="word"> “ab”</label>
      <label class="chk mini" title="Regular expression, e.g. send\\w*Email"><input type="checkbox" data-el="regex"> .*</label>
      <button class="btn primary" data-a="go">Search</button>
      <button class="btn" data-a="where" title="Search every source for this exact name and show where it is used">📍 Where used</button>
    </div>
    <div class="srch-opts">
      <label class="chk mini"><input type="checkbox" data-el="notest"> Skip Apex test classes</label>
      <input class="input sm" data-el="excl" placeholder="Skip names containing… (comma separated)">
      <input class="input sm" data-el="rep" placeholder="Replace with… (preview only)">
      <span class="grow"></span><span class="muted mini" data-el="age"></span>
      <button class="btn sm ghost" data-a="reload" title="Load everything again from the org">⟳ Reload</button>
    </div>
    <div class="srch-src">${GROUPS.map((gr) => `<div class="srch-grp"><span class="srch-gh">${gr}</span>${Object.entries(SOURCES).filter(([, s]) => s.group === gr).map(([k, s]) => `<label class="srch-chip"${s.mdType ? ' title="Fetched with the Metadata API the first time (can take a minute in big orgs)"' : ''}><input type="checkbox" value="${k}" ${s.off ? '' : 'checked'}> ${s.icon} ${esc(s.label)}<span class="muted mini" data-st="${k}"></span></label>`).join('')}</div>`).join('')}
      <span class="grow"></span><button class="btn sm ghost" data-a="all">All</button><button class="btn sm ghost" data-a="none">None</button></div>
    <div data-el="out">${empty('Type something and press Enter. Sources are kept in this browser for 24 hours per org, so later searches are instant. ⟳ Reload fetches them again.', '🔦')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const status = (k, t) => { const s = root.querySelector(`[data-st="${k}"]`); if (s) s.textContent = t ? ` · ${t}` : ''; };

  const drawHistory = async () => { el('q').nextElementSibling.innerHTML = (await loadPref('searchHistory', [])).map((h) => `<option value="${esc(h)}">`).join(''); };
  drawHistory();

  async function load(k) {
    if (cache[k]) return cache[k].list;
    const s = SOURCES[k];
    const stored = await idb.get(`${org}|${k}`);
    if (stored && Date.now() - stored.at < CACHE_HOURS * 3600000) { cache[k] = stored; return stored.list; }
    status(k, 'loading…');
    let list;
    if (s.mdType) {
      const r = await conn.retrievePackage({ [s.mdType]: ['*'] }, () => {});
      const z = await readZip(new File([base64ToBlob(r.zipBase64)], 'm.zip'));
      list = [];
      for (const e of z.entries.filter((x) => x.name.startsWith(`${s.folder}/`) && !x.name.endsWith('/') && !x.name.endsWith('-meta.xml'))) {
        const text = await z.text(e);
        if (isBinary(text)) continue;
        const name = decodeURIComponent(e.name.slice(s.folder.length + 1).replace(/\.[a-z-]+$/i, ''));
        list.push({ name, text, url: `${conn.lightningUrl}${s.link(name)}` });
      }
    } else {
      list = (await conn.query(s.q, { tooling: s.t, max: 50000 })).records.map((r) => ({ name: s.name(r), text: s.text(r) || '', url: conn.recordUrl(s.id ? s.id(r) : r.Id), edit: s.edit?.(r), apex: k === 'apex' || k === 'trigger' }));
    }
    cache[k] = { at: Date.now(), list };
    idb.set(`${org}|${k}`, cache[k]);
    status(k, '');
    return list;
  }

  async function go({ where = false } = {}) {
    const q = el('q').value.trim();
    if (q.length < 2) { el('q').focus(); return; }
    if (where) { el('word').checked = true; el('regex').checked = false; root.querySelectorAll('.srch-src input').forEach((i) => { i.checked = true; }); }
    let re;
    try { re = buildRegex(q, { regex: el('regex').checked, cas: el('case').checked, word: el('word').checked }); } catch (e) { toast(e.message, 'bad'); return; }
    lastRe = re;
    savePref('searchHistory', [q, ...(await loadPref('searchHistory', [])).filter((h) => h !== q)].slice(0, 10)).then(drawHistory);
    const words = el('excl').value.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
    const keys = [...root.querySelectorAll('.srch-src input:checked')].map((i) => i.value);
    results = keys.map((k) => ({ key: k, items: null, error: null }));
    only = '';
    draw();
    await Promise.all(results.map(async (res) => {
      try {
        const list = await load(res.key);
        res.items = list.filter((it) => !excluded(it, words, el('notest').checked)).map((it) => { const f = findIn(it.text, re); return f && { ...it, ...f }; }).filter(Boolean).sort((a, b) => b.count - a.count);
      } catch (e) { res.error = e; status(res.key, 'failed'); }
      draw();
    }));
    const oldest = Math.min(...Object.values(cache).map((c) => c.at));
    el('age').textContent = Number.isFinite(oldest) ? `Data loaded ${ago(oldest)}` : '';
  }

  function hl(text, re) {
    const r = g(re); let out = ''; let last = 0; let m;
    while ((m = r.exec(text)) && m[0]) { out += esc(text.slice(last, m.index)) + `<mark>${esc(m[0])}</mark>`; last = m.index + m[0].length; }
    return out + esc(text.slice(last));
  }
  const lineHtml = (m, re) => `<span class="ln">${m.n}</span>${m.hit === false ? esc(m.ln.slice(0, 300)) : hl(m.ln.slice(0, 300), re)}`;

  function draw() {
    const re = lastRe;
    const done = results.filter((r) => r.items);
    const total = done.reduce((s, r) => s + r.items.length, 0);
    const busy = results.some((r) => !r.items && !r.error);
    const filt = (el('rf')?.value || '').toLowerCase();
    const nav = results.map((r) => { const s = SOURCES[r.key]; return `<button class="pkrow${only === r.key ? ' on' : ''}" data-only="${r.key}"><span>${s.icon} ${esc(s.label)}</span><span>${r.error ? '⚠' : r.items ? (r.items.length ? `<span class="pkb">${r.items.length}</span>` : '<span class="muted">0</span>') : '<span class="muted">…</span>'}</span></button>`; }).join('');
    const summary = done.filter((r) => r.items.length).map((r) => `<button class="srch-chip" data-only="${r.key}">${SOURCES[r.key].icon} ${esc(SOURCES[r.key].label)} <b>${r.items.length}</b></button>`).join('');
    const shown = results.filter((r) => (!only || r.key === only) && (r.error || r.items?.length));
    const body = shown.map((r) => {
      const s = SOURCES[r.key];
      if (r.error) return `<h4>${s.icon} ${esc(s.label)}</h4>${errorBox(r.error)}`;
      const items = r.items.filter((it) => !filt || it.name.toLowerCase().includes(filt));
      if (!items.length) return '';
      return `<h4 class="srch-h">${s.icon} ${esc(s.label)} <span class="muted">${items.length}</span></h4>` + items.slice(0, 300).map((it, i) => `<div class="srch-card" data-card="${r.key}|${r.items.indexOf(it)}">
        <div class="srch-ch"><button class="link" data-more title="Show every match with 3 lines around it"><b>${esc(it.name)}</b></button><span class="muted mini">${it.count} match${it.count > 1 ? 'es' : ''}</span><span class="grow"></span>
          ${it.edit ? '<button class="btn sm ghost" data-edit>✏️ Code Editor</button>' : ''}<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(it.url)}">Open ↗</a></div>
        <pre class="srch-lines">${it.lines.map((m) => lineHtml(m, re)).join('\n')}</pre></div>`).join('');
    }).join('');
    el('out').innerHTML = `${total && !busy ? `<div class="srch-sum"><b>“${esc(el('q').value)}”</b> found in <b>${total}</b> place(s): ${summary}</div>` : ''}<div class="srch-res">
      <div class="pkc srch-nav"><div class="pkh">${busy ? 'Searching…' : `${total} result(s)`}</div><button class="pkrow${only ? '' : ' on'}" data-only=""><span>All sources</span><span class="pkb">${total}</span></button>${nav}</div>
      <div class="srch-main">${total ? `<div class="toolbar"><input class="input sm" data-el="rf" placeholder="Filter results by name…" value="${esc(filt)}"><span class="grow"></span>
        ${el('rep').value && done.some((r) => (r.key === 'apex' || r.key === 'trigger') && r.items.length) ? '<button class="btn sm" data-a="replace">🔁 Preview replace</button>' : ''}
        <button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="xlsx">⬇ Excel</button></div>` : ''}
        ${body || (busy ? spinner('Searching…') : empty(`No matches for “${esc(el('q').value)}”.`, '🔍'))}</div></div>`;
    if (filt) { const f = el('rf'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  }

  const itemOf = (card) => { const [k, i] = card.dataset.card.split('|'); return { key: k, it: results.find((r) => r.key === k).items[+i] }; };
  function exportRows() {
    const rows = [];
    for (const r of results) for (const it of r.items || []) for (const b of contextBlocks(it.text, lastRe, 0, 1000)) for (const m of b) rows.push({ source: SOURCES[r.key].label, name: it.name, line: m.n, text: m.ln.trim().slice(0, 1000) });
    return rows;
  }
  function replacePreview() {
    const rep = el('rep').value;
    const hits = results.filter((r) => r.key === 'apex' || r.key === 'trigger').flatMap((r) => r.items || []);
    const body = modal(`🔁 Replace “${el('q').value}” with “${rep}”`, `<p class="note">Tick the files to change, then ✔ Validate (check only, nothing saved) or 🚀 Save to org. All ticked files go in one deploy: if one fails, none is saved.${conn.isProduction ? ' In PRODUCTION, Salesforce runs your tests for it.' : ''}</p>
      <div class="toolbar"><label class="chk"><input type="checkbox" data-rall checked> All ${hits.length}</label><span class="grow"></span><button class="btn sm" data-rapply="check">✔ Validate</button><button class="btn sm danger" data-rapply="save">🚀 Save to org</button></div><div data-rout></div>
      ${hits.map((it, i) => {
    const after = it.text.replace(g(lastRe), rep);
    return `<div class="srch-card"><div class="srch-ch"><label class="chk"><input type="checkbox" data-ri="${i}" checked> <b>${esc(it.name)}</b></label><span class="muted mini">${it.count} change(s)</span><span class="grow"></span><button class="btn sm" data-edit-arg="${esc(it.edit)}">✏️ Open in Code Editor</button></div>${diffHtml(it.text, after, 'Now', 'After replace')}</div>`;
  }).join('')}`);
    body.addEventListener('change', (e) => { if (e.target.matches('[data-rall]')) body.querySelectorAll('[data-ri]').forEach((x) => { x.checked = e.target.checked; }); });
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-edit-arg]'); if (b) { body.closest('.modal')?.remove(); ctx.go('codeedit', { arg: b.dataset.editArg }); return; }
      const ap = e.target.closest('[data-rapply]'); if (!ap) return;
      const pick = [...body.querySelectorAll('[data-ri]:checked')].map((x) => hits[+x.dataset.ri]);
      if (!pick.length) { toast('Tick at least one file', 'info'); return; }
      const checkOnly = ap.dataset.rapply === 'check';
      if (!checkOnly && !(await confirmWrite(conn, `Save the replace in ${pick.length} file(s) to ${conn.org?.Name || conn.host}${conn.isProduction ? ' (PRODUCTION)' : ''}?`))) return;
      const out = body.querySelector('[data-rout]');
      out.innerHTML = spinner('Reading the files and deploying…');
      try {
        // Each file keeps its own API version (and a trigger its status); the body is the one shown in the preview.
        const names = (kind) => pick.filter((it) => it.edit.startsWith(`${kind}:`)).map((it) => it.edit.slice(kind.length + 1));
        const q = async (obj, list, f) => (list.length ? (await conn.query(`SELECT Name, ApiVersion${f} FROM ${obj} WHERE NamespacePrefix = null AND Name IN ('${list.map((n) => n.replace(/'/g, '')).join("','")}')`, { tooling: true })).records : []);
        const [cls, trg] = await Promise.all([q('ApexClass', names('apex'), ''), q('ApexTrigger', names('trigger'), ', Status')]);
        const bodyOf = (kind, n) => { const it = pick.find((x) => x.edit === `${kind}:${n}`); return it.text.replace(g(lastRe), rep); };
        const files = apexPackage(cls.map((c) => ({ name: c.Name, apiVersion: c.ApiVersion, body: bodyOf('apex', c.Name) })), trg.map((t) => ({ name: t.Name, apiVersion: t.ApiVersion, active: t.Status !== 'Inactive', body: bodyOf('trigger', t.Name) })), conn.apiVersion);
        const r = await deployFiles(conn, files, { checkOnly, name: 'replace.zip', onStatus: (m) => { out.innerHTML = spinner(m); } });
        const ok = /^Succeeded/.test(r.status);
        out.innerHTML = ok ? `<div class="ok-box">✅ ${checkOnly ? 'Validated: it compiles and deploys. Click 🚀 Save to org to keep it.' : `Saved ${pick.length} file(s). Search again to see the new text.`}</div>`
          : `<div class="error-box">❌ ${esc(r.status)}${r.failures.size ? `<ul>${[...r.failures].map(([n, p]) => `<li><b>${esc(n)}</b>: ${esc(p)}</li>`).join('')}</ul>` : ''}</div>`;
        if (ok && !checkOnly) { Object.keys(cache).forEach((k) => { delete cache[k]; }); }
      } catch (err) { out.innerHTML = errorBox(err); }
    });
  }

  root.addEventListener('click', (e) => {
    const o = e.target.closest('[data-only]');
    if (o) { only = o.dataset.only; draw(); return; }
    const card = e.target.closest('[data-card]');
    if (card && e.target.closest('[data-edit]')) { const { it } = itemOf(card); ctx.go('codeedit', { arg: it.lines[0] && /^(apex|trigger):/.test(it.edit) ? `${it.edit}:${it.lines[0].n}` : it.edit }); return; }
    if (card && e.target.closest('[data-more]')) {
      const { it } = itemOf(card);
      const pre = card.querySelector('pre');
      if (pre.dataset.full) { pre.innerHTML = it.lines.map((m) => lineHtml(m, lastRe)).join('\n'); delete pre.dataset.full; return; }
      pre.innerHTML = contextBlocks(it.text, lastRe).map((b) => b.map((m) => `<span class="${m.hit ? 'hitln' : ''}">${lineHtml(m, lastRe)}</span>`).join('\n')).join('\n<span class="muted">   ⋯</span>\n');
      pre.dataset.full = '1';
      return;
    }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'go') go();
    if (a === 'where') go({ where: true });
    if (a === 'reload') { Object.keys(cache).forEach((k) => { delete cache[k]; }); idb.clear(`${org}|`).then(() => go()); }
    if (a === 'all' || a === 'none') root.querySelectorAll('.srch-src input').forEach((i) => { i.checked = a === 'all'; });
    if (a === 'csv') download(`search-${stamp()}.csv`, toCSV(['source', 'name', 'line', 'text'], exportRows()));
    if (a === 'xlsx') downloadXlsx(`search-${stamp()}.xlsx`, ['source', 'name', 'line', 'text'], exportRows(), 'Search');
    if (a === 'replace') replacePreview();
  });
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="rf"]')) draw(); });
  el('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return { receive({ q, where }) { if (q) { el('q').value = q; go({ where }); } } };
}
