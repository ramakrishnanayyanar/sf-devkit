import { downloadXlsx } from '../xlsx.js';
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, pct, bar } from '../util.js';
import { lineCoverage } from '../testrun.js';

/** Groups line numbers into ranges: [1,2,3,7] -> "1-3, 7" */
export function ranges(lines) {
  const s = [...lines].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`);
    i = j;
  }
  return out.join(', ');
}

/** Source split into lines with their state: 'cov' | 'unc' | '' (not executable). */
export function linesWithState(body, cov) {
  return String(body || '').replace(/\r/g, '').split('\n').map((text, i) => {
    const n = i + 1;
    return { n, text, state: cov.covered.has(n) ? 'cov' : cov.uncovered.has(n) ? 'unc' : '' };
  });
}

const COLS = [{ key: 'name', label: 'Name' }, { key: 'pct', label: 'Coverage %' }, { key: 'covered', label: 'Covered' }, { key: 'uncovered', label: 'Uncovered' }, { key: 'total', label: 'Total Lines' }];

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  let current = null;
  root.innerHTML = `
    <div class="pane-head"><h2>✅ Apex Code Coverage</h2><p class="sub">Coverage from the last test runs in this org. Click a class to see which lines are covered (green) and which are not (red). Run tests in the Test Runner tab to refresh the numbers.</p></div>
    <div class="cards" data-el="cards"></div>
    <div class="toolbar">
      <input class="input" placeholder="Filter classes…" data-el="q">
      <label class="chk"><input type="checkbox" data-el="low"> Below 75% only</label>
      <span class="grow"></span>
      <button class="btn" data-a="refresh">⟳ Refresh</button>
      <button class="btn" data-a="csv">⬇ CSV</button>
      <button class="btn" data-a="xlsx">⬇ Excel</button>
    </div>
    <div class="cov-split">
      <div data-el="out">${spinner()}</div>
      <div data-el="lines" class="cov-lines" hidden></div>
    </div>`;
  const out = $('[data-el="out"]', root);
  const cards = $('[data-el="cards"]', root);
  const linesEl = $('[data-el="lines"]', root);

  async function refresh() {
    out.innerHTML = spinner('Loading coverage…');
    try {
      const [org, agg] = await Promise.all([
        conn.query('SELECT PercentCovered FROM ApexOrgWideCoverage', { tooling: true }).catch(() => ({ records: [] })),
        conn.query('SELECT ApexClassOrTrigger.Name, ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate', { tooling: true }),
      ]);
      rows = agg.records.map((r) => {
        const total = (r.NumLinesCovered || 0) + (r.NumLinesUncovered || 0);
        return { name: r.ApexClassOrTrigger?.Name || r.ApexClassOrTriggerId, id: r.ApexClassOrTriggerId, covered: r.NumLinesCovered || 0, uncovered: r.NumLinesUncovered || 0, total, pct: pct(r.NumLinesCovered || 0, total) };
      }).sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101));
      const orgPct = org.records[0]?.PercentCovered;
      const low = rows.filter((r) => r.pct != null && r.pct < 75).length;
      const zero = rows.filter((r) => r.pct === 0).length;
      const unc = rows.reduce((n, r) => n + r.uncovered, 0);
      cards.innerHTML = `
        <div class="card ${orgPct == null ? '' : orgPct >= 75 ? 'ok' : 'bad'}"><div class="v">${orgPct == null ? '—' : esc(orgPct) + '%'}</div><div class="l">Org-wide coverage</div></div>
        <div class="card"><div class="v">${rows.length}</div><div class="l">Classes / triggers with data</div></div>
        <div class="card ${low ? 'warn' : 'ok'} click" data-a="showlow" title="Show only these"><div class="v">${low}</div><div class="l">Below 75% ▸</div></div>
        <div class="card ${zero ? 'bad' : ''}"><div class="v">${zero}</div><div class="l">0% covered</div></div>
        <div class="card"><div class="v">${unc.toLocaleString()}</div><div class="l">Uncovered lines in total</div></div>`;
      draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  function visible() {
    const q = $('[data-el="q"]', root).value.toLowerCase();
    const low = $('[data-el="low"]', root).checked;
    return rows.filter((r) => (!q || String(r.name).toLowerCase().includes(q)) && (!low || (r.pct != null && r.pct < 75)));
  }

  function draw() {
    const list = visible();
    if (!list.length) { out.innerHTML = empty('No coverage data. Run Apex tests first.'); return; }
    out.innerHTML = table([
      { key: 'name', label: 'Class / Trigger', render: (r) => `<a href="#" data-view="${esc(r.id)}" title="Show covered and uncovered lines">${esc(r.name)}</a>` },
      { key: 'pct', label: 'Coverage', render: (r) => (r.pct == null ? '—' : `${bar(r.pct)} <b style="color:var(${r.pct < 75 ? '--bad' : '--ok'})">${r.pct}%</b>`) },
      { key: 'covered', label: 'Covered lines' },
      { key: 'uncovered', label: 'Uncovered lines' },
      { key: 'total', label: 'Total' },
      { key: 'go', label: '', render: (r) => `<button class="btn sm" data-view="${esc(r.id)}">Lines ▸</button>` },
    ], list, { rowAttrs: (r) => (current && current.id === r.id ? 'class="sel"' : '') });
  }

  async function view(id) {
    const r = rows.find((x) => x.id === id);
    current = r; draw();
    linesEl.hidden = false;
    linesEl.innerHTML = spinner(`Loading ${r ? r.name : ''}…`);
    try {
      const isTrigger = String(id).startsWith('01q');
      const [cov, src] = await Promise.all([
        lineCoverage(conn, id),
        conn.query(`SELECT Id, Name, Body FROM ${isTrigger ? 'ApexTrigger' : 'ApexClass'} WHERE Id = '${id}'`, { tooling: true }),
      ]);
      const rec = (src.records || [])[0];
      if (!cov) { linesEl.innerHTML = empty('No line data for this class. Run its tests again.'); return; }
      if (!rec || !rec.Body || rec.Body === '(hidden)') { linesEl.innerHTML = `${head(r, cov)}${empty('The source is hidden (managed package code).')}`; return; }
      const lines = linesWithState(rec.Body, cov);
      linesEl.innerHTML = `${head(r, cov)}
        <div class="cov-legend"><span class="cov-k cov"></span> Covered (${cov.covered.size}) <span class="cov-k unc"></span> Not covered (${cov.uncovered.size}) <span class="cov-k"></span> Not executable
          <label class="chk"><input type="checkbox" data-el="onlyunc"> Show only uncovered</label></div>
        ${cov.uncovered.size ? `<p class="muted">Uncovered lines: ${esc(ranges(cov.uncovered))}</p>` : '<p>✅ Every line is covered.</p>'}
        <pre class="cov-src">${lines.map((l) => `<div class="cl ${l.state}" data-n="${l.n}"><span class="ln">${l.n}</span><span class="lt">${esc(l.text) || ' '}</span></div>`).join('')}</pre>`;
    } catch (e) { linesEl.innerHTML = errorBox(e); }
  }
  function head(r, cov) {
    return `<div class="toolbar"><b>${esc(r ? r.name : '')}</b> <span class="badge ${cov.pct >= 75 ? 'ok' : 'bad'}">${cov.pct ?? '—'}%</span><span class="grow"></span>
      <button class="btn sm" data-a="first">⤓ First uncovered</button>
      <button class="btn sm" data-a="edit">✏️ Open in Code Editor</button>
      <button class="btn sm ghost" data-a="closelines">✕</button></div>`;
  }

  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="low"]')) draw();
    if (e.target.matches('[data-el="onlyunc"]')) linesEl.classList.toggle('only-unc', e.target.checked);
  });
  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    if (v) { e.preventDefault(); view(v.dataset.view); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'refresh') refresh();
    if (act === 'showlow') { $('[data-el="low"]', root).checked = true; draw(); }
    if (act === 'closelines') { linesEl.hidden = true; current = null; draw(); }
    if (act === 'first') { const u = linesEl.querySelector('.cl.unc'); if (u) u.scrollIntoView({ block: 'center' }); }
    if (act === 'edit' && current) ctx.go('codeedit', { arg: `${String(current.id).startsWith('01q') ? 'trigger' : 'apex'}:${current.name}` });
    if (act === 'csv') download(`coverage_${stamp()}.csv`, toCSV(COLS, visible()));
    if (act === 'xlsx') downloadXlsx(`coverage_${stamp()}.xlsx`, COLS, visible(), 'Coverage');
  });
  const ready = refresh();
  return {
    // {id} from Test Runner: open that class's line view
    async receive({ id } = {}) {
      if (!/^01[pq][a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(String(id || ''))) return;
      await ready;
      view(id);
    },
  };
}
