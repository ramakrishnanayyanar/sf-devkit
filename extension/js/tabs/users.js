import { $, esc, fmtDate, spinner, errorBox, empty, table, copyText, debounce, toast, modal } from '../util.js';
import { confirmWrite } from '../guard.js';
import { COPY_FIELDS, isFlagField, cloneUserBody, defaultAlias, accessPlan } from '../userclone.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>👤 Users</h2><p class="sub">Find any user by name, username or email. Open, log in as (needs admin "Login as any user"), check their permissions, or 👥 clone them into a new user.</p></div>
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
            <button class="btn sm" data-clone="${esc(u.Id)}" title="Make a new user with this user's profile, role, settings, permission sets, groups, queues and licences">👥 Clone user</button>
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

  // 👥 Clone user: the new user gets the source's profile, role, settings and access; you type the person's details.
  async function cloneUser(id) {
    if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id)) return;
    const body = modal('👥 Clone user', spinner('Reading the user…'));
    let src; let createable; let parts;
    try {
      const d = await conn.describe('User');
      createable = new Set(d.fields.filter((f) => f.createable).map((f) => f.name));
      const flags = d.fields.filter(isFlagField).map((f) => f.name);
      const cols = [...new Set(['Id', 'Name', 'Username', 'Email', ...COPY_FIELDS.filter((f) => createable.has(f)), ...flags])];
      src = (await conn.query(`SELECT ${cols.join(', ')}, Profile.Name, UserRole.Name, Manager.Name FROM User WHERE Id = '${id}'`)).records[0];
      const q = (soql) => conn.query(soql, { max: 2000 }).then((r) => r.records).catch(() => []);
      const [psa, psl, gm, pkg] = await Promise.all([
        q(`SELECT PermissionSetId, PermissionSet.Label, PermissionSetGroupId, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE AssigneeId = '${id}' AND PermissionSet.IsOwnedByProfile = false`),
        q(`SELECT PermissionSetLicenseId, PermissionSetLicense.MasterLabel FROM PermissionSetLicenseAssign WHERE AssigneeId = '${id}'`),
        q(`SELECT GroupId, Group.Name, Group.DeveloperName, Group.Type FROM GroupMember WHERE UserOrGroupId = '${id}' AND Group.Type IN ('Regular', 'Queue')`),
        q(`SELECT PackageLicenseId, PackageLicense.NamespacePrefix FROM UserPackageLicense WHERE UserId = '${id}'`),
      ]);
      parts = {
        psa: psa.map((r) => (r.PermissionSetGroupId ? { id: r.PermissionSetGroupId, label: r.PermissionSetGroup?.MasterLabel, group: true } : { id: r.PermissionSetId, label: r.PermissionSet?.Label })),
        psl: psl.map((r) => ({ id: r.PermissionSetLicenseId, label: r.PermissionSetLicense?.MasterLabel })),
        groups: gm.map((r) => ({ id: r.GroupId, label: r.Group?.Name || r.Group?.DeveloperName, queue: r.Group?.Type === 'Queue' })),
        pkg: pkg.map((r) => ({ id: r.PackageLicenseId, label: r.PackageLicense?.NamespacePrefix })),
      };
    } catch (e) { body.innerHTML = errorBox(e); return; }
    const domain = (src.Username.split('@')[1] || '');
    const n = { psa: parts.psa.length, psl: parts.psl.length, pkg: parts.pkg.length, groups: parts.groups.filter((g) => !g.queue).length, queues: parts.groups.filter((g) => g.queue).length };
    const list = (arr) => (arr.length ? `<span class="muted mini">${arr.slice(0, 6).map((x) => esc(x.label || x.id)).join(', ')}${arr.length > 6 ? ` +${arr.length - 6} more` : ''}</span>` : '');
    const chk = (k, label, arr) => `<label class="chk" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-opt="${k}" ${n[k] ? 'checked' : 'disabled'}><span><b>${label} (${n[k]})</b><br>${list(arr)}</span></label>`;
    body.innerHTML = `<p>New user like <b>${esc(src.Name)}</b>: profile <b>${esc(src.Profile?.Name || '')}</b>${src.UserRole ? `, role <b>${esc(src.UserRole.Name)}</b>` : ''}${src.Manager ? `, manager ${esc(src.Manager.Name)}` : ''}, with the same time zone, locale, language and user licences (Marketing User, Flow User…).</p>
      <div class="form-grid">
        <label>First name <input class="input" data-f="FirstName"></label>
        <label>Last name * <input class="input" data-f="LastName"></label>
        <label>Email * <input class="input" type="email" data-f="Email"></label>
        <label>Username * <input class="input" data-f="Username" placeholder="name@${esc(domain)}"></label>
        <label>Alias <input class="input" data-f="Alias" maxlength="8"></label>
        <label>Nickname <input class="input" data-f="CommunityNickname" placeholder="made from the username"></label>
      </div>
      <h4>Also copy</h4>
      <div style="display:grid;gap:8px">
        ${chk('psa', 'Permission sets and groups', parts.psa)}${chk('psl', 'Permission set licences', parts.psl)}${chk('pkg', 'Managed package licences', parts.pkg)}
        ${chk('groups', 'Public groups', parts.groups.filter((g) => !g.queue))}${chk('queues', 'Queues', parts.groups.filter((g) => g.queue))}
      </div>
      <h4>Then</h4>
      <label class="chk"><input type="checkbox" data-f="IsActive" checked> Active</label>
      <label class="chk"><input type="checkbox" data-el="mail" checked> Email the new user a link to set their password</label>
      <div class="toolbar"><span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-n="go">👥 Create user</button></div>
      <div data-n="res"></div>`;
    const f = (k) => $(`[data-f="${k}"]`, body);
    const fill = () => {
      if (!f('Username').dataset.typed) f('Username').value = f('Email').value.includes('@') ? `${f('Email').value.split('@')[0]}@${domain}` : '';
      if (!f('Alias').dataset.typed) f('Alias').value = defaultAlias(f('FirstName').value, f('LastName').value);
    };
    ['FirstName', 'LastName', 'Email'].forEach((k) => f(k).addEventListener('input', fill));
    ['Username', 'Alias'].forEach((k) => f(k).addEventListener('input', () => { f(k).dataset.typed = '1'; }));
    $('[data-n="go"]', body).onclick = async () => {
      const btn = $('[data-n="go"]', body); const res = $('[data-n="res"]', body);
      let rec;
      try { rec = cloneUserBody(src, { FirstName: f('FirstName').value, LastName: f('LastName').value, Email: f('Email').value, Username: f('Username').value, Alias: f('Alias').value, CommunityNickname: f('CommunityNickname').value, IsActive: f('IsActive').checked }, createable); } catch (e) { toast(e.message, 'bad'); return; }
      if (!(await confirmWrite(conn, `Create user ${rec.Username} like ${src.Name}? A user licence is used if the user is active.`))) return;
      btn.disabled = true; res.innerHTML = spinner('Creating the user…');
      try {
        const newId = (await conn.rest('/sobjects/User/', { method: 'POST', body: rec })).id;
        const opts = {}; body.querySelectorAll('[data-opt]').forEach((c) => { opts[c.dataset.opt] = c.checked; });
        const plan = accessPlan(newId, parts, opts);
        const failed = [];
        for (const [i, p] of plan.entries()) {
          res.innerHTML = spinner(`Copying access ${i + 1} of ${plan.length}: ${esc(p.label || p.type)}…`);
          try { await conn.rest(`/sobjects/${p.type}/`, { method: 'POST', body: p.body }); } catch (e) { failed.push(`${p.label || p.type}: ${e.message}`); }
        }
        let mailed = '';
        if (rec.IsActive && $('[data-el="mail"]', body).checked) { try { await conn.rest(`/sobjects/User/${newId}/password`, { method: 'DELETE' }); mailed = ' A password email was sent.'; } catch (e) { failed.push(`Password email: ${e.message}`); } }
        res.innerHTML = `<div class="${failed.length ? 'warn-box' : 'ok-box'}">✅ Created <b>${esc(rec.Username)}</b> with ${plan.length - failed.length} of ${plan.length} access item(s) copied.${mailed}
          <a target="_blank" rel="noopener" href="${esc(userUrl(newId))}">Open the new user ↗</a>
          ${failed.length ? `<details open><summary>${failed.length} not copied</summary><ul class="mini">${failed.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}</div>`;
        toast('User created', 'ok');
      } catch (e) { res.innerHTML = errorBox(e); btn.disabled = false; }
    };
  }

  el('q').addEventListener('input', debounce(search, 350));
  el('active').addEventListener('change', search);
  el('stale').addEventListener('change', search);
  root.addEventListener('click', (e) => {
    const cl = e.target.closest('[data-clone]');
    if (cl) cloneUser(cl.dataset.clone);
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
