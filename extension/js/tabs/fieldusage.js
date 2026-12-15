import { $, esc, spinner, errorBox, table, toCSV, download, stamp, toast } from '../util.js';
import { downloadXlsx } from '../xlsx.js';
import { measure, classify, plan, estimateSeconds, fmtDuration } from '../fieldusage.js';

const STATUS = { unused: '🔴 Never filled', rare: '🟠 Under 1%', empty: '⚪ Empty (standard)', low: '⚪ Under 1% (standard)', used: '✅ Used', unknown: '— Not counted', nodata: '— No records' };
const COLS = ['name', 'label', 'type', 'custom', 'filled', 'pct', 'status', 'candidate', 'ageDays', 'note'];

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  let total = 0;
  let object = '';
  let desc = null;
  let picked = new Set();
  let running = null; // AbortController
  let filter = '';
  let statusFilter = '';
  root.innerHTML = `
    <div class="pane-head"><h2>🧹 Field Usage</h2><p class="sub">How many records have a value in each field of an object. Finds custom fields nobody uses, so you can clean them up. Read-only: it only runs COUNT queries, several at a time.</p></div>
    <div class="fu-panel">
      <div class="fu-row">
        <label class="fu-f"><span>Object</span><input class="input" list="fu-objs" data-el="obj" placeholder="e.g. Case"><datalist id="fu-objs"></datalist></label>
        <label class="fu-f"><span>Records</span><select class="input" data-el="range"><option value="">All records</option><option value="CreatedDate = LAST_N_DAYS:730">Created in the last 2 years</option><option value="CreatedDate = LAST_N_DAYS:365">Created in the last year</option><option value="CreatedDate = LAST_N_DAYS:90">Created in the last 90 days</option></select></label>
        <label class="fu-f"><span>Fields</span><select class="input" data-el="mode"><option value="all">All fields</option><option value="pick">Choose fields…</option></select></label>
        <label class="fu-f sm"><span title="How many fields are counted in one query">Fields per query</span><select class="input" data-el="batch"><option>25</option><option>50</option><option selected>100</option><option>200</option></select></label>
        <label class="fu-f sm"><span title="How many queries run at the same time">Queries at once</span><select class="input" data-el="par"><option>2</option><option selected>4</option><option>6</option></select></label>
        <div class="fu-go"><button class="btn primary" data-a="run">▶ Check fields</button><button class="btn" data-a="stop" hidden>■ Stop</button></div>
      </div>
      <div data-el="info" class="fu-info muted">Pick an object. You will see how many fields and records it has, and about how long the check takes.</div>
      <div data-el="picker" class="fu-picker" hidden></div>
    </div>
    <div data-el="prog" hidden></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const stopBtn = $('[data-a="stop"]', root);
  const runBtn = $('[data-a="run"]', root);
  let objects = [];

  conn.describeGlobal().then((g) => {
    objects = (g.sobjects || []).filter((o) => o.queryable && !o.deprecatedAndHidden);
    $('#fu-objs', root).innerHTML = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch(() => {});

  // ---------- object + estimate ----------
  let countCache = {};
  async function pickObject() {
    const k = el('obj').value.trim().toLowerCase();
    const o = objects.find((x) => x.name.toLowerCase() === k) || objects.find((x) => x.label.toLowerCase() === k);
    if (!o && !/^\w+$/.test(k)) return;
    const name = o ? o.name : el('obj').value.trim();
    if (desc && desc.name === name) return;
    el('obj').value = name;
    el('info').innerHTML = spinner('Reading fields…');
    try {
      desc = await conn.describe(name);
      picked = new Set(desc.fields.filter((f) => f.custom).map((f) => f.name));
      drawPicker();
      await updateInfo();
    } catch (e) { desc = null; el('info').innerHTML = errorBox(e); }
  }
  function chosenFields() {
    if (!desc) return [];
    return el('mode').value === 'pick' ? desc.fields.filter((f) => picked.has(f.name)) : desc.fields;
  }
  async function updateInfo() {
    if (!desc) return;
    const where = el('range').value;
    const key = `${desc.name}|${where}`;
    el('info').innerHTML = `<span class="muted">Counting records…</span>`;
    try {
      if (!(key in countCache)) countCache[key] = (await conn.query(`SELECT COUNT() FROM ${desc.name}${where ? ` WHERE ${where}` : ''}`)).totalSize;
    } catch (e) { countCache[key] = null; }
    const n = countCache[key];
    const p = plan(chosenFields());
    const est = n == null ? null : estimateSeconds(n, p.countable.length, p.booleans.length, { batchSize: +el('batch').value, parallel: +el('par').value });
    el('info').innerHTML = `
      <span class="fu-chip">🗂 <b>${(desc.fields.length - 1).toLocaleString()}</b> fields</span>
      <span class="fu-chip">✔ <b>${(p.countable.length + p.booleans.length).toLocaleString()}</b> to check</span>
      ${p.skipped.length ? `<span class="fu-chip muted" title="Long text, rich text, address and similar fields cannot be counted">⏭ ${p.skipped.length} can't be counted</span>` : ''}
      <span class="fu-chip">📄 <b>${n == null ? '?' : n.toLocaleString()}</b> records</span>
      ${est != null ? `<span class="fu-chip ${est > 300 ? 'warn' : ''}">⏱ about <b>${fmtDuration(est)}</b></span>` : ''}
      ${est != null && est > 300 ? '<span class="muted">Big object: try "Created in the last 2 years" or "Choose fields…" to make it faster.</span>' : ''}`;
  }

  // ---------- field picker ----------
  function drawPicker() {
    const box = el('picker');
    box.hidden = el('mode').value !== 'pick' || !desc;
    if (box.hidden) return;
    const q = (box.querySelector('[data-el="fq"]') || {}).value || '';
    const list = desc.fields.filter((f) => f.name !== 'Id');
    box.innerHTML = `
      <div class="toolbar"><input class="input" data-el="fq" placeholder="Search fields…" value="${esc(q)}">
        <button class="btn sm" data-a="pall">Select shown</button><button class="btn sm" data-a="pnone">Clear shown</button><button class="btn sm" data-a="pcustom">Custom only</button>
        <span class="muted" data-el="pcount">${picked.size} selected</span></div>
      <div class="fu-fields">${list.map((f) => `<label class="fu-fd" data-name="${esc((f.name + ' ' + f.label).toLowerCase())}"><input type="checkbox" value="${esc(f.name)}" ${picked.has(f.name) ? 'checked' : ''}> <span><b>${esc(f.label)}</b> <code>${esc(f.name)}</code> <i>${esc(f.type)}</i></span></label>`).join('')}</div>`;
    filterPicker();
  }
  function filterPicker() {
    const q = (el('picker').querySelector('[data-el="fq"]') || {}).value?.toLowerCase() || '';
    el('picker').querySelectorAll('.fu-fd').forEach((l) => { l.hidden = !!q && !l.dataset.name.includes(q); });
  }
  function pcount() { const c = el('picker').querySelector('[data-el="pcount"]'); if (c) c.textContent = `${picked.size} selected`; }

  // ---------- run ----------
  async function run() {
    if (running) return;
    if (!desc) { await pickObject(); if (!desc) { toast('Pick an object first', 'info'); return; } }
    object = desc.name;
    const only = el('mode').value === 'pick' ? new Set(picked) : null;
    if (only && !only.size) { toast('Choose at least one field', 'info'); return; }
    try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* ignore */ }
    running = new AbortController();
    runBtn.disabled = true; stopBtn.hidden = false;
    el('out').innerHTML = '';
    const started = Date.now();
    let est = null; let lastP = { done: 0, of: 0, running: 0, failed: 0 };
    const prog = el('prog'); prog.hidden = false;
    const draw = () => {
      const { done, of } = lastP;
      const secs = (Date.now() - started) / 1000;
      const left = done > 0 ? (secs / done) * (of - done) : est;
      const pct = of ? Math.round((done / of) * 100) : 0;
      prog.innerHTML = `<div class="fu-prog">
        <div class="fu-prog-top"><b>${esc(object)}</b> · ${done.toLocaleString()} of ${of.toLocaleString()} fields <span class="muted">(${pct}%)</span><span class="grow"></span>
          <span class="muted">${lastP.running} quer${lastP.running === 1 ? 'y' : 'ies'} running${lastP.size ? ` · ${lastP.size} fields each` : ''}${lastP.avgMs ? ` · ~${(lastP.avgMs / 1000).toFixed(1)}s per query` : ''} · ${fmtDuration(secs)} so far${left != null && done < of ? ` · about <b>${fmtDuration(left)}</b> left` : ''}</span></div>
        <div class="pbar big"><div style="width:${pct}%"></div></div>
        <div class="muted mini">You can open other tools while this runs. You'll get a notification when it finishes.${lastP.failed ? ` · ${lastP.failed} field(s) could not be counted` : ''}</div></div>`;
    };
    const timer = setInterval(draw, 1000);
    try {
      const res = await measure(conn, object, desc, {
        where: el('range').value, batchSize: +el('batch').value, parallel: +el('par').value, only, signal: running.signal,
        onTotal: (n, p) => { est = estimateSeconds(n, p.countable.length, p.booleans.length, { batchSize: +el('batch').value, parallel: +el('par').value }); },
        onProgress: (p) => { lastP = p; draw(); },
      });
      total = res.total;
      let created = {};
      try {
        const r = await conn.query(`SELECT DeveloperName, NamespacePrefix, CreatedDate FROM CustomField WHERE EntityDefinition.QualifiedApiName = '${object}'`, { tooling: true });
        created = Object.fromEntries((r.records || []).map((x) => [`${x.NamespacePrefix ? x.NamespacePrefix + '__' : ''}${x.DeveloperName}__c`, x.CreatedDate]));
      } catch (e) { /* tooling not available: no ages */ }
      rows = classify(res.rows, total, created);
      const took = fmtDuration((Date.now() - started) / 1000);
      prog.hidden = true;
      drawResults(res.stopped ? `⏹ Stopped after ${took}. Fields not reached are marked.` : `✅ Checked ${rows.filter((r) => r.filled != null).length.toLocaleString()} fields in ${took}.`);
      notify(res.stopped ? 'Field Usage stopped' : 'Field Usage finished', `${object}: ${rows.filter((r) => r.candidate).length} clean-up candidates · ${took}`);
    } catch (e) { prog.hidden = true; el('out').innerHTML = errorBox(e); notify('Field Usage failed', e.message); }
    clearInterval(timer);
    running = null; runBtn.disabled = false; stopBtn.hidden = true;
  }
  function notify(title, body) {
    toast(`${title}: ${body}`, 'ok');
    try {
      if (document.hidden || !document.hasFocus()) {
        const old = document.title; document.title = `✅ ${title}`;
        const back = () => { document.title = old; window.removeEventListener('focus', back); };
        window.addEventListener('focus', back);
      }
      if (window.Notification && Notification.permission === 'granted') {
        const n = new Notification(title, { body, icon: 'icons/icon128.png', tag: 'sfdk-fu' });
        n.onclick = () => { window.focus(); n.close(); };
      }
    } catch (e) { /* ignore */ }
  }

  // ---------- results ----------
  function visible() {
    return rows.filter((r) => (!el('customOnly') || !el('customOnly').checked || r.custom)
      && (!statusFilter || (statusFilter === 'cand' ? r.candidate : r.status === statusFilter))
      && (!filter || `${r.name} ${r.label}`.toLowerCase().includes(filter)));
  }
  function drawResults(banner) {
    const cand = rows.filter((r) => r.candidate);
    const count = (s) => rows.filter((r) => r.status === s).length;
    const chip = (v, label, n) => `<button class="btn sm chip ${statusFilter === v ? 'on' : ''}" data-sf="${v}">${label} <b>${n}</b></button>`;
    el('out').innerHTML = `
      ${banner ? `<div class="ok-box">${esc(banner)}</div>` : ''}
      <div class="cards small">
        <div class="card"><div class="v">${total == null ? '—' : total.toLocaleString()}</div><div class="l">${total == null ? 'Records (count timed out)' : 'Records checked'}</div></div>
        <div class="card"><div class="v">${rows.filter((r) => r.custom).length}</div><div class="l">Custom fields</div></div>
        <div class="card ${cand.length ? 'warn' : ''} click" data-sf="cand"><div class="v">${cand.length}</div><div class="l">Clean-up candidates ▸</div></div>
        <div class="card click" data-sf="unused"><div class="v">${count('unused')}</div><div class="l">Never filled ▸</div></div>
      </div>
      ${cand.length ? `<div class="note">🧹 <b>${cand.length}</b> custom field(s) are empty or almost empty and older than 90 days. Before deleting one, check 🔗 Where Used (reports, flows, Apex and layouts can still use an empty field) and export the data.</div>` : ''}
      <div class="toolbar">
        <input class="input" data-el="rq" placeholder="Filter fields…" value="${esc(filter)}">
        ${chip('', 'All', rows.length)}${chip('cand', '🧹 Candidates', cand.length)}${chip('unused', '🔴 Never filled', count('unused'))}${chip('rare', '🟠 Under 1%', count('rare'))}${chip('used', '✅ Used', count('used'))}
        <span class="grow"></span>
        <label class="chk"><input type="checkbox" data-el="customOnly" checked> Custom fields only</label>
        <button class="btn sm" data-a="xlsx">⬇ Excel</button><button class="btn sm" data-a="csv">⬇ CSV</button>
      </div>
      <div data-el="tbl"></div>`;
    drawTable();
  }
  function drawTable() {
    const t = el('tbl'); if (!t) return;
    t.innerHTML = table([
      { key: 'status', label: 'Usage', render: (r) => `${STATUS[r.status] || r.status}${r.candidate ? ' 🧹' : ''}` },
      { key: 'name', label: 'Field', render: (r) => `<code>${esc(r.name)}</code><div class="muted mini">${esc(r.label)}</div>` },
      { key: 'type', label: 'Type' },
      { key: 'pct', label: 'Filled', render: (r) => (r.pct == null ? `<span class="muted mini">${esc(r.note)}</span>` : `<div class="bar ${r.pct >= 50 ? 'ok' : r.pct >= 1 ? 'warn' : 'bad'}"><span style="width:${Math.min(100, r.pct)}%"></span></div> ${r.pct}% <span class="muted mini">(${(r.filled || 0).toLocaleString()})</span>`) },
      { key: 'ageDays', label: 'Created', render: (r) => (r.ageDays == null ? '' : `${r.ageDays} days ago`) },
      { key: 'wu', label: '', render: (r) => (r.custom ? `<a href="#whereused" data-wu="${esc(object + '.' + r.name)}" class="btn sm">🔗 Where used</a>` : '') },
    ], visible(), { maxRows: 2000 });
  }

  // ---------- events ----------
  el('obj').addEventListener('change', pickObject);
  root.addEventListener('keydown', (e) => { if (e.target === el('obj') && e.key === 'Enter') { pickObject().then(run); } });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t === el('range') || t === el('batch') || t === el('par')) updateInfo();
    if (t === el('mode')) { drawPicker(); updateInfo(); }
    if (t.closest('.fu-fields')) { if (t.checked) picked.add(t.value); else picked.delete(t.value); pcount(); updateInfo(); }
    if (t.matches('[data-el="customOnly"]')) drawTable();
  });
  root.addEventListener('input', (e) => {
    if (e.target.matches('[data-el="fq"]')) filterPicker();
    if (e.target.matches('[data-el="rq"]')) { filter = e.target.value.toLowerCase(); drawTable(); }
  });
  root.addEventListener('click', (e) => {
    const wu = e.target.closest('[data-wu]');
    if (wu) { copyName(wu.dataset.wu); return; }
    const sf = e.target.closest('[data-sf]');
    if (sf) { statusFilter = sf.dataset.sf; if (statusFilter === 'cand' || statusFilter === 'unused') { const c = el('customOnly'); if (c) c.checked = true; } drawResults(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'run') run();
    if (a === 'stop' && running) { running.abort(); stopBtn.disabled = true; setTimeout(() => { stopBtn.disabled = false; }, 1500); toast('Stopping after the queries that are running…', 'info'); }
    const shown = () => [...el('picker').querySelectorAll('.fu-fd:not([hidden]) input')];
    if (a === 'pall') { shown().forEach((i) => { i.checked = true; picked.add(i.value); }); pcount(); updateInfo(); }
    if (a === 'pnone') { shown().forEach((i) => { i.checked = false; picked.delete(i.value); }); pcount(); updateInfo(); }
    if (a === 'pcustom' && desc) { picked = new Set(desc.fields.filter((f) => f.custom).map((f) => f.name)); drawPicker(); updateInfo(); }
    if (a === 'csv' && rows.length) download(`field-usage_${object}_${stamp()}.csv`, toCSV(COLS, visible()));
    if (a === 'xlsx' && rows.length) downloadXlsx(`field-usage_${object}_${stamp()}.xlsx`, COLS, visible(), object);
  });
  function copyName(n) { try { navigator.clipboard.writeText(n); toast(`Copied ${n}. Paste it into Where Used.`, 'ok'); } catch (e) { /* ignore */ } }
  return {};
}
