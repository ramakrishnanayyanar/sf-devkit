import { $, esc, spinner, errorBox, table, toCSV, download, stamp, pct } from '../util.js';

/** Active users with a license who have not logged in for `days` (or never). */
export function idleUsers(users, days = 90, now = Date.now()) {
  const cut = now - days * 86400000;
  return users.filter((u) => !u.LastLoginDate || Date.parse(u.LastLoginDate) < cut)
    .map((u) => ({ id: u.Id, name: u.Name, username: u.Username, license: u.Profile?.UserLicense?.Name || '', profile: u.Profile?.Name || '', last: u.LastLoginDate ? String(u.LastLoginDate).slice(0, 10) : 'Never', created: String(u.CreatedDate || '').slice(0, 10) }))
    .sort((a, b) => (a.last === 'Never' ? '' : a.last).localeCompare(b.last === 'Never' ? '' : b.last));
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let lic = []; let users = []; let idle = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🎫 License Usage</h2>
      <p class="sub">How many licenses are used, and active users who hold one but have not logged in for a while, so you can free those licenses.</p></div>
    <div data-el="lic">${spinner()}</div>
    <div class="toolbar"><b>Not logged in for</b> <select data-el="days"><option>30</option><option>60</option><option selected>90</option><option>180</option><option>365</option></select> days
      <select data-el="lf"><option value="">All licenses</option></select><span class="grow"></span><span class="muted" data-el="n"></span><button class="btn sm" data-a="csv">⬇ CSV</button></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function load() {
    try {
      [lic, users] = await Promise.all([
        conn.query("SELECT Name, Status, TotalLicenses, UsedLicenses FROM UserLicense WHERE Status = 'Active' AND TotalLicenses > 0").then((r) => r.records),
        conn.query('SELECT Id, Name, Username, LastLoginDate, CreatedDate, Profile.Name, Profile.UserLicense.Name FROM User WHERE IsActive = true', { max: 100000 }).then((r) => r.records),
      ]);
      el('lic').innerHTML = table([
        { key: 'Name', label: 'License' },
        { key: 'u', label: 'Used', render: (l) => { const p = pct(l.UsedLicenses, l.TotalLicenses) ?? 0; return `<div class="bar ${p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok'}"><span style="width:${Math.min(100, p)}%"></span></div> <b>${l.UsedLicenses} / ${l.TotalLicenses}</b>`; } },
        { key: 'free', label: 'Free', render: (l) => esc(l.TotalLicenses - l.UsedLicenses) },
      ], lic.sort((a, b) => b.UsedLicenses - a.UsedLicenses));
      el('lf').innerHTML = `<option value="">All licenses</option>${[...new Set(users.map((u) => u.Profile?.UserLicense?.Name).filter(Boolean))].sort().map((n) => `<option>${esc(n)}</option>`).join('')}`;
      draw();
    } catch (e) { el('lic').innerHTML = errorBox(e); }
  }
  function draw() {
    const f = el('lf').value;
    idle = idleUsers(users, Number(el('days').value)).filter((u) => !f || u.license === f);
    el('n').textContent = `${idle.length} user(s)`;
    el('out').innerHTML = table([
      { key: 'name', label: 'User', render: (u) => `<a href="${esc(conn.baseUrl)}/${esc(u.id)}" target="_blank" rel="noopener">${esc(u.name)}</a> <span class="muted mini">${esc(u.username)}</span>` },
      { key: 'license', label: 'License' }, { key: 'profile', label: 'Profile' }, { key: 'last', label: 'Last login' }, { key: 'created', label: 'Created' },
    ], idle, { maxRows: 5000 });
  }
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="days"],[data-el="lf"]')) draw(); });
  root.addEventListener('click', (e) => { if (e.target.closest('[data-a="csv"]')) download(`idle-users-${stamp()}.csv`, toCSV(['name', 'username', 'license', 'profile', 'last', 'created'], idle)); });
  load();
}
