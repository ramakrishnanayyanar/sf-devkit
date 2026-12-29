import { attachSuggest } from '../suggest.js';
import { coerce, editableColumns, buildUpdates, buildUndo, saveUpdates } from '../inlineedit.js';
import { downloadXlsx, toTSV } from '../xlsx.js';
import { inferKind, distinctValues, applyFilters, describe as describeFilter, RELATIVE, sortRows, columnStats } from '../colfilter.js';
import { $, esc, flattenRecord, columnsOf, toCSV, download, copyText, stamp, spinner, errorBox, empty, table, load, save, debounce, toast, modal } from '../util.js';
import { confirmWrite } from '../guard.js';
import { idsOf } from '../massdelete.js';
import { deleteWithDialog } from '../massdelete-ui.js';
import { progressCard, fmtSecs, saveBulkCsv } from '../progresscard.js';
import { countQuery, isCountQuery } from '../bulkquery.js';
import { askClaude } from '../ai.js';
import { diffRows, NOISY } from '../querydiff.js';
import { findSessions, SFConnection } from '../sf.js';
import { addRun, filterHistory, distinct, folders, filterSaved, upsertSaved, mergeSaved, withIds, objectOf, SLOW_MS, queryHint } from '../qlib.js';

const TEMPLATES = [
  ['Recent Accounts', 'SELECT Id, Name, Owner.Name, CreatedDate FROM Account ORDER BY CreatedDate DESC LIMIT 20', false],
  ['Apex classes changed recently', 'SELECT Id, Name, ApiVersion, Status, LastModifiedBy.Name, LastModifiedDate FROM ApexClass ORDER BY LastModifiedDate DESC LIMIT 50', false],
  ['Apex triggers', 'SELECT Id, Name, TableEnumOrId, Status, ApiVersion, LastModifiedDate FROM ApexTrigger ORDER BY TableEnumOrId', false],
  ['Async Apex jobs (last 50)', 'SELECT Id, ApexClass.Name, JobType, Status, NumberOfErrors, ExtendedStatus, CreatedDate, CompletedDate FROM AsyncApexJob ORDER BY CreatedDate DESC LIMIT 50', false],
  ['Scheduled jobs', 'SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, State, NextFireTime, PreviousFireTime, CronExpression FROM CronTrigger ORDER BY NextFireTime', false],
  ['Last Apex test results', 'SELECT ApexClass.Name, MethodName, Outcome, Message, RunTime, TestTimestamp FROM ApexTestResult ORDER BY TestTimestamp DESC LIMIT 100', false],
  ['Users logged in today', 'SELECT Id, Name, Username, Profile.Name, LastLoginDate FROM User WHERE LastLoginDate = TODAY ORDER BY LastLoginDate DESC', false],
  ['Permission set assignments', 'SELECT Assignee.Name, PermissionSet.Name, PermissionSet.Label FROM PermissionSetAssignment WHERE PermissionSet.IsOwnedByProfile = false ORDER BY Assignee.Name LIMIT 500', false],
  ['Login history (last 50)', 'SELECT UserId, LoginTime, Status, SourceIp, Application, LoginType FROM LoginHistory ORDER BY LoginTime DESC LIMIT 50', false],
  ['[Tooling] Active flows', "SELECT Id, Definition.DeveloperName, VersionNumber, Status, ProcessType, LastModifiedDate FROM Flow WHERE Status = 'Active' ORDER BY Definition.DeveloperName", true],
  ['[Tooling] Custom fields on Account', "SELECT Id, DeveloperName, TableEnumOrId, CreatedDate, LastModifiedDate FROM CustomField WHERE TableEnumOrId = 'Account'", true],
  ['[Tooling] Validation rules', 'SELECT Id, ValidationName, EntityDefinition.QualifiedApiName, Active, ErrorMessage FROM ValidationRule ORDER BY EntityDefinition.QualifiedApiName', true],
  ['[Tooling] LWC bundles', 'SELECT Id, DeveloperName, ApiVersion, LastModifiedDate FROM LightningComponentBundle ORDER BY LastModifiedDate DESC', true],
  ['[Tooling] Deploy requests', 'SELECT Id, Status, CheckOnly, StartDate, CompletedDate, NumberComponentErrors, NumberTestErrors FROM DeployRequest ORDER BY StartDate DESC LIMIT 50', true],
];

/** One clause per line; text inside quotes is left alone. Pure. */
export function formatSoql(text) {
  const parts = String(text).split(/('(?:[^'\\]|\\.)*')/);
  const body = parts.map((p, i) => (i % 2 ? p : p.replace(/\s+/g, ' '))).join('').trim();
  return body.split(/('(?:[^'\\]|\\.)*')/).map((p, i) => (i % 2 ? p : p
    .replace(/\s*\b(FROM|WHERE|GROUP BY|HAVING|ORDER BY|LIMIT|OFFSET|WITH|FOR (?:VIEW|UPDATE|REFERENCE)|RETURNING|IN (?:ALL|NAME|EMAIL|PHONE) FIELDS)\b\s*/gi, (m, k) => `\n${k.toUpperCase()} `)
    .replace(/\s+\b(AND|OR)\b\s+/gi, (m, k) => `\n  ${k.toUpperCase()} `)
    .replace(/^\s*\b(SELECT|FIND)\b\s*/i, (m, k) => `${k.toUpperCase()} `))).join('').replace(/ +\n/g, '\n').trim();
}

/** Set the outer query's LIMIT to n ('' or 0 = remove it). Only touches a LIMIT at the end (subquery limits stay). Pure. */
export function withLimit(soql, n) {
  const m = /\bLIMIT\s+\d+(\s+OFFSET\s+\d+)?(\s+(?:FOR\s+\w+|UPDATE\s+\w+))?\s*$/i.exec(soql);
  if (!m) return soql;
  const tail = (m[1] || '') + (m[2] || '');
  return Number(n) ? `${soql.slice(0, m.index)}LIMIT ${Number(n)}${tail}` : `${soql.slice(0, m.index).replace(/\s+$/, '')}${tail ? ' ' + tail.trim() : ''}`;
}

/** Salesforce only runs FIELDS(ALL) / FIELDS(CUSTOM) with LIMIT ≤ 200, so add or lower it. FIELDS(STANDARD) has no such rule. Pure. */
export function fieldsLimit(soql) {
  const outer = soql.replace(/\((?:[^()]|\([^()]*\))*\bFROM\b(?:[^()]|\([^()]*\))*\)/gi, '()'); // drop subqueries
  if (!/\bFIELDS\s*\(\s*(ALL|CUSTOM)\s*\)/i.test(outer)) return soql;
  const m = /\bLIMIT\s+(\d+)/i.exec(outer.slice(outer.search(/\bFROM\b/i)));
  if (m) return Number(m[1]) <= 200 ? soql : withLimit(soql, 200);
  const tail = /(\s+OFFSET\s+\d+)?(\s+FOR\s+\w+)?\s*$/i.exec(soql);
  return `${soql.slice(0, tail.index)} LIMIT 200${tail[0]}`;
}

const TEAM_RES = 'SFDevKit_SavedQueries';

export function mount(root, ctx) {
  const { conn } = ctx;
  let lastRows = [];
  let lastCols = [];
  let lastQuery = '';
  // inline edit
  let lastMeta = [];          // per row: {type, id}
  let rowIndex = new Map();   // row object -> index in lastRows
  let editMode = false;
  let editable = new Map();   // column -> field describe
  let changes = new Map();    // "row|col" -> {row, field, old, value}
  let selected = new Set();   // row objects ticked in the checkbox column (kept across pages, sorting and filters)
  let lastTick = null;        // for Shift+click ranges
  let lastTotal = 0;          // rows the query matches (may be more than were fetched)
  let running = null;         // AbortController of the query or Bulk export in progress
  const card = progressCard({ last: 'Building the table', bigHint: 'Big result: to get it as a file, Stop and use ⬇ CSV → ⚡ Bulk CSV. It is much faster and does not load the rows into the browser.' });
  let rowErrors = new Map();  // "row|col" -> message
  let lastSaved = null;       // changes of the last save, for undo
  let colFilters = new Map(); // column -> filter (see colfilter.js), ANDed
  let colKinds = new Map();   // column -> inferred kind

  root.innerHTML = `
    <div class="pane-head"><h2>🔍 SOQL / Tooling Query</h2>
      <p class="sub">Ctrl/⌘ + Enter to run. Objects, fields and picklist values are suggested as you type (Ctrl + Space to open the list). Relationship fields are flattened (Owner.Name). Click an Id for Show all data (view and edit every field), Query record, View in Salesforce or Copy Id.</p></div>
    <div class="toolbar">
      <select data-el="tpl"><option value="">📚 Templates…</option>${TEMPLATES.map((t, i) => `<option value="${i}">${esc(t[0])}</option>`).join('')}</select>
      <select data-el="hist"><option value="">🕘 History…</option></select>
      <select data-el="saved"><option value="">⭐ Saved…</option></select>
      <span class="grow"></span>
      <span class="ql-editing" data-el="editing" hidden></span>
      <button class="btn sm ghost" data-a="lib" title="Search and filter history, organise saved queries in folders">📂 Query library</button>
      <button class="btn sm ghost" data-a="save">⭐ Save</button>
      <button class="btn sm ghost" data-a="watch" title="Count this query's rows every few hours and light the toolbar icon when the number changes">👁 Watch</button>
    </div>
    <div data-el="watches"></div>
    <div class="qtabs" data-el="qtabs"></div>
    <textarea class="code" rows="7" spellcheck="false" data-el="q">SELECT Id, Name, CreatedDate FROM Account ORDER BY CreatedDate DESC LIMIT 10</textarea>
    <div class="toolbar">
      <button class="btn primary" data-a="run">▶ Run</button>
      <label class="chk"><input type="checkbox" data-el="tooling"> Tooling API</label>
      <label class="chk"><input type="checkbox" data-el="all"> Include deleted/archived (queryAll)</label>
      <select data-el="max" title="How many rows to fetch. Changing it also updates the LIMIT in your query. The table pages through every fetched row.">
        <option value="50000">Up to 50,000 rows</option><option value="200000">Up to 200,000 rows</option><option value="500000">Up to 500,000 rows</option><option value="0">All rows (can be slow)</option></select>
      <button class="btn" data-a="toexport" title="Open this query in Data Export: pick a format (CSV, Excel, JSON), Bulk export for big data">📤 Data Export</button>
      <button class="btn" data-a="plan">Query plan</button>
      <button class="btn" data-a="builder" title="Pick an object, fields and filters by clicking">🧱 Builder</button>
      <button class="btn" data-a="fmt" title="One clause per line">⇶ Format</button>
      <button class="btn ai-btn" data-a="aiq" title="Describe what you want in plain words; AI writes the SOQL (uses your AI Assistant key)">✨ Write with AI</button>
      <span class="grow"></span>
      <span class="muted" data-el="info"></span>
    </div>
    <div class="toolbar" data-el="rtools" hidden>
      <input class="input" placeholder="Filter results…" data-el="filter">
      <span class="grow"></span>
      <button class="btn sm" data-a="stats" title="Counts, top values, sum / average / min / max for any column">📊 Analyze</button>
      <button class="btn sm" data-a="orgdiff" title="Run this same query in another logged-in org and see which rows and values differ">⇄ Compare with org</button>
      <button class="btn sm" data-a="csv">⬇ CSV</button>
      <button class="btn sm" data-a="xlsx">⬇ Excel</button>
      <button class="btn sm" data-a="copyxl" title="Copy as cells: paste straight into Excel or Google Sheets">📋 Copy for Excel</button>
      <button class="btn sm" data-a="copycsv">Copy CSV</button>
      <button class="btn sm" data-a="copyjson">Copy JSON</button>
      <button class="btn sm danger" data-a="delrows" title="Deletes the ticked rows, or every row shown (after your filters) when none are ticked. Needs the Id column. Asks for the org name first.">🗑 Delete</button>
      <label class="chk" title="Double-click a cell to edit it"><input type="checkbox" data-el="edit"> ✏️ Edit</label>
    </div>
    <div class="fchips" data-el="fchips" hidden></div>
    <div class="toolbar ebar" data-el="ebar" hidden>
      <span data-el="ecount"></span><span class="muted mini">Double-click a cell to edit · Enter to keep · Esc to cancel</span><span class="grow"></span>
      <button class="btn sm" data-a="undo" hidden>↺ Undo last save</button>
      <button class="btn sm" data-a="discard">Discard</button>
      <button class="btn sm primary" data-a="esave">💾 Review &amp; save</button>
    </div>
    <div class="toolbar selbar" data-el="selbar" hidden></div>
    <div data-el="out"></div>
    <div class="toolbar pager" data-el="pager" hidden></div>`;

  const q = $('[data-el="q"]', root);
  const out = $('[data-el="out"]', root);
  const info = $('[data-el="info"]', root);
  const tooling = $('[data-el="tooling"]', root);
  const allChk = $('[data-el="all"]', root);
  const maxSel = $('[data-el="max"]', root);
  load('soqlMax', '50000').then((v) => { if ([...maxSel.options].some((o) => o.value === String(v))) maxSel.value = String(v); });
  // "Up to" also rewrites the query's own LIMIT; otherwise LIMIT 10 keeps winning and nothing seems to change.
  maxSel.addEventListener('change', () => {
    save('soqlMax', maxSel.value);
    const next = withLimit(q.value, maxSel.value);
    if (next === q.value) return;
    q.value = next; q.dispatchEvent(new Event('input'));
    toast(Number(maxSel.value) ? `LIMIT set to ${Number(maxSel.value).toLocaleString()}` : 'LIMIT removed: all rows', 'info');
    if (lastRows.length) run();
  });
  const filter = $('[data-el="filter"]', root);
  const rtools = $('[data-el="rtools"]', root);
  const edit = $('[data-el="edit"]', root);
  const ebar = $('[data-el="ebar"]', root);
  edit.addEventListener('change', () => toggleEdit(edit.checked));

  async function refreshLists() {
    const hist = await load('soqlHistory', []);
    const saved = await load('soqlSaved', []);
    $('[data-el="hist"]', root).innerHTML = '<option value="">🕘 History…</option>' + hist.map((h, i) => `<option value="${i}">${esc((h.tooling ? '[T] ' : '') + h.q.slice(0, 90))}</option>`).join('');
    const fs = folders(saved);
    $('[data-el="saved"]', root).innerHTML = '<option value="">⭐ Saved…</option>' + fs.map((f) => `<optgroup label="${esc(f.name || 'Unfiled')}">${saved.map((x, i) => ((x.folder || '') === f.name ? `<option value="${i}">${esc(x.name)}</option>` : '')).join('')}</optgroup>`).join('');
    drawEditing(saved);
  }

  async function addHistory(text, isTooling, rows = null, ms = null) {
    await save('soqlHistory', addRun(await load('soqlHistory', []), { q: text, tooling: isTooling, rows, ms, org: conn.host }));
    refreshLists();
    if (editingId) { const sv = await load('soqlSaved', []); const it = sv.find((x) => x.id === editingId && x.q === text); if (it) await save('soqlSaved', upsertSaved(sv, { id: it.id, lastRun: Date.now(), runs: (it.runs || 0) + 1 })); }
  }

  // ---------- 📂 Query library: history filters + saved queries in folders ----------
  let editingId = null;
  function drawEditing(saved) {
    const e = $('[data-el="editing"]', root), it = editingId && saved.find((x) => x.id === editingId);
    e.hidden = !it;
    e.innerHTML = it ? `✏️ Editing <b>${esc(it.name)}</b> <button class="link" data-a="unedit" title="Stop editing this saved query">✕</button>` : '';
  }
  const ago = (t) => { if (!t) return '—'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
  const useQuery = (it, runIt) => { q.value = it.q; tooling.checked = !!it.tooling; if (tooling.checked) allChk.checked = false; q.dispatchEvent(new Event('input')); document.querySelector('.modal')?.remove(); if (runIt) run(); else q.focus(); };

  async function openLibrary(tab = 'saved', st = {}) {
    const hist = await load('soqlHistory', []);
    let saved = await load('soqlSaved', []);
    if (saved.some((x) => !x.id)) { saved = withIds(saved); await save('soqlSaved', saved); }
    const f = { text: '', object: '', rows: '', days: 0, org: conn.host, folder: null, ...st };
    const qline = (x) => `<code class="ql-q" title="${esc(x.q)}">${esc(x.q.replace(/\s+/g, ' '))}</code>`;
    const objChip = (o) => (o ? `<span class="srch-chip">${esc(o)}</span>` : '');
    let body;
    if (tab === 'history') {
      const rows = filterHistory(hist, f);
      const sel = (k, opts) => `<select class="input sm" data-qf="${k}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(f[k]) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      body = `<div class="toolbar ql-filters"><input class="input sm" data-qf="text" placeholder="Search keywords or object…" value="${esc(f.text)}">
        ${sel('object', [['', 'All objects'], ...distinct(hist, 'object').map((o) => [o, o])])}
        ${sel('rows', [['', 'Any rows'], ['zero', '0 rows'], ['small', '1–100'], ['mid', '101–2,000'], ['big', 'More than 2,000']])}
        ${sel('days', [[0, 'Any date'], [1, 'Last 24 hours'], [7, 'Last 7 days'], [30, 'Last 30 days']])}
        <label class="chk mini"><input type="checkbox" data-qf="slow" ${f.slow ? 'checked' : ''}> 🐢 Slow only</label>
        ${sel('org', [[conn.host, 'This org'], ['', 'All orgs']])}
        <span class="grow"></span><span class="muted mini">${rows.length} of ${hist.length}</span><button class="btn sm ghost" data-ql="clearhist">Clear history</button></div>
        <div class="ql-list">${rows.map((h) => `<div class="ql-item" data-hq="${hist.indexOf(h)}"><div class="ql-main">${objChip(h.object || objectOf(h.q))}${h.tooling ? '<span class="srch-chip">Tooling</span>' : ''}${qline(h)}</div>
          <div class="ql-meta muted mini">${typeof h.rows === 'number' ? `${h.rows.toLocaleString()} rows` : ''}${h.ms != null ? ` · ${h.ms >= SLOW_MS ? '🐢 ' : ''}${h.ms.toLocaleString()} ms` : ''} · ${ago(h.at)}${h.runs > 1 ? ` · run ${h.runs}×` : ''}</div>
          <div class="ql-acts"><button class="btn sm primary" data-ql="hrun">▶ Run</button><button class="btn sm" data-ql="hload">Load</button><button class="btn sm" data-ql="hsave">⭐ Save</button><button class="btn sm ghost" data-ql="hdel" title="Remove from history">🗑</button></div></div>`).join('') || empty('No queries match.')}</div>`;
    } else {
      const list = filterSaved(saved, f);
      const fl = folders(saved);
      body = `<div class="ql-saved"><div class="ql-folders">
          <button class="ql-f${f.folder === null ? ' on' : ''}" data-qfold="*">All <span>${saved.length}</span></button>
          ${fl.map((x) => `<button class="ql-f${f.folder === x.name ? ' on' : ''}" data-qfold="${esc(x.name)}">📁 ${esc(x.name || 'Unfiled')} <span>${x.count}</span></button>`).join('')}
          <button class="btn sm ghost" data-ql="newq">＋ New saved query</button>
          <div class="toolbar"><button class="btn sm ghost" data-ql="export" title="Download all saved queries as JSON to share">⬇ Export</button><button class="btn sm ghost" data-ql="import">⬆ Import</button></div>
          <div class="ql-team"><b>👥 Team queries</b><span class="muted mini">Kept in this org as the static resource ${TEAM_RES}, so everyone on the team can load them.</span>
            <button class="btn sm" data-ql="teamload">☁ Load team queries</button><button class="btn sm ghost" data-ql="teampub" title="Needs Customize Application">☁ Publish mine to team</button></div></div>
        <div><div class="toolbar"><input class="input sm" data-qf="text" placeholder="Search name, query, folder or object…" value="${esc(f.text)}"><span class="grow"></span><span class="muted mini">${list.length} saved</span></div>
        <div class="ql-list">${list.map((x) => `<div class="ql-item" data-sid="${esc(x.id)}"><div class="ql-main"><b>${esc(x.name)}</b> ${objChip(objectOf(x.q))}${x.tooling ? '<span class="srch-chip">Tooling</span>' : ''}${f.folder === null && x.folder ? `<span class="muted mini">📁 ${esc(x.folder)}</span>` : ''}</div>${qline(x)}
          <div class="ql-meta muted mini">Saved ${ago(x.updated || x.created)}${x.lastRun ? ` · last run ${ago(x.lastRun)}` : ''}${x.runs ? ` · ${x.runs} run(s)` : ''}</div>
          <div class="ql-acts"><button class="btn sm primary" data-ql="srun">▶ Run</button><button class="btn sm" data-ql="sload" title="Open in the editor; ⭐ Save then updates it">✏️ Edit in editor</button><button class="btn sm" data-ql="sprops">Rename / move</button><button class="btn sm" data-ql="sdup">Duplicate</button><button class="btn sm ghost" data-ql="sdel">🗑</button></div></div>`).join('') || empty(saved.length ? 'No saved queries match.' : 'No saved queries yet. Click ⭐ Save above the editor, or ⭐ on a history entry.')}</div></div></div>`;
    }
    const b = modal('📂 Query library', `<div class="dc-tabs"><button class="dc-tab${tab === 'saved' ? ' on' : ''}" data-qtab="saved">⭐ Saved (${saved.length})</button><button class="dc-tab${tab === 'history' ? ' on' : ''}" data-qtab="history">🕘 History (${hist.length})</button></div>${body}`);
    const again = (patch = {}) => openLibrary(tab, { ...f, ...patch });
    const ti = b.querySelector('[data-qf="text"]');
    if (ti) { ti.focus(); ti.setSelectionRange(ti.value.length, ti.value.length); ti.addEventListener('input', debounce(() => again({ text: ti.value }), 250)); }
    b.addEventListener('change', (e) => { const k = e.target.dataset.qf; if (k && k !== 'text') again({ [k]: k === 'days' ? Number(e.target.value) : k === 'slow' ? e.target.checked : e.target.value }); });
    b.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-qtab],[data-qfold],[data-ql]');
      if (!t) return;
      if (t.dataset.qtab) return openLibrary(t.dataset.qtab, { org: f.org });
      if (t.dataset.qfold) return again({ folder: t.dataset.qfold === '*' ? null : t.dataset.qfold });
      const a = t.dataset.ql;
      const h = hist[Number(t.closest('[data-hq]')?.dataset.hq)];
      const it = saved.find((x) => x.id === t.closest('[data-sid]')?.dataset.sid);
      if (a === 'hrun') { editingId = null; useQuery(h, true); }
      if (a === 'hload') { editingId = null; useQuery(h, false); refreshLists(); }
      if (a === 'hsave') saveForm({ q: h.q, tooling: h.tooling }, () => openLibrary('saved'));
      if (a === 'hdel') { await save('soqlHistory', hist.filter((x) => x !== h)); refreshLists(); again(); }
      if (a === 'clearhist' && confirm('Clear all query history?')) { await save('soqlHistory', []); refreshLists(); again(); }
      if (a === 'srun' || a === 'sload') { editingId = it.id; useQuery(it, a === 'srun'); refreshLists(); }
      if (a === 'sprops') saveForm(it, () => again());
      if (a === 'newq') saveForm({ q: '', tooling: false, folder: f.folder || '' }, () => again());
      if (a === 'sdup') { await save('soqlSaved', upsertSaved(saved, { name: `${it.name} (copy)`, q: it.q, tooling: it.tooling, folder: it.folder })); refreshLists(); again(); }
      if (a === 'sdel' && confirm(`Delete saved query "${it.name}"?`)) { if (editingId === it.id) editingId = null; await save('soqlSaved', saved.filter((x) => x !== it)); refreshLists(); again(); }
      if (a === 'teamload') {
        try {
          const r = (await conn.query(`SELECT Id, LastModifiedDate, LastModifiedBy.Name FROM StaticResource WHERE Name = '${TEAM_RES}'`)).records[0];
          if (!r) { toast('No team queries in this org yet. Someone can ☁ Publish theirs first.', 'info'); return; }
          const before = saved.length;
          const next = mergeSaved(saved, JSON.parse(await conn.rest(`/sobjects/StaticResource/${r.Id}/Body`, { text: true })));
          await save('soqlSaved', next); refreshLists();
          toast(`Loaded ${next.length - before} new team query(ies) · published by ${r.LastModifiedBy?.Name || '?'} on ${new Date(r.LastModifiedDate).toLocaleDateString()}`, 'ok');
          again();
        } catch (err) { toast(err.message, 'bad'); }
      }
      if (a === 'teampub') {
        if (!saved.length) { toast('Save some queries first', 'info'); return; }
        if (!(await confirmWrite(conn, `Publish your ${saved.length} saved queries to this org as the static resource ${TEAM_RES}?\nIt replaces what is there now; everyone can then load them.`))) return;
        try {
          const json = JSON.stringify(saved.map(({ name, q: qq, tooling: tl, folder }) => ({ name, q: qq, tooling: tl, folder })), null, 2);
          const body = { Body: btoa(unescape(encodeURIComponent(json))), ContentType: 'application/json' };
          const r = (await conn.query(`SELECT Id FROM StaticResource WHERE Name = '${TEAM_RES}'`)).records[0];
          if (r) await conn.tooling(`/sobjects/StaticResource/${r.Id}`, { method: 'PATCH', body });
          else await conn.tooling('/sobjects/StaticResource', { method: 'POST', body: { ...body, Name: TEAM_RES, CacheControl: 'Private', Description: 'SF DevKit shared SOQL queries' } });
          toast(`Published ${saved.length} queries for the team`, 'ok');
        } catch (err) { toast(err.message, 'bad'); }
      }
      if (a === 'export') download(`soql_saved_${stamp()}.json`, JSON.stringify(saved.map(({ name, q: qq, tooling: tl, folder }) => ({ name, q: qq, tooling: tl, folder })), null, 2), 'application/json');
      if (a === 'import') {
        const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
        inp.onchange = async () => {
          try { const before = saved.length; const next = mergeSaved(saved, JSON.parse(await inp.files[0].text())); await save('soqlSaved', next); toast(`Imported ${next.length - before} saved query(ies)`, 'ok'); refreshLists(); again(); }
          catch (err) { toast('That file is not a saved-queries JSON', 'bad'); }
        };
        inp.click();
      }
    });
  }

  /** Name / folder / query form. With item.id it updates that saved query; "Save as new" makes a copy. */
  async function saveForm(item, after) {
    const saved = await load('soqlSaved', []);
    const fl = folders(saved).map((x) => x.name).filter(Boolean);
    const b = modal(item.id ? 'Saved query' : '⭐ Save query', `<div class="ql-form">
      <label>Name<input class="input" data-sf="name" value="${esc(item.name || objectOf(item.q) || '')}" placeholder="e.g. Open opportunities this quarter"></label>
      <label>Folder<input class="input" data-sf="folder" list="ql-folders" value="${esc(item.folder || '')}" placeholder="Pick or type a new folder (blank = Unfiled)"><datalist id="ql-folders">${fl.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label>Query<textarea class="code" rows="6" data-sf="q" spellcheck="false">${esc(item.q || '')}</textarea></label>
      <label class="chk"><input type="checkbox" data-sf="tooling"${item.tooling ? ' checked' : ''}> Tooling API</label>
      <div class="toolbar"><span class="grow"></span>${item.id ? '<button class="btn" data-sf-as="new">Save as new</button>' : ''}<button class="btn primary" data-sf-as="${item.id ? 'update' : 'new'}">${item.id ? '💾 Update' : '⭐ Save'}</button></div></div>`, { wide: false });
    b.querySelector('[data-sf="name"]').select();
    b.addEventListener('click', async (e) => {
      const as = e.target.closest('[data-sf-as]')?.dataset.sfAs;
      if (!as) return;
      const v = (k) => b.querySelector(`[data-sf="${k}"]`);
      const it = { name: v('name').value.trim(), folder: v('folder').value.trim(), q: v('q').value.trim(), tooling: v('tooling').checked };
      if (!it.name || !it.q) { toast('Give it a name and a query', 'info'); return; }
      if (as === 'update') it.id = item.id;
      const next = upsertSaved(await load('soqlSaved', []), it);
      await save('soqlSaved', next);
      if (item.fromEditor) editingId = as === 'update' ? item.id : next[0].id;
      b.closest('.modal').remove();
      toast(as === 'update' ? 'Updated' : 'Saved', 'ok');
      refreshLists();
      if (after) after();
    });
  }

  // Query tabs, as in Salesforce Inspector: several queries open at once, kept between sessions.
  let qt = { tabs: [{ name: 'Query 1', q: q.value }], cur: 0 };
  const saveTabs = debounce(() => { qt.tabs[qt.cur].q = q.value; save('soqlTabs', qt).catch(() => {}); }, 400);
  function drawTabs() {
    $('[data-el="qtabs"]', root).innerHTML = qt.tabs.map((t, i) => `<span class="qtab ${i === qt.cur ? 'on' : ''}" data-qt="${i}" title="Double-click to rename">${esc(t.name)}${qt.tabs.length > 1 ? `<button class="qx" data-qx="${i}" title="Close tab">×</button>` : ''}</span>`).join('') + '<button class="qtab add" data-qadd title="New query tab">＋</button>';
  }
  function switchTab(i) { qt.tabs[qt.cur].q = q.value; qt.cur = i; q.value = qt.tabs[i].q; drawTabs(); saveTabs(); }
  load('soqlTabs', null).then((v) => { if (v && Array.isArray(v.tabs) && v.tabs.length) { qt = v; qt.cur = Math.min(qt.cur || 0, qt.tabs.length - 1); if (!q.value.trim() || q.defaultValue === q.value) q.value = qt.tabs[qt.cur].q; } drawTabs(); }).catch(drawTabs);
  q.addEventListener('input', saveTabs);
  $('[data-el="qtabs"]', root).addEventListener('click', (e) => {
    const x = e.target.closest('[data-qx]');
    if (x) { const i = +x.dataset.qx; qt.tabs[qt.cur].q = q.value; qt.tabs.splice(i, 1); qt.cur = Math.min(i <= qt.cur ? Math.max(0, qt.cur - 1) : qt.cur, qt.tabs.length - 1); q.value = qt.tabs[qt.cur].q; drawTabs(); saveTabs(); return; }
    if (e.target.closest('[data-qadd]')) { qt.tabs[qt.cur].q = q.value; qt.tabs.push({ name: `Query ${qt.tabs.length + 1}`, q: '' }); switchTab(qt.tabs.length - 1); q.focus(); return; }
    const t = e.target.closest('[data-qt]');
    if (t && +t.dataset.qt !== qt.cur) switchTab(+t.dataset.qt);
  });
  $('[data-el="qtabs"]', root).addEventListener('dblclick', (e) => {
    const t = e.target.closest('[data-qt]');
    if (!t) return;
    const n = prompt('Tab name', qt.tabs[+t.dataset.qt].name);
    if (n && n.trim()) { qt.tabs[+t.dataset.qt].name = n.trim().slice(0, 40); drawTabs(); saveTabs(); }
  });

  async function run() {
    let text = q.value.trim().replace(/;\s*$/, '');
    if (!text) return;
    if (/^FIND\s/i.test(text)) return runSosl(text);
    const fixed = fieldsLimit(text);
    if (fixed !== text) { text = fixed; q.value = fixed; q.dispatchEvent(new Event('input')); toast('FIELDS(ALL / CUSTOM) needs LIMIT 200 or less: added LIMIT 200', 'info'); }
    if (running) running.abort();
    const ctl = running = new AbortController();
    const t0 = performance.now();
    card.reset();
    out.innerHTML = card({ stage: 'start' }, t0);
    info.textContent = '';
    rtools.hidden = true; pager.hidden = true; $('[data-el="selbar"]', root).hidden = true;
    try {
      const max = Number(maxSel.value) || Infinity;
      let shown = 0;
      const res = await conn.query(text, {
        tooling: tooling.checked, all: allChk.checked, max, signal: ctl.signal,
        onProgress: (n, total, step) => {
          if (performance.now() - shown < 150) return; // keep repaints cheap on fast pages
          shown = performance.now();
          out.innerHTML = card(step ? { stage: 'fields', n, t: total, ...step } : { stage: 'rows', n, t: Math.min(total, max) }, t0);
        },
      });
      if (res.records.length > 2000) { out.innerHTML = card({ stage: 'file', n: res.records.length }, t0); await new Promise((r) => setTimeout(r, 30)); }
      lastTotal = res.totalSize;
      ctx.remember?.({ icon: '🔍', label: text.replace(/\s+/g, ' ').slice(0, 90), hint: 'SOQL', tab: 'soql', payload: { query: text, isTooling: tooling.checked } });
      const ms = Math.round(performance.now() - t0);
      addHistory(text, tooling.checked, res.totalSize, ms);
      window.dispatchEvent(new CustomEvent('sfdk-win', { detail: 'query' }));
      { const hint = queryHint(text, res.totalSize, ms); if (hint) toast(`💡 ${hint}`, 'info'); }
      lastQuery = text;
      if (!res.records.length) {
        lastRows = []; lastCols = [];
        out.innerHTML = /count\(\s*\)/i.test(text)
          ? `<div class="cards"><div class="card info"><div class="v">${res.totalSize.toLocaleString()}</div><div class="l">COUNT()</div></div></div>`
          : empty('Query returned no rows.');
        info.textContent = `${res.totalSize.toLocaleString()} rows · ${ms} ms`;
        return;
      }
      lastRows = res.records.map((r) => flattenRecord(r));
      lastCols = columnsOf(lastRows);
      lastMeta = res.records.map((r) => ({ type: r.attributes && r.attributes.type, id: r.Id }));
      rowIndex = new Map(lastRows.map((r, i) => [r, i]));
      changes = new Map(); rowErrors = new Map(); lastSaved = null; selected = new Set(); lastTick = null;
      editMode = false; edit.checked = false; editable = new Map(); drawEditBar();
      info.textContent = `${lastRows.length.toLocaleString()} of ${res.totalSize.toLocaleString()} rows · ${ms} ms${res.done ? '' : ` · stopped at the ${Number(maxSel.value) ? Number(maxSel.value).toLocaleString() + '-row' : ''} limit: pick a bigger "Up to" and run again for the rest`}`;
      rtools.hidden = false;
      filter.value = '';
      colFilters = new Map();
      sort = { col: '', dir: 'asc' };
      colKinds = new Map(lastCols.map((c) => [c, inferKind(lastRows.slice(0, 5000).map((r) => r[c]))]));
      renderRows();
    } catch (e) {
      out.innerHTML = e.message === 'Stopped' ? '<div class="note">⏹ Query stopped.</div>' : errorBox(e);
    } finally { if (running === ctl) running = null; }
  }

  // ⬇ CSV / Excel: exports the rows shown; when the query matched more rows than were fetched, offers all of them through the Bulk API.
  function exportRows(mode) {
    const rows = visibleRows();
    const base = fileBase();
    const plain = () => {
      if (mode === 'xlsx') downloadXlsx(base + '.xlsx', lastCols, rows, base); else download(base + '.csv', toCSV(lastCols, rows));
      toast(`Exported ${rows.length.toLocaleString()} rows × ${lastCols.length} columns`, 'ok');
    };
    const more = lastTotal > lastRows.length;
    const bulkOk = !tooling.checked && !/\(\s*select\b/i.test(lastQuery) && !/\bgroup\s+by\b/i.test(lastQuery);
    const bigXlsx = mode === 'xlsx' && rows.length > 100000;
    if (!more && !bigXlsx) return plain();
    const filtered = rows.length < lastRows.length;
    const body = modal(`⬇ Export ${mode === 'xlsx' ? 'Excel' : 'CSV'}`, `
      <div class="cards"><div class="card"><div class="v">${lastTotal.toLocaleString()}</div><div class="l">rows match the query</div></div>
        <div class="card"><div class="v">${lastRows.length.toLocaleString()}</div><div class="l">rows fetched</div></div>
        ${filtered ? `<div class="card"><div class="v">${rows.length.toLocaleString()}</div><div class="l">rows after your filters</div></div>` : ''}</div>
      ${bigXlsx ? '<p class="mini">💡 Over 100,000 rows is a lot for an Excel file built in the browser: CSV is faster and Excel opens it.</p>' : ''}
      ${more ? `<p class="mini">💡 Only ${lastRows.length.toLocaleString()} of ${lastTotal.toLocaleString()} rows were fetched (the “Up to” limit).${bulkOk ? ' ⚡ Bulk CSV gets every row: Salesforce builds the file and it is saved straight to disk.' : tooling.checked ? ' Tooling API results cannot use the Bulk API: pick a bigger “Up to” and run again.' : ' Queries with subqueries or GROUP BY cannot use the Bulk API: pick a bigger “Up to” and run again.'}${filtered && bulkOk ? ' Your column filters are not applied in the Bulk file.' : ''}</p>` : ''}
      <div class="toolbar">${more && bulkOk ? `<button class="btn primary" data-x="bulk">⚡ Bulk CSV: all ${lastTotal.toLocaleString()} rows</button>` : ''}
        <button class="btn${more && bulkOk ? '' : ' primary'}" data-x="plain">⬇ ${mode === 'xlsx' ? 'Excel' : 'CSV'}: the ${rows.length.toLocaleString()} rows ${filtered ? 'shown' : 'fetched'}</button>
        ${bigXlsx ? `<button class="btn" data-x="csv">⬇ CSV instead</button>` : ''}</div>
      <div data-x="prog"></div>`);
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-x], [data-a="stopx"]');
      if (!b) return;
      if (b.dataset.a === 'stopx') { running?.abort(); return; }
      const x = b.dataset.x;
      if (x === 'plain') { body.closest('.modal').remove(); plain(); }
      if (x === 'csv') { body.closest('.modal').remove(); mode = 'csv'; plain(); }
      if (x !== 'bulk' || running) return;
      const prog = body.querySelector('[data-x="prog"]');
      body.querySelectorAll('[data-x]:not([data-x="prog"])').forEach((y) => { y.disabled = true; });
      const t0 = performance.now(); const ctl = running = new AbortController(); card.reset();
      prog.innerHTML = card({ stage: 'start' }, t0);
      try {
        const r = await saveBulkCsv(conn, lastQuery, base + '.csv', { all: allChk.checked, signal: ctl.signal, onStatus: (st) => { prog.innerHTML = card(st, t0); } });
        prog.innerHTML = r ? `<div class="ok-box">✅ <b>Exported ${r.rows.toLocaleString()} rows</b> to <code>${esc(base)}.csv</code> with the Bulk API in ${fmtSecs((performance.now() - t0) / 1000)}.</div>` : '';
      } catch (er) {
        prog.innerHTML = er.message === 'Stopped' ? '<div class="note">⏹ Export stopped and the Salesforce job was aborted. Nothing was saved.</div>' : errorBox(er);
      } finally { running = null; body.querySelectorAll('[data-x]').forEach((y) => { y.disabled = false; }); }
    });
  }

  // ---------- 👁 Watches: a COUNT() of a query every few hours (background); a change lights the toolbar icon ----------
  const getWatches = () => load('watches', []).catch(() => []);
  const setWatches = (w) => save('watches', w).catch(() => {});
  // ⇄ Same query in another org: rows only on one side, and values that differ.
  let otherConn = null;
  async function compareOrgs() {
    if (!lastRows.length || !lastQuery) { toast('Run a query first', 'info'); return; }
    const ss = (await findSessions()).filter((x) => x.orgId !== conn.orgId);
    const keyDef = lastCols.includes('Id') ? (lastCols.find((c) => /__c$/.test(c) && /ext|external/i.test(c)) || (lastCols.includes('Name') ? 'Name' : 'Id')) : lastCols[0];
    const body = modal('⇄ Compare with another org', ss.length ? `
      <p class="muted">Runs this query in the other org (up to ${lastRows.length.toLocaleString()} rows, read only) and matches rows by the key column. Record Ids are different in each org unless it is a full copy, so Name or an External Id is usually the better key.</p>
      <div class="row"><label>Other org <select class="input" data-o>${ss.map((x) => `<option value="${esc(x.orgId)}">${esc(x.host.replace(/\.my\.salesforce\.com$/, ''))}</option>`).join('')}</select></label>
      <label>Match rows by <select class="input" data-k>${lastCols.map((c) => `<option ${c === keyDef ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="chk"><input type="checkbox" data-noisy checked> Skip Ids, owners and audit dates</label>
      <button class="btn primary" data-go>▶ Compare</button></div><div data-res></div>`
      : '<p>Log in to a second org in this browser first (another tab), then try again.</p>');
    body.querySelector('[data-go]')?.addEventListener('click', async () => {
      const res = body.querySelector('[data-res]');
      const s = ss.find((x) => x.orgId === body.querySelector('[data-o]').value);
      const key = body.querySelector('[data-k]').value;
      res.innerHTML = spinner('Running the query in the other org…');
      try {
        if (!otherConn || otherConn.orgId !== s.orgId) { otherConn = new SFConnection(s); await otherConn.init(); }
        const r = await otherConn.query(lastQuery, { tooling: tooling.checked, max: lastRows.length });
        const B = r.records.map((x) => flattenRecord(x));
        const cols = lastCols.filter((c) => !(body.querySelector('[data-noisy]').checked && NOISY.test(c) && c !== key));
        const d = diffRows(lastRows, B, key, cols);
        const name = esc(s.host.replace(/\.my\.salesforce\.com$/, ''));
        const list = (rows) => table(cols.map((c) => ({ key: c, label: c })), rows, { maxRows: 200 });
        res.innerHTML = `
          <div class="cards">
            <div class="card ok"><div class="v">${d.same.toLocaleString()}</div><div class="l">same</div></div>
            <div class="card warn"><div class="v">${new Set(d.changed.map((x) => x.key)).size.toLocaleString()}</div><div class="l">rows with different values</div></div>
            <div class="card"><div class="v">${d.onlyA.length.toLocaleString()}</div><div class="l">only in this org</div></div>
            <div class="card"><div class="v">${d.onlyB.length.toLocaleString()}</div><div class="l">only in ${name}</div></div></div>
          ${d.dupes ? `<p class="warn-box">${d.dupes} row(s) share a key value with another row and were skipped: pick a key that is unique.</p>` : ''}
          ${r.done === false || r.totalSize > B.length ? `<p class="mini muted">The other org has more rows (${Number(r.totalSize).toLocaleString()}) than were fetched; rows past the limit show as “only in this org”.</p>` : ''}
          ${d.changed.length ? `<h4>Different values</h4>${table([{ key: 'key', label: key }, { key: 'field', label: 'Field' }, { key: 'a', label: 'This org' }, { key: 'b', label: name }], d.changed, { maxRows: 500 })}` : ''}
          ${d.onlyA.length ? `<h4>Only in this org</h4>${list(d.onlyA)}` : ''}
          ${d.onlyB.length ? `<h4>Only in ${name}</h4>${list(d.onlyB)}` : ''}
          <div class="row"><button class="btn sm" data-dl>⬇ CSV of the differences</button></div>`;
        res.querySelector('[data-dl]').onclick = () => download(`query-compare_${stamp()}.csv`, toCSV(['Status', 'Key', 'Field', 'ThisOrg', 'OtherOrg'], [
          ...d.changed.map((x) => ({ Status: 'Different', Key: x.key, Field: x.field, ThisOrg: x.a, OtherOrg: x.b })),
          ...d.onlyA.map((x) => ({ Status: 'Only in this org', Key: x[key] })), ...d.onlyB.map((x) => ({ Status: 'Only in other org', Key: x[key] }))]), 'text/csv');
      } catch (e) { res.innerHTML = errorBox(e); }
    });
  }

  async function drawWatches() {
    const box = $('[data-el="watches"]', root);
    const all = (await getWatches()).filter((w) => w.host === conn.host);
    if (!all.length) { box.innerHTML = ''; return; }
    const n = all.filter((w) => w.changed).length;
    box.innerHTML = `<details class="soql-watch"${n ? ' open' : ''}><summary>👁 ${all.length} watch(es)${n ? ` · <b class="err-n">${n} changed</b>` : ''}</summary>
      ${all.map((w) => `<div class="toolbar"><b>${esc(w.name)}</b><span class="mini">${w.count == null ? 'not run yet' : `${w.count.toLocaleString()} rows`}${w.changed ? ` <b class="${w.count > w.prev ? 'ok-n' : 'err-n'}">(${w.count > w.prev ? '+' : ''}${(w.count - w.prev).toLocaleString()} since ${w.prev.toLocaleString()})</b>` : ''}${w.error ? ` <span class="err-n">${esc(w.error)}</span>` : ''} · every ${w.hours} h${w.ranAt ? ` · checked ${new Date(w.ranAt).toLocaleString()}` : ''}</span><span class="grow"></span>
        <button class="btn sm ghost" data-w="load" data-wid="${w.id}">Open query</button><button class="btn sm ghost" data-w="now" data-wid="${w.id}">⟳ Check now</button><button class="btn sm ghost" data-w="del" data-wid="${w.id}" aria-label="Remove watch">✕</button></div>`).join('')}</details>`;
    if (n) chrome.action?.setBadgeText?.({ text: '' });
  }
  async function addWatch() {
    const text = q.value.trim();
    const c = isCountQuery(text) ? { soql: text } : countQuery(text);
    if (!c || tooling.checked) { toast('Watch needs a plain SELECT … FROM … WHERE … query (no subqueries, GROUP BY or Tooling).', 'info'); return; }
    const body = modal('👁 Watch this query', `<p class="mini">Every few hours SF DevKit counts the rows of <code>${esc(c.soql)}</code> (read only) while the browser is open, and lights the toolbar icon when the number changes.</p>
      <div class="form-grid"><label>Name <input class="input" data-w="name" value="${esc((c.soql.match(/FROM\s+(\w+)/i) || [])[1] || 'Query')} watch"></label>
      <label>Every <select class="input" data-w="hours"><option value="1">1 hour</option><option value="4">4 hours</option><option value="24" selected>day</option><option value="168">week</option></select></label></div>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-w="ok">Watch</button></div>`, { wide: false });
    body.querySelector('[data-w="ok"]').addEventListener('click', async () => {
      let count = null;
      try { count = (await conn.query(c.soql)).totalSize; } catch (e) { toast(e.message, 'bad'); return; }
      const all = await getWatches();
      all.push({ id: Date.now().toString(36), host: conn.host, name: body.querySelector('[data-w="name"]').value.trim().slice(0, 80) || 'Watch', soql: c.soql, query: text, hours: Number(body.querySelector('[data-w="hours"]').value), count, ranAt: Date.now() });
      await setWatches(all); body.closest('.modal').remove(); drawWatches();
      toast(`Watching: ${count.toLocaleString()} rows now`, 'ok');
    });
  }
  $('[data-el="watches"]', root).addEventListener('click', async (e) => {
    const b = e.target.closest('[data-w]'); if (!b) return;
    const all = await getWatches(); const w = all.find((x) => x.id === b.dataset.wid); if (!w) return;
    if (b.dataset.w === 'del') { await setWatches(all.filter((x) => x !== w)); drawWatches(); return; }
    if (b.dataset.w === 'load') { q.value = w.query || w.soql; w.changed = false; await setWatches(all); drawWatches(); return; }
    try { const n = (await conn.query(w.soql)).totalSize; if (n !== w.count) { w.prev = w.count; w.changed = true; } else w.changed = false; w.count = n; w.error = ''; } catch (er) { w.error = er.message; }
    w.ranAt = Date.now(); await setWatches(all); drawWatches();
  });
  drawWatches();

  // ---------- 🔗 Related: child records of one record, with counts ----------
  async function showRelated(id) {
    const obj = (lastQuery.match(/\bFROM\s+(\w+)/i) || [])[1];
    const body = modal(`🔗 Records related to ${esc(id)}`, spinner('Counting related records…'));
    try {
      const d = await conn.describe(obj);
      const rels = (d.childRelationships || []).filter((r) => r.relationshipName && r.field && !r.deprecatedAndHidden).slice(0, 120);
      const out = [];
      let k = 0;
      const next = async () => {
        while (k < rels.length) {
          const r = rels[k++];
          try { const n = (await conn.query(`SELECT COUNT() FROM ${r.childSObject} WHERE ${r.field} = '${id}'`)).totalSize; if (n) out.push({ ...r, n }); } catch { /* not queryable */ }
        }
      };
      await Promise.all([next(), next(), next(), next(), next()]);
      out.sort((a, b) => b.n - a.n);
      body.innerHTML = out.length ? `<p class="muted mini">${out.length} related list(s) with records · click one to query it.</p>${table([{ key: 'childSObject', label: 'Object' }, { key: 'field', label: 'Field' }, { key: 'relationshipName', label: 'Relationship' }, { key: 'n', label: 'Records', render: (r) => r.n.toLocaleString() },
        { key: 'go', label: '', render: (r) => `<button class="btn sm" data-rel="${esc(r.childSObject)}|${esc(r.field)}">Query</button>` }], out)}` : empty('No related records.');
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-rel]'); if (!b) return;
        const [o, f] = b.dataset.rel.split('|');
        body.closest('.modal').remove();
        q.value = `SELECT Id, Name FROM ${o} WHERE ${f} = '${id}' LIMIT 200`.replace('SELECT Id, Name', /^(Task|Event|CaseComment|FeedItem|ContentDocumentLink)$/.test(o) || /__(History|Share|Feed)$/.test(o) ? 'SELECT Id' : 'SELECT Id, Name');
        run();
      });
    } catch (e) { body.innerHTML = errorBox(e); }
  }

  // ---------- selection: checkbox column, Shift+click ranges, actions on the ticked rows ----------
  const selRows = () => lastRows.filter((r) => selected.has(r));
  function drawSelBar() {
    const bar = $('[data-el="selbar"]', root);
    const n = selected.size;
    bar.hidden = !n;
    if (!n) { bar.innerHTML = ''; return; }
    const rows = selRows();
    const hasId = rows.some((r) => r.Id);
    const delCount = rows.filter((r) => String(r.IsDeleted) === 'true').length;
    bar.innerHTML = `<b>✔ ${n.toLocaleString()} selected</b>${view.length > n ? ` <button class="btn sm ghost" data-sa="all">Select all ${view.length.toLocaleString()} ${view.length < lastRows.length ? 'filtered ' : ''}rows</button>` : ''} <button class="btn sm ghost" data-sa="none">Clear</button>
      <button class="btn sm ghost" data-sa="invert" title="Tick the unticked rows of the current view and untick the others">Invert</button><span class="grow"></span>
      ${hasId && !tooling.checked ? `<button class="btn sm" data-sa="setfield" title="Give one field the same value on every selected record (you review before saving)">✏️ Set a field…</button>` : ''}
      ${delCount ? `<button class="btn sm" data-sa="undelete" title="Restore the selected deleted records from the Recycle Bin">♻ Undelete ${delCount.toLocaleString()}</button>` : ''}
      ${hasId && !tooling.checked && delCount < n ? `<button class="btn sm danger" data-sa="delete">🗑 Delete ${(n - delCount).toLocaleString()}</button>` : ''}
      <button class="btn sm" data-sa="csv">⬇ CSV</button><button class="btn sm" data-sa="xlsx">⬇ Excel</button>${hasId ? '<button class="btn sm" data-sa="ids" title="Copy the Ids, one per line">📋 Copy Ids</button>' : ''}${hasId && n <= 10 ? '<button class="btn sm" data-sa="open" title="Open each selected record in Salesforce">↗ Open</button>' : ''}${hasId && n === 1 && !tooling.checked ? '<button class="btn sm" data-sa="related" title="Child records of this record, with counts">🔗 Related</button>' : ''}`;
  }
  function tick(r, on) { if (on) selected.add(r); else selected.delete(r); }

  async function deleteRows(onlySelected = selected.size > 0) {
    if (tooling.checked) { toast('Tooling API rows are metadata: delete them in Setup or with a destructive deploy.', 'bad'); return; }
    if (changes.size) { toast('Save or discard your edits first', 'info'); return; }
    const rows = (onlySelected ? selRows() : visibleRows()).filter((r) => String(r.IsDeleted) !== 'true');
    const ids = idsOf(rows);
    if (!ids.length) { toast(onlySelected ? 'Tick rows that have an Id (and are not already deleted)' : 'Add Id to the SELECT list to delete records', 'info'); return; }
    const obj = (lastQuery.match(/\bFROM\s+(\w+)/i) || [])[1] || '';
    const r = await deleteWithDialog(conn, ids, obj);
    if (!r || !r.deleted.size) return;
    const keep = lastRows.map((row, i) => !r.deleted.has(row.Id) && i).filter((i) => i !== false);
    lastMeta = keep.map((i) => lastMeta[i]);
    lastRows = keep.map((i) => lastRows[i]);
    rowIndex = new Map(lastRows.map((x, i) => [x, i]));
    for (const row of [...selected]) if (r.deleted.has(row.Id)) selected.delete(row);
    viewKey = ''; renderRows();
    info.textContent = `${lastRows.length.toLocaleString()} rows left after deleting ${r.deleted.size.toLocaleString()}`;
  }
  async function undeleteSelected() {
    const ids = idsOf(selRows().filter((r) => String(r.IsDeleted) === 'true'));
    if (!(await confirmWrite(conn, `Restore ${ids.length.toLocaleString()} record(s) from the Recycle Bin in ${conn.org?.Name || conn.host}?`, { typeName: true }))) return;
    let ok = 0; const errs = [];
    for (let i = 0; i < ids.length; i += 200) (await conn.undeleteRecords(ids.slice(i, i + 200))).forEach((x, k) => (x.success ? ok++ : errs.push(`${ids[i + k]}: ${(x.errors || []).map((e) => e.message).join('; ')}`)));
    for (const row of selRows()) if (ids.includes(row.Id) && !errs.some((e) => e.startsWith(row.Id))) row.IsDeleted = 'false';
    toast(`${ok} restored${errs.length ? `, ${errs.length} failed: ${errs[0]}` : ''}`, errs.length ? 'bad' : 'ok');
    renderRows();
  }
  // Set one field on every selected record: goes into the normal edit changes, so the user reviews, saves and can undo.
  async function setField() {
    if (!editMode) { edit.checked = true; await toggleEdit(true); if (!editMode) return; }
    const opts = [...editable].map(([c, f]) => `<option value="${esc(c)}">${esc(f.label || c)} (${esc(c)})</option>`).join('');
    const body = modal(`✏️ Set a field on ${selected.size.toLocaleString()} record(s)`, `<div class="form-grid"><label>Field <select class="input" data-sf="col">${opts}</select></label><div data-sf="val"></div></div>
      <p class="muted mini">The new value is added as pending changes: review and save with “💾 Review &amp; save”, and undo afterwards if needed.</p>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-sf="ok">Apply to selected</button></div>`);
    const valBox = () => {
      const f = editable.get(body.querySelector('[data-sf="col"]').value);
      body.querySelector('[data-sf="val"]').innerHTML = `<label>New value ${f.type === 'boolean' ? '<select class="input" data-sf="v"><option>true</option><option>false</option></select>'
        : f.type === 'picklist' && (f.picklistValues || []).length ? `<select class="input" data-sf="v"><option value="">— blank —</option>${f.picklistValues.filter((p) => p.active !== false).map((p) => `<option>${esc(p.value)}</option>`).join('')}</select>`
          : `<input class="input" data-sf="v" placeholder="${esc(f.type)}${f.nillable ? ' (leave empty to clear)' : ''}">`}</label>`;
    };
    valBox();
    body.querySelector('[data-sf="col"]').addEventListener('change', valBox);
    body.querySelector('[data-sf="ok"]').addEventListener('click', () => {
      const c = body.querySelector('[data-sf="col"]').value; const f = editable.get(c);
      let value;
      try { value = coerce(body.querySelector('[data-sf="v"]').value, f); } catch (e) { toast(`${c}: ${e.message}`, 'bad'); return; }
      let n = 0;
      for (const r of selRows()) {
        const i = rowIndex.get(r); const k = `${i}|${c}`;
        const prev = changes.has(k) ? changes.get(k).old : r[c];
        if (value === prev || (value === null && (prev === null || prev === undefined || prev === ''))) changes.delete(k);
        else { changes.set(k, { row: i, field: c, old: prev, value }); n++; }
        r[c] = value;
      }
      body.closest('.modal')?.remove();
      renderRows(); drawEditBar();
      toast(`${n} record(s) changed (pending). Click 💾 Review & save.`, 'ok');
    });
  }
  root.addEventListener('click', (e) => {
    const sa = e.target.closest('[data-sa]');
    if (!sa) return;
    const a = sa.dataset.sa;
    if (a === 'all') view.forEach((r) => selected.add(r));
    if (a === 'none') selected.clear();
    if (a === 'invert') view.forEach((r) => tick(r, !selected.has(r)));
    if (a === 'delete') return deleteRows(true);
    if (a === 'undelete') return undeleteSelected().catch((er) => toast(er.message, 'bad'));
    if (a === 'setfield') return setField();
    if (a === 'csv') return download(`selected_${stamp()}.csv`, toCSV(lastCols, selRows()));
    if (a === 'xlsx') return downloadXlsx(`selected_${stamp()}.xlsx`, lastCols, selRows(), 'Selected');
    if (a === 'ids') return copyText(idsOf(selRows()).join('\n')).then(() => toast('Ids copied', 'ok'));
    if (a === 'related') return showRelated(idsOf(selRows())[0]);
    if (a === 'open') { idsOf(selRows()).forEach((id) => window.open(`${conn.baseUrl}/${id}`, '_blank', 'noopener')); return; }
    drawPage();
  });
  out.addEventListener('click', (e) => {
    const cb = e.target.closest('input[data-sel], input[data-selpage]');
    if (!cb) return;
    e.stopPropagation();
    if (cb.dataset.selpage !== undefined) {
      const off = page * pageSize;
      view.slice(off, off + pageSize).forEach((r) => tick(r, cb.checked));
    } else {
      const r = lastRows[+cb.dataset.sel];
      if (e.shiftKey && lastTick) {
        const a = view.indexOf(lastTick); const b = view.indexOf(r);
        if (a >= 0 && b >= 0) view.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => tick(x, cb.checked));
      }
      tick(r, cb.checked); lastTick = r;
    }
    drawPage();
  }, true);

  function visibleRows() {
    const f = filter.value.trim().toLowerCase();
    let base = applyFilters(lastRows, colFilters);
    if (f) base = base.filter((r) => lastCols.some((c) => r[c] != null && String(r[c]).toLowerCase().includes(f)));
    return sort.col ? sortRows(base, sort.col, sort.dir) : base;
  }

  // ---------- paging + sort over ALL fetched rows (not just the page on screen) ----------
  let page = 0, pageSize = 500, sort = { col: '', dir: 'asc' }, view = [], viewKey = '';
  load('soqlPage', 500).then((v) => { if (Number(v) > 0) pageSize = Number(v); });
  const pager = $('[data-el="pager"]', root);

  function renderRows() {
    const key = JSON.stringify([filter.value, [...colFilters], sort, lastRows.length, lastQuery]);
    if (key !== viewKey) { viewKey = key; page = 0; }
    view = visibleRows();
    drawPage();
  }

  function drawPage() {
    const all = view;
    const pages = Math.max(1, Math.ceil(all.length / pageSize));
    page = Math.min(Math.max(page, 0), pages - 1);
    const off = page * pageSize;
    const rows = all.slice(off, off + pageSize);
    const cell = (c) => (r) => {
      const i = rowIndex.get(r);
      const k = `${i}|${c}`;
      const v = r[c];
      const cls = changes.has(k) ? 'chg' : '';
      const err = rowErrors.get(k);
      return `<span class="ecell ${cls}${err ? ' bad' : ''}" data-r="${i}" data-c="${esc(c)}"${err ? ` title="${esc(err)}"` : ''}>${v === null || v === undefined || v === '' ? '<span class="muted">—</span>' : esc(v)}</span>`;
    };
    const arrow = (c) => (sort.col === c ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
    const pageAll = rows.length && rows.every((r) => selected.has(r));
    const cols = [{ key: '_sel', label: '', head: `<input type="checkbox" data-selpage ${pageAll ? 'checked' : ''} title="Select every row on this page">`, render: (r) => `<input type="checkbox" data-sel="${rowIndex.get(r)}" ${selected.has(r) ? 'checked' : ''}>` },
      { key: '#', label: '#', render: (r, i) => `<span class="muted">${off + i + 1}</span>` },
      ...lastCols.map((c) => ({ ...(editMode && editable.has(c) ? { key: c, label: `${c} ✏️${arrow(c)}`, render: cell(c) } : { key: c, label: c + arrow(c) }), head: fbtn(c) }))];
    out.innerHTML = table(cols, rows, { host: conn.host, maxRows: pageSize, rowAttrs: (r) => (selected.has(r) ? 'class="row-sel"' : '') });
    out.dataset.cols = JSON.stringify(['_sel', '#', ...lastCols]);
    drawSelBar();
    drawChips(all.length);
    pager.hidden = all.length <= 100;
    const sizes = [100, 250, 500, 1000, 2000, 5000];
    pager.innerHTML = `<button class="btn sm" data-pg="first" ${page ? '' : 'disabled'}>⏮</button><button class="btn sm" data-pg="prev" ${page ? '' : 'disabled'}>‹ Prev</button>
      <span>Page <input class="input sm pg-in" data-pg="go" type="number" min="1" max="${pages}" value="${page + 1}"> of ${pages.toLocaleString()}</span>
      <button class="btn sm" data-pg="next" ${page < pages - 1 ? '' : 'disabled'}>Next ›</button><button class="btn sm" data-pg="last" ${page < pages - 1 ? '' : 'disabled'}>⏭</button>
      <span class="muted">Rows ${all.length ? (off + 1).toLocaleString() : 0}–${(off + rows.length).toLocaleString()} of ${all.length.toLocaleString()}${all.length < lastRows.length ? ` (filtered from ${lastRows.length.toLocaleString()})` : ''}${sort.col ? ` · sorted by ${esc(sort.col)} ${sort.dir}` : ''}</span>
      <span class="grow"></span><label class="muted mini">Rows per page <select class="input sm" data-pg="size">${sizes.map((n) => `<option${n === pageSize ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`;
  }
  pager.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pg]');
    if (!b) return;
    const pages = Math.ceil(view.length / pageSize);
    page = { first: 0, prev: page - 1, next: page + 1, last: pages - 1 }[b.dataset.pg];
    drawPage(); out.scrollIntoView({ block: 'start' });
  });
  pager.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.pg === 'go') { page = (Number(t.value) || 1) - 1; drawPage(); }
    if (t.dataset.pg === 'size') { const first = page * pageSize; pageSize = Number(t.value); page = Math.floor(first / pageSize); save('soqlPage', pageSize); drawPage(); }
  });
  // ---------- 📊 Analyze: quick column numbers over all filtered rows ----------
  function openStats(col) {
    const rows = view;
    col = col || sort.col || lastCols[0];
    const st = columnStats(rows, col);
    const n = (v) => (typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : esc(v ?? '—'));
    const card = (l, v) => `<div class="card"><div class="v">${n(v)}</div><div class="l">${l}</div></div>`;
    const max = st.top[0]?.count || 1;
    const m = modal(`📊 Analyze: ${rows.length.toLocaleString()} rows`, `
      <div class="toolbar"><label>Column <select class="input sm" data-st="col">${lastCols.map((c) => `<option${c === col ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <span class="muted mini">${rows.length < lastRows.length ? 'Uses only the rows that pass your filters.' : 'Uses every fetched row.'}</span></div>
      <div class="cards">${card('Filled', st.filled)}${card('Blank', st.blank)}${card('Distinct', st.distinct)}${'sum' in st ? card('Sum', st.sum) + card('Average', st.avg) : ''}${'sum' in st ? card('Min', st.min) + card('Max', st.max) : ''}${st.kind === 'text' ? card('Shortest', `${st.minLen} chars`) + card('Longest', `${st.maxLen} chars`) : ''}</div>
      ${st.kind ? `<div class="st-ends"><div><span class="muted mini">${st.kind === 'date' ? 'Earliest' : 'First (A–Z)'}</span><b title="${esc(st.min)}">${esc(st.min)}</b></div><div><span class="muted mini">${st.kind === 'date' ? 'Latest' : 'Last (A–Z)'}</span><b title="${esc(st.max)}">${esc(st.max)}</b></div></div>` : ''}
      <h4>Top values</h4>
      <div class="st-top">${st.top.map((t) => `<div class="st-row"><span class="st-v" title="${esc(t.value)}">${t.value ? esc(t.value) : '<i class="muted">(blank)</i>'}</span><span class="st-bar"><i style="width:${Math.round((t.count / max) * 100)}%"></i></span><span class="st-n">${t.count.toLocaleString()} · ${Math.round((t.count / (rows.length || 1)) * 100)}%</span><button class="btn sm ghost" data-st-f="${esc(t.value)}" title="Show only these rows">Filter</button></div>`).join('')}</div>
      ${st.distinct > st.top.length ? `<p class="muted mini">Showing the 15 most common of ${st.distinct.toLocaleString()} values.</p>` : ''}`);
    m.addEventListener('change', (e) => { if (e.target.dataset.st === 'col') openStats(e.target.value); });
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-st-f]');
      if (!b) return;
      colFilters.set(col, { kind: 'picklist', values: [b.dataset.stF] });
      m.closest('.modal').remove(); renderRows();
    });
  }

  // Header click sorts every fetched row; runs before the app-wide sorter, which only sorts what is on screen.
  out.addEventListener('click', (e) => {
    const th = e.target.closest('table.grid thead th');
    if (!th || e.target.closest('input,button,select,a') || !lastRows.length) return;
    e.stopPropagation();
    const c = JSON.parse(out.dataset.cols || '[]')[[...th.parentNode.children].indexOf(th)];
    if (!c || c === '#') sort = { col: '', dir: 'asc' };
    else sort = { col: c, dir: sort.col === c && sort.dir === 'asc' ? 'desc' : 'asc' };
    renderRows();
  });

  // ---------- column filters (like Excel / list views) ----------
  const fbtn = (c) => (colKinds.has(c) ? `<button class="fbtn${colFilters.has(c) ? ' on' : ''}" data-fcol="${esc(c)}" title="Filter ${esc(c)}" aria-label="Filter ${esc(c)}">⏷</button>` : '');
  const fchips = $('[data-el="fchips"]', root);
  function drawChips(n) {
    fchips.hidden = !colFilters.size;
    fchips.innerHTML = colFilters.size ? `<span class="muted mini">${n.toLocaleString()} of ${lastRows.length.toLocaleString()} rows match</span>`
      + [...colFilters].map(([c, f]) => `<span class="fchip"><button class="link" data-fedit="${esc(c)}">${esc(describeFilter(c, f))}</button><button class="x" data-fclear="${esc(c)}" aria-label="Remove filter">✕</button></span>`).join('')
      + '<button class="btn sm ghost" data-fclearall>Clear all</button>' : '';
  }
  fchips.addEventListener('click', (e) => {
    const t = e.target.closest('[data-fclear],[data-fclearall],[data-fedit]');
    if (!t) return;
    if (t.dataset.fedit) return openFilter(t.dataset.fedit, t);
    if (t.hasAttribute('data-fclearall')) colFilters.clear(); else colFilters.delete(t.dataset.fclear);
    renderRows();
  });

  function openFilter(c, anchor) {
    document.querySelectorAll('.fpop').forEach((p) => p.remove());
    const kind = colKinds.get(c), cur = colFilters.get(c) || {};
    const opt = (v, l, sel) => `<option value="${v}"${sel === v ? ' selected' : ''}>${l}</option>`;
    const blanks = opt('blank', 'is blank', cur.op) + opt('notblank', 'is not blank', cur.op);
    let body;
    if (kind === 'boolean') body = `<select data-f="op">${opt('true', 'True', cur.op)}${opt('false', 'False', cur.op)}${blanks}</select>`;
    else if (kind === 'picklist') {
      const vals = distinctValues(applyFilters(lastRows, new Map([...colFilters].filter(([k]) => k !== c))), c);
      const on = new Set(cur.values || vals.map((v) => v.value));
      body = `<input class="input sm" data-f="find" placeholder="Search values…"><div class="fvals">${vals.map((v) => `<label class="chk"><input type="checkbox" value="${esc(v.value)}"${on.has(v.value) ? ' checked' : ''}> ${v.value ? esc(v.value) : '<i class="muted">(blank)</i>'} <span class="muted mini">${v.count}</span></label>`).join('')}</div>
        <div class="row"><button class="btn sm ghost" data-fall>All</button><button class="btn sm ghost" data-fnone>None</button></div>`;
    } else if (kind === 'number') body = `<select data-f="op">${['eq:=', 'ne:≠', 'gt:>', 'ge:≥', 'lt:<', 'le:≤', 'between:between'].map((x) => opt(...x.split(':'), cur.op)).join('')}${blanks}</select>
        <input class="input sm" type="number" step="any" data-f="value" value="${esc(cur.value ?? '')}"><input class="input sm" type="number" step="any" data-f="value2" placeholder="to" value="${esc(cur.value2 ?? '')}">`;
    else if (kind === 'date' || kind === 'datetime') body = `<select data-f="op">${opt('between', 'From – To', cur.op)}${opt('on', 'On', cur.op)}${opt('before', 'Before', cur.op)}${opt('after', 'After', cur.op)}${opt('relative', 'Relative (TODAY, LAST_N_DAYS…)', cur.op)}${blanks}</select>
        <input class="input sm" type="date" data-f="value" value="${esc(cur.op !== 'relative' ? cur.value ?? '' : '')}"><input class="input sm" type="date" data-f="value2" value="${esc(cur.value2 ?? '')}">
        <select data-f="rel">${RELATIVE.map((r) => opt(r, r, cur.op === 'relative' ? cur.value : 'LAST_N_DAYS')).join('')}</select><input class="input sm" type="number" min="1" data-f="n" value="${esc(cur.n ?? 7)}" title="N">`;
    else body = `<select data-f="op">${opt('contains', 'contains', cur.op)}${opt('notcontains', 'does not contain', cur.op)}${opt('starts', 'starts with', cur.op)}${opt('eq', 'equals', cur.op)}${opt('ne', 'does not equal', cur.op)}${blanks}</select>
        <input class="input sm" data-f="value" placeholder="Value" value="${esc(cur.value ?? '')}">`;
    const pop = document.createElement('div');
    pop.className = 'fpop';
    pop.innerHTML = `<b>${esc(c)}</b> <span class="muted mini">${kind}</span>${body}<div class="row"><button class="btn sm" data-fx>Clear</button><span class="grow"></span><button class="btn sm primary" data-fok>Apply</button></div>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${r.bottom + 4}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    const g = (k) => pop.querySelector(`[data-f="${k}"]`);
    const sync = () => { // show only the inputs the chosen operator needs
      const op = g('op')?.value, none = op === 'blank' || op === 'notblank';
      if (g('value')) g('value').hidden = none || op === 'relative';
      if (g('value2')) g('value2').hidden = op !== 'between';
      if (g('rel')) { g('rel').hidden = op !== 'relative'; g('n').hidden = op !== 'relative' || !/_N_/.test(g('rel').value); }
    };
    pop.addEventListener('change', sync); sync();
    g('find')?.addEventListener('input', () => { const q2 = g('find').value.toLowerCase(); pop.querySelectorAll('.fvals label').forEach((l) => { l.hidden = !l.textContent.toLowerCase().includes(q2); }); });
    const close = () => { pop.remove(); document.removeEventListener('mousedown', outside); };
    const outside = (e) => { if (!pop.contains(e.target) && e.target !== anchor) close(); };
    setTimeout(() => document.addEventListener('mousedown', outside));
    pop.addEventListener('keydown', (e) => { if (e.key === 'Enter') pop.querySelector('[data-fok]').click(); if (e.key === 'Escape') close(); });
    pop.addEventListener('click', (e) => {
      if (e.target.closest('[data-fall],[data-fnone]')) { const all = !!e.target.closest('[data-fall]'); pop.querySelectorAll('.fvals label:not([hidden]) input').forEach((i) => { i.checked = all; }); }
      if (e.target.closest('[data-fx]')) { colFilters.delete(c); close(); renderRows(); }
      if (e.target.closest('[data-fok]')) {
        let f;
        if (kind === 'picklist') {
          const boxes = [...pop.querySelectorAll('.fvals input')];
          f = boxes.every((i) => i.checked) ? null : { kind, values: boxes.filter((i) => i.checked).map((i) => i.value) };
        } else {
          const op = g('op').value;
          f = { kind, op, value: op === 'relative' ? g('rel').value : g('value')?.value, value2: g('value2')?.value, n: g('n')?.value };
          if (!['blank', 'notblank', 'true', 'false', 'relative'].includes(op) && f.value === '' && !(op === 'between' && f.value2)) f = null;
        }
        if (f) colFilters.set(c, f); else colFilters.delete(c);
        close(); renderRows();
      }
    });
    (pop.querySelector('input:not([hidden]),select') || pop).focus();
  }
  out.addEventListener('click', (e) => { const b = e.target.closest('[data-fcol]'); if (b) { e.stopPropagation(); openFilter(b.dataset.fcol, b); } });

  // ---------- inline edit ----------
  // Plain words -> SOQL, using the object and field names of this org. The query is put in the editor, not run.
  function aiQuery() {
    const body = modal('✨ Write SOQL with AI', `<p>Describe the records you want, for example <i>accounts in Texas created this year with their open opportunities</i>.</p>
      <textarea class="input" rows="3" data-ai="text" style="width:100%"></textarea>
      <div class="toolbar"><span class="muted mini">The query goes into the editor for you to check; nothing runs on its own.</span><span class="grow"></span><button class="btn primary" data-ai="go">Write query</button></div>`);
    const ta = body.querySelector('[data-ai="text"]');
    ta.focus();
    body.querySelector('[data-ai="go"]').addEventListener('click', async () => {
      const want = ta.value.trim();
      if (!want) return;
      const btn = body.querySelector('[data-ai="go"]');
      btn.disabled = true; btn.textContent = '⏳ Writing…';
      try {
        const g = await conn.describeGlobal();
        const objs = (g.sobjects || []).filter((o) => o.queryable && (o.custom || o.layoutable)).map((o) => o.name);
        // Field names for objects the request seems to mention, so the AI uses real API names.
        const words = want.toLowerCase();
        const named = objs.filter((o) => { const b = o.replace(/__c$/i, '').replace(/_/g, ' ').toLowerCase(); return words.includes(b) || words.includes(b + 's') || words.includes(b + 'es'); }).slice(0, 3);
        const fieldInfo = [];
        for (const o of named) { try { const d = await conn.describe(o); fieldInfo.push(`${o}: ${d.fields.map((f) => f.name + (f.type === 'reference' && f.relationshipName ? ` (→ ${f.relationshipName})` : '')).slice(0, 250).join(', ')}`); } catch (e) { /* skip */ } }
        body.closest('.modal').remove(); // the AI preview opens its own box
        const answer = await askClaude('You write Salesforce SOQL. Reply with one SOQL query only, in a ```sql code block, and nothing else. Use only the objects and fields listed. Add LIMIT 200 unless the user asks for all records.',
          `Request: ${want}\n\nObjects in this org: ${objs.slice(0, 600).join(', ')}\n\n${fieldInfo.length ? `Fields:\n${fieldInfo.join('\n')}` : ''}`, { maxTokens: 800 });
        const m = answer.match(/```(?:sql|soql)?\s*([\s\S]*?)```/i);
        const soqlText = (m ? m[1] : answer).trim();
        if (!/^\s*SELECT\s/i.test(soqlText)) throw new Error('The AI did not return a SELECT query. Try describing it differently.');
        q.value = soqlText;
        q.dispatchEvent(new Event('input'));
        toast('Query written. Check it, then press Run.', 'ok');
      } catch (e) { toast(e.message, 'bad'); btn.disabled = false; btn.textContent = 'Write query'; }
    });
  }

  // SOSL: FIND {term} IN ALL FIELDS RETURNING Account(Id, Name), Contact(Id, Name)
  async function runSosl(text) {
    out.innerHTML = spinner('Searching…');
    info.textContent = '';
    rtools.hidden = true; pager.hidden = true;
    const t0 = performance.now();
    try {
      const res = await conn.rest(`/search/?q=${encodeURIComponent(text)}`);
      const recs = (res && (res.searchRecords || res)) || [];
      addHistory(text, false, recs.length);
      lastQuery = text;
      lastRows = recs.map((r) => ({ Type: r.attributes && r.attributes.type, ...flattenRecord(r) }));
      lastCols = columnsOf(lastRows);
      lastMeta = recs.map((r) => ({ type: r.attributes && r.attributes.type, id: r.Id }));
      info.textContent = `${recs.length.toLocaleString()} records found · ${Math.round(performance.now() - t0)} ms`;
      if (!recs.length) { out.innerHTML = empty('Nothing found.'); return; }
      rtools.hidden = false;
      out.innerHTML = table(lastCols.map((c) => ({ key: c, label: c })), lastRows, { host: conn.host, maxRows: 2000 });
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  function drawEditBar() {
    ebar.hidden = !editMode && !lastSaved;
    $('[data-el="ecount"]', root).innerHTML = changes.size ? `<b>${changes.size}</b> change(s) in ${new Set([...changes.values()].map((c) => c.row)).size} record(s)` : 'No changes yet';
    $('[data-a="esave"]', root).disabled = !changes.size;
    $('[data-a="discard"]', root).disabled = !changes.size;
    $('[data-a="undo"]', root).hidden = !lastSaved;
  }
  async function toggleEdit(on) {
    if (!on) {
      if (changes.size && !confirm('Discard your unsaved changes?')) { edit.checked = true; return; }
      discard(); editMode = false; renderRows(); drawEditBar(); return;
    }
    const type = lastMeta[0] && lastMeta[0].type;
    const why = tooling.checked ? 'Tooling API results can\'t be edited here.'
      : !lastRows.length ? 'Run a query first.'
        : !type || !lastMeta.every((m) => m.id && m.type === type) ? 'Include Id in the SELECT (one object, no GROUP BY) to edit.' : '';
    if (why) { toast(why, 'info'); edit.checked = false; return; }
    try {
      const d = await conn.describe(type);
      editable = new Map(editableColumns(lastCols, d).map((f) => [lastCols.find((c) => c.toLowerCase() === f.name.toLowerCase()), f]));
    } catch (e) { toast(e.message, 'bad'); edit.checked = false; return; }
    if (!editable.size) { toast(`None of these columns can be edited on ${type}`, 'info'); edit.checked = false; return; }
    editMode = true; renderRows(); drawEditBar();
    toast(`${editable.size} column(s) can be edited (marked ✏️). Double-click a cell.`, 'ok');
  }
  function discard() {
    for (const ch of changes.values()) lastRows[ch.row][ch.field] = ch.old;
    changes = new Map(); rowErrors = new Map();
  }
  function startEdit(span) {
    const i = +span.dataset.r; const c = span.dataset.c;
    const f = editable.get(c);
    const r = lastRows[i];
    const cur = r[c];
    let inp;
    if (f.type === 'boolean') inp = `<select class="input sm"><option ${cur ? 'selected' : ''}>true</option><option ${!cur ? 'selected' : ''}>false</option></select>`;
    else if (f.type === 'picklist' && (f.picklistValues || []).length) inp = `<select class="input sm"><option value="">—</option>${f.picklistValues.filter((p) => p.active !== false).map((p) => `<option ${p.value === cur ? 'selected' : ''}>${esc(p.value)}</option>`).join('')}</select>`;
    else inp = `<input class="input sm" value="${esc(cur ?? '')}" placeholder="${esc(f.type)}">`;
    span.innerHTML = inp;
    const el = span.firstElementChild;
    el.focus(); if (el.select) el.select();
    let done = false;
    const finish = (keep) => {
      if (done) return; done = true;
      if (keep) {
        try {
          const value = coerce(el.value, f);
          const k = `${i}|${c}`;
          const prev = changes.has(k) ? changes.get(k).old : cur;
          if (value === prev || (value === null && (prev === null || prev === undefined || prev === ''))) changes.delete(k);
          else changes.set(k, { row: i, field: c, old: prev, value });
          r[c] = value; rowErrors.delete(k);
        } catch (err) { toast(`${c}: ${err.message}`, 'bad'); }
      }
      renderRows(); drawEditBar();
    };
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
    el.addEventListener('blur', () => finish(true));
    if (el.tagName === 'SELECT') el.addEventListener('change', () => finish(true));
  }
  function reviewAndSave() {
    if (!changes.size) return;
    const list = [...changes.values()];
    const prod = conn.isProduction;
    const body = modal(`Save ${list.length} change(s) to ${new Set(list.map((c) => c.row)).size} record(s)?`, `
      ${prod ? '<div class="card warn">🔴 This is a production org. These records will be updated for real.</div>' : ''}
      <div style="max-height:50vh;overflow:auto">${table([
    { key: 'id', label: 'Record', render: (c) => `<code>${esc(lastMeta[c.row].id)}</code>` }, { key: 'field', label: 'Field' },
    { key: 'old', label: 'Before', render: (c) => `<span class="muted">${esc(c.old ?? '—')}</span>` }, { key: 'value', label: 'After', render: (c) => `<b>${esc(c.value ?? '—')}</b>` },
  ], list)}</div>
      <div class="toolbar"><span class="grow"></span><button class="btn" data-x="no">Cancel</button><button class="btn primary" data-x="yes">💾 Save</button></div>`);
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-x]'); if (!b) return;
      body.closest('.modal').remove();
      if (b.dataset.x !== 'yes') return;
      await doSave(changes, false);
    });
  }
  async function doSave(set, isUndo) {
    if (conn.isProduction && !(await confirmWrite(conn, `${isUndo ? 'Put back' : 'Save'} ${set.size} field change(s) in PRODUCTION?`))) return;
    const upd = isUndo ? buildUndo(set, lastMeta) : buildUpdates(set, lastMeta);
    info.textContent = 'Saving…';
    try {
      const res = await saveUpdates(conn, upd);
      const okRows = new Set(res.filter((r) => r.ok).map((r) => r.row));
      const saved = new Map();
      for (const [k, ch] of set) {
        if (okRows.has(ch.row)) {
          saved.set(k, ch);
          if (isUndo) lastRows[ch.row][ch.field] = ch.old;
        } else {
          const r = res.find((x) => x.row === ch.row);
          rowErrors.set(k, (r && r.errors.join('; ')) || 'Not saved');
        }
      }
      if (isUndo) lastSaved = null;
      else { for (const k of saved.keys()) changes.delete(k); lastSaved = saved.size ? saved : lastSaved; }
      const bad = res.filter((r) => !r.ok).length;
      toast(bad ? `${res.length - bad} saved, ${bad} failed (hover the red cells for the reason)` : `${isUndo ? 'Undone' : 'Saved'}: ${res.length} record(s)`, bad ? 'bad' : 'ok');
      info.textContent = '';
    } catch (e) { toast(e.message, 'bad'); info.textContent = ''; }
    renderRows(); drawEditBar();
  }

  async function plan() {
    const text = q.value.trim();
    if (!text) return;
    out.innerHTML = spinner('Getting query plan…');
    try {
      const r = await conn.explainPlan(text);
      const plans = r.plans || [];
      if (!plans.length) { out.innerHTML = empty('No plan returned.'); return; }
      out.innerHTML = `<p class="note">Lower relative cost is better. Cost &gt; 1 means the query is not selective (may time out on large data).</p>` + table([
        { key: 'leadingOperationType', label: 'Operation' },
        { key: 'relativeCost', label: 'Relative cost', render: (p) => `<b class="${p.relativeCost > 1 ? 'err-n' : ''}">${esc(p.relativeCost)}</b>` },
        { key: 'cardinality', label: 'Cardinality' },
        { key: 'sobjectCardinality', label: 'Object rows' },
        { key: 'fields', label: 'Index fields', render: (p) => esc((p.fields || []).join(', ')) },
        { key: 'notes', label: 'Notes', render: (p) => esc((p.notes || []).map((n) => n.description).join(' | ')) },
      ], plans);
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const fileBase = () => {
    const m = lastQuery.match(/\bFROM\s+(\w+)/i);
    return `${m ? m[1] : 'query'}_${stamp()}`;
  };

  root.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'watch') { addWatch(); return; }
    if (act === 'orgdiff') { compareOrgs(); return; }
    if (act === 'run') { if (changes.size && !confirm('You have unsaved changes. Run the query anyway and lose them?')) return; run(); }
    if (act === 'esave') reviewAndSave();
    if (act === 'discard' && confirm('Discard all unsaved changes?')) { discard(); renderRows(); drawEditBar(); }
    if (act === 'undo' && lastSaved && (conn.isProduction || confirm(`Put back the old values of the last save (${lastSaved.size} change(s))?`))) doSave(lastSaved, true);
    if (act === 'plan') plan();
    if (act === 'toexport') { if (tooling.checked) toast('Data Export uses the normal API: untick Tooling API first.', 'bad'); else if (q.value.trim()) ctx.go('export', { query: q.value.trim() }); }
    if (act === 'aiq') aiQuery();
    if (act === 'builder') {
      const from = (q.value.match(/\bFROM\s+([A-Za-z0-9_]+)/i) || [])[1] || '';
      import('./soqlbuilder.js').then(({ openBuilder }) => openBuilder(conn, (text, go) => { q.value = text; q.dispatchEvent(new Event('input')); if (go) run(); }, { object: from, query: q.value }));
    }
    if (act === 'fmt') { q.value = formatSoql(q.value); q.dispatchEvent(new Event('input')); }
    if (act === 'stats') return openStats();
    if (act === 'csv' || act === 'xlsx') exportRows(act);
    if (act === 'stopx') running?.abort();
    if (act === 'copyxl') { copyText(toTSV(lastCols, visibleRows())); toast('Copied. Paste into Excel', 'ok'); }
    if (act === 'copycsv') copyText(toCSV(lastCols, visibleRows()).replace(/^﻿/, ''));
    if (act === 'copyjson') copyText(JSON.stringify(visibleRows(), null, 2));
    if (act === 'delrows') deleteRows();
    if (act === 'save') {
      if (!q.value.trim()) return toast('Write a query first', 'info');
      const it = editingId && (await load('soqlSaved', [])).find((x) => x.id === editingId);
      saveForm({ ...(it || {}), q: q.value.trim(), tooling: tooling.checked, fromEditor: true });
    }
    if (act === 'lib') openLibrary();
    if (act === 'unedit') { editingId = null; refreshLists(); }
  });

  root.addEventListener('change', async (ev) => {
    const el = ev.target;
    if (el.matches('[data-el="tpl"]') && el.value !== '') {
      const t = TEMPLATES[Number(el.value)];
      q.value = t[1]; tooling.checked = t[2]; allChk.checked = false; el.value = '';
    }
    if (el.matches('[data-el="hist"]') && el.value !== '') {
      const h = (await load('soqlHistory', []))[Number(el.value)];
      if (h) { q.value = h.q; tooling.checked = !!h.tooling; }
      el.value = '';
    }
    if (el.matches('[data-el="saved"]') && el.value !== '') {
      let sv = await load('soqlSaved', []);
      if (sv.some((x) => !x.id)) { sv = withIds(sv); await save('soqlSaved', sv); }
      const s = sv[Number(el.value)];
      if (s) { q.value = s.q; tooling.checked = !!s.tooling; editingId = s.id; refreshLists(); }
      el.value = '';
    }
    if (el === tooling && tooling.checked) allChk.checked = false;
    if (el === allChk && allChk.checked) tooling.checked = false;
  });

  attachSuggest(q, { lang: () => 'soql', conn: () => conn, tooling: () => tooling.checked });
  q.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = q.selectionStart;
      q.setRangeText('  ', s, q.selectionEnd, 'end');
    }
  });
  filter.addEventListener('input', debounce(renderRows, 200));
  out.addEventListener('dblclick', (e) => {
    const ec = e.target.closest('.ecell');
    if (ec && editMode) { if (!ec.querySelector('input,select')) startEdit(ec); return; }
    const td = e.target.closest('td');
    if (td) copyText(td.innerText);
  });

  refreshLists();
  return {
    receive({ query, isTooling, autorun }) {
      if (q.value.trim() && q.value.trim() !== query.trim()) { qt.tabs[qt.cur].q = q.value; qt.tabs.push({ name: `Query ${qt.tabs.length + 1}`, q: '' }); switchTab(qt.tabs.length - 1); }
      q.value = query;
      tooling.checked = !!isTooling;
      allChk.checked = false;
      if (autorun) run();
    },
  };
}
