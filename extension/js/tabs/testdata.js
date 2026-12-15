// Test Data Generator: realistic sample records for any object in a sandbox or developer org.
// Required fields, picklists (including dependent ones), lookups to existing records and record types are handled;
// rows a validation rule rejects show the rule's message so you can set a fixed value and retry.
import { $, esc, spinner, errorBox, empty, table, toast, copyText, download, toCSV, stamp, modal } from '../util.js';
import { confirmWrite } from '../guard.js';
import { apexFactory, requiredFields } from '../orgtools.js';
import { planFields, makeRecords, isRequired } from '../testdata.js';
import { errorSummary } from './dataimport.js';

const MAX = 1000;

export function mount(root, ctx) {
  const { conn } = ctx;
  if (conn.isProduction) {
    root.innerHTML = `<div class="pane-head"><h2>🧪 Test Data Generator</h2></div>${errorBox('Test data can only be created in sandboxes, scratch orgs and Developer Edition orgs. You are connected to production.')}`;
    return {};
  }
  root.innerHTML = `
    <div class="pane-head"><h2>🧪 Test Data Generator</h2><p class="sub">Create realistic sample records for any object: names, emails, phones, addresses, numbers, dates, picklists (dependent ones too), lookups to existing records and record types. Every record gets your prefix so it is easy to find, and you can delete everything you created with one click.</p></div>
    <div class="form-grid">
      <label>Object <input class="input" list="td-objs" data-el="obj" placeholder="Search objects…" autocomplete="off"><datalist id="td-objs"></datalist></label>
      <label>How many <input class="input" type="number" min="1" max="${MAX}" value="10" data-el="count"></label>
      <label>Prefix <input class="input" data-el="prefix" value="TEST" maxlength="20" title="Added to names and text so test records are easy to spot"></label>
      <label class="chk"><input type="checkbox" data-el="all"> Fill optional fields too</label>
      <label class="chk"><input type="checkbox" data-el="rt" checked> Spread across record types</label>
    </div>
    <div data-el="plan">${empty('Pick an object.')}</div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let objects = [];
  let desc = null;
  let plan = [];
  let pools = {};
  let created = []; // { id, rec }

  conn.describeGlobal().then((g) => {
    objects = g.sobjects.filter((o) => o.createable && o.queryable && !/__(mdt|e|x|b|hd|Share|History|Feed|ChangeEvent)$/.test(o.name)).sort((a, b) => a.label.localeCompare(b.label));
    $('#td-objs', root).innerHTML = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch((e) => { el('plan').innerHTML = errorBox(e); });

  async function loadObject() {
    const k = el('obj').value.trim().toLowerCase();
    const o = objects.find((x) => x.name.toLowerCase() === k) || objects.find((x) => x.label.toLowerCase() === k);
    if (!o) return;
    el('plan').innerHTML = spinner(`Reading ${o.label}…`);
    el('out').innerHTML = '';
    try {
      desc = await conn.describe(o.name);
      plan = planFields(desc, { all: el('all').checked });
      pools = {};
      const refObjs = [...new Set(plan.filter((f) => f.type === 'reference').map((f) => (f.referenceTo || []).find((r) => objects.some((x) => x.name === r) || r === 'User')).filter(Boolean))];
      for (const r of refObjs) {
        if (!/^\w+$/.test(r)) continue;
        try { pools[r] = (await conn.query(`SELECT Id FROM ${r}${r === 'User' ? " WHERE IsActive = true AND UserType = 'Standard'" : ''} ORDER BY CreatedDate DESC LIMIT 200`)).records.map((x) => x.Id); } catch (e) { pools[r] = []; }
      }
      drawPlan();
    } catch (e) { el('plan').innerHTML = errorBox(e); }
  }

  const recordTypes = () => (el('rt').checked && desc ? (desc.recordTypeInfos || []).filter((r) => r.available && !r.master).map((r) => r.recordTypeId) : []);

  function drawPlan() {
    const rts = recordTypes();
    el('plan').innerHTML = `
      <h4>${esc(desc.label)}: ${plan.length} field(s) will be filled${rts.length ? ` · ${rts.length} record type(s)` : ''}</h4>
      <p class="muted">Auto makes a value that fits the field. Fixed uses your value for every record ({n} = row number, e.g. "Demo {n}"). Skip leaves the field empty.</p>
      ${table([
    { key: 'label', label: 'Field', render: (f) => `${esc(f.label)} <small class="muted">${esc(f.name)}</small>${isRequired(f) ? ' <span class="badge warn">required</span>' : ''}` },
    { key: 'type', label: 'Type', render: (f) => esc(f.type === 'reference' ? `lookup → ${(f.referenceTo || []).join(', ')}` : f.type) },
    { key: 'how', label: 'Value', render: (f) => {
      const ref = f.type === 'reference' ? (f.referenceTo || []).map((r) => pools[r] || []).find((p) => p.length) : null;
      const warn = f.type === 'reference' && !ref ? `<div class="muted mini" style="color:var(--bad)">No ${esc((f.referenceTo || [])[0] || '')} records found to link to: create some first or give a fixed Id.</div>` : f.type === 'reference' ? `<div class="muted mini">Random one of ${ref.length} existing record(s)</div>` : '';
      return `<select class="input" data-mode="${esc(f.name)}"><option value="auto">Auto</option><option value="fixed">Fixed</option><option value="skip" ${isRequired(f) ? 'disabled' : ''}>Skip</option></select>
        <input class="input" data-fixed="${esc(f.name)}" placeholder="Fixed value" hidden>${warn}`;
    } },
  ], plan)}
      <div class="toolbar"><button class="btn" data-a="preview">👁 Preview 5</button><button class="btn primary" data-a="create">▶ Create records</button><button class="btn" data-a="factory" title="Apex @isTest factory class for ${esc(desc.label)} and the objects its required lookups point to">🧩 Apex test factory</button></div>
      <div data-el="prev"></div>`;
  }

  function overrides() {
    const o = {};
    root.querySelectorAll('[data-mode]').forEach((s) => { o[s.dataset.mode] = { mode: s.value, value: root.querySelector(`[data-fixed="${CSS.escape(s.dataset.mode)}"]`).value }; });
    return o;
  }
  const build = (n) => makeRecords(desc, plan, n, { prefix: el('prefix').value.trim(), pools, overrides: overrides(), recordTypes: recordTypes() });

  function preview() {
    const recs = build(5);
    const cols = [...new Set(recs.flatMap((r) => Object.keys(r)))];
    el('prev').innerHTML = table(cols.map((c) => ({ key: c, label: c })), recs);
  }

  async function create() {
    const n = Math.max(1, Math.min(MAX, Number(el('count').value) || 10));
    if (!(await confirmWrite(conn, `Create ${n} ${desc.name} test record(s) in ${conn.org?.Name || conn.host}?`))) return;
    const recs = build(n).map((r) => ({ attributes: { type: desc.name }, ...r }));
    const res = [];
    created = [];
    for (let i = 0; i < recs.length; i += 200) {
      el('out').innerHTML = spinner(`Creating ${Math.min(i + 200, recs.length)} of ${recs.length}…`);
      const batch = recs.slice(i, i + 200);
      try {
        const r = await conn.insertRecords(batch);
        batch.forEach((rec, k) => {
          const x = r[k] || { success: false, errors: [{ message: 'No result returned' }] };
          res.push(x.success ? { status: 'Succeeded' } : { status: 'Failed', error: (x.errors || []).map((e) => `${e.statusCode ? e.statusCode + ': ' : ''}${e.message}`).join('; ') });
          if (x.success) created.push({ id: x.id, rec });
        });
      } catch (e) { batch.forEach(() => res.push({ status: 'Failed', error: e.message })); }
    }
    drawResult(res);
  }

  function drawResult(res) {
    const bad = res.filter((x) => x.status === 'Failed').length;
    const summary = errorSummary(res).map((s) => ({ ...s, rows: s.rows.map((r) => r - 1) })); // record numbers, not spreadsheet rows
    el('out').innerHTML = `
      <div class="cards"><div class="card ok"><div class="v">${created.length}</div><div class="l">Created</div></div><div class="card ${bad ? 'bad' : ''}"><div class="v">${bad}</div><div class="l">Failed</div></div></div>
      ${summary.length ? `<details open><summary>❌ Why records failed</summary>${table([
    { key: 'n', label: 'Records', render: (s) => `<b>${s.rows.length}</b>` },
    { key: 'error', label: 'Error', render: (s) => `<span style="color:var(--bad)">${esc(s.error)}</span>` },
  ], summary)}<div class="note">A validation rule or a required lookup usually causes this. Set a Fixed value for that field and create again.</div></details>` : ''}
      ${created.length ? `<div class="toolbar"><button class="btn" data-a="ids">📋 Copy Ids</button><button class="btn" data-a="csv">⬇ CSV</button>
        <button class="btn" data-a="del">🗑 Delete these ${created.length} records</button></div>
        ${table([{ key: 'id', label: 'Id', render: (c) => `<a href="https://${esc(conn.host)}/${esc(c.id)}" target="_blank" rel="noopener">${esc(c.id)}</a>` }, { key: 'n', label: 'Name', render: (c) => esc(c.rec.Name || c.rec.LastName || c.rec.Subject || '') }], created, { maxRows: 200 })}` : ''}`;
  }

  async function del() {
    if (!(await confirmWrite(conn, `Delete the ${created.length} ${desc.name} record(s) you just created? They go to the Recycle Bin.`))) return;
    let ok = 0;
    for (let i = 0; i < created.length; i += 200) {
      el('out').innerHTML = spinner(`Deleting ${Math.min(i + 200, created.length)} of ${created.length}…`);
      try { ok += (await conn.deleteRecords(created.slice(i, i + 200).map((c) => c.id))).filter((x) => x.success).length; } catch (e) { toast(e.message, 'bad'); }
    }
    toast(`Deleted ${ok} record(s)`, 'ok');
    created = [];
    el('out').innerHTML = '';
  }

  el('obj').addEventListener('change', loadObject);
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="all"]') && desc) { plan = planFields(desc, { all: el('all').checked }); loadObject(); }
    if (e.target.matches('[data-el="rt"]') && desc) drawPlan();
    const m = e.target.closest('[data-mode]');
    if (m) root.querySelector(`[data-fixed="${CSS.escape(m.dataset.mode)}"]`).hidden = m.value !== 'fixed';
  });
  // Apex test factory for this object plus the parents its required lookups need (one level).
  async function factory() {
    const parents = [...new Set(requiredFields(desc.fields).filter((f) => f.type === 'reference').flatMap((f) => (f.referenceTo || []).slice(0, 1)).filter((t) => t !== desc.name && !/^(User|Group|RecordType|Profile)$/.test(t)))];
    const objs = [{ name: desc.name, label: desc.label, fields: desc.fields }];
    for (const t of parents) { try { const d = await conn.describe(t); objs.push({ name: d.name, label: d.label, fields: d.fields }); } catch { /* parent not readable: its lookup gets a TODO */ } }
    const code = apexFactory(objs);
    const box = modal('🧩 Apex test factory', `<p class="muted mini">Sets only required fields (${objs.map((o) => esc(o.name)).join(', ')}). Use it in tests: <code>${esc(desc.name)} r = TestDataFactory.create${esc(desc.name.replace(/__c$/i, '').replace(/[^A-Za-z0-9]/g, ''))}s(1, true)[0];</code></p>
      <pre class="code" style="max-height:60vh;overflow:auto">${esc(code)}</pre>
      <div class="toolbar"><button class="btn primary" data-f="copy">📋 Copy</button><button class="btn" data-f="dl">⬇ TestDataFactory.cls</button></div>`);
    box.addEventListener('click', (ev) => {
      const f = ev.target.closest('[data-f]')?.dataset.f;
      if (f === 'copy') copyText(code).then(() => toast('Copied', 'ok'));
      if (f === 'dl') download('TestDataFactory.cls', code, 'text/plain');
    });
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    try {
      if (a === 'preview') preview();
      if (a === 'create') await create();
      if (a === 'ids') await copyText(created.map((c) => c.id).join('\n'));
      if (a === 'csv') { const cols = ['Id', ...new Set(created.flatMap((c) => Object.keys(c.rec).filter((k) => k !== 'attributes')))]; download(`test-data-${desc.name}-${stamp()}.csv`, toCSV(cols, created.map((c) => ({ Id: c.id, ...c.rec })))); }
      if (a === 'del') await del();
      if (a === 'factory') await factory();
    } catch (er) { toast(er.message, 'bad'); }
  });
  return {};
}
