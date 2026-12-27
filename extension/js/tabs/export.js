import { $, esc, flattenRecord, columnsOf, toCSV, download, stamp, spinner, errorBox, table, debounce, toast, load, save, copyText } from '../util.js';
import { downloadXlsx, toTSV } from '../xlsx.js';
import { attachSuggest } from '../suggest.js';
import { countQuery, exportPlan, selectFieldCount } from '../bulkquery.js';
import { deleteWithDialog } from '../massdelete-ui.js';
import { progressCard, fmtSecs, saveBulkCsv } from '../progresscard.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let fields = [];
  root.innerHTML = `
    <div class="pane-head"><h2>📤 Data Export</h2><p class="sub">Pick an object and fields, add filters, and export to Excel or CSV. Field names are suggested as you type (Ctrl+Space). Handles large exports with paging.</p></div>
    <div class="split">
      <div class="side">
        <input class="input" list="ex-objs" data-el="objq" placeholder="Search objects… (e.g. Account)"><datalist id="ex-objs"></datalist>
        <select data-el="obj" hidden><option value=""></option></select>
        <select data-el="lv" class="input" hidden title="Use the filters and columns of one of this object's list views"><option value="">📋 From a list view…</option></select>
        <div class="row"><select data-el="saved" class="grow"><option value="">⭐ Saved exports…</option></select><button class="btn sm" data-a="savex" title="Save this export">⭐</button><button class="btn sm ghost" data-a="delx" title="Delete saved export">🗑</button></div>
        <input class="input" placeholder="Filter fields…" data-el="ff">
        <div class="row"><button class="btn sm" data-a="all">All</button><button class="btn sm" data-a="custom">Custom</button><button class="btn sm" data-a="standard">Standard</button><button class="btn sm" data-a="common">Common</button><button class="btn sm" data-a="none">None</button></div>
        <div class="olist" data-el="flist"></div>
      </div>
      <div class="main-col">
        <div class="form-grid">
          <label class="wide">WHERE <input class="input" data-el="where" placeholder="CreatedDate = LAST_N_DAYS:30 AND Industry = 'Banking'"></label>
          <label>ORDER BY <input class="input" data-el="order" placeholder="CreatedDate DESC"></label>
          <label>LIMIT <input class="input" data-el="limit" type="number" min="1" placeholder="(none)"></label>
          <label class="chk"><input type="checkbox" data-el="deleted"> Include deleted / archived</label>
        </div>
        <textarea class="code" rows="4" data-el="soql" spellcheck="false"></textarea>
        <div class="toolbar">
          <button class="btn primary" data-a="xlsx">⬇ Export Excel</button>
          <button class="btn" data-a="export">⬇ Export CSV</button>
          <button class="btn" data-a="bulk" title="For big exports (tens of thousands of rows or hundreds of fields): Salesforce builds the CSV with the Bulk API 2.0 and it is written straight to a file. Few API calls, no field limit.">⚡ Bulk CSV (large)</button>
          <button class="btn" data-a="copyxl" title="Copy the rows as cells for pasting into Excel">📋 Copy for Excel</button>
          <button class="btn" data-a="preview">Preview 20 rows</button>
          <button class="btn" data-a="tosoql">Open in SOQL tab</button>
          <button class="btn danger" data-a="delmatch" title="Delete every record this query matches (WHERE and LIMIT apply). Asks for the org name first.">🗑 Delete matching</button>
          <span class="muted" data-el="info"></span>
        </div>
        <div class="muted mini" data-el="limitnote"></div>
        <div data-el="out"></div>
        <h3>Preview</h3>
        <div data-el="preview"><p class="muted">Pick an object to see the first rows here.</p></div>
      </div>
    </div>`;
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
  async function drawSaved() {
    const list = await load('exportSaved', []);
    el('saved').innerHTML = '<option value="">⭐ Saved exports…</option>' + list.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('');
  }
  drawSaved();
  el('saved').addEventListener('change', async () => {
    const list = await load('exportSaved', []);
    const x = list[+el('saved').value];
    if (!x) return;
    if (!pickObject(x.object)) { toast(`${x.object} is not in this org`, 'info'); return; }
    await new Promise((r) => setTimeout(r, 0));
    const wait = async () => { for (let i = 0; i < 50 && !fields.length; i++) await new Promise((r) => setTimeout(r, 100)); };
    await wait();
    fields.forEach((f) => { f._on = x.fields.includes(f.name); });
    el('where').value = x.where || ''; el('order').value = x.order || ''; el('limit').value = x.limit || '';
    drawFields(); buildSoql();
    // A saved export is usually re-run as is: offer the one-click file.
    el('out').innerHTML = `<div class="card ex-prog"><b>⭐ ${esc(x.name)}</b> loaded <span class="muted mini">(${x.fields.length} fields${x.where ? ', with filters' : ''})</span>
      <div class="toolbar"><button class="btn primary sm" data-a="bulk">⚡ Run it now as Bulk CSV</button><button class="btn sm" data-a="export">⬇ CSV</button><button class="btn sm" data-a="xlsx">⬇ Excel</button></div></div>`;
  });

  function drawFields() {
    const q = el('ff').value.toLowerCase();
    el('flist').innerHTML = fields.filter((f) => !q || f.name.toLowerCase().includes(q) || f.label.toLowerCase().includes(q))
      .map((f) => `<label class="oitem frow"><span><input type="checkbox" data-f="${esc(f.name)}" ${f._on ? 'checked' : ''}> <b>${esc(f.label)}</b></span><small>${esc(f.name)} · ${esc(f.type)}</small></label>`).join('');
  }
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
  const autoPreview = debounce(() => { if (el('obj').value && fields.some((f) => f._on)) run('preview'); }, 700);

  async function run(mode, force = false) {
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
      if (preview) { el('preview').innerHTML = `<div class="muted mini">First ${rows.length} rows · ${Math.round(performance.now() - t0)} ms</div>${table(cols.map((c) => ({ key: c, label: c })), rows, { host: conn.host })}`; el('info').textContent = ''; return; }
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
        fields = d.fields.slice().sort((a, b) => a.label.localeCompare(b.label)).map((f) => ({ name: f.name, label: f.label, type: f.type, _on: COMMON.includes(f.name) }));
        drawFields(); buildSoql();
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
    if (cb) { const f = fields.find((x) => x.name === cb.dataset.f); if (f) f._on = cb.checked; buildSoql(); }
    if (e.target.matches('[data-el="where"],[data-el="order"],[data-el="limit"]')) buildSoql();
  });
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="where"],[data-el="order"],[data-el="limit"]')) buildSoql(); });
  el('ff').addEventListener('input', debounce(drawFields, 120));
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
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
    if (act === 'preview') run('preview');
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
    receive({ query }) { if (query) { el('soql').value = query; el('soql').dispatchEvent(new Event('input', { bubbles: true })); } },
  };
}
