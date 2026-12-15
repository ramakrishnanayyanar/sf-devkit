// Privileged Access: who holds powerful permissions (and through which profile or permission set), plus permission sets nobody uses.
import { $, esc, spinner, errorBox, table, empty } from '../util.js';
import { downloadXlsxBook } from '../xlsx.js';
import { PRIVILEGED } from '../orgtools.js';

/** Users × permissions from assignment rows [{perm, user, username, profile, via}]. Pure. */
export function byUser(rows) {
  const m = new Map();
  for (const r of rows) {
    const u = m.get(r.username) || m.set(r.username, { user: r.user, username: r.username, profile: r.profile, perms: new Set() }).get(r.username);
    u.perms.add(r.perm);
  }
  return [...m.values()].map((u) => ({ ...u, count: u.perms.size, list: [...u.perms].join(', ') })).sort((a, b) => b.count - a.count || a.user.localeCompare(b.user));
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = []; let unused = []; let users = []; let notes = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🔑 Privileged Access</h2><p class="sub">Active users who hold powerful permissions such as Modify All Data, View All Data or Manage Users, and whether a profile or a permission set gives it. Also lists permission sets assigned to nobody. Read-only.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="run">↻ Check</button><span class="grow"></span><button class="btn sm" data-a="xlsx">⬇ Excel</button></div>
    <div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function run() {
    el('out').innerHTML = spinner('Reading permission assignments…');
    rows = []; notes = [];
    await Promise.all(PRIVILEGED.map(async ([field, label]) => {
      try {
        const r = await conn.query(`SELECT Assignee.Name, Assignee.Username, Assignee.Profile.Name, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name FROM PermissionSetAssignment WHERE PermissionSet.${field} = true AND Assignee.IsActive = true`, { max: 50000 });
        for (const a of r.records) rows.push({ perm: label, user: a.Assignee ? a.Assignee.Name : '', username: a.Assignee ? a.Assignee.Username : '', profile: a.Assignee && a.Assignee.Profile ? a.Assignee.Profile.Name : '', via: a.PermissionSet.IsOwnedByProfile ? `Profile: ${a.PermissionSet.Profile ? a.PermissionSet.Profile.Name : ''}` : `Permission set: ${a.PermissionSet.Label}` });
      } catch (e) { notes.push(`${label}: ${e.message}`); }
    }));
    try {
      const ps = await conn.query('SELECT Id, Name, Label, Type, LastModifiedDate, (SELECT Id FROM Assignments LIMIT 1) FROM PermissionSet WHERE IsOwnedByProfile = false AND NamespacePrefix = null ORDER BY Label', { max: 10000 });
      unused = ps.records.filter((p) => !(p.Assignments && p.Assignments.records && p.Assignments.records.length) && (!p.Type || p.Type === 'Regular')).map((p) => ({ Label: p.Label, Name: p.Name, modified: String(p.LastModifiedDate || '').slice(0, 10), Id: p.Id }));
    } catch (e) { unused = []; notes.push(`Unused permission sets: ${e.message}`); }
    users = byUser(rows);
    draw();
  }

  function draw() {
    const per = PRIVILEGED.map(([, label, why]) => ({ label, why, n: new Set(rows.filter((r) => r.perm === label).map((r) => r.username)).size }));
    el('out').innerHTML = `${notes.length ? `<div class="note">${notes.map(esc).join('<br>')}</div>` : ''}
      <div class="cards small">${per.map((p) => `<div class="card ${p.n > 10 ? 'warn' : ''}" title="${esc(p.why)}"><div class="v">${p.n}</div><div class="l">${esc(p.label)}</div></div>`).join('')}</div>
      <h3>Users with powerful permissions (${users.length})</h3>
      ${users.length ? table([{ key: 'user', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'profile', label: 'Profile' }, { key: 'count', label: '#' }, { key: 'list', label: 'Permissions' }], users, { maxRows: 5000 }) : empty('Nobody.')}
      <details><summary><b>Where each permission comes from (${rows.length})</b></summary>${table([{ key: 'perm', label: 'Permission' }, { key: 'user', label: 'User' }, { key: 'via', label: 'Given by' }], rows, { maxRows: 10000 })}</details>
      <h3>Permission sets assigned to nobody (${unused.length})</h3>
      ${unused.length ? table([{ key: 'Label', label: 'Permission set', render: (p) => `<a href="${esc(conn.lightningUrl)}/lightning/setup/PermSets/page?address=%2F${esc(p.Id)}" target="_blank" rel="noopener">${esc(p.Label)}</a>` }, { key: 'Name', label: 'API name' }, { key: 'modified', label: 'Last changed' }], unused) : empty('None.')}`;
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'run') run();
    if (a === 'xlsx') downloadXlsxBook(`privileged_access_${conn.host.split('.')[0]}.xlsx`, [
      { name: 'Users', columns: [{ key: 'user', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'profile', label: 'Profile' }, { key: 'count', label: 'Count' }, { key: 'list', label: 'Permissions' }], rows: users },
      { name: 'Where from', columns: [{ key: 'perm', label: 'Permission' }, { key: 'user', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'via', label: 'Given by' }], rows },
      { name: 'Unused permission sets', columns: ['Label', 'Name', { key: 'modified', label: 'Last changed' }], rows: unused },
    ]);
  });
  run().catch((e) => { el('out').innerHTML = errorBox(e); });
  return {};
}
