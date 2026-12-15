import { $, esc, fmtDate, spinner, errorBox, empty, table, copyText, debounce, toast } from '../util.js';
import { confirmWrite } from '../guard.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>👤 Users</h2><p class="sub">Find any user by name, username or email. Open, log in as (needs admin "Login as any user"), or check their permissions.</p></div>
    <div class="toolbar">
      <input class="input wide" placeholder="Search name, username, email…" data-el="q">
      <label class="chk"><input type="checkbox" data-el="active" checked> Active only</label>
      <label class="chk" title="Users who never logged in or last logged in more than 90 days ago. Works without a search term."><input type="checkbox" data-el="stale"> Not logged in 90+ days</label>
    </div>
    <div data-el="out">${empty('Type to search users.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const safe = (s) => s.replace(/['\\%_]/g, (c) => '\\' + c);

  async function search() {
    const q = el('q').value.trim();
    const stale = el('stale').checked;
    if (q.length < 2 && !stale) { el('out').innerHTML = empty('Type at least 2 characters.'); return; }
    el('out').innerHTML = spinner('Searching…');
    const like = `'%${safe(q)}%'`;
    const where = [
      q.length >= 2 ? `(Name LIKE ${like} OR Username LIKE ${like} OR Email LIKE ${like})` : '',
      el('active').checked ? 'IsActive = true' : '',
      stale ? "(LastLoginDate = null OR LastLoginDate < LAST_N_DAYS:90) AND UserType = 'Standard'" : '',
    ].filter(Boolean).join(' AND ');
    try {
      const r = await conn.query(`SELECT Id, Name, Username, Email, IsActive, Profile.Name, UserRole.Name, LastLoginDate, UserType, UserPreferencesUserDebugModePref FROM User WHERE ${where} ORDER BY ${stale ? 'LastLoginDate ASC NULLS FIRST' : 'Name'} LIMIT ${stale ? 200 : 50}`);
      if (!r.records.length) { el('out').innerHTML = empty('No users found.'); return; }
      el('out').innerHTML = table([
        { key: 'Name', label: 'Name', render: (u) => `<b>${esc(u.Name)}</b>${u.IsActive ? '' : ' <span class="badge muted">Inactive</span>'}<br><small class="muted">${esc(u.Username)}</small>` },
        { key: 'Email', label: 'Email' },
        { key: 'p', label: 'Profile / Role', render: (u) => `${esc(u.Profile?.Name || '')}<br><small class="muted">${esc(u.UserRole?.Name || '')}</small>` },
        { key: 'LastLoginDate', label: 'Last login', render: (u) => esc(fmtDate(u.LastLoginDate)) },
        { key: 'a', label: '', render: (u) => `<div class="actions">
            <a class="btn sm" target="_blank" rel="noopener" href="${esc(userUrl(u.Id))}">Open ↗</a>
            ${u.IsActive && u.Id !== conn.user?.Id ? `<a class="btn sm" target="_blank" rel="noopener" href="${esc(loginAsUrl(u.Id))}" title="Opens Salesforce logged in as this user">🔑 Login as</a>
              <button class="btn sm" data-incog="${esc(u.Id)}" title="Logs in as this user in a new incognito window, so your own session in this window stays as it is">🕶 Incognito</button>` : ''}
            <button class="btn sm" data-sum="${esc(u.Id)}" title="Everything this user can do, and compare with another user">📋 Access summary</button>
            <button class="btn sm" data-perm="${esc(u.Id)}">🛡 Permissions</button>
            <button class="btn sm ghost" data-trace="${esc(u.Id)}" title="Record this user's debug logs for the next hour (see 📜 Debug Logs)">🐞 Debug log (1 hr)</button>
            <button class="btn sm ghost" data-dbg="${esc(u.Id)}" data-on="${u.UserPreferencesUserDebugModePref ? '1' : ''}" title="Lightning components debug mode: slower pages, readable JavaScript errors">${u.UserPreferencesUserDebugModePref ? '⚙️ Debug mode: ON' : '⚙️ Debug mode: off'}</button>
            ${u.IsActive && u.Id !== conn.user?.Id ? `<button class="btn sm ghost" data-reset="${esc(u.Id)}" data-uname="${esc(u.Name)}" title="Sends this user a password reset email">🔑 Reset password</button>` : ''}
            <button class="btn sm ghost" data-copy="${esc(u.Id)}">Copy Id</button></div>` },
      ], r.records);
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  const userUrl = (id) => `${conn.lightningUrl}/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1&isUserEntityOverride=1`)}`;
  const loginAsPath = (id) => `/servlet/servlet.su?oid=${conn.orgId}&suorgadminid=${id}&retURL=${encodeURIComponent('/lightning/setup/ManageUsers/home')}&targetURL=${encodeURIComponent('/lightning/page/home')}`;
  const loginAsUrl = (id) => `${conn.baseUrl}${loginAsPath(id)}`;

  async function setDebugMode(id, on) {
    if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id)) return;
    if (!(await confirmWrite(conn, `Turn Lightning debug mode ${on ? 'ON' : 'OFF'} for this user? ${on ? 'Pages load slower but JavaScript errors become readable.' : ''}`))) return;
    try { await conn.rest(`/sobjects/User/${id}`, { method: 'PATCH', body: { UserPreferencesUserDebugModePref: on } }); toast(`Debug mode ${on ? 'on' : 'off'}`, 'ok'); search(); } catch (er) { toast(er.message, 'bad'); }
  }
  async function resetPassword(id, name) {
    if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id)) return;
    if (!(await confirmWrite(conn, `Reset the password of ${name}? Salesforce emails them a link and their current password stops working.`))) return;
    try { await conn.rest(`/sobjects/User/${id}/password`, { method: 'DELETE' }); toast(`Password reset email sent to ${name}`, 'ok'); } catch (er) { toast(er.message, 'bad'); }
  }

  // Login as in incognito: a new incognito window signs in with this session (frontdoor.jsp), then runs Login As there.
  // Incognito keeps its own cookies, so this window's session is not switched to the other user.
  async function loginIncognito(id) {
    if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id)) return;
    const url = `${conn.baseUrl}/secur/frontdoor.jsp?sid=${encodeURIComponent(conn.sid)}&retURL=${encodeURIComponent(loginAsPath(id))}`;
    try {
      await chrome.windows.create({ url, incognito: true });
    } catch (e) {
      toast('Could not open an incognito window. In chrome://extensions (or edge://extensions) open SF DevKit → Details and turn on "Allow in Incognito", then try again.', 'bad');
    }
  }

  el('q').addEventListener('input', debounce(search, 350));
  el('active').addEventListener('change', search);
  el('stale').addEventListener('change', search);
  root.addEventListener('click', (e) => {
    const p = e.target.closest('[data-perm]');
    if (p) ctx.go('perms', { userId: p.dataset.perm });
    const sm = e.target.closest('[data-sum]');
    if (sm) ctx.go('useraccess', { userId: sm.dataset.sum });
    const c = e.target.closest('[data-copy]');
    if (c) copyText(c.dataset.copy);
    const g = e.target.closest('[data-incog]');
    if (g) loginIncognito(g.dataset.incog);
    const tr = e.target.closest('[data-trace]');
    if (tr) conn.ensureTraceFlag(60, tr.dataset.trace).then((r) => toast(`Debug logs on until ${r.expires.toLocaleTimeString()}. Open 📜 Debug Logs to read them.`, 'ok')).catch((er) => toast(er.message, 'bad'));
    const db = e.target.closest('[data-dbg]');
    if (db) setDebugMode(db.dataset.dbg, !db.dataset.on);
    const rs = e.target.closest('[data-reset]');
    if (rs) resetPassword(rs.dataset.reset, rs.dataset.uname);
  });
  return {};
}
