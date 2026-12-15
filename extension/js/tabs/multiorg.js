// All Orgs: every org you are logged in to in this browser, side by side — type, storage, API use, last deployment, health score.
import { $, esc, spinner, table, load, pct } from '../util.js';
import { findSessions, SFConnection } from '../sf.js';

const bar = (p) => (p == null ? '—' : `<div class="bar ${p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok'}" style="display:inline-block;width:70px;vertical-align:middle"><span style="width:${Math.min(100, p)}%"></span></div> ${p}%`);
const used = (l) => (l && l.Max ? pct(l.Max - l.Remaining, l.Max) : null);
const KIND = { prod: '🔴 Production', sbx: '🟡 Sandbox', dev: '🟢 Developer' };

export function mount(root, ctx) {
  root.innerHTML = `
    <div class="pane-head"><h2>🌐 All Orgs</h2><p class="sub">Every Salesforce org you are logged in to in this browser, side by side: type, data and file storage, daily API use, the last deployment and the last Org Health score you ran. Log in to more orgs in other tabs and click Refresh.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="run">↻ Refresh</button></div><div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function one(s) {
    const row = { host: s.host, name: s.host.split('.')[0], kind: '', data: null, file: null, api: null, deploy: '', score: null, error: '' };
    try {
      const c = new SFConnection(s); await c.init();
      row.name = c.org ? c.org.Name : row.name; row.kind = c.envKind; row.url = c.lightningUrl;
      const [lim, dep, h] = await Promise.all([
        c.rest('/limits').catch(() => ({})),
        c.query('SELECT Status, CompletedDate, CreatedBy.Name FROM DeployRequest WHERE CompletedDate != null ORDER BY CompletedDate DESC LIMIT 1', { tooling: true }).then((r) => r.records[0]).catch(() => null),
        load(`health:${s.host}`, null).catch(() => null),
      ]);
      row.data = used(lim.DataStorageMB); row.file = used(lim.FileStorageMB); row.api = used(lim.DailyApiRequests);
      row.deploy = dep ? `${dep.Status === 'Succeeded' ? '✅' : '❌'} ${String(dep.CompletedDate).slice(0, 10)}${dep.CreatedBy ? ` · ${dep.CreatedBy.Name}` : ''}` : '—';
      row.score = h ? h.score : null; row.scoreWhen = h ? new Date(h.when).toISOString().slice(0, 10) : '';
    } catch (e) { row.error = /session|INVALID_SESSION|401/i.test(e.message) ? 'Logged out — open the org to log in again' : e.message; }
    return row;
  }

  async function run() {
    el('out').innerHTML = spinner('Finding your orgs…');
    const ss = await findSessions().catch(() => []);
    if (!ss.length) { el('out').innerHTML = '<div class="empty">No logged-in Salesforce orgs found in this browser.</div>'; return; }
    el('out').innerHTML = spinner(`Reading ${ss.length} org(s)…`);
    const rows = await Promise.all(ss.map(one));
    const order = { prod: 0, sbx: 1, dev: 2, '': 3 };
    rows.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
    el('out').innerHTML = table([
      { key: 'name', label: 'Org', render: (r) => `${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener"><b>${esc(r.name)}</b></a>` : `<b>${esc(r.name)}</b>`}<br><small class="muted">${esc(r.host)}</small>` },
      { key: 'kind', label: 'Type', render: (r) => (r.error ? `<span class="bad">${esc(r.error)}</span>` : KIND[r.kind] || '') },
      { key: 'data', label: 'Data storage', render: (r) => (r.error ? '' : bar(r.data)) },
      { key: 'file', label: 'File storage', render: (r) => (r.error ? '' : bar(r.file)) },
      { key: 'api', label: 'API today', render: (r) => (r.error ? '' : bar(r.api)) },
      { key: 'deploy', label: 'Last deployment', render: (r) => esc(r.deploy || '') },
      { key: 'score', label: 'Health', render: (r) => (r.score == null ? '<small class="muted">run Org Health</small>' : `<b>${r.score}</b> <small class="muted">${esc(r.scoreWhen)}</small>`) },
    ], rows);
  }
  root.addEventListener('click', (e) => { if (e.target.closest('[data-a="run"]')) run(); });
  run();
  return {};
}
