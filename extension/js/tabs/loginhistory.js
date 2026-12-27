// Org → Login History: who logged in, when, from where; per-user totals; users who have not logged in.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, toast } from '../util.js';
import { confirmWrite } from '../guard.js';
import { downloadXlsx } from '../xlsx.js';
import { idleUsers } from './licenses.js';

const DAY = 86400000;
const ymd = (t) => new Date(t).toISOString().slice(0, 10);

/** WHERE clause for LoginTime between two yyyy-mm-dd days (inclusive, UTC). */
export function loginWhere(from, to) {
  const p = [];
  if (from) p.push(`LoginTime >= ${from}T00:00:00Z`);
  if (to) p.push(`LoginTime <= ${to}T23:59:59Z`);
  return p.length ? ` WHERE ${p.join(' AND ')}` : '';
}

/** One row per user: logins, failed, last success, last attempt, distinct IPs. */
export function byUser(rows) {
  const m = new Map();
  for (const r of rows) {
    const u = m.get(r.UserId) || { UserId: r.UserId, user: r.user, username: r.username, profile: r.profile, logins: 0, failed: 0, lastOk: '', last: '', ips: new Set() };
    u.logins++;
    if (r.Status !== 'Success') u.failed++;
    else if (r.LoginTime > u.lastOk) u.lastOk = r.LoginTime;
    if (r.LoginTime > u.last) u.last = r.LoginTime;
    if (r.SourceIp) u.ips.add(r.SourceIp);
    m.set(r.UserId, u);
  }
  return [...m.values()].map((u) => ({ ...u, ips: u.ips.size })).sort((a, b) => b.logins - a.logins);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  const today = ymd(Date.now());
  let users = new Map(), rows = [], view = 'logins', shown = [];
  const picked = new Set();

  // ❄️ Freeze (UserLogin.IsFrozen) or ⛔ deactivate (User.IsActive) the selected inactive users.
  async function act(kind) {
    const ids = [...picked];
    const verb = kind === 'freeze' ? 'Freeze' : 'Deactivate';
    if (ids.includes(conn.user?.Id)) { toast('You picked yourself, untick your own user first', 'bad'); return; }
    if (!(await confirmWrite(conn, `${verb} ${ids.length} user(s)?\n\n${kind === 'freeze' ? 'They will not be able to log in until unfrozen in Setup → Users.' : 'They lose access and their licence is freed. Their records stay. You can reactivate them later in Setup → Users.'}`))) return;
    try {
      let recs = ids.map((Id) => ({ attributes: { type: 'User' }, Id, IsActive: false }));
      if (kind === 'freeze') {
        const ul = [];
        for (let i = 0; i < ids.length; i += 200) ul.push(...(await conn.query(`SELECT Id FROM UserLogin WHERE UserId IN ('${ids.slice(i, i + 200).join("','")}')`)).records);
        recs = ul.map((x) => ({ attributes: { type: 'UserLogin' }, Id: x.Id, IsFrozen: true }));
      }
      let ok = 0; const bad = [];
      for (let i = 0; i < recs.length; i += 200) for (const r of await conn.updateRecords(recs.slice(i, i + 200))) { if (r.success) ok++; else bad.push(r.errors?.[0]?.message); }
      if (kind === 'deactivate') ids.forEach((id) => { const u = users.get(id.slice(0, 15)); if (u) u.IsActive = false; });
      picked.clear();
      toast(`${verb}: ${ok} done${bad.length ? `, ${bad.length} failed: ${bad[0]}` : ''}`, bad.length ? 'bad' : 'ok');
      draw();
    } catch (e) { toast(e.message, 'bad'); }
  }
  root.innerHTML = `
    <div class="pane-head"><h2>🔐 Login History</h2>
      <p class="sub">Who logged in, when, from where and with what result. Filter by profile, user, status and date range, see totals per user, and find users who have not logged in for a while.</p></div>
    <div class="dc-tabs"><button class="dc-tab on" data-v="logins">🕘 Logins</button><button class="dc-tab" data-v="users">👥 By user</button><button class="dc-tab" data-v="geo">🗺 By location</button><button class="dc-tab" data-v="idle">💤 Not logged in</button></div>
    <div class="toolbar lh-bar">
      <span data-only="logins users geo"><select data-el="preset"><option value="1">Last 24 hours</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="c">Custom range</option></select>
        <input class="input sm" type="date" data-el="from" hidden> <input class="input sm" type="date" data-el="to" hidden></span>
      <span data-only="idle" hidden><b>Not logged in for</b> <select data-el="days"><option>7</option><option>30</option><option>60</option><option selected>90</option><option>180</option><option>365</option></select> days
        <label class="chk"><input type="checkbox" data-el="never" checked> include never logged in</label></span>
      <select data-el="profile"><option value="">All profiles</option></select>
      <select data-el="status" data-only="logins users geo"><option value="">Any status</option><option value="ok">Success</option><option value="bad">Failed</option></select>
      <input class="input sm" data-el="q" placeholder="User, username, IP, app…">
      <button class="btn sm primary" data-a="load" data-only="logins users geo">Load</button>
      <span class="grow"></span><span class="muted" data-el="n"></span>
      <button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="xlsx">⬇ Excel</button>
    </div>
    <div class="cards" data-el="cards"></div>
    <div data-el="out">${spinner('Loading users…')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function loadUsers() {
    const r = await conn.query('SELECT Id, Name, Username, IsActive, LastLoginDate, CreatedDate, Profile.Name, Profile.UserLicense.Name FROM User', { max: 100000 });
    users = new Map(r.records.map((u) => [u.Id.slice(0, 15), u]));
    el('profile').innerHTML = '<option value="">All profiles</option>' + [...new Set(r.records.map((u) => u.Profile?.Name).filter(Boolean))].sort().map((p) => `<option>${esc(p)}</option>`).join('');
  }

  function range() {
    const p = el('preset').value;
    if (p === 'c') return [el('from').value, el('to').value || today];
    return [ymd(Date.now() - Number(p) * DAY), today];
  }

  async function loadLogins() {
    const [from, to] = range();
    el('out').innerHTML = spinner('Loading logins…');
    try {
      if (!users.size) await loadUsers();
      // shortcut: newest 50,000 logins in the range only; for more use Event Log Files (LoginEvent / Login log).
      const opts = { max: 50000, onProgress: (n, t) => { el('n').textContent = `Fetched ${n.toLocaleString()} of ${t.toLocaleString()}…`; } };
      const base = 'UserId, LoginTime, Status, SourceIp, Application, LoginType, Browser, Platform, LoginUrl';
      // Where from (LoginGeo) when this user may read it; without it the rest still works.
      const r = await conn.query(`SELECT ${base}, LoginGeo.Country, LoginGeo.City FROM LoginHistory${loginWhere(from, to)} ORDER BY LoginTime DESC`, opts)
        .catch(() => conn.query(`SELECT ${base} FROM LoginHistory${loginWhere(from, to)} ORDER BY LoginTime DESC`, opts));
      rows = r.records.map((x) => { const u = users.get(String(x.UserId).slice(0, 15)) || {}; return { ...x, user: u.Name || x.UserId, username: u.Username || '', profile: u.Profile?.Name || '' }; });
      rows.more = !r.done;
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  function filtered() {
    const prof = el('profile').value, st = el('status').value, q = el('q').value.trim().toLowerCase();
    return rows.filter((r) => (!prof || r.profile === prof)
      && (!st || (st === 'ok') === (r.Status === 'Success'))
      && (!q || [r.user, r.username, r.SourceIp, r.Application, r.Browser, r.Platform].some((v) => String(v || '').toLowerCase().includes(q))));
  }

  const userLink = (id, name, sub) => `<a href="${esc(conn.baseUrl)}/${esc(id)}" target="_blank" rel="noopener">${esc(name)}</a>${sub ? ` <span class="muted mini">${esc(sub)}</span>` : ''}`;
  const when = (t) => (t ? new Date(t).toLocaleString() : '—');
  const card = (v, l, cls = '') => `<div class="card ${cls}"><div class="v">${typeof v === 'number' ? v.toLocaleString() : esc(v)}</div><div class="l">${l}</div></div>`;
  let cols = [];

  function draw() {
    root.querySelectorAll('[data-only]').forEach((x) => { x.hidden = !x.dataset.only.split(' ').includes(view); });
    root.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
    if (view === 'idle') {
      const prof = el('profile').value, q = el('q').value.trim().toLowerCase();
      const active = [...users.values()].filter((u) => u.IsActive && (el('never').checked || u.LastLoginDate));
      shown = idleUsers(active, Number(el('days').value)).filter((u) => (!prof || u.profile === prof) && (!q || `${u.name} ${u.username}`.toLowerCase().includes(q)));
      const never = shown.filter((u) => u.last === 'Never').length;
      el('cards').innerHTML = card(shown.length, 'Inactive users', shown.length ? 'warn' : '') + card(never, 'Never logged in') + card(active.length, 'Active users');
      cols = [{ key: 'sel', label: '', head: `<input type="checkbox" data-lh-all title="Select all shown" ${shown.length && shown.every((u) => picked.has(u.id)) ? 'checked' : ''}>`, render: (u) => `<input type="checkbox" data-lh="${esc(u.id)}" ${picked.has(u.id) ? 'checked' : ''}>` }, { key: 'name', label: 'User', render: (u) => userLink(u.id, u.name, u.username) }, { key: 'profile', label: 'Profile' }, { key: 'license', label: 'License' }, { key: 'last', label: 'Last login' }, { key: 'created', label: 'Created' }];
      el('n').textContent = `${shown.length.toLocaleString()} user(s)`;
      const acts = `<div class="toolbar"><span class="muted">${picked.size} selected</span><button class="btn sm" data-lh-act="freeze" ${picked.size ? '' : 'disabled'} title="They can't log in until unfrozen; licence and data stay">❄️ Freeze</button><button class="btn sm danger" data-lh-act="deactivate" ${picked.size ? '' : 'disabled'} title="Frees the licence. Records they own stay">⛔ Deactivate</button></div>`;
      el('out').innerHTML = shown.length ? acts + table(cols, shown, { maxRows: 5000 }) : empty('Every active user has logged in within this period.');
      cols = cols.slice(1);
      return;
    }
    const f = filtered();
    const failed = f.filter((r) => r.Status !== 'Success').length;
    const per = byUser(f);
    el('cards').innerHTML = card(f.length, 'Logins') + card(failed, 'Failed', failed ? 'bad' : '') + card(per.length, 'Users') + card(new Set(f.map((r) => r.SourceIp)).size, 'IP addresses');
    el('n').textContent = rows.more ? 'Showing the newest 50,000 logins. Narrow the dates for older ones.' : '';
    if (view === 'geo') {
      const g = new Map();
      for (const r of f) {
        const k = r.LoginGeo ? [r.LoginGeo.City, r.LoginGeo.Country].filter(Boolean).join(', ') || 'Unknown' : 'Unknown (no location access)';
        const x = g.get(k) || g.set(k, { place: k, logins: 0, failed: 0, users: new Set(), ips: new Set() }).get(k);
        x.logins++; if (r.Status !== 'Success') x.failed++; x.users.add(r.UserId); x.ips.add(r.SourceIp);
      }
      shown = [...g.values()].map((x) => ({ ...x, users: x.users.size, ips: x.ips.size })).sort((a, b) => b.logins - a.logins);
      const max = Math.max(1, ...shown.map((x) => x.logins));
      cols = [{ key: 'place', label: 'Location' }, { key: 'logins', label: 'Logins', render: (x) => `<span style="display:inline-block;height:8px;width:${Math.round((x.logins / max) * 120)}px;background:var(--accent,#e8752a);border-radius:4px;margin-right:6px"></span>${x.logins}` },
        { key: 'failed', label: 'Failed', render: (x) => (x.failed ? `<b class="bad">${x.failed}</b>` : '0') }, { key: 'users', label: 'Users' }, { key: 'ips', label: 'IPs' }];
    } else if (view === 'users') {
      shown = per;
      cols = [{ key: 'user', label: 'User', render: (u) => userLink(u.UserId, u.user, u.username) }, { key: 'profile', label: 'Profile' }, { key: 'logins', label: 'Logins' },
        { key: 'failed', label: 'Failed', render: (u) => (u.failed ? `<b class="bad">${u.failed}</b>` : '0') }, { key: 'lastOk', label: 'Last successful', render: (u) => esc(when(u.lastOk)) }, { key: 'ips', label: 'IPs' }];
    } else {
      shown = f;
      cols = [{ key: 'LoginTime', label: 'Time', render: (r) => esc(when(r.LoginTime)) }, { key: 'user', label: 'User', render: (r) => userLink(r.UserId, r.user, r.username) }, { key: 'profile', label: 'Profile' },
        { key: 'Status', label: 'Status', render: (r) => (r.Status === 'Success' ? '<span class="ok">Success</span>' : `<b class="bad">${esc(r.Status)}</b>`) },
        { key: 'SourceIp', label: 'Source IP' }, { key: 'Application', label: 'Application' }, { key: 'LoginType', label: 'Login type' }, { key: 'Browser', label: 'Browser' }, { key: 'Platform', label: 'Platform' }];
    }
    el('out').innerHTML = shown.length ? table(cols, shown, { maxRows: 5000 }) : empty('No logins match.');
  }

  root.addEventListener('click', (e) => {
    const la = e.target.closest('[data-lh-act]');
    if (la) { act(la.dataset.lhAct); return; }
    const v = e.target.closest('[data-v]');
    if (v) { view = v.dataset.v; draw(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'load') loadLogins();
    if (a === 'csv' || a === 'xlsx') {
      const keys = cols.map((c) => c.key), name = `login-history-${view}-${stamp()}`;
      if (a === 'csv') download(name + '.csv', toCSV(keys, shown)); else downloadXlsx(name + '.xlsx', keys, shown, 'Logins');
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.dataset.lh) { e.target.checked ? picked.add(e.target.dataset.lh) : picked.delete(e.target.dataset.lh); draw(); return; }
    if (e.target.matches('[data-lh-all]')) { shown.forEach((u) => (e.target.checked ? picked.add(u.id) : picked.delete(u.id))); draw(); return; }
    if (e.target === el('preset')) { const c = e.target.value === 'c'; el('from').hidden = el('to').hidden = !c; if (!c) loadLogins(); return; }
    if (e.target === el('from') || e.target === el('to')) { if (el('from').value) loadLogins(); return; }
    draw();
  });
  let t;
  el('q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(draw, 200); });
  el('from').value = ymd(Date.now() - 7 * DAY); el('to').value = today;
  loadLogins();
}
