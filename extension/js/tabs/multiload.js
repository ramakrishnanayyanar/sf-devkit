import { $, esc, spinner, errorBox, empty, table, toast, stamp } from '../util.js';
import { readXlsxSheets, downloadXlsx } from '../xlsx.js';
import { confirmWrite } from '../guard.js';
import { planSheet, runPlans } from '../multiload.js';

const OPS = { insert: 'Insert', update: 'Update (Id column)', upsert: 'Upsert (external Id)', skip: 'Skip this sheet' };

export function mount(root, ctx) {
  const { conn } = ctx;
  let objects = [];
  let plans = [];
  let results = [];
  let stop = false;

  root.innerHTML = `
    <div class="pane-head"><h2>🗂️ Multi-Object Load</h2>
      <p class="sub">Load related records into several objects from one Excel workbook, for example Accounts, then their Contacts and Opportunities. Sheets load in order, left to right.</p></div>
    <details class="card" open><summary><b>How to set up the workbook</b></summary>
      <ul class="mini" style="display:block;columns:auto;padding-left:18px">
        <li style="display:list-item">Name each sheet with the object's API name or label (<code>Account</code>, <code>Contact</code>, <code>Invoice__c</code>).</li>
        <li style="display:list-item">First row: field API names. Optional <code>_Ref</code> column: a short name for the row, like <code>acme</code>.</li>
        <li style="display:list-item">In a later sheet, write <code>@acme</code> in a lookup column (e.g. <code>AccountId</code>) to use the Id of the new Acme record.</li>
        <li style="display:list-item">Rows with an <code>Id</code> are updated; others are inserted. Blank cells are left out; write <code>#N/A</code> to clear a field.</li>
      </ul>
      <div class="table-wrap"><table class="grid mini"><tr><th colspan="3">Sheet "Account"</th><th></th><th colspan="3">Sheet "Contact"</th></tr>
        <tr><td><b>_Ref</b></td><td><b>Name</b></td><td><b>Industry</b></td><td></td><td><b>LastName</b></td><td><b>Email</b></td><td><b>AccountId</b></td></tr>
        <tr><td>acme</td><td>Acme Ltd</td><td>Energy</td><td></td><td>Rao</td><td>rao@acme.test</td><td>@acme</td></tr></table></div>
    </details>
    <div class="toolbar"><input type="file" accept=".xlsx" data-el="file"><span class="grow"></span><span class="muted" data-el="st"></span></div>
    <div data-el="plan"></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  conn.describeGlobal().then((g) => { objects = g.sobjects.filter((o) => o.createable || o.updateable); }).catch((e) => { el('out').innerHTML = errorBox(e); });

  function drawPlan() {
    const opts = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)} (${esc(o.name)})</option>`).join('');
    el('plan').innerHTML = `${table([
      { key: 'sheet', label: 'Sheet' },
      { key: 'object', label: 'Object', render: (p, i) => `<select data-p="${i}" data-k="object"><option value="">— pick —</option>${opts.replace(`value="${esc(p.object)}"`, `value="${esc(p.object)}" selected`)}</select>` },
      { key: 'op', label: 'Action', render: (p, i) => `<select data-p="${i}" data-k="op">${Object.entries(OPS).map(([k, v]) => `<option value="${k}"${k === p.op ? ' selected' : ''}>${v}</option>`).join('')}</select>${p.op === 'upsert' ? ` <input class="input sm" data-p="${i}" data-k="ext" placeholder="External Id field" value="${esc(p.ext)}">` : ''}` },
      { key: 'rows', label: 'Rows', render: (p) => p.rows.length.toLocaleString() },
      { key: 'header', label: 'Columns', render: (p) => `<span class="mini">${esc(p.header.filter(Boolean).join(', ').slice(0, 160))}</span>` },
    ], plans)}
      <div class="toolbar"><button class="btn primary" data-a="run">▶ Load ${plans.filter((p) => p.op !== 'skip').length} sheet(s)</button><button class="btn" data-a="stop">■ Stop</button></div>`;
  }

  el('file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    el('out').innerHTML = ''; el('plan').innerHTML = spinner('Reading workbook…');
    try {
      plans = (await readXlsxSheets(f)).filter((s) => s.rows.length > 1).map((s) => planSheet(s, objects));
      if (!plans.length) { el('plan').innerHTML = empty('No sheet has a header row and data.'); return; }
      drawPlan();
      const miss = plans.filter((p) => !p.object).map((p) => p.sheet);
      if (miss.length) toast(`Pick the object for: ${miss.join(', ')}`, 'info');
    } catch (err) { el('plan').innerHTML = errorBox(err); }
  });
  el('plan').addEventListener('change', (e) => {
    const t = e.target.closest('[data-p]'); if (!t) return;
    plans[t.dataset.p][t.dataset.k] = t.value;
    if (t.dataset.k === 'object' && t.value && plans[t.dataset.p].op === 'skip') plans[t.dataset.p].op = 'insert';
    if (t.dataset.k !== 'ext') drawPlan();
  });

  async function run() {
    const todo = plans.filter((p) => p.op !== 'skip');
    if (todo.some((p) => !p.object)) { toast('Pick an object for every sheet (or Skip it)', 'info'); return; }
    if (todo.some((p) => p.op === 'upsert' && !p.ext)) { toast('Type the external Id field for upsert sheets', 'info'); return; }
    const n = todo.reduce((s, p) => s + p.rows.length, 0);
    if (!(await confirmWrite(conn, `Load ${n.toLocaleString()} row(s) into ${todo.map((p) => p.object).join(', ')} in ${conn.org?.Name || conn.host}${conn.isProduction ? ' (PRODUCTION)' : ''}?`))) return;
    stop = false;
    el('out').innerHTML = spinner('Loading…');
    try {
      results = await runPlans(conn, plans, { onStatus: (m) => { el('out').innerHTML = spinner(m); }, shouldStop: () => stop });
      const bad = results.filter((r) => r.status !== 'Succeeded').length;
      el('out').innerHTML = `<div class="card ${bad ? 'warn' : 'ok'}">${results.length - bad} succeeded · ${bad} failed
        <button class="btn sm" data-a="dl">⬇ Results (Excel)</button></div>${table([
        { key: 'sheet', label: 'Sheet' }, { key: 'row', label: 'Row' }, { key: 'ref', label: '_Ref' },
        { key: 'status', label: 'Status', render: (r) => (r.status === 'Succeeded' ? '✅' : '❌') + ' ' + esc(r.status) },
        { key: 'id', label: 'Id' }, { key: 'error', label: 'Error' },
      ], results.filter((r) => r.status !== 'Succeeded').concat(results.filter((r) => r.status === 'Succeeded')), { host: conn.host })}`;
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'run') run();
    if (a === 'stop') { stop = true; toast('Stopping after the batch being sent', 'info'); }
    if (a === 'dl') downloadXlsx(`multi-load-results-${stamp()}.xlsx`, ['sheet', 'row', 'ref', 'status', 'id', 'error'], results, 'Results');
  });
}
