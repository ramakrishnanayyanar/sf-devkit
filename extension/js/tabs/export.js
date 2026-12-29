import { $, esc, flattenRecord, columnsOf, toCSV, download, stamp, spinner, errorBox, table, debounce, toast, load, save, copyText, modal } from '../util.js';
import { downloadXlsx, toTSV } from '../xlsx.js';
import { OPS, condition, composeWhere, readable } from '../exportui.js';
import { attachSuggest } from '../suggest.js';
import { countQuery, exportPlan, selectFieldCount } from '../bulkquery.js';
import { deleteWithDialog } from '../massdelete-ui.js';
import { progressCard, fmtSecs, saveBulkCsv } from '../progresscard.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let fields = [];
  root.innerHTML = `
    <div class="pane-head"><h2>📤 Data Export</h2><p class="sub">Pick an object and fields, add filters, and export to Excel or CSV. Field names are suggested as you type (Ctrl+Space). Handles large exports with paging.</p></div>
    <div class="card ex-top">
      <div class="ex-r1">
        <label class="ex-lbl"><span><b class="ex-n">1</b> Object</span><input class="input" list="ex-objs" data-el="objq" placeholder="Search objects… (e.g. Account)"></label><datalist id="ex-objs"></datalist>
        <select data-el="obj" hidden><option value=""></option></select>
        <select data-el="lv" class="input" hidden title="Use the filters and columns of one of this object's list views"><option value="">📋 From a list view…</option></select>
        <div class="row ex-saved"><select data-el="saved" class="grow"><option value="">⭐ Saved exports…</option></select><button class="btn sm" data-a="savex" title="Save this export">⭐</button><button class="btn sm ghost" data-a="delx" title="Delete saved export">🗑</button><button class="btn sm ghost" data-a="schedx" title="Run the chosen saved export by itself every day or week">⏰</button></div>
      </div>
      <div class="ex-lbl"><span><b class="ex-n">2</b> Fields</span> <span class="muted mini" data-el="fcount"></span>
        <span class="ex-seg" role="group" aria-label="Quick pick"><button data-a="all">All</button><button data-a="custom">Custom</button><button data-a="standard">Standard</button><button data-a="common">Common</button><button data-a="none">Clear</button></span></div>
      <div class="ex-pick">
        <div class="ex-chips" data-el="chips"><input class="ex-fin" data-el="ff" placeholder="Type to add fields (name or label)… ↓ to browse" autocomplete="off" aria-label="Add fields"></div>
        <div class="ex-dd" data-el="flist" hidden></div>
      </div>
      <div class="main-col">
        <div class="ex-lbl"><span><b class="ex-n">3</b> Filter <span class="muted mini">(optional)</span></span></div>
        <div class="ex-fb">
          <input class="input" list="ex-fbf" data-el="fbf" placeholder="Field" aria-label="Filter field"><datalist id="ex-fbf"></datalist>
          <select class="input" data-el="fbo" aria-label="Operator">${OPS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
          <input class="input" data-el="fbv" list="ex-fbvl" placeholder="Value" aria-label="Value"><datalist id="ex-fbvl"></datalist>
          <button class="btn" data-a="fbadd">＋ Add filter</button>
        </div>
        <div class="ex-flt" data-el="flt"></div>
        <div class="form-grid">
          <label class="wide">WHERE <span class="muted mini">(built from the filters above, or type your own)</span> <input class="input" data-el="where" placeholder="CreatedDate = LAST_N_DAYS:30 AND Industry = 'Banking'"></label>
          <label>ORDER BY <input class="input" data-el="order" placeholder="CreatedDate DESC"></label>
          <label>LIMIT <input class="input" data-el="limit" type="number" min="1" placeholder="(none)"></label>
          <label class="chk"><input type="checkbox" data-el="deleted"> Include deleted / archived</label>
        </div>
        <div class="ex-lbl"><span><b class="ex-n">4</b> Run &amp; export <span class="muted mini">(the query below is built for you; you can edit it)</span></span></div>
        <textarea class="code" rows="3" data-el="soql" spellcheck="false"></textarea>
        <div class="toolbar ex-tb">
          <button class="btn primary" data-a="show" title="Run the query and show the rows here (up to 2,000), then export them (Ctrl/⌘ + Enter)">▶ Run</button>
          <span class="ex-sep" aria-hidden="true"></span>
          <span class="muted mini">Export all rows:</span>
          <button class="btn" data-a="xlsx">⬇ Excel</button>
          <button class="btn" data-a="export">⬇ CSV</button>
          <button class="btn" data-a="bulk" title="For big exports (tens of thousands of rows or hundreds of fields): Salesforce builds the CSV with the Bulk API 2.0 and it is written straight to a file. Few API calls, no field limit.">⚡ Bulk CSV</button>
          <details class="ex-more"><summary class="btn">More ▾</summary><div class="ex-menu">
            <button class="btn ghost" data-a="copyxl" title="Copy the rows as cells for pasting into Excel">📋 Copy for Excel</button>
            <button class="btn ghost" data-a="preview">👁 Preview 20 rows</button>
            <button class="btn ghost" data-a="tosoql">🔎 Open in SOQL tab</button>
            <button class="btn ghost danger" data-a="delmatch" title="Delete every record this query matches (WHERE and LIMIT apply). Asks for the org name first.">🗑 Delete matching records…</button>
          </div></details>
          <span class="muted" data-el="info"></span>
        </div>
        <div class="muted mini" data-el="limitnote"></div>
      </div>
    </div>
    <div data-el="out"></div>
    <h3 data-el="ptitle">Preview</h3>
    <div data-el="preview" class="ex-res"><p class="muted">Pick an object to see the first rows here.</p></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const COMMON = ['Id', 'Name', 'OwnerId', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'RecordTypeId'];
  // Bulk field choices add LIMIT 200 when the LIMIT box is empty, so a wide query stays small.
  const BULK_LIMIT = 200;

  let objects = [];
  conn.describeGlobal().then((g) => {
    objects = g.sobjects.filter((o) => o.queryable).sort((a, b) => a.label.localeCompare(b.label));
    $('#ex-objs', root).innerHTML = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch((e) => { el('out').innerHTML = errorBox(e); });
  // object box: accepts API name or label
  function pickObject(v) {
    const k = String(v || '').trim().toLowerCase();
    const o = objects.find((x) => x.name.toLowerCase() === k) || objects.find((x) => x.label.toLowerCase() === k);
    if (!o) return false;
    el('objq').value = o.name;
    if (el('obj').value === o.name) return true;
    el('obj').innerHTML = `<option value="${esc(o.name)}">${esc(o.name)}</option>`;
    el('obj').value = o.name;
    el('obj').dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  el('objq').addEventListener('change', () => { if (!pickObject(el('objq').value)) toast('Pick an object from the list', 'info'); });
  // autocomplete: SOQL box + WHERE / ORDER BY boxes know the chosen object
  const sgOpts = { lang: () => 'soql', conn: () => conn };
  const sgs = [
    attachSuggest(el('soql'), sgOpts),
    attachSuggest(el('where'), { ...sgOpts, before: () => `SELECT Id FROM ${el('obj').value || 'Account'} WHERE ` }),
    attachSuggest(el('order'), { ...sgOpts, before: () => `SELECT Id FROM ${el('obj').value || 'Account'} ORDER BY ` }),
  ];
  // saved exports
  async function applySaved(x) {
    if (!pickObject(x.object)) { toast(`${x.object} is not in this org`, 'info'); return false; }
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 50 && !fields.length; i++) await new Promise((r) => setTimeout(r, 100));
    fields.forEach((f) => { f._on = x.fields.includes(f.name); });
    el('where').value = x.where || ''; el('order').value = x.order || ''; el('limit').value = x.limit || '';
    drawFields(); buildSoql();
    return true;
  }
  // ⏰ Scheduled exports: the background opens this page in a hidden tab when one is due (see background.js).
  async function scheduleDialog() {
    const list = await load('exportSaved', []);
    const x = list[+el('saved').value];
    const sch = await load('exportSchedules', []);
    const body = modal('⏰ Scheduled exports', `${x ? `<p>Run <b>${esc(x.name)}</b> (${esc(x.object)}) by itself in ${esc(conn.org?.Name || conn.host)}:</p>
      <div class="form-grid"><label>Every <select data-k="h"><option value="24">day</option><option value="168">week</option></select></label><label>File <select data-k="f"><option value="csv">CSV</option><option value="xlsx">Excel</option></select></label></div>
      <div class="toolbar"><button class="btn primary" data-k="add">⏰ Schedule</button></div>` : '<p class="muted">Choose a saved export first (⭐ Saved exports…), then click ⏰.</p>'}
      <p class="muted mini">When an export is due and Chrome is open with you logged in to the org, SF DevKit opens a background tab, saves the file to your Downloads folder and closes the tab. If you are not logged in, it waits for the next check (every 30 minutes).</p>
      <h4>Scheduled</h4><div data-k="list"></div>`);
    const k = (n) => body.querySelector(`[data-k="${n}"]`);
    const draw = (l) => { k('list').innerHTML = l.length ? `<ul class="imp-hl">${l.map((s, i) => `<li><b>${esc(s.name)}</b> · every ${s.hours >= 168 ? 'week' : 'day'} · ${s.format.toUpperCase()} · <span class="muted">${esc(s.org)}${s.ranAt ? ` · last ${new Date(s.ranAt).toLocaleString()}` : ' · not run yet'}</span>${s.error ? ` <span class="bad-t">${esc(s.error)}</span>` : ''} <button class="btn sm ghost" data-del="${i}">🗑</button></li>`).join('')}</ul>` : '<span class="muted">None.</span>'; };
    draw(sch);
    if (x) k('add').onclick = async () => {
      const l = await load('exportSchedules', []);
      l.push({ id: `${Date.now().toString(36)}`, name: x.name, host: conn.host, org: conn.org?.Name || conn.host, hours: +k('h').value, format: k('f').value, ranAt: 0 });
      await save('exportSchedules', l); draw(l); toast(`${x.name} scheduled`, 'ok');
    };
    body.addEventListener('click', async (e) => { const d = e.target.closest('[data-del]'); if (!d) return; const l = await load('exportSchedules', []); l.splice(+d.dataset.del, 1); await save('exportSchedules', l); draw(l); });
  }
  async function runScheduled(id) {
    const s = (await load('exportSchedules', [])).find((x) => x.id === id);
    const x = s && (await load('exportSaved', [])).find((y) => y.name === s.name);
    if (!s || !x) { el('out').innerHTML = errorBox('This scheduled export no longer exists.'); return; }
    if (s.host !== conn.host) { el('out').innerHTML = errorBox(`This export is for ${s.org}; log in there.`); return; }
    if (!(await applySaved(x))) return;
    await run(s.format === 'xlsx' ? 'xlsx' : 'csv', true);
    setTimeout(() => window.close(), 5000); // opened by the schedule: close once the file is saved
  }
  async function drawSaved() {
    const list = await load('exportSaved', []);
    el('saved').innerHTML = '<option value="">⭐ Saved exports…</option>' + list.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('');
  }
  drawSaved();
  el('saved').addEventListener('change', async () => {
    const list = await load('exportSaved', []);
    const x = list[+el('saved').value];
    if (!x) return;
    if (!(await applySaved(x))) return;
    // A saved export is usually re-run as is: offer the one-click file.
    el('out').innerHTML = `<div class="card ex-prog"><b>⭐ ${esc(x.name)}</b> loaded <span class="muted mini">(${x.fields.length} fields${x.where ? ', with filters' : ''})</span>
      <div class="toolbar"><button class="btn primary sm" data-a="bulk">⚡ Run it now as Bulk CSV</button><button class="btn sm" data-a="export">⬇ CSV</button><button class="btn sm" data-a="xlsx">⬇ Excel</button></div></div>`;
  });

  // Field picker: chosen fields as chips, a search box that drops down the matching fields (fine for objects with 700+ fields).
  const DD_MAX = 200, CHIP_MAX = 40;
  let ddOpen = false, chipsAll = false;
  const matches = () => { const q = el('ff').value.trim().toLowerCase(); return fields.filter((f) => !q || f.name.toLowerCase().includes(q) || f.label.toLowerCase().includes(q)); };
  function drawFields() {
    const on = fields.filter((f) => f._on);
    const shown = chipsAll ? on : on.slice(0, CHIP_MAX);
    const box = el('chips'), input = el('ff');
    box.querySelectorAll('.ex-chip, .ex-chipmore').forEach((c) => c.remove());
    input.insertAdjacentHTML('beforebegin', shown.map((f) => `<span class="ex-chip" title="${esc(f.label)} · ${esc(f.type)}">${esc(f.name)}<button data-unf="${esc(f.name)}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join('')
      + (on.length > shown.length ? `<button class="ex-chipmore" data-a="chipsall">+${on.length - shown.length} more</button>` : ''));
    input.placeholder = on.length ? 'Add more fields…' : 'Type to add fields (name or label)… ↓ to browse';
    countFields();
    const dd = el('flist');
    dd.hidden = !ddOpen || !fields.length;
    if (dd.hidden) return;
    const m = matches(), q = el('ff').value.trim();
    const off = m.filter((f) => !f._on).length;
    dd.innerHTML = `<div class="ex-ddh"><span class="muted mini">${m.length.toLocaleString()} field${m.length === 1 ? '' : 's'}${q ? ` match “${esc(q)}”` : ''}${m.length > DD_MAX ? ` · first ${DD_MAX} shown, type to narrow` : ''}</span>
        ${q && off ? `<button class="btn sm" data-a="addmatch">＋ Add all ${off.toLocaleString()}</button>` : ''}<button class="btn sm ghost" data-a="ddclose">Done</button></div>`
      + (m.slice(0, DD_MAX).map((f) => `<label class="oitem frow${f._on ? ' on' : ''}" title="${esc(f.label)} · ${esc(f.name)} · ${esc(f.type)}"><input type="checkbox" data-f="${esc(f.name)}" ${f._on ? 'checked' : ''}><span class="fl">${esc(f.label)}</span><small>${esc(f.name)}</small><em>${esc(f.type)}</em></label>`).join('') || '<p class="muted mini" style="padding:8px">No field matches.</p>');
  }
  const openDd = (v = true) => { if (ddOpen !== v) { ddOpen = v; drawFields(); } };
  el('ff').addEventListener('focus', () => openDd(true));
  el('ff').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { openDd(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); openDd(true); el('flist').querySelector('input')?.focus(); return; }
    if (e.key === 'Enter') { e.preventDefault(); const f = matches().find((x) => !x._on); if (f) { f._on = true; el('ff').value = ''; drawFields(); buildSoql(); } return; }
    if (e.key === 'Backspace' && !el('ff').value) { const on = fields.filter((f) => f._on); const last = on[on.length - 1]; if (last) { last._on = false; drawFields(); buildSoql(); } }
  });
  el('chips').addEventListener('click', (e) => { if (e.target === el('chips')) el('ff').focus(); });
  document.addEventListener('pointerdown', (e) => { if (ddOpen && root.isConnected && !e.target.closest?.('.ex-pick')) openDd(false); });
  // ---------- Filters: a numbered list, joined with AND, OR or custom logic ----------
  let filters = [], logic = 'AND', custom = '';
  const opLabel = Object.fromEntries(OPS);
  function drawFilters() {
    const box = el('flt');
    if (!filters.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="ex-fl2">${filters.map((f, i) => `<div class="ex-frow"><b class="ex-fi">${i + 1}</b><span>${f.raw ? `<span class="muted">Typed:</span> <code>${esc(f.text)}</code>` : `<b>${esc(f.label)}</b> <span class="muted">${esc(opLabel[f.op])}</span> ${f.value !== '' ? `<code>${esc(f.value)}</code>` : ''}`}</span><button class="btn sm ghost" data-frm="${i}" aria-label="Remove filter ${i + 1}">✕</button></div>`).join('')}</div>
      ${filters.length > 1 ? `<div class="ex-logic"><span class="muted mini">Match</span><span class="ex-seg" role="group" aria-label="Filter logic">${[['AND', 'All (AND)'], ['OR', 'Any (OR)'], ['CUSTOM', 'Custom logic']].map(([v, l]) => `<button data-logic="${v}" class="${logic === v ? 'on' : ''}" aria-pressed="${logic === v}">${l}</button>`).join('')}</span>
        ${logic === 'CUSTOM' ? `<input class="input" data-el="logic" value="${esc(custom)}" placeholder="e.g. 1 AND (2 OR 3)" aria-label="Custom filter logic">` : ''}<button class="btn sm ghost" data-a="fclear">Remove all</button></div>` : ''}
      <div class="mini bad-t" data-el="ferr"></div>`;
  }
  function applyFilters() {
    try { el('where').value = composeWhere(filters.map((f) => f.text), logic, custom); const e = el('ferr'); if (e) e.textContent = ''; buildSoql(); }
    catch (err) { const e = el('ferr'); if (e) e.textContent = `⚠ ${err.message}`; }
  }
  const setValueHints = () => {
    const f = fields.find((x) => x.name.toLowerCase() === el('fbf').value.trim().toLowerCase());
    const vals = f ? (f.type === 'boolean' ? ['true', 'false'] : f.picks || []) : [];
    $('#ex-fbvl', root).innerHTML = vals.slice(0, 500).map((v) => `<option value="${esc(v)}">`).join('');
    el('fbv').placeholder = f ? ({ date: '2026-01-31 or TODAY', datetime: 'LAST_N_DAYS:30, TODAY, 2026-01-31T00:00:00Z', boolean: 'true or false' }[f.type] || (vals.length ? 'Pick or type a value' : 'Value')) : 'Value';
  };
  el('fbf').addEventListener('input', setValueHints);
  el('fbo').addEventListener('change', () => { const none = ['blank', 'notblank'].includes(el('fbo').value); el('fbv').disabled = none; if (none) el('fbv').value = ''; });
  el('fbv').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); root.querySelector('[data-a="fbadd"]').click(); } });
  el('where').addEventListener('input', () => { if (filters.length) { filters = []; drawFilters(); toast('WHERE edited by hand: the filter list was cleared', 'info'); } });
  const fillFilterFields = () => { $('#ex-fbf', root).innerHTML = fields.filter((f) => f.filterable !== false).map((f) => `<option value="${esc(f.name)}">${esc(f.label)} · ${esc(f.type)}</option>`).join(''); };
  const countFields = () => { const n = fields.filter((f) => f._on).length; el('fcount').textContent = fields.length ? `${n} of ${fields.length.toLocaleString()} chosen` : ''; };
  // List views of the chosen object (not every object has them).
  async function loadListViews(obj) {
    const sel = el('lv');
    sel.hidden = true;
    if (!/^\w+$/.test(obj || '')) return;
    try {
      const r = await conn.rest(`/sobjects/${obj}/listviews`);
      const lvs = (r && r.listviews) || [];
      if (!lvs.length) return;
      sel.innerHTML = '<option value="">📋 From a list view…</option>' + lvs.map((v) => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
      sel.hidden = false;
    } catch (e) { /* object has no list views */ }
  }

  function buildSoql() {
    const obj = el('obj').value;
    if (!obj) return '';
    const sel = fields.filter((f) => f._on).map((f) => f.name);
    let s = `SELECT ${(sel.length ? sel : ['Id']).join(', ')}\nFROM ${obj}`;
    if (el('where').value.trim()) s += `\nWHERE ${el('where').value.trim()}`;
    if (el('order').value.trim()) s += `\nORDER BY ${el('order').value.trim()}`;
    if (el('limit').value) s += `\nLIMIT ${Number(el('limit').value)}`;
    el('soql').value = s;
    autoPreview();
    return s;
  }
  // Preview table refreshes itself (20 rows) a moment after the query changes.
  const autoPreview = debounce(() => { if (showing || (shown && shown.soql === el('soql').value.trim())) return; if (el('obj').value && fields.some((f) => f._on)) { el('ptitle').textContent = 'Preview'; run('preview'); } }, 700);

  const SHOW_MAX = 2000;
  let shown = null; // rows from the last ▶ Run: exported without asking Salesforce again when they are all the rows
  let showing = false;
  const filterError = () => { const e = el('ferr'); if (e && e.textContent) { toast('Fix the filter logic first', 'bad'); e.scrollIntoView({ block: 'center' }); return true; } return false; };
  async function showRun() {
    if (filterError()) return;
    const soql = el('soql').value.trim() || buildSoql();
    if (!soql) { toast('Choose an object', 'info'); return; }
    el('ptitle').textContent = 'Result';
    showing = true;
    el('preview').innerHTML = spinner('Running…');
    const t0 = performance.now();
    try {
      const res = await conn.query(soql, { all: el('deleted').checked, max: SHOW_MAX });
      const rows = res.records.map((x) => flattenRecord(x));
      const cols = columnsOf(rows);
      shown = { soql, rows, cols, total: res.totalSize };
      const all = rows.length >= res.totalSize;
      el('preview').innerHTML = `<div class="toolbar"><b>${res.totalSize.toLocaleString()} row(s)</b><span class="muted mini">${all ? '' : `first ${rows.length.toLocaleString()} shown · `}${Math.round(performance.now() - t0)} ms</span><span class="grow"></span>
        ${rows.length ? `<button class="btn sm primary" data-a="sxlsx">⬇ Excel</button><button class="btn sm" data-a="scsv">⬇ CSV</button><button class="btn sm" data-a="scopy">📋 Copy for Excel</button>` : ''}</div>
        ${all ? '' : `<p class="muted mini">These buttons export the ${rows.length.toLocaleString()} rows shown. For all ${res.totalSize.toLocaleString()} rows use ⬇ Export Excel / CSV or ⚡ Bulk CSV above.</p>`}
        ${rows.length ? table(cols.map((c) => ({ key: c, label: c })), rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, readable(v)]))), { host: conn.host, maxRows: SHOW_MAX }) : '<p class="muted">No rows match.</p>'}`;
    } catch (e) { shown = null; el('preview').innerHTML = errorBox(e); } finally { showing = false; }
  }
  async function exportShown(kind) {
    if (!shown) return;
    const objName = el('obj').value || (shown.soql.match(/\bFROM\s+(\w+)/i) || [])[1] || 'export';
    const base = `${objName}_${stamp()}`;
    if (kind === 'xlsx') downloadXlsx(base + '.xlsx', shown.cols, shown.rows, objName);
    else if (kind === 'copy') { await copyText(toTSV(shown.cols, shown.rows)); toast('Copied. Paste into Excel', 'ok'); return; }
    else download(base + '.csv', toCSV(shown.cols, shown.rows));
    toast(`Exported ${shown.rows.length.toLocaleString()} rows`, 'ok');
  }
  el('soql').addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); showRun(); } });

  async function run(mode, force = false) {
    if (mode !== 'preview' && filterError()) return;
    const preview = mode === 'preview';
    const soql = el('soql').value.trim() || buildSoql();
    if (!soql) { toast('Choose an object', 'info'); return; }
    if (!preview && running) return busy();
    // Pick the fastest way: big CSV exports go through the Bulk API; huge Excel files cannot be built in the browser.
    if (!preview && mode !== 'copy' && !force) {
      const c = countQuery(soql);
      let n = null;
      if (c) {
        // Counting a big table can take a while: show it, and block other clicks until it is done.
        const ctl = running = new AbortController();
        el('out').innerHTML = `<div class="card ex-prog"><div class="toolbar"><b>⏳ Counting matching rows…</b><span class="grow"></span><button class="btn sm" data-a="stopx">⏹ Stop</button></div><div class="ex-bar ind"><span style="width:30%"></span></div><div class="muted mini">To pick the fastest way to export. Big tables can take up to a minute.</div></div>`;
        try { n = (await conn.query(c.soql, { all: el('deleted').checked, signal: ctl.signal })).totalSize; if (c.limit) n = Math.min(n, c.limit); }
        catch (e) { if (ctl.signal.aborted) { el('out').innerHTML = '<div class="note">⏹ Stopped.</div>'; running = null; return; } n = null; }
        running = null;
        lastCount = n;
      }
      const wide = encodeURIComponent(soql).length > 12000;
      const nf = selectFieldCount(soql);
      const plan = c ? exportPlan(n, nf, mode, wide) : { way: 'normal' };
      const size = n === null ? '' : `${n.toLocaleString()} rows × ${nf.toLocaleString()} fields = ${plan.cells.toLocaleString()} cells (about ${plan.heapMb >= 1024 ? (plan.heapMb / 1024).toFixed(1) + ' GB' : plan.heapMb.toLocaleString() + ' MB'} of browser memory to load)`;
      // The save dialog needs a fresh click, so offer the Bulk export as a button instead of starting it here.
      if (plan.way === 'toobig') {
        el('out').innerHTML = `<div class="card ex-prog"><b>❌ Too big to ${mode === 'xlsx' ? 'build as an Excel file' : 'load'} in the browser</b>
          <p class="mini">${esc(size)}. ${mode === 'xlsx' ? 'An Excel file built in the browser stops working well above about 5 million cells' : 'A browser tab runs out of memory at about 2–4 GB'}, so the export would freeze or crash the tab.</p>
          <p class="mini">💡 Use <b>⚡ Bulk CSV</b>: Salesforce builds the file and it is saved straight to disk, so size does not matter (Excel opens CSV files). Or pick fewer fields, add a WHERE filter or a LIMIT.</p>
          <div class="toolbar"><button class="btn primary" data-a="bulk">⚡ Export CSV with Bulk API</button></div></div>`;
        return;
      }
      if (plan.way === 'bulk') {
        el('out').innerHTML = `<div class="card ex-prog"><b>⚡ ${n.toLocaleString()} rows: use the Bulk API</b>
          <p class="mini">${esc(size)}. ${mode === 'xlsx' ? 'That is too much for an Excel file built in the browser. ' : ''}Salesforce builds the CSV on its side and it is saved straight to a file: much faster, few API calls, and Excel opens CSV files.</p>
          <div class="toolbar"><button class="btn primary" data-a="bulk">⚡ Export CSV with Bulk API</button>${mode === 'csv' ? '<button class="btn sm ghost" data-a="slowcsv">Export the normal way anyway</button>' : ''}</div></div>`;
        return;
      }
    }
    const t0 = performance.now();
    let ctl = null;
    if (preview) el('preview').innerHTML = spinner('Loading preview…');
    else { ctl = running = new AbortController(); progress({ stage: 'start' }, t0); }
    try {
      const q = preview && !/\blimit\b/i.test(soql) ? soql + ' LIMIT 20' : soql;
      const res = await conn.query(q, { all: el('deleted').checked, max: preview ? 20 : 1_000_000, signal: ctl && ctl.signal,
        onProgress: (n, t, step) => { if (!preview) progress(step ? { stage: 'fields', n, t, ...step } : { stage: 'rows', n, t }, t0); } });
      if (!preview) progress({ stage: 'file', n: res.records.length, t: res.totalSize }, t0);
      await new Promise((r) => setTimeout(r, 30)); // let the "Building the file" step paint before the heavy work
      const rows = res.records.map((r) => flattenRecord(r));
      const cols = columnsOf(rows);
      el('info').textContent = `${rows.length.toLocaleString()} rows · ${Math.round(performance.now() - t0)} ms`;
      if (preview) { el('preview').innerHTML = `<div class="muted mini">First ${rows.length} rows · ${Math.round(performance.now() - t0)} ms</div>${table(cols.map((c) => ({ key: c, label: c })), rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, readable(v)]))), { host: conn.host })}`; el('info').textContent = ''; return; }
      const base = `${el('obj').value || 'export'}_${stamp()}`;
      if (mode === 'xlsx') downloadXlsx(base + '.xlsx', cols, rows, el('obj').value || 'Export');
      else if (mode === 'copy') { await copyText(toTSV(cols, rows)); toast('Copied. Paste into Excel', 'ok'); }
      else download(base + '.csv', toCSV(cols, rows));
      const secs = (performance.now() - t0) / 1000;
      el('out').innerHTML = `<div class="ok-box ex-done">✅ <b>${mode === 'copy' ? 'Copied' : 'Exported'} ${rows.length.toLocaleString()} rows × ${cols.length} columns</b>${mode === 'copy' ? '' : ` to <code>${esc(base)}.${mode === 'xlsx' ? 'xlsx' : 'csv'}</code>`} in ${fmtSecs(secs)}${res.totalSize > rows.length ? ` <span class="muted">(${res.totalSize.toLocaleString()} match; the export stops at ${rows.length.toLocaleString()})</span>` : ''}.</div>`;
      el('info').textContent = '';
    } catch (e) {
      if (preview) el('preview').innerHTML = errorBox(e);
      else if (e.message === 'Stopped') el('out').innerHTML = '<div class="note">⏹ Export stopped. Nothing was downloaded.</div>';
      // Out of browser memory shows up as RangeError (string or array too long) or a generic allocation failure.
      else if (e instanceof RangeError || /allocation|out of memory|invalid (string|array) length/i.test(e.message)) el('out').innerHTML = `<div class="card ex-prog"><b>❌ The browser ran out of memory</b><p class="mini">This export is too big to hold in the browser (${esc(e.message)}). Use <b>⚡ Bulk CSV</b>, or pick fewer fields, add a WHERE filter or a LIMIT.</p><div class="toolbar"><button class="btn primary" data-a="bulk">⚡ Export CSV with Bulk API</button></div></div>`;
      else el('out').innerHTML = errorBox(e);
    } finally { if (!preview) running = null; }
  }

  // ⚡ Bulk API 2.0 export: written straight to a file where the browser allows it (Chrome/Edge), else gathered and downloaded at the end.
  async function bulkExport() {
    if (running) return busy();
    const soql = (el('soql').value.trim() || buildSoql()).replace(/\s+/g, ' ');
    if (!soql) { toast('Choose an object', 'info'); return; }
    if (/\(\s*select\b/i.test(soql)) { toast('Bulk export cannot run subqueries. Remove the (SELECT …) part.', 'bad'); return; }
    const name = `${el('obj').value || (soql.match(/\bFROM\s+(\w+)/i) || [])[1] || 'export'}_${stamp()}.csv`;
    const t0 = performance.now();
    const ctl = running = new AbortController(); progress.reset();
    progress({ stage: 'start' }, t0);
    try {
      const r = await saveBulkCsv(conn, soql, name, { all: el('deleted').checked, signal: ctl.signal, onStatus: (st) => progress({ ...st, expect: lastCount }, t0) });
      if (!r) { el('out').innerHTML = ''; return; }
      if (!r.rows) { el('out').innerHTML = `<div class="note">The Bulk job finished with 0 rows: no records match this query. <span class="muted">Job ${esc(r.jobId)}</span></div>`; return; }
      el('out').innerHTML = `<div class="ok-box ex-done">✅ <b>Exported ${r.rows.toLocaleString()} rows</b> to <code>${esc(name)}</code> with the Bulk API in ${fmtSecs((performance.now() - t0) / 1000)}. <span class="muted">Job ${esc(r.jobId)}</span></div>`;
    } catch (e) {
      el('out').innerHTML = e.message === 'Stopped' ? '<div class="note">⏹ Export stopped and the Salesforce job was aborted. Nothing was saved.</div>' : errorBox(e);
    } finally { running = null; }
  }

  // 🗑 Delete every record the query matches.
  async function deleteMatching() {
    if (running) return busy();
    const soql = el('soql').value.trim() || buildSoql();
    const c = soql && countQuery(soql);
    if (!c) { toast('Choose an object (queries with subqueries or GROUP BY cannot be used to delete)', 'info'); return; }
    el('out').innerHTML = spinner('Counting matching records…');
    try {
      let n = (await conn.query(c.soql)).totalSize; if (c.limit) n = Math.min(n, c.limit);
      if (!n) { el('out').innerHTML = '<div class="note">No records match.</div>'; return; }
      // shortcut: REST deletes up to 50,000 rows here; bigger deletes go through Data Import (Bulk API).
      if (n > 50000) { el('out').innerHTML = `<div class="note">${n.toLocaleString()} records match. For more than 50,000, export the Ids and use <b>Data Import → Delete</b> (it switches to the Bulk API), or add a LIMIT.</div>`; return; }
      el('out').innerHTML = spinner(`Reading ${n.toLocaleString()} Ids…`);
      const ids = (await conn.query(c.idSoql, { max: 50000 })).records.map((r) => r.Id).slice(0, n);
      el('out').innerHTML = '';
      const r = await deleteWithDialog(conn, ids, c.object);
      if (r) el('out').innerHTML = `<div class="${r.errors.length ? 'error-box' : 'ok-box'}">🗑 ${r.ok.toLocaleString()} ${esc(c.object)} record(s) deleted${r.errors.length ? `, ${r.errors.length.toLocaleString()} failed (details in the dialog)` : ''}.</div>`;
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  // Export progress card: step, bar, rows, speed, time left, Stop.
  let running = null;
  let lastCount = null; // rows the last count found, shown while a Bulk job runs
  // Only one export at a time: say so instead of ignoring the click.
  const busy = () => toast('An export is still running. Wait for it, or press ⏹ Stop first.', 'info');
  const card = progressCard();
  function progress(p, t0) { el('out').innerHTML = card(p, t0); el('info').textContent = ''; }
  progress.reset = () => card.reset();

  root.addEventListener('change', async (e) => {
    if (e.target.matches('[data-el="obj"]')) {
      fields = [];
      el('flist').innerHTML = spinner();
      try {
        const d = await conn.describe(e.target.value);
        fields = d.fields.slice().sort((a, b) => a.label.localeCompare(b.label)).map((f) => ({ name: f.name, label: f.label, type: f.type, _on: COMMON.includes(f.name), filterable: f.filterable, picks: (f.picklistValues || []).filter((v) => v.active !== false).map((v) => v.value) }));
        filters = []; drawFilters();
        drawFields(); fillFilterFields(); buildSoql();
      } catch (err) { el('flist').innerHTML = errorBox(err); }
      loadListViews(e.target.value);
    }
    if (e.target.matches('[data-el="lv"]') && e.target.value) {
      try {
        const d = await conn.rest(`/sobjects/${encodeURIComponent(el('obj').value)}/listviews/${encodeURIComponent(e.target.value)}/describe`);
        if (!d || !d.query) throw new Error('This list view has no query Salesforce can share.');
        el('soql').value = d.query;
        toast(`Query of the "${e.target.selectedOptions[0].textContent}" list view loaded. Export uses it as written; ticking fields rebuilds the query.`, 'ok');
      } catch (err) { toast(err.message, 'bad'); }
      e.target.value = '';
    }
    const cb = e.target.closest('[data-f]');
    if (cb) { const f = fields.find((x) => x.name === cb.dataset.f); if (f) f._on = cb.checked; drawFields(); el('flist').querySelector(`[data-f="${CSS.escape(cb.dataset.f)}"]`)?.focus(); buildSoql(); }
    if (e.target.matches('[data-el="where"],[data-el="order"],[data-el="limit"]')) buildSoql();
  });
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="where"],[data-el="order"],[data-el="limit"]')) buildSoql(); if (e.target.matches('[data-el="logic"]')) { custom = e.target.value; applyFilters(); } });
  el('ff').addEventListener('input', debounce(() => { ddOpen = true; drawFields(); }, 120));
  root.addEventListener('click', (e) => {
    if (!e.target.closest('details.ex-more')) root.querySelector('details.ex-more')?.removeAttribute('open');
    const fr = e.target.closest('[data-frm]');
    if (fr) { filters.splice(Number(fr.dataset.frm), 1); if (logic === 'CUSTOM') { logic = 'AND'; custom = ''; toast('Filter numbers changed: logic set back to All (AND)', 'info'); } drawFilters(); applyFilters(); if (!filters.length) { el('where').value = ''; buildSoql(); } return; }
    const lg = e.target.closest('[data-logic]');
    if (lg) { logic = lg.dataset.logic; if (logic === 'CUSTOM' && !custom) custom = filters.map((_, i) => i + 1).join(' AND '); drawFilters(); applyFilters(); if (logic === 'CUSTOM') el('logic')?.focus(); return; }
    const un = e.target.closest('[data-unf]');
    if (un) { const f = fields.find((x) => x.name === un.dataset.unf); if (f) { f._on = false; drawFields(); buildSoql(); } return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    a.closest('details.ex-more')?.removeAttribute('open');
    if (act === 'fbadd') {
      const name = el('fbf').value.trim();
      const f = fields.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.label.toLowerCase() === name.toLowerCase());
      try {
        const op = el('fbo').value, value = ['blank', 'notblank'].includes(op) ? '' : el('fbv').value.trim();
        const text = condition(f && { name: f.name, type: f.type }, op, value);
        if (!filters.length && el('where').value.trim()) filters.push({ text: el('where').value.trim(), raw: true }); // keep what was typed
        filters.push({ text, label: `${f.label}`, op, value });
        el('fbf').value = ''; el('fbo').value = '='; el('fbv').value = ''; el('fbv').disabled = false; setValueHints(); drawFilters(); applyFilters(); el('fbf').focus(); // ready for the next filter
      } catch (err) { toast(err.message, 'bad'); }
      return;
    }
    if (act === 'fclear') { filters = []; drawFilters(); el('where').value = ''; buildSoql(); return; }
    if (act === 'chipsall') { chipsAll = true; drawFields(); return; }
    if (act === 'ddclose') { openDd(false); return; }
    if (act === 'addmatch') { matches().forEach((f) => { f._on = true; }); el('ff').value = ''; drawFields(); buildSoql(); return; }
    if (act === 'stopx') { if (running) running.abort(); return; }
    if (['all', 'none', 'common', 'custom', 'standard'].includes(act)) {
      const pick = { all: () => true, none: () => false, common: (f) => COMMON.includes(f.name), custom: (f) => f.name.endsWith('__c'), standard: (f) => !f.name.endsWith('__c') }[act];
      fields.forEach((f) => { f._on = pick(f); });
      if (act !== 'none' && !el('limit').value) el('limit').value = BULK_LIMIT;
      el('limitnote').textContent = act !== 'none' && el('limit').value == BULK_LIMIT ? `LIMIT ${BULK_LIMIT} added. Clear the LIMIT box to get every row.` : '';
      drawFields(); buildSoql();
    }
    if (act === 'export') run('csv');
    if (act === 'bulk') bulkExport();
    if (act === 'delmatch') deleteMatching();
    if (act === 'slowcsv') run('csv', true);
    if (act === 'xlsx') run('xlsx');
    if (act === 'copyxl') run('copy');
    if (act === 'savex') saveExport();
    if (act === 'delx') delExport();
    if (act === 'schedx') scheduleDialog();
    if (act === 'preview') { el('ptitle').textContent = 'Preview'; run('preview'); }
    if (act === 'show') showRun();
    if (act === 'sxlsx') exportShown('xlsx');
    if (act === 'scsv') exportShown('csv');
    if (act === 'scopy') exportShown('copy');
    if (act === 'tosoql') ctx.go('soql', { query: el('soql').value || buildSoql(), autorun: false });
  });
  async function saveExport() {
    if (!el('obj').value) { toast('Choose an object first', 'info'); return; }
    const name = prompt('Name for this export', `${el('obj').value} export`);
    if (!name) return;
    const list = await load('exportSaved', []);
    const item = { name, object: el('obj').value, fields: fields.filter((f) => f._on).map((f) => f.name), where: el('where').value, order: el('order').value, limit: el('limit').value };
    const i = list.findIndex((x) => x.name === name);
    if (i >= 0) list[i] = item; else list.push(item);
    await save('exportSaved', list); await drawSaved(); toast('Saved', 'ok');
  }
  async function delExport() {
    const i = el('saved').value; if (i === '') return;
    const list = await load('exportSaved', []); list.splice(+i, 1);
    await save('exportSaved', list); await drawSaved();
  }
  return {
    destroy() { sgs.forEach((x) => x.detach()); },
    receive({ query, arg }) { if (/^xsched:\w+$/.test(arg || '')) { runScheduled(arg.slice(7)); return; } if (query) { el('soql').value = query; el('soql').dispatchEvent(new Event('input', { bubbles: true })); showRun(); } },
  };
}
