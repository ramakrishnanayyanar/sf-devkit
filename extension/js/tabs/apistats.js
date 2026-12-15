// API Statistics: every REST, Tooling and SOAP call this page made, grouped by endpoint.
// The log lives in memory (js/sf.js apiLog), so it covers this SF DevKit window only.
import { $, esc, table, toCSV, download, stamp } from '../util.js';
import { apiLog } from '../sf.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📶 API Statistics</h2><p class="sub">Calls this SF DevKit window made to Salesforce: how many, how slow, and which failed. Kept in memory only; closing the window clears it.</p></div>
    <div class="toolbar"><label class="mini"><input type="checkbox" data-el="thisorg" checked> This org only</label>
      <input class="input" placeholder="Filter endpoint…" data-el="q"><span class="grow"></span>
      <button class="btn" data-a="refresh">⟳ Refresh</button><button class="btn" data-a="csv">⬇ CSV</button><button class="btn" data-a="clear">Clear</button></div>
    <div data-el="out"></div>`;
  const out = $('[data-el="out"]', root);

  function calls() {
    const only = $('[data-el="thisorg"]', root).checked;
    const q = $('[data-el="q"]', root).value.toLowerCase();
    return apiLog.filter((c) => (!only || c.host === conn.host) && (!q || c.endpoint.toLowerCase().includes(q)));
  }

  function groups(list) {
    const map = new Map();
    for (const c of list) {
      const k = `${c.method} ${c.endpoint}`;
      const g = map.get(k) || { key: k, method: c.method, endpoint: c.endpoint, calls: 0, errors: 0, total: 0, max: 0 };
      g.calls++; g.total += c.ms; g.max = Math.max(g.max, c.ms);
      if (!c.status || c.status >= 400) g.errors++;
      map.set(k, g);
    }
    return [...map.values()].map((g) => ({ ...g, avg: g.total / g.calls })).sort((a, b) => b.calls - a.calls || b.total - a.total);
  }

  function draw() {
    const list = calls();
    const g = groups(list);
    const errs = list.filter((c) => !c.status || c.status >= 400).length;
    const avg = list.length ? list.reduce((a, c) => a + c.ms, 0) / list.length : 0;
    const msf = (v) => `${Math.round(v).toLocaleString()} ms`;
    out.innerHTML = `
      <div class="cards small">
        <div class="card"><div class="v sm">${list.length}</div><div class="l">Calls</div></div>
        <div class="card ${errs ? 'warn' : ''}"><div class="v sm">${errs}</div><div class="l">Failed</div></div>
        <div class="card"><div class="v sm">${msf(avg)}</div><div class="l">Average time</div></div>
        <div class="card"><div class="v sm">${g.length}</div><div class="l">Endpoints</div></div>
      </div>
      <h3>By endpoint</h3>
      ${table([
        { key: 'method', label: 'Method' },
        { key: 'endpoint', label: 'Endpoint', render: (r) => `<code>${esc(r.endpoint)}</code>` },
        { key: 'calls', label: 'Calls' },
        { key: 'errors', label: 'Failed', render: (r) => (r.errors ? `<b style="color:var(--bad)">${r.errors}</b>` : '0') },
        { key: 'avg', label: 'Average', render: (r) => esc(msf(r.avg)) },
        { key: 'max', label: 'Slowest', render: (r) => esc(msf(r.max)) },
      ], g)}
      <h3>Last 50 calls</h3>
      ${table([
        { key: 'at', label: 'Time', render: (r) => esc(new Date(r.at).toLocaleTimeString()) },
        { key: 'method', label: 'Method' },
        { key: 'endpoint', label: 'Endpoint', render: (r) => `<code>${esc(r.endpoint)}</code>` },
        { key: 'status', label: 'Status', render: (r) => (r.status && r.status < 400 ? esc(r.status) : `<b style="color:var(--bad)">${esc(r.status || 'network')}</b>`) },
        { key: 'ms', label: 'Time', render: (r) => esc(msf(r.ms)) },
      ], list.slice(-50).reverse())}`;
  }

  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"],[data-el="thisorg"]')) draw(); });
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'refresh') draw();
    if (a.dataset.a === 'clear') { apiLog.length = 0; draw(); }
    if (a.dataset.a === 'csv') {
      const rows = calls().map((c) => ({ time: new Date(c.at).toISOString(), host: c.host, method: c.method, endpoint: c.endpoint, status: c.status, ms: Math.round(c.ms) }));
      download(`devkit-api-calls_${stamp()}.csv`, toCSV(['time', 'host', 'method', 'endpoint', 'status', 'ms'], rows), 'text/csv');
    }
  });
  draw();
}
