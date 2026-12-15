import { $, esc, spinner, errorBox, empty, table, toast, toCSV, download, stamp } from '../util.js';
import { loadVersions, loadInterviews, deleteVersions, OLD_API } from '../flowclean.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let view = 'versions';
  let versions = [];
  let interviews = [];
  const picked = new Set();

  root.innerHTML = `
    <div class="pane-head"><h2>🧽 Flow Cleanup</h2>
      <p class="sub">Delete old flow versions you no longer need, find active flows on old API versions (below ${OLD_API}.0), and cancel paused or failed flow interviews. Active versions and the newest version of each flow are never offered for deletion.</p></div>
    <div class="toolbar">
      <button class="btn chip on" data-v="versions">Old versions</button><button class="btn chip" data-v="api">Old API versions</button><button class="btn chip" data-v="interviews">Paused / failed interviews</button>
      <input class="input" data-el="q" placeholder="Filter…"><span class="grow"></span>
      <button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="refresh">⟳</button>
      <button class="btn sm primary" data-a="del" disabled>🗑 Delete selected</button>
    </div>
    <div data-el="out">${spinner()}</div>`;
  const out = $('[data-el="out"]', root);
  const delBtn = $('[data-a="del"]', root);

  const rows = () => {
    const f = $('[data-el="q"]', root).value.toLowerCase();
    const list = view === 'versions' ? versions.filter((v) => v.deletable) : view === 'api' ? versions.filter((v) => v.oldApi) : interviews;
    return list.filter((x) => !f || JSON.stringify(x).toLowerCase().includes(f));
  };

  function draw() {
    const list = rows();
    delBtn.hidden = view === 'api';
    delBtn.disabled = !picked.size;
    delBtn.textContent = view === 'interviews' ? `✖ Cancel ${picked.size || ''} interview(s)` : `🗑 Delete ${picked.size || ''} version(s)`;
    const pick = { key: 'pick', label: '', render: (x) => `<input type="checkbox" data-id="${esc(x.id)}" ${picked.has(x.id) ? 'checked' : ''} aria-label="Select">` };
    const cols = view === 'interviews'
      ? [pick, { key: 'name', label: 'Interview' }, { key: 'status', label: 'Status' }, { key: 'element', label: 'Current element' }, { key: 'pause', label: 'Paused at' }, { key: 'by', label: 'Started by' }, { key: 'created', label: 'Started', render: (x) => esc(String(x.created).slice(0, 16).replace('T', ' ')) }]
      : [...(view === 'versions' ? [pick] : []), { key: 'flow', label: 'Flow' }, { key: 'version', label: 'Version' }, { key: 'status', label: 'Status' }, { key: 'api', label: 'API version' }, { key: 'type', label: 'Type' }, { key: 'modified', label: 'Last modified', render: (x) => esc(String(x.modified).slice(0, 10)) }];
    out.innerHTML = list.length ? `${view !== 'api' ? '<div class="toolbar"><button class="btn sm ghost" data-a="all">Select all shown</button><button class="btn sm ghost" data-a="none">None</button></div>' : '<p class="note">Open these in Flow Builder, save as a new version and activate it to move them to a current API version.</p>'}${table(cols, list, { maxRows: 5000 })}`
      : empty(view === 'versions' ? 'No old flow versions to delete. 🎉' : view === 'api' ? `No active flow is below API ${OLD_API}.0.` : 'No paused or failed interviews.');
  }

  async function refresh() {
    out.innerHTML = spinner('Loading flows…');
    try {
      [versions, interviews] = await Promise.all([loadVersions(conn), loadInterviews(conn).catch(() => [])]);
      picked.clear(); draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  async function del() {
    const ids = [...picked];
    const what = view === 'interviews' ? `cancel ${ids.length} flow interview(s)` : `delete ${ids.length} old flow version(s)`;
    if (!confirm(`${conn.isProduction ? 'PRODUCTION org: ' : ''}${what}? This cannot be undone.`)) return;
    delBtn.disabled = true;
    try {
      let bad = 0;
      if (view === 'interviews') {
        for (let i = 0; i < ids.length; i += 200) bad += (await conn.deleteRecords(ids.slice(i, i + 200))).filter((r) => !r.success).length;
      } else {
        bad = (await deleteVersions(conn, ids, (m) => { delBtn.textContent = m; })).filter((r) => !r.ok).length;
      }
      toast(bad ? `${ids.length - bad} done, ${bad} failed` : `${ids.length} done`, bad ? 'bad' : 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    refresh();
  }

  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-v]');
    if (v) { view = v.dataset.v; picked.clear(); root.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b === v)); draw(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'refresh') refresh();
    if (a === 'del') del();
    if (a === 'all') { rows().forEach((x) => picked.add(x.id)); draw(); }
    if (a === 'none') { picked.clear(); draw(); }
    if (a === 'csv') { const l = rows(); if (l.length) download(`flows-${view}-${stamp()}.csv`, toCSV(Object.keys(l[0]), l)); }
  });
  out.addEventListener('change', (e) => { const c = e.target.closest('[data-id]'); if (c) { if (c.checked) picked.add(c.dataset.id); else picked.delete(c.dataset.id); delBtn.disabled = !picked.size; } });
  $('[data-el="q"]', root).addEventListener('input', draw);
  refresh();
}
