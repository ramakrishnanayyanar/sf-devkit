// Reports & Dashboards Cleanup: reports nobody runs, dashboards that run as inactive users or nobody opens, empty folders.
import { $, esc, spinner, errorBox, table, empty, toast } from '../util.js';
import { confirmWrite } from '../guard.js';
import { downloadXlsxBook } from '../xlsx.js';
import { staleReports } from '../orgtools.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let reports = []; let dashboards = []; let folders = []; let stale = []; let badDash = []; let emptyF = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🧹 Reports & Dashboards Cleanup</h2><p class="sub">Reports not run for months, dashboards that run as an inactive user or that nobody opened, and empty report or dashboard folders. Delete moves reports to the Recycle Bin.</p></div>
    <div class="toolbar"><b>Not used for</b><select class="input sm" data-el="m"><option value="3">3 months</option><option value="6" selected>6 months</option><option value="12">12 months</option><option value="24">24 months</option></select>
      <button class="btn primary" data-a="run">↻ Check</button><span class="grow"></span><button class="btn sm" data-a="xlsx">⬇ Excel</button></div>
    <div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const lx = (type, id) => `${conn.lightningUrl}/lightning/r/${type}/${id}/view`;

  async function run() {
    el('out').innerHTML = spinner('Reading reports, dashboards and folders…');
    try {
      [reports, dashboards, folders] = await Promise.all([
        conn.query('SELECT Id, Name, FolderName, OwnerId, Format, LastRunDate, LastModifiedDate, LastModifiedBy.Name FROM Report', { max: 100000 }).then((r) => r.records),
        conn.query('SELECT Id, Title, FolderName, FolderId, RunningUserId, LastViewedDate, LastModifiedDate FROM Dashboard', { max: 20000 }).then((r) => r.records),
        conn.query("SELECT Id, Name, Type FROM Folder WHERE Type IN ('Report', 'Dashboard') AND DeveloperName != null", { max: 20000 }).then((r) => r.records).catch(() => []),
      ]);
      const ru = [...new Set(dashboards.map((d) => d.RunningUserId).filter(Boolean))];
      const active = new Map();
      for (let i = 0; i < ru.length; i += 200) (await conn.query(`SELECT Id, Name, IsActive FROM User WHERE Id IN ('${ru.slice(i, i + 200).join("','")}')`)).records.forEach((u) => active.set(u.Id, u));
      const months = +el('m').value;
      stale = staleReports(reports, months);
      const cut = Date.now() - months * 30.4 * 86400000;
      badDash = dashboards.map((d) => { const u = active.get(d.RunningUserId); const why = []; if (u && !u.IsActive) why.push(`runs as inactive user ${u.Name}`); if (!d.LastViewedDate || Date.parse(d.LastViewedDate) < cut) why.push(d.LastViewedDate ? `last opened ${String(d.LastViewedDate).slice(0, 10)}` : 'never opened'); return { ...d, why: why.join('; ') }; }).filter((d) => d.why);
      const used = new Set([...reports.map((r) => r.OwnerId), ...dashboards.map((d) => d.FolderId)]);
      emptyF = folders.filter((f) => !used.has(f.Id));
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  function draw() {
    el('out').innerHTML = `<div class="cards small"><div class="card"><div class="v">${reports.length}</div><div class="l">Reports</div></div><div class="card ${stale.length ? 'warn' : 'ok'}"><div class="v">${stale.length}</div><div class="l">Not run lately</div></div>
        <div class="card ${badDash.length ? 'warn' : 'ok'}"><div class="v">${badDash.length}</div><div class="l">Dashboards to review</div></div><div class="card"><div class="v">${emptyF.length}</div><div class="l">Empty folders</div></div></div>
      <h3>Reports not run in ${esc(el('m').value)} months (${stale.length})</h3>
      ${stale.length ? `${table([{ key: 'x', label: '', render: (r) => `<input type="checkbox" data-r="${r.Id}">` }, { key: 'Name', label: 'Report', render: (r) => `<a href="${esc(lx('Report', r.Id))}" target="_blank" rel="noopener">${esc(r.Name)}</a>` }, { key: 'FolderName', label: 'Folder' }, { key: 'last', label: 'Last run' }, { key: 'm', label: 'Last changed', render: (r) => esc(String(r.LastModifiedDate).slice(0, 10)) }, { key: 'b', label: 'By', render: (r) => esc(r.LastModifiedBy ? r.LastModifiedBy.Name : '') }], stale, { maxRows: 5000 })}
        <div class="toolbar"><button class="btn sm" data-a="allr">Select all</button><button class="btn danger" data-a="del">🗑 Delete selected reports</button></div>` : empty('None.')}
      <h3>Dashboards to review (${badDash.length})</h3>
      ${badDash.length ? table([{ key: 'Title', label: 'Dashboard', render: (d) => `<a href="${esc(lx('Dashboard', d.Id))}" target="_blank" rel="noopener">${esc(d.Title)}</a>` }, { key: 'FolderName', label: 'Folder' }, { key: 'why', label: 'Why' }], badDash) : empty('None.')}
      <h3>Empty folders (${emptyF.length})</h3>
      ${emptyF.length ? table([{ key: 'Name', label: 'Folder' }, { key: 'Type', label: 'Type' }], emptyF) : empty('None.')}`;
  }

  async function del() {
    const ids = [...root.querySelectorAll('[data-r]:checked')].map((c) => c.dataset.r);
    if (!ids.length) { toast('Tick the reports first', 'info'); return; }
    if (!(await confirmWrite(conn, `Delete ${ids.length} report(s) in ${conn.org?.Name || conn.host}? They go to the Recycle Bin. Dashboards that use them will break.`))) return;
    let ok = 0; const errs = [];
    for (const id of ids) { try { await conn.rest(`/analytics/reports/${id}`, { method: 'DELETE' }); ok++; } catch (e) { errs.push(e.message); } }
    toast(`${ok} report(s) deleted${errs.length ? `, ${errs.length} failed: ${errs[0]}` : ''}`, errs.length ? 'bad' : 'ok');
    run();
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'run') run();
    if (a === 'allr') root.querySelectorAll('[data-r]').forEach((c) => { c.checked = true; });
    if (a === 'del') del().catch((er) => toast(er.message, 'bad'));
    if (a === 'xlsx') downloadXlsxBook(`reports_cleanup_${conn.host.split('.')[0]}.xlsx`, [
      { name: 'Reports not run', columns: ['Name', 'FolderName', { key: 'last', label: 'Last run' }, 'LastModifiedDate', 'Id'], rows: stale },
      { name: 'Dashboards', columns: ['Title', 'FolderName', { key: 'why', label: 'Why' }, 'Id'], rows: badDash },
      { name: 'Empty folders', columns: ['Name', 'Type', 'Id'], rows: emptyF },
    ]);
  });
  el('m').addEventListener('change', () => { if (reports.length) run(); });
  run();
  return {};
}
