// 🧩 LWC Preview: open any LWC on its own, with a record Id and @api values, without adding it to a page.
import { $, esc, spinner, errorBox, empty, toast, debounce } from '../util.js';
import { confirmWrite } from '../guard.js';
import { deployFiles } from '../automation.js';
import { HELPER, helperFiles, removeHelperFiles, previewUrl } from '../lwcpreview.js';

/** Public properties of an LWC from its JS: [names]. Pure. */
export function apiProps(js) {
  return [...new Set([...String(js || '').matchAll(/@api\s+(?:get\s+|set\s+)?(\w+)/g)].map((m) => m[1]))];
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let bundles = []; let props = []; let has = false;
  root.innerHTML = `
    <div class="pane-head"><h2>🧩 LWC Preview</h2><p class="sub">Open any Lightning web component on its own page, with a record Id and its @api values, without adding it to a Lightning page. Uses a tiny helper component (<code>${HELPER}</code>) that you install once per org.</p></div>
    <div data-el="helper">${spinner('Checking the preview helper…')}</div>
    <div class="toolbar"><input class="input" data-el="q" placeholder="Filter components…"><span class="grow"></span><span class="muted mini" data-el="n"></span></div>
    <div class="split-2"><div data-el="list" class="picklist" style="max-height:440px;overflow:auto">${spinner('Reading components…')}</div><div data-el="form">${empty('Pick a component.')}</div></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function checkHelper() {
    try {
      has = !!(await conn.query(`SELECT Id FROM AuraDefinitionBundle WHERE DeveloperName = '${HELPER}' AND NamespacePrefix = null`, { tooling: true })).records.length;
      el('helper').innerHTML = has
        ? `<div class="ok-box">✅ Preview helper installed. <button class="btn sm ghost" data-a="remove" title="Deletes ${HELPER} from this org">🗑 Remove helper</button></div>`
        : `<div class="warn-box">The preview helper is not in this org yet. It is one small Aura component (${HELPER}) that only shows the component you name; delete it any time. ${conn.isProduction ? '<b>This is PRODUCTION: prefer a sandbox.</b> ' : ''}<button class="btn sm primary" data-a="install">⬇ Install preview helper</button></div>`;
    } catch (e) { el('helper').innerHTML = errorBox(e); }
  }
  async function loadList() {
    try {
      bundles = (await conn.query('SELECT Id, DeveloperName, MasterLabel, Description, IsExposed FROM LightningComponentBundle WHERE NamespacePrefix = null ORDER BY DeveloperName', { tooling: true })).records;
      drawList();
    } catch (e) { el('list').innerHTML = errorBox(e); }
  }
  function drawList() {
    const q = el('q').value.trim().toLowerCase();
    const list = bundles.filter((b) => !q || `${b.DeveloperName} ${b.MasterLabel}`.toLowerCase().includes(q));
    el('n').textContent = `${list.length} of ${bundles.length} components`;
    el('list').innerHTML = list.length ? list.map((b) => `<a href="#" class="ced-item${b.Id === chosen ? ' on' : ''}" data-b="${esc(b.Id)}"${b.Id === chosen ? ' style="background:var(--accent-soft,rgba(234,117,42,.14));font-weight:600"' : ''}>🧩 ${esc(b.MasterLabel || b.DeveloperName)} <span class="muted mini">c:${esc(b.DeveloperName)}${b.IsExposed ? '' : ' · not exposed'}</span></a>`).join('') : empty('No components.');
  }
  let chosen = '';
  async function pick(id) {
    chosen = id; drawList();
    const b = bundles.find((x) => x.Id === id);
    el('form').innerHTML = spinner('Reading its @api properties…');
    try {
      const js = (await conn.query(`SELECT FilePath, Source FROM LightningComponentResource WHERE LightningComponentBundleId = '${id}'`, { tooling: true })).records.find((r) => new RegExp(`/${b.DeveloperName}\\.js$`).test(r.FilePath));
      props = apiProps(js && js.Source).filter((p) => !['recordId', 'objectApiName'].includes(p));
      const usesRec = /@api\s+recordId/.test((js && js.Source) || '');
      el('form').innerHTML = `<div class="card"><b>🧩 c:${esc(b.DeveloperName)}</b>${b.Description ? `<div class="muted">${esc(b.Description)}</div>` : ''}
        <div class="fd-grid" style="margin-top:10px">
          <label><span><b>objectApiName</b> <span class="muted mini">pick it, or it fills in from the record</span></span><input class="input" data-el="oan" list="lp-objs" placeholder="e.g. Account" autocomplete="off"><datalist id="lp-objs"></datalist></label>
          <label><span><b>recordId</b> <span class="muted mini">${usesRec ? 'the component reads it' : 'optional'}</span></span><input class="input" data-el="rid" list="lp-recs" placeholder="Search by name, or paste an Id" autocomplete="off"><datalist id="lp-recs"></datalist><span class="muted mini" data-el="ridnote"></span></label>
          ${props.map((p) => `<label><span><b>${esc(p)}</b> <span class="muted mini">@api</span></span><input class="input" data-prop="${esc(p)}" placeholder="text, number, true / false or JSON"></label>`).join('')}
        </div>
        <div class="toolbar"><span class="grow"></span><button class="btn sm" data-a="copy">📋 Copy link</button><button class="btn primary" data-a="open" data-name="${esc(b.DeveloperName)}">▶ Open preview</button></div>
        <div class="note">Opens in a new tab inside Lightning Experience, as you. The component works for real (Apex calls, saves).</div></div>`;
      fillObjects(); fillRecords();
    } catch (e) { el('form').innerHTML = errorBox(e); }
  }
  // Objects for the objectApiName list, and records for recordId: recently viewed ones first, then a search by name
  // in the chosen object. A pasted Id fills in its object.
  let gd = null; const nameField = {};
  async function objects() { if (!gd) gd = (await conn.describeGlobal()).sobjects.filter((o) => o.queryable && o.layoutable); return gd; }
  async function fillObjects() {
    try { const l = $('#lp-objs', root); if (l) l.innerHTML = (await objects()).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); } catch { /* typed by hand */ }
  }
  async function fillRecords() {
    const list = $('#lp-recs', root); const note = el('ridnote'); if (!list) return;
    const q = el('rid').value.trim(); const obj = el('oan').value.trim();
    try {
      if (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(q)) {
        const o = (await objects()).find((x) => x.keyPrefix && q.startsWith(x.keyPrefix));
        if (o) { el('oan').value = o.name; note.textContent = `✓ ${o.label}`; } else note.textContent = 'Unknown object for this Id';
        return;
      }
      note.textContent = '';
      if (!q || !/^\w+$/.test(obj)) {
        const r = await conn.query('SELECT Id, Name, Type FROM RecentlyViewed WHERE Type != null ORDER BY LastViewedDate DESC LIMIT 20');
        list.innerHTML = r.records.filter((x) => !obj || x.Type === obj).map((x) => `<option value="${esc(x.Id)}">${esc(x.Name || x.Id)} · ${esc(x.Type)}</option>`).join('');
        if (q && !obj) note.textContent = 'Pick objectApiName to search its records by name';
        return;
      }
      if (!nameField[obj]) nameField[obj] = ((await conn.describe(obj)).fields.find((f) => f.nameField) || { name: 'Id' }).name;
      const nf = nameField[obj]; const lit = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const r = await conn.query(`SELECT Id${nf !== 'Id' ? `, ${nf}` : ''} FROM ${obj}${nf !== 'Id' ? ` WHERE ${nf} LIKE '%${lit}%'` : ''} ORDER BY LastModifiedDate DESC LIMIT 20`);
      list.innerHTML = r.records.map((x) => `<option value="${esc(x.Id)}">${esc(x[nf] || x.Id)}</option>`).join('');
      note.textContent = r.records.length ? '' : `No ${obj} named like "${q}"`;
    } catch (e) { note.textContent = e.message; }
  }
  const fillSoon = debounce(fillRecords, 300);

  const val = (t) => { const s = t.trim(); if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true'; if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s); if (/^[[{]/.test(s)) { try { return JSON.parse(s); } catch { /* text */ } } return s; };
  const url = () => {
    const name = root.querySelector('[data-a="open"]').dataset.name;
    const attrs = Object.fromEntries([...root.querySelectorAll('[data-prop]')].filter((i) => i.value.trim()).map((i) => [i.dataset.prop, val(i.value)]));
    return previewUrl(conn.lightningUrl, name, { recordId: el('rid').value.trim(), objectApiName: el('oan').value.trim(), attrs });
  };
  async function setHelper(install) {
    if (!(await confirmWrite(conn, install ? `Install the preview helper (${HELPER}, one Aura component) in ${conn.org?.Name || conn.host}${conn.isProduction ? ' (PRODUCTION)' : ''}?` : `Delete ${HELPER} from ${conn.org?.Name || conn.host}?`))) return;
    el('helper').innerHTML = spinner(install ? 'Installing…' : 'Removing…');
    try {
      const r = await deployFiles(conn, install ? helperFiles(conn.apiVersion) : removeHelperFiles(conn.apiVersion), { name: 'lwc-preview.zip', onStatus: (m) => { el('helper').innerHTML = spinner(m); } });
      if (!/^Succeeded/.test(r.status)) throw new Error(`${r.status}: ${[...r.failures.values()].join('; ')}`);
      toast(install ? 'Preview helper installed' : 'Preview helper removed', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    checkHelper();
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-b]'); if (b) { e.preventDefault(); pick(b.dataset.b); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'install') setHelper(true);
    if (a === 'remove') setHelper(false);
    if (a === 'open') { if (!has) { toast('Install the preview helper first', 'info'); return; } window.open(url(), '_blank', 'noopener'); }
    if (a === 'copy') { navigator.clipboard.writeText(url()).then(() => toast('Link copied', 'ok')); }
  });
  root.addEventListener('input', (e) => { if (e.target === el('q')) drawList(); if (e.target === el('rid') || e.target === el('oan')) fillSoon(); });
  checkHelper(); loadList();
  return {
    // From the Code Editor: preview this bundle.
    async receive({ bundleId } = {}) {
      if (!bundleId) return;
      if (!bundles.length) await loadList();
      const b = bundles.find((x) => x.Id.slice(0, 15) === String(bundleId).slice(0, 15));
      // Show it picked: the list filtered to it, highlighted, and its form open.
      if (b) { el('q').value = b.DeveloperName; pick(b.Id); el('form').scrollIntoView({ block: 'nearest' }); } else toast('This component was not found (managed package components can\'t be previewed)', 'info');
    },
  };
}
