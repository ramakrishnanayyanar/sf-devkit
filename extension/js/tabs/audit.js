import { $, esc, fmtDate, spinner, errorBox, empty, table, toCSV, download, stamp, debounce, modal } from '../util.js';
import { auditSoql, riskTags, summarize, RISK, accessChanges } from '../audit.js';

const LIMIT = 2000;

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  let users = new Map(); // id → name, kept across reloads so the user list doesn't shrink when filtered
  let sections = new Set();
  const view = { risk: '', user: '', section: '', day: '' }; // client-side chips from the summary
  root.innerHTML = `
    <div class="pane-head"><h2>🕵️ Setup Audit Trail</h2><p class="sub">Who changed what in Setup. Filter by date, user, section and risk; click a count to drill in. Useful when a deployment suddenly fails or access changed.</p></div>
    <div class="toolbar">
      <select data-el="days"><option value="1">Last 24 hours</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="180">Last 180 days</option><option value="custom">Custom range…</option></select>
      <span data-el="range" hidden><input type="date" data-el="from" title="From"> → <input type="date" data-el="to" title="To"></span>
      <select data-el="user" title="Changed by"><option value="">All users</option></select>
      <select data-el="section" title="Setup section"><option value="">All sections</option></select>
      <label title="Changes made while logged in as another user"><input type="checkbox" data-el="deleg"> Login-as only</label>
      <button class="btn primary" data-a="refresh">Apply</button>
    </div>
    <div class="toolbar">
      <input class="input wide" placeholder="Search the change text, user or section…" data-el="q">
      <select data-el="risk" title="Risk area"><option value="">All changes</option><option value="!">⚠ Access, security & users only</option>${RISK.map((r) => `<option value="${r.tag}">${r.tag}</option>`).join('')}</select>
      <button class="btn" data-a="clear">Clear filters</button>
      <button class="btn" data-a="csv">⬇ CSV</button>
      <button class="btn" data-a="access" title="Who gained or lost which access in the dates above: permission sets, groups, profiles, roles, licences, permissions">🔐 Access changes</button>
    </div>
    <div data-el="sum"></div>
    <div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  function filters() {
    const custom = el('days').value === 'custom';
    const day = (v, end) => (v ? `${v}T${end ? '23:59:59' : '00:00:00'}` : ''); // local day bounds
    return {
      days: custom ? 7 : el('days').value,
      from: custom ? day(el('from').value) : '',
      to: custom ? day(el('to').value, true) : '',
      userId: el('user').value,
      section: el('section').value,
      delegatedOnly: el('deleg').checked,
      limit: LIMIT,
    };
  }

  let seq = 0;
  async function refresh() {
    const me = ++seq;
    el('out').innerHTML = spinner('Loading audit trail…');
    el('sum').innerHTML = '';
    try {
      const soql = auditSoql(filters());
      const res = await conn.query(soql, { max: LIMIT });
      if (me !== seq) return;
      rows = res.records.map((r) => {
        const row = { id: r.Id, date: r.CreatedDate, userId: r.CreatedById, user: r.CreatedBy?.Name || '', section: r.Section || '', action: r.Action || '', display: r.Display || '', delegate: r.DelegateUser || '' };
        row.risk = riskTags(row);
        return row;
      });
      for (const r of rows) { if (r.userId) users.set(r.userId, r.user); if (r.section) sections.add(r.section); }
      fillPickers();
      Object.assign(view, { user: '', section: '', day: '' });
      draw();
    } catch (e) { if (me === seq) el('out').innerHTML = errorBox(e); }
  }

  function fillPickers() {
    const keep = (sel, opts, first) => {
      const v = sel.value;
      sel.innerHTML = `<option value="">${first}</option>${opts}`;
      sel.value = v;
    };
    keep(el('user'), [...users].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join(''), 'All users');
    keep(el('section'), [...sections].sort().map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''), 'All sections');
  }

  function visible(skipDay = false) {
    const q = el('q').value.toLowerCase().trim();
    const risk = el('risk').value;
    return rows.filter((r) => (!q || `${r.user} ${r.section} ${r.action} ${r.display} ${r.delegate}`.toLowerCase().includes(q))
      && (!risk || (risk === '!' ? r.risk.some((t) => t === 'Access' || t === 'Security' || t === 'Users') : r.risk.includes(risk)))
      && (!view.user || r.user === view.user) && (!view.section || r.section === view.section) && (skipDay || !view.day || String(r.date).startsWith(view.day)));
  }

  function draw() {
    const list = visible();
    const s = summarize(list);
    const days = summarize(visible(true)).days; // keep every day's bar so another day can be picked
    const chip = (k, v, n) => `<button class="btn sm${view[k] === v ? ' primary' : ''}" data-chip="${k}" data-v="${esc(v)}">${esc(v)} <b>${n}</b></button>`;
    const max = Math.max(1, ...days.map((d) => d[1]));
    el('sum').innerHTML = rows.length ? `
      <div class="cards">
        <div class="card"><div class="v">${s.total}</div><div class="l">changes shown${rows.length >= LIMIT ? ` (newest ${LIMIT}; narrow the filters to see older)` : ''}</div></div>
        <div class="card"><div class="v">${s.users.length}</div><div class="l">users</div></div>
        <div class="card ${s.risky ? 'warn' : ''}"><div class="v">${s.risky}</div><div class="l">access, security or user changes</div></div>
        <div class="card"><div class="v">${s.delegated}</div><div class="l">made via Login-as</div></div>
      </div>
      ${days.length > 1 ? `<div class="aud-days" title="Changes per day: click a bar to show that day">${days.map(([d, n]) => `<button class="aud-bar${view.day === d ? ' on' : ''}" data-chip="day" data-v="${d}" style="height:${Math.max(6, Math.round((n / max) * 54))}px" title="${d}: ${n}"></button>`).join('')}</div>` : ''}
      <details><summary>By user <span class="cnt">${s.users.length}</span></summary><div class="toolbar">${s.users.slice(0, 30).map(([u, n]) => chip('user', u, n)).join('')}</div></details>
      <details><summary>By section <span class="cnt">${s.sections.length}</span></summary><div class="toolbar">${s.sections.slice(0, 40).map(([u, n]) => chip('section', u, n)).join('')}</div></details>
      ${view.user || view.section || view.day ? `<div class="note">Showing only ${[view.user, view.section, view.day].filter(Boolean).map(esc).join(' · ')}. <a href="#" data-a="unchip">Show all</a></div>` : ''}` : '';
    if (!list.length) { el('out').innerHTML = empty(rows.length ? 'No changes match these filters.' : 'No setup changes in this period.'); return; }
    el('out').innerHTML = table([
      { key: 'date', label: 'When', render: (r) => esc(fmtDate(r.date)) },
      { key: 'user', label: 'User', render: (r) => `${esc(r.user)}${r.delegate ? `<br><small class="muted">as ${esc(r.delegate)}</small>` : ''}` },
      { key: 'section', label: 'Section' },
      { key: 'display', label: 'Change' },
      { key: 'risk', label: 'Area', render: (r) => r.risk.map((t) => `<span class="badge${t === 'Access' || t === 'Security' || t === 'Users' ? ' warn' : ''}">${t}</span>`).join(' ') },
    ], list);
  }

  root.addEventListener('input', debounce((e) => { if (e.target.matches('[data-el="q"]')) draw(); }, 150));
  root.addEventListener('change', (e) => {
    const n = e.target.dataset.el;
    if (n === 'days') {
      el('range').hidden = e.target.value !== 'custom';
      if (e.target.value !== 'custom') refresh();
    }
    if (n === 'user' || n === 'section' || n === 'deleg') refresh();
    if (n === 'risk') draw();
  });
  root.addEventListener('click', (e) => {
    const c = e.target.closest('[data-chip]');
    if (c) { view[c.dataset.chip] = view[c.dataset.chip] === c.dataset.v ? '' : c.dataset.v; draw(); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'refresh') refresh();
    if (a.dataset.a === 'unchip') { e.preventDefault(); Object.assign(view, { user: '', section: '', day: '' }); draw(); }
    if (a.dataset.a === 'clear') {
      el('q').value = ''; el('risk').value = ''; el('user').value = ''; el('section').value = ''; el('deleg').checked = false;
      el('days').value = '7'; el('range').hidden = true;
      refresh();
    }
    if (a.dataset.a === 'access') {
      const list = accessChanges(rows);
      const n = (d) => list.filter((x) => x.direction === d).length;
      const body = modal('🔐 Access changes', !rows.length ? '<p>Load the audit trail first (Apply).</p>' : `<p class="muted">From the ${rows.length.toLocaleString()} audit entries loaded for the dates above. Salesforce keeps 180 days.</p>
        <div class="cards small"><div class="card warn"><div class="v">${n('gained')}</div><div class="l">⬆ access gained</div></div><div class="card"><div class="v">${n('lost')}</div><div class="l">⬇ access removed</div></div><div class="card"><div class="v">${n('changed')}</div><div class="l">other access changes</div></div></div>
        ${list.length ? table([{ key: 'date', label: 'When', render: (x) => esc(fmtDate(x.date)) }, { key: 'direction', label: '', render: (x) => ({ gained: '⬆ Gained', lost: '⬇ Removed', changed: '↔ Changed' })[x.direction] }, { key: 'what', label: 'Kind' }, { key: 'text', label: 'Change' }, { key: 'by', label: 'Changed by' }], list, { maxRows: 2000, rowAttrs: (x) => (x.direction === 'gained' ? 'class="row-warn"' : '') }) : '<div class="ok-box">No access changes in these dates.</div>'}
        <div class="toolbar"><span class="grow"></span><button class="btn sm" data-acsv>⬇ CSV</button></div>`);
      body.querySelector('[data-acsv]')?.addEventListener('click', () => download(`access_changes_${stamp()}.csv`, toCSV(['date', 'direction', 'what', 'text', 'by'], list)));
      return;
    }
    if (a.dataset.a === 'csv') {
      download(`setup_audit_${stamp()}.csv`, toCSV([{ key: 'date', label: 'Date' }, { key: 'user', label: 'User' }, { key: 'delegate', label: 'Logged in as' }, { key: 'section', label: 'Section' }, { key: 'action', label: 'Action' }, { key: 'display', label: 'Change' }, { key: 'area', label: 'Area' }],
        visible().map((r) => ({ ...r, area: r.risk.join(', ') }))));
    }
  });
  refresh();
  return {};
}
