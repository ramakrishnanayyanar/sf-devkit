import { $, esc, spinner, errorBox, copyText, cellHtml, toast, modal, empty, table, toCSV, download, stamp } from '../util.js';
import { confirmWrite } from '../guard.js';
import { substituteRefs, formatFormula } from '../formula.js';
import { formulaValues } from '../fxvalues.js';

const SYSTEM = new Set(['Id', 'IsDeleted', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'MasterRecordId']);

/** "string (40)", "currency (18, 2)", "picklist (255), restricted", "lookup (Account)", "formula (text)". Pure. */
export function typeLabel(f) {
  if (!f) return '';
  const t = f.type;
  let s = t;
  if (f.calculated) s = `formula (${t})`;
  else if (t === 'reference') s = `lookup (${(f.referenceTo || []).join(', ')})`;
  else if (['double', 'currency', 'percent', 'int'].includes(t) && f.precision) s = `${t} (${f.precision}, ${f.scale || 0})`;
  else if (f.length && !['boolean', 'date', 'datetime', 'id'].includes(t)) s = `${t} (${f.length})`;
  const tags = [f.restrictedPicklist && 'restricted', f.externalId && 'external Id', f.unique && 'unique', !f.nillable && f.createable && t !== 'boolean' && !f.defaultedOnCreate && 'required'].filter(Boolean);
  return tags.length ? `${s}, ${tags.join(', ')}` : s;
}

/** Fields a clone can copy: createable, not unique/auto-number. Pure. */
export function cloneBody(rec, fields) {
  const out = {};
  for (const f of fields) if (f.createable && !f.unique && !f.autoNumber && !f.calculated && f.name !== 'Id' && rec[f.name] !== undefined && rec[f.name] !== null && typeof rec[f.name] !== 'object') out[f.name] = rec[f.name];
  return out;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="ri-bar">
      <input class="input" placeholder="Record Id or Salesforce URL" data-el="id" aria-label="Record Id">
      <button class="btn primary" data-a="go">Inspect</button>
      <div class="ri-tabs" data-el="tabs" hidden></div>
      <span class="ri-title" data-el="title"></span>
      <span class="grow"></span>
      <div class="ri-filter" data-el="fbox" hidden><span>🔍</span><input data-el="filter" placeholder="Filter" aria-label="Filter fields"><button class="link" data-a="fclear" aria-label="Clear filter">✕</button></div>
      <div class="ri-acts" data-el="acts" hidden></div>
    </div>
    <div data-el="out">${empty('Paste a record Id or a Salesforce record URL above, or use "Show all data" from the Kit menu on any record.', '🧾')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const out = el('out');
  let rows = [];
  let obj = null; let rec = null; let desc = null;
  let editing = false;
  let view = 'all';
  let sort = 'api';
  let names = {};       // referenced Id -> record name
  let children = null;  // [{rel, obj, field, count}]
  const cols = { label: true, type: true, help: false };
  let showEmpty = true;

  async function findObject(id) {
    const prefix = id.slice(0, 3);
    const g = await conn.describeGlobal();
    let o = g.sobjects.find((s) => s.keyPrefix === prefix);
    if (o) return { name: o.name, label: o.label, tooling: false };
    try { const t = await conn.describeGlobal(true); o = t.sobjects.find((s) => s.keyPrefix === prefix); if (o) return { name: o.name, label: o.label, tooling: true }; } catch (e) { /* ignore */ }
    return null;
  }

  async function go(idArg) {
    const text = (idArg || el('id').value).trim();
    const urlId = text.match(/\/r\/\w+\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$|\?)/);
    const tokens = (text.match(/\b[a-zA-Z0-9]{18}\b|\b[a-zA-Z0-9]{15}\b/g) || []).filter((t) => /\d/.test(t));
    const id = urlId ? urlId[1] : tokens[tokens.length - 1];
    if (!id) { out.innerHTML = errorBox('Enter a valid 15 or 18 character Id.'); return; }
    el('id').value = id;
    out.innerHTML = spinner('Loading record…');
    try {
      const o = await findObject(id);
      if (!o) throw new Error(`No object found for key prefix ${id.slice(0, 3)}.`);
      obj = o;
      const api = o.tooling ? conn.tooling.bind(conn) : conn.rest.bind(conn);
      [rec, desc] = await Promise.all([api(`/sobjects/${o.name}/${id}`), conn.describe(o.name, o.tooling).catch(() => null)]);
      const fmap = Object.fromEntries((desc?.fields || []).map((f) => [f.name, f]));
      // Compound fields (address, location) stay one value, shown as JSON.
      rows = Object.entries(rec).filter(([k]) => k !== 'attributes').map(([k, v]) => ({ field: k, f: fmap[k], value: v, edit: !o.tooling && !!fmap[k]?.updateable && !fmap[k]?.calculated }));
      editing = false; view = 'all'; names = {}; children = null;
      draw();
      loadNames();
    } catch (e) { out.innerHTML = errorBox(e); el('tabs').hidden = true; el('acts').hidden = true; el('fbox').hidden = true; el('title').textContent = ''; }
  }

  // Names of the records the lookups point to, so "001…" reads as "Acme Ltd".
  async function loadNames() {
    const refs = rows.filter((r) => r.f?.type === 'reference' && r.value).map((r) => ({ id: String(r.value), to: r.f.referenceTo || [] }));
    const g = await conn.describeGlobal().catch(() => ({ sobjects: [] }));
    const byObj = {};
    for (const r of refs) { const o = g.sobjects.find((s) => s.keyPrefix === r.id.slice(0, 3)); if (o && o.queryable) (byObj[o.name] ||= new Set()).add(r.id); }
    await Promise.all(Object.entries(byObj).map(async ([o, ids]) => {
      try {
        const d = await conn.describe(o);
        const nf = d.fields.find((f) => f.nameField)?.name; if (!nf) return;
        (await conn.query(`SELECT Id, ${nf} FROM ${o} WHERE Id IN (${[...ids].map((x) => `'${x}'`).join(',')})`)).records.forEach((r) => { names[r.Id.slice(0, 15)] = r[nf]; });
      } catch (e) { /* no access */ }
    }));
    if (Object.keys(names).length && view !== 'rel') drawTable();
  }

  function draw() {
    const nameF = desc?.fields.find((f) => f.nameField)?.name;
    el('title').innerHTML = `${esc(obj.label || obj.name)} <span class="muted">(${esc(nameF && rec[nameF] ? rec[nameF] : rec.Id)})</span>`;
    el('tabs').hidden = false; el('fbox').hidden = false; el('acts').hidden = false;
    el('tabs').innerHTML = [['all', 'All'], ['fields', 'Fields'], ['rel', 'Relationships'], ['hist', 'History']].filter(([k]) => !(obj.tooling && (k === 'rel' || k === 'hist'))).map(([k, l]) => `<button class="${view === k ? 'on' : ''}" data-view="${k}" title="${{ all: 'Every field', fields: 'Without system and formula fields', rel: 'Related lists and their record counts', hist: 'Field history' }[k]}">${l}</button>`).join('');
    const extra = moreItems().map(([k, l, short]) => `<button data-mx="${k}" title="${esc(l.replace(/^\S+\s/, ''))}">${short}</button>`).join('');
    el('acts').innerHTML = obj.tooling ? `<button data-a="export">Export</button>${extra}<button data-a="more" class="ri-more">More ▾</button>`
      : editing ? '<button data-a="save" class="pri">💾 Save</button><button data-a="cancel">Cancel</button>'
        : `<button data-a="edit">Edit</button><button data-a="delete" class="danger">Delete</button><button data-a="clone">Clone</button><button data-a="export">Export</button>${extra}<button data-a="more" class="ri-more">More ▾</button>`;
    fitActs();
    if (view === 'rel') drawRelationships(); else if (view === 'hist') history(); else drawTable();
  }

  function shownRows() {
    const q = el('filter').value.toLowerCase();
    let list = rows.filter((r) => (showEmpty || editing || (r.value !== null && r.value !== '')) && (!q || `${r.field} ${r.f?.label || ''} ${r.value ?? ''} ${names[String(r.value).slice(0, 15)] || ''}`.toLowerCase().includes(q)));
    if (view === 'fields') list = list.filter((r) => !SYSTEM.has(r.field) && !r.f?.calculated);
    return [...list].sort((a, b) => (sort === 'label' ? (a.f?.label || a.field).localeCompare(b.f?.label || b.field) : a.field.localeCompare(b.field)));
  }
  function valueHtml(r) {
    if (editing && r.edit) return editor(r);
    const v = r.value;
    if (v === null || v === '' || v === undefined) return '<i class="ri-blank">(Blank)</i>';
    if (r.f?.type === 'address' || r.f?.type === 'location' || (typeof v === 'string' && /^[{[]/.test(v.trim()) && v.length > 2)) {
      try { return `<pre class="ri-json">${esc(JSON.stringify(typeof v === 'string' ? JSON.parse(v) : v, null, 2))}</pre>`; } catch (e) { /* not JSON */ }
    }
    if (r.f?.type === 'reference') { const n = names[String(v).slice(0, 15)]; return `<a href="${esc(conn.recordUrl(String(v)))}" target="_blank" rel="noopener" title="Open this record in Salesforce (new tab). To inspect it here, use the ▾ menu.">${esc(n || v)} ↗</a>${n ? ` <small class="muted">${esc(v)}</small>` : ''}`; }
    if (r.f?.type === 'boolean') return v ? '✅ true' : '⬜ false';
    if (typeof v === 'string' && v.length > 300) return `<pre class="msg">${esc(v)}</pre>`;
    return cellHtml(r.field, v, conn.host);
  }
  function drawTable() {
    const list = shownRows();
    out.innerHTML = `<div class="ri-sub"><span class="muted">${list.length} of ${rows.length} fields</span>
        <label class="chk mini"><input type="checkbox" data-el="showempty" ${showEmpty ? 'checked' : ''}> Show blank fields</label>
        <label class="mini">Sort <select class="input sm" data-el="sort"><option value="api"${sort === 'api' ? ' selected' : ''}>API name</option><option value="label"${sort === 'label' ? ' selected' : ''}>Label</option></select></label>
        ${editing ? '<span class="ri-editing">✏️ Editing: change values, then Save</span>' : ''}</div>
      <div class="ri-wrap"><table class="ri-table">
        <thead><tr><th>Field API Name</th>${cols.label ? '<th>Label</th>' : ''}${cols.type ? '<th>Type</th>' : ''}${cols.help ? '<th>Help text</th>' : ''}<th>Value</th>
          <th class="ri-gear"><button class="link" data-a="cols" title="Choose columns" aria-label="Choose columns">⚙️</button></th></tr></thead>
        <tbody>${list.map((r) => `<tr class="${r.f?.calculated ? 'ri-formula' : ''}">
          <td class="ri-api">${esc(r.field)}</td>${cols.label ? `<td>${esc(r.f?.label || '')}</td>` : ''}${cols.type ? `<td class="ri-type">${esc(typeLabel(r.f))}</td>` : ''}${cols.help ? `<td class="muted mini">${esc(r.f?.inlineHelpText || '')}</td>` : ''}
          <td class="ri-val">${valueHtml(r)}</td>
          <td class="ri-gear"><button class="ri-dd" data-row="${esc(r.field)}" aria-label="Actions for ${esc(r.field)}">▾</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  function editor(r) {
    const v = r.value == null ? '' : String(r.value);
    const attr = `data-edit="${esc(r.field)}" data-orig="${esc(v)}"`;
    const t = r.f?.type;
    if (t === 'boolean') return `<input type="checkbox" ${attr} ${r.value ? 'checked' : ''}>`;
    const picks = (r.f?.picklistValues || []).filter((p) => p.active).map((p) => p.value);
    if (t === 'picklist' && picks.length) return `<select class="input sm" ${attr}><option value=""></option>${picks.map((p) => `<option ${p === v ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>`;
    if (t === 'date') return `<input class="input sm" type="date" ${attr} value="${esc(v)}">`;
    if (['int', 'double', 'currency', 'percent'].includes(t)) return `<input class="input sm" type="number" step="any" ${attr} value="${esc(v)}">`;
    if (t === 'textarea' || v.length > 80) return `<textarea class="input" rows="3" ${attr}>${esc(v)}</textarea>`;
    return `<input class="input sm" ${attr} value="${esc(v)}">`;
  }

  async function saveEdits() {
    const changes = {};
    for (const inp of out.querySelectorAll('[data-edit]')) {
      const f = inp.dataset.edit;
      const row = rows.find((x) => x.field === f);
      let val = inp.type === 'checkbox' ? inp.checked : inp.value;
      if (inp.type === 'checkbox') { if (val === !!row.value) continue; } else if (val === inp.dataset.orig) continue;
      if (val === '') val = null;
      else if (['int', 'double', 'currency', 'percent'].includes(row.f?.type)) val = Number(val);
      changes[f] = val;
    }
    if (!Object.keys(changes).length) { toast('No changes', 'info'); editing = false; draw(); return; }
    if (!(await confirmWrite(conn, `Save ${Object.keys(changes).length} field change(s) to ${obj.name} ${rec.Id}?`))) return;
    try { await conn.rest(`/sobjects/${obj.name}/${rec.Id}`, { method: 'PATCH', body: changes }); toast('Saved', 'ok'); go(rec.Id); } catch (err) { toast(err.message, 'bad'); }
  }

  async function del() {
    if (!(await confirmWrite(conn, `Delete ${obj.label} "${el('title').textContent}"? It goes to the Recycle Bin (restorable for 15 days).`))) return;
    try { await conn.rest(`/sobjects/${obj.name}/${rec.Id}`, { method: 'DELETE' }); toast('Deleted', 'ok'); out.innerHTML = empty('Record deleted. It is in the Recycle Bin for 15 days.', '🗑'); el('acts').hidden = true; el('tabs').hidden = true; } catch (err) { toast(err.message, 'bad'); }
  }
  async function clone() {
    const body = cloneBody(rec, desc.fields);
    if (!(await confirmWrite(conn, `Create a copy of this ${obj.label} with ${Object.keys(body).length} field value(s)? Unique and auto-number fields are left out.`))) return;
    const create = (headers) => conn.rest(`/sobjects/${obj.name}`, { method: 'POST', body, headers });
    try { const r = await create(); toast('Copy created', 'ok'); go(r.id); } catch (err) {
      if (!/DUPLICATES_DETECTED/.test(err.message)) { toast(err.message, 'bad'); return; }
      // A copy always matches the original, so duplicate rules fire. Alert rules can be skipped; Block rules cannot.
      if (!confirm(`A duplicate rule in this org says the copy looks like an existing ${obj.label} (of course: it is a copy of this one).\n\nSave the copy anyway?`)) return;
      try { const r = await create({ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }); toast('Copy created (duplicate warning skipped)', 'ok'); go(r.id); } catch (err2) {
        if (!/DUPLICATES_DETECTED/.test(err2.message)) { toast(err2.message, 'bad'); return; }
        // Block rule: the copy must differ on a matching field. Offer to rename it.
        const nf = ['Name', 'LastName', 'Email'].find((f) => body[f] != null);
        const nv = nf && prompt(`The ${obj.label} duplicate rule is set to Block, so an exact copy cannot be saved.\n\nNew ${nf} for the copy:`, `${body[nf]} (Copy)`);
        if (!nv) { toast(`Not saved: the ${obj.label} duplicate rule blocks exact copies. Ask an admin to set the rule to Alert, or change a matching field.`, 'bad'); return; }
        body[nf] = nv;
        try { const r = await create({ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }); toast('Copy created', 'ok'); go(r.id); } catch (err3) { toast(err3.message, 'bad'); }
      }
    }
  }

  async function drawRelationships() {
    const rels = (desc?.childRelationships || []).filter((c) => c.relationshipName);
    if (!rels.length) { out.innerHTML = empty('This object has no related lists.'); return; }
    if (!children) {
      children = rels.map((c) => ({ rel: c.relationshipName, obj: c.childSObject, field: c.field, count: null }));
      out.innerHTML = spinner('Counting related records…');
      for (let i = 0; i < children.length; i += 6) {
        await Promise.all(children.slice(i, i + 6).map(async (c) => { try { c.count = (await conn.query(`SELECT COUNT() FROM ${c.obj} WHERE ${c.field} = '${rec.Id}'`)).totalSize; } catch (e) { c.count = -1; } }));
      }
      children.sort((a, b) => (b.count || 0) - (a.count || 0) || a.rel.localeCompare(b.rel));
    }
    const q = el('filter').value.toLowerCase();
    const list = children.filter((c) => !q || `${c.rel} ${c.obj}`.toLowerCase().includes(q));
    out.innerHTML = `<div class="ri-sub"><span class="muted">${children.filter((c) => c.count > 0).length} related list(s) with records · ${children.length} in all</span></div>
      <div class="ri-wrap"><table class="ri-table"><thead><tr><th>Relationship</th><th>Object</th><th>Field</th><th>Records</th><th></th></tr></thead><tbody>
      ${list.map((c) => `<tr class="${c.count ? '' : 'ri-zero'}"><td class="ri-api">${esc(c.rel)}</td><td>${esc(c.obj)}</td><td class="ri-type">${esc(c.field)}</td>
        <td>${c.count > 0 ? `<span class="pkb">${c.count}</span>` : c.count === -1 ? '<span class="muted">no access</span>' : '<span class="muted">0</span>'}</td>
        <td>${c.count > 0 ? `<button class="btn sm ghost" data-relq="${esc(c.obj)}|${esc(c.field)}">🔍 Query</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  }

  async function history() {
    const n = obj.name;
    const cand = n.endsWith('__c') ? [n.replace(/__c$/, '__History')] : [`${n}History`, `${n}FieldHistory`];
    out.innerHTML = spinner('Reading field history…');
    try {
      let h = null; let parent = '';
      for (const c of cand) {
        const d = await conn.describe(c).catch(() => null);
        const f = d && d.fields.find((x) => x.type === 'reference' && (x.referenceTo || []).includes(n));
        if (f) { h = c; parent = f.name; break; }
      }
      if (!h) { out.innerHTML = empty(`Field history is not turned on for ${n}. Turn it on in Object Manager › ${n} › Fields & Relationships › Set History Tracking.`, '🕘'); return; }
      const r = await conn.query(`SELECT CreatedDate, CreatedBy.Name, Field, OldValue, NewValue FROM ${h} WHERE ${parent} = '${rec.Id}' ORDER BY CreatedDate DESC LIMIT 1000`);
      const lab = Object.fromEntries(rows.map((x) => [x.field, x.f?.label]));
      out.innerHTML = r.records.length ? table([
        { key: 'CreatedDate', label: 'When', render: (x) => esc(new Date(x.CreatedDate).toLocaleString()) },
        { key: 'by', label: 'Who', render: (x) => esc(x.CreatedBy?.Name || '') },
        { key: 'Field', label: 'Field', render: (x) => `${esc(lab[x.Field] || x.Field)} <span class="muted mini">${esc(x.Field)}</span>` },
        { key: 'OldValue', label: 'Old value', render: (x) => `<span class="muted">${esc(x.OldValue ?? '—')}</span>` },
        { key: 'NewValue', label: 'New value', render: (x) => `<b>${esc(x.NewValue ?? '—')}</b>` },
      ], r.records) : empty('No tracked changes for this record yet.', '🕘');
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  // Small pop-up menus: per row, More, Export, columns.
  function menu(anchor, items) {
    document.querySelectorAll('.ri-menu').forEach((m) => m.remove());
    const m = document.createElement('div');
    m.className = 'ri-menu';
    m.innerHTML = items.map(([k, l, extra]) => (k === '-' ? '<hr>' : `<button data-mi="${k}" ${extra || ''}>${l}</button>`)).join('');
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = `${r.bottom + 4}px`;
    m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
    const close = (e) => { if (!m.contains(e.target) && e.target !== anchor) { m.remove(); document.removeEventListener('mousedown', close); } };
    setTimeout(() => document.addEventListener('mousedown', close));
    return new Promise((res) => m.addEventListener('click', (e) => { const b = e.target.closest('[data-mi]'); if (b) { if (!b.closest('.ri-keep')) m.remove(); res(b.dataset.mi); } }));
  }
  const soql = (query) => ctx.go('soql', { query, autorun: true });

  async function rowMenu(btn) {
    const r = rows.find((x) => x.field === btn.dataset.row);
    const isRef = r.f?.type === 'reference' && r.value;
    const v = r.value == null ? '' : typeof r.value === 'object' ? JSON.stringify(r.value) : String(r.value);
    const k = await menu(btn, [...(r.f?.calculatedFormula ? [['fx', '🧮 Evaluate formula with this record\'s values'], ['-']] : []), ['val', '📋 Copy value'], ['api', '📋 Copy API name'], ['pair', `📋 Copy "${esc(r.field)}: value"`], ['-'],
      ...(isRef ? [['insp', '🧾 Inspect the related record'], ['open', '↗ Open the related record']] : []),
      ...(!obj.tooling && r.f?.filterable && r.value != null && typeof r.value !== 'object' ? [['same', `🔍 Find ${esc(obj.label)} records with this value`]] : []),
      ...(!obj.tooling ? [['om', '🛠 Open field in Object Manager'], ['used', '📍 Where is this field used?']] : [])]);
    if (k === 'fx') evalFormula(r);
    if (k === 'val') copyText(v);
    if (k === 'api') copyText(r.field);
    if (k === 'pair') copyText(`${r.field}: ${v}`);
    if (k === 'insp') go(String(r.value));
    if (k === 'open') window.open(conn.recordUrl(String(r.value)), '_blank', 'noopener');
    if (k === 'same') { const lit = ['boolean', 'int', 'double', 'currency', 'percent', 'date', 'datetime'].includes(r.f.type) ? v : `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`; soql(`SELECT Id, ${desc.fields.find((f) => f.nameField)?.name || 'Id'}, ${r.field} FROM ${obj.name} WHERE ${r.field} = ${lit} LIMIT 200`); }
    if (k === 'om') window.open(`${conn.lightningUrl}/lightning/setup/ObjectManager/${obj.name}/FieldsAndRelationships/view`, '_blank', 'noopener');
    if (k === 'used') ctx.go('search', { q: r.field, where: true });
  }
  // 🧮 Formula with each field reference swapped for the value it has in this record right now.
  async function evalFormula(r) {
    const formula = r.f.calculatedFormula;
    const { values, used, unresolved } = await formulaValues(conn, obj.name, rec, desc, formula);
    let original = false, pretty = false;
    const shown = () => { const t = pretty ? formatFormula(formula) : formula; return original ? { text: t, html: substituteRefs(t, new Map()).html } : substituteRefs(t, values); };
    const b = modal(`🧮 ${r.f.label} (${r.field})`, `
      <div class="fx-res"><span class="muted mini">CURRENT RESULT</span> <b>${esc(r.value == null ? '(blank)' : typeof r.value === 'object' ? JSON.stringify(r.value) : String(r.value))}</b> <span class="muted mini">${esc(typeLabel(r.f))}</span></div>
      <div class="toolbar"><button class="btn sm" data-fx="orig">👁 Show the original</button><button class="btn sm" data-fx="pretty">⇅ Prettify</button><button class="btn sm" data-fx="copy">📋 Copy formula</button></div>
      <p class="muted mini" data-fx="note"></p>
      <pre class="code fx-code" data-fx="code"></pre>
      <h4>Values used (${used.length})</h4>
      ${used.length ? table([{ key: 'ref', label: 'Reference' }, { key: 'type', label: 'Type' }, { key: 'value', label: 'Value', cls: 'mono' }], used, { maxRows: 500 }) : '<p class="muted">This formula reads no fields.</p>'}
      ${unresolved.length ? `<p class="muted mini">Left as written (no value found for this record): ${unresolved.map((x) => `<code>${esc(x)}</code>`).join(' ')}</p>` : ''}`);
    const draw = () => {
      b.querySelector('[data-fx="code"]').innerHTML = shown().html;
      b.querySelector('[data-fx="note"]').textContent = original ? 'The formula as it is saved on the field.' : 'Every reference is swapped for the value it has in this record right now.';
      b.querySelector('[data-fx="orig"]').textContent = original ? '🧮 Show values' : '👁 Show the original';
      b.querySelector('[data-fx="pretty"]').classList.toggle('on', pretty);
    };
    b.addEventListener('click', (e) => {
      const a = e.target.closest('[data-fx]')?.dataset.fx;
      if (a === 'orig') { original = !original; draw(); }
      if (a === 'pretty') { pretty = !pretty; draw(); }
      if (a === 'copy') copyText(shown().text);
    });
    draw();
  }

  // [key, menu label, button label]; shown as buttons while they fit, the rest go under More ▾.
  const moreItems = () => [...(!obj.tooling ? [['open', '↗ Open in Salesforce', 'Open ↗'], ['query', '🔍 Query this record (SOQL)', 'Query'], ['access', '🔐 Who can see this record?', 'Who can see?'], ['cmp', '⚖️ Compare with another record', 'Compare'], ['files', '📎 Files & attachments', 'Files'], ['om', '🛠 Object Manager', 'Object Manager']] : []),
    ['id', '📋 Copy Id', 'Copy Id'], ['link', '🔗 Copy link', 'Copy link'], ['json', '📋 Copy as JSON', 'Copy JSON']];
  function fitActs() {
    const acts = el('acts'), bar = acts.parentElement;
    const xs = [...acts.querySelectorAll('[data-mx]')], more = acts.querySelector('[data-a="more"]');
    if (!more) return;
    xs.forEach((b) => { b.hidden = false; }); more.hidden = true;
    const room = bar.clientWidth - 28;
    for (let i = xs.length - 1; i >= 0 && acts.scrollWidth > room; i--) { xs[i].hidden = true; more.hidden = false; }
  }
  new ResizeObserver(() => { if (!el('acts').hidden) fitActs(); }).observe(el('acts').parentElement);
  async function moreMenu(btn, key) {
    const hidden = new Set([...el('acts').querySelectorAll('[data-mx][hidden]')].map((b) => b.dataset.mx));
    const k = key || await menu(btn, moreItems().filter(([x]) => hidden.has(x)).map(([x, l]) => [x, l]));
    if (k === 'json') copyText(JSON.stringify(rec, null, 2));
    if (k === 'id') copyText(rec.Id);
    if (k === 'link') copyText(conn.recordUrl(rec.Id));
    if (k === 'open') window.open(conn.recordUrl(rec.Id), '_blank', 'noopener');
    if (k === 'query') soql(`SELECT ${rows.filter((r) => !r.field.includes('.') && r.f && r.f.type !== 'address' && r.f.type !== 'location').map((r) => r.field).join(', ')} FROM ${obj.name} WHERE Id = '${rec.Id}'`);
    if (k === 'access') ctx.go('perms', { recordId: rec.Id, userId: conn.user?.Id, autorun: true });
    if (k === 'files') ctx.go('files', { arg: rec.Id });
    if (k === 'cmp') ctx.go('reccompare', { id: rec.Id });
    if (k === 'om') window.open(`${conn.lightningUrl}/lightning/setup/ObjectManager/${obj.name}/Details/view`, '_blank', 'noopener');
  }
  async function exportMenu(btn) {
    const k = await menu(btn, [['csv', '⬇ CSV (field, label, type, value)'], ['xjson', '⬇ JSON file'], ['cjson', '📋 Copy JSON']]);
    const data = shownRows().map((r) => ({ field: r.field, label: r.f?.label || '', type: typeLabel(r.f), value: typeof r.value === 'object' && r.value ? JSON.stringify(r.value) : r.value ?? '' }));
    if (k === 'csv') download(`${obj.name}-${rec.Id}-${stamp()}.csv`, toCSV(['field', 'label', 'type', 'value'], data));
    if (k === 'xjson') download(`${obj.name}-${rec.Id}.json`, JSON.stringify(rec, null, 2), 'application/json');
    if (k === 'cjson') copyText(JSON.stringify(rec, null, 2));
  }
  async function colsMenu(btn) {
    const k = await menu(btn, [['label', `${cols.label ? '☑' : '☐'} Label`], ['type', `${cols.type ? '☑' : '☐'} Type`], ['help', `${cols.help ? '☑' : '☐'} Help text`]]);
    if (k) { cols[k] = !cols[k]; drawTable(); }
  }

  root.addEventListener('click', (e) => {
    const ins = e.target.closest('[data-insp]');
    if (ins) { e.preventDefault(); go(ins.dataset.insp); return; }
    const v = e.target.closest('[data-view]');
    if (v) { view = v.dataset.view; draw(); return; }
    const rw = e.target.closest('[data-row]');
    if (rw) { rowMenu(rw); return; }
    const rq = e.target.closest('[data-relq]');
    if (rq) { const [o, f] = rq.dataset.relq.split('|'); soql(`SELECT Id, Name FROM ${o} WHERE ${f} = '${rec.Id}' LIMIT 200`.replace(', Name', o.endsWith('__c') || ['Account', 'Contact', 'Opportunity', 'Lead', 'Case', 'User'].includes(o) ? (o === 'Case' ? ', CaseNumber, Subject' : ', Name') : '')); return; }
    const mx = e.target.closest('[data-mx]')?.dataset.mx;
    if (mx) { moreMenu(null, mx); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'go') go();
    if (a === 'fclear') { el('filter').value = ''; draw(); }
    if (!rec) return;
    if (a === 'edit') { editing = true; view = 'all'; draw(); }
    if (a === 'cancel') { editing = false; draw(); }
    if (a === 'save') saveEdits();
    if (a === 'delete') del();
    if (a === 'clone') clone();
    if (a === 'export') exportMenu(e.target.closest('button'));
    if (a === 'more') moreMenu(e.target.closest('button'));

    if (a === 'cols') colsMenu(e.target.closest('button'));
  });
  el('id').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="filter"]') && rec && !editing) { if (view === 'rel') drawRelationships(); else if (view !== 'hist') drawTable(); } });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="showempty"]')) { showEmpty = e.target.checked; drawTable(); }
    if (e.target.matches('[data-el="sort"]')) { sort = e.target.value; drawTable(); }
  });
  return { receive({ id }) { el('id').value = id; go(); } };
}
