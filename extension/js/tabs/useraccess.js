// User Access Summary: everything one user can do (like Salesforce's "View Summary"), and a side-by-side
// compare of two users. Reuses access-core: a user's access = the merge of every permission set assigned to them.
import { $, esc, fmtDate, spinner, errorBox, empty, table, toast, toCSV, download, stamp } from '../util.js';
import { confirmWrite } from '../guard.js';
import { userPicker } from '../userpick.js';
import { loadSnapshots, mergeSnapshots, compareRows, CATEGORIES } from '../access-core.js';

const USER_FIELDS = 'Id, Name, Username, Email, IsActive, UserType, LastLoginDate, CreatedDate, Profile.Name, Profile.UserLicense.Name, UserRole.Name, Manager.Name, TimeZoneSidKey, LanguageLocaleKey, FederationIdentifier';
const ID_RE = /^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/;

/** Loads one user's complete access. */
export async function loadUserAccess(conn, userId, onStatus = () => {}) {
  if (!ID_RE.test(userId)) throw new Error('Not a user Id.');
  onStatus('Reading user…');
  const user = (await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE Id = '${userId}'`)).records[0];
  if (!user) throw new Error('User not found.');
  const psaBase = 'Id, PermissionSetId, PermissionSet.Label, PermissionSet.Name, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSetGroupId, PermissionSetGroup.MasterLabel';
  let psa;
  try { psa = (await conn.query(`SELECT ${psaBase}, ExpirationDate FROM PermissionSetAssignment WHERE AssigneeId = '${userId}'`)).records; } catch (e) { psa = (await conn.query(`SELECT ${psaBase} FROM PermissionSetAssignment WHERE AssigneeId = '${userId}'`)).records; }
  const psIds = [...new Set(psa.map((a) => a.PermissionSetId))];
  const { snaps, labels, setupNames } = await loadSnapshots(conn, psIds, { categories: CATEGORIES.map(([c]) => c), onStatus });
  const { merged, sources } = mergeSnapshots(snaps, psIds);
  onStatus('Reading groups and queues…');
  const groups = (await conn.query(`SELECT Id, GroupId, Group.Name, Group.DeveloperName, Group.Type FROM GroupMember WHERE UserOrGroupId = '${userId}' AND Group.Type IN ('Regular', 'Queue') ORDER BY Group.Name`)).records;
  onStatus('Reading admin changes…');
  let audit = [];
  try {
    const un = user.Username.replace(/['\\%_]/g, (c) => '\\' + c);
    audit = (await conn.query(`SELECT CreatedDate, CreatedBy.Name, Section, Display FROM SetupAuditTrail WHERE Display LIKE '%${un}%' ORDER BY CreatedDate DESC LIMIT 200`)).records;
  } catch (e) { /* needs View Setup */ }
  return { user, psa, psIds, merged, sources, labels, setupNames, groups, audit };
}

const asgType = (a) => (a.PermissionSet?.IsOwnedByProfile ? 'Profile' : a.PermissionSetGroupId ? 'Permission set group' : 'Permission set');
const asgName = (a) => (a.PermissionSet?.IsOwnedByProfile ? a.PermissionSet.Profile?.Name : a.PermissionSetGroupId ? a.PermissionSetGroup?.MasterLabel : a.PermissionSet?.Label) || a.PermissionSetId;

/** Rows for one permission category, for 1 or 2 users. Pure. */
export function sectionRows(datas, category) {
  const ids = datas.map((_, i) => `u${i}`);
  const snaps = Object.fromEntries(datas.map((d, i) => [ids[i], d.merged]));
  const labels = Object.assign({}, ...datas.map((d) => d.labels));
  const setupNames = Object.assign({}, ...datas.map((d) => d.setupNames));
  return { ids, rows: compareRows(snaps, ids, category, { labels, setupNames }) };
}

/** Assignments and groups as comparable rows (name → present). Pure. */
export function listRows(datas, kind) {
  const ids = datas.map((_, i) => `u${i}`);
  const keyOf = kind === 'asg' ? (a) => `${asgType(a)}: ${asgName(a)}` : (g) => `${g.Group.Type === 'Queue' ? 'Queue' : 'Group'}: ${g.Group.Name}`;
  const all = new Set(datas.flatMap((d) => (kind === 'asg' ? d.psa : d.groups).map(keyOf)));
  return { ids, rows: [...all].sort().map((k) => {
    const values = Object.fromEntries(datas.map((d, i) => [ids[i], (kind === 'asg' ? d.psa : d.groups).some((x) => keyOf(x) === k) ? '✔' : '']));
    return { key: k, label: k, values, differs: new Set(Object.values(values)).size > 1 };
  }) };
}

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📋 User Access Summary</h2><p class="sub">Everything a user can do: profile, permission sets and groups, object, field, system, custom and tab permissions, groups and queues. Pick a second user to compare them side by side.</p></div>
    <div class="toolbar">
      <input class="input" data-el="ua" list="uaUsers" placeholder="User…" autocomplete="off"><datalist id="uaUsers"></datalist>
      <span class="muted">compare with</span>
      <input class="input" data-el="ub" list="ubUsers" placeholder="(optional) second user…" autocomplete="off"><datalist id="ubUsers"></datalist>
      <button class="btn primary" data-a="go">Show</button>
      <span class="grow"></span>
      <button class="btn" data-a="csv" hidden>⬇ Export CSV</button>
    </div>
    <div data-el="out">${empty('Pick a user. Tip: in 👤 Users click "📋 Access summary".')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const pickA = userPicker(el('ua'), $('#uaUsers', root), conn);
  const pickB = userPicker(el('ub'), $('#ubUsers', root), conn);
  let datas = [];
  let allGroups = null;
  let onlyDiffs = true;
  let seq = 0; // newest search wins if two run at once
  let received = false;

  async function go() {
    const a = pickA.get();
    const b = el('ub').value.trim() ? pickB.get() : null;
    if (!a) { el('out').innerHTML = errorBox('Pick a user from the list.'); return; }
    if (el('ub').value.trim() && !b) { el('out').innerHTML = errorBox('Pick the second user from the list, or clear it.'); return; }
    const my = ++seq;
    const status = (m) => { if (my === seq) el('out').innerHTML = spinner(m); };
    try {
      const got = [await loadUserAccess(conn, a.Id, status)];
      if (b) got.push(await loadUserAccess(conn, b.Id, (m) => status(`${b.Name}: ${m}`)));
      if (my !== seq) return;
      datas = got;
      $('[data-a="csv"]', root).hidden = false;
      render();
    } catch (e) { if (my === seq) el('out').innerHTML = errorBox(e); }
  }

  const userCard = (d) => {
    const u = d.user;
    const f = [['Username', u.Username], ['Email', u.Email], ['Profile', u.Profile?.Name], ['Licence', u.Profile?.UserLicense?.Name], ['Role', u.UserRole?.Name || '—'], ['Manager', u.Manager?.Name || '—'],
      ['User type', u.UserType], ['Last login', fmtDate(u.LastLoginDate) || 'never'], ['Created', fmtDate(u.CreatedDate)], ['Time zone', u.TimeZoneSidKey], ['Language', u.LanguageLocaleKey], ['Federation Id', u.FederationIdentifier || '—']];
    return `<div class="card"><h3 style="margin:0 0 6px">${esc(u.Name)} ${u.IsActive ? '' : '<span class="badge bad">inactive</span>'}
      <a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(`${conn.lightningUrl}/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${u.Id}?noredirect=1&isUserEntityOverride=1`)}`)}">Open ↗</a></h3>
      <div class="form-grid">${f.map(([k, v]) => `<div><small class="muted">${esc(k)}</small><div>${esc(v || '')}</div></div>`).join('')}</div></div>`;
  };

  const counts = (d) => [['Assignments', d.psa.length], ['Objects', Object.keys(d.merged.objects).length], ['Fields', Object.keys(d.merged.fields).length], ['System perms', d.merged.system.size],
    ['Custom perms', (d.merged.setup.CustomPermission || new Set()).size], ['Tabs', Object.keys(d.merged.tabs).length], ['Groups & queues', d.groups.length]];

  /** One section: single user → plain list; two users → side by side with differences highlighted. */
  function section(title, { ids, rows }, { granted, open = false } = {}) {
    const two = ids.length > 1;
    const diffs = rows.filter((r) => r.differs).length;
    const shown = two && onlyDiffs ? rows.filter((r) => r.differs) : rows;
    const cols = [{ key: 'label', label: two ? 'Permission' : 'Name', render: (r) => esc(r.label) + (r.group && !['System', 'Object', 'Tab'].includes(r.group) && !r.label.startsWith(r.group) ? ` <small class="muted">${esc(r.group)}</small>` : '') }];
    ids.forEach((id, i) => cols.push({ key: id, label: two ? datas[i].user.Name : 'Access', render: (r) => (r.values[id] ? `<span class="${two && r.differs ? 'hl' : ''}">${esc(r.values[id])}</span>` : `<span class="muted">${two && r.differs ? '—' : ''}</span>`) }));
    if (!two && granted) cols.push({ key: 'g', label: 'Granted by', render: (r) => `<small class="muted">${esc((granted[r.key] || []).join(', '))}</small>` });
    const badge = two ? (diffs ? `<span class="hl">${diffs} different</span>` : '<span class="badge ok">same</span>') : `<span class="cnt">${rows.length}</span>`;
    return `<details ${open ? 'open' : ''}><summary>${esc(title)} ${badge}</summary>${shown.length ? table(cols, shown) : empty(two ? 'No differences.' : 'None.')}</details>`;
  }

  async function groupTools(d) {
    if (!allGroups) {
      try { allGroups = (await conn.query("SELECT Id, Name, Type FROM Group WHERE Type IN ('Regular', 'Queue') ORDER BY Type, Name", { max: 5000 })).records; } catch (e) { allGroups = []; }
    }
    const have = new Set(d.groups.map((g) => g.GroupId));
    return `<div class="toolbar"><select class="input" data-el="gadd"><option value="">— add to a public group or queue —</option>${allGroups.filter((g) => !have.has(g.Id)).map((g) => `<option value="${esc(g.Id)}">${g.Type === 'Queue' ? 'Queue' : 'Group'}: ${esc(g.Name)}</option>`).join('')}</select>
      <button class="btn sm" data-a="gadd">+ Add</button></div>`;
  }

  async function render() {
    const two = datas.length > 1;
    const d = datas[0];
    const psName = Object.fromEntries(datas.flatMap((x) => x.psa.map((a) => [a.PermissionSetId, asgName(a)])));
    const grantedBy = (src) => Object.fromEntries(Object.entries(src).map(([k, ids]) => [k, ids.map((id) => psName[id] || id)]));
    let html = `<div class="cards small">${counts(d).map(([l, v], i) => `<div class="card"><div class="v">${v}${two ? ` <small class="muted">/ ${counts(datas[1])[i][1]}</small>` : ''}</div><div class="l">${esc(l)}</div></div>`).join('')}</div>`;
    html += two ? `<div class="form-grid">${userCard(datas[0])}${userCard(datas[1])}</div><label class="chk"><input type="checkbox" data-el="only" ${onlyDiffs ? 'checked' : ''}> Only show differences</label>` : userCard(d);
    if (two) {
      html += section('Profile, permission sets & groups', listRows(datas, 'asg'), { open: true });
      html += section('Public groups & queues', listRows(datas, 'grp'), { open: true });
    } else {
      html += `<details open><summary>Profile, permission sets & groups <span class="cnt">${d.psa.length}</span></summary>${table([
        { key: 't', label: 'Type', render: (a) => esc(asgType(a)) },
        { key: 'n', label: 'Name', render: (a) => esc(asgName(a)) },
        { key: 'e', label: 'Expires', render: (a) => esc(a.ExpirationDate ? fmtDate(a.ExpirationDate) : '') },
      ], d.psa.slice().sort((x, y) => asgType(y).localeCompare(asgType(x)) || asgName(x).localeCompare(asgName(y))))}</details>`;
      html += `<details open><summary>Public groups & queues <span class="cnt">${d.groups.length}</span></summary>${d.groups.length ? table([
        { key: 't', label: 'Type', render: (g) => (g.Group.Type === 'Queue' ? 'Queue' : 'Public group') },
        { key: 'n', label: 'Name', render: (g) => esc(g.Group.Name) },
        { key: 'x', label: '', render: (g) => `<button class="btn sm ghost" data-grm="${esc(g.Id)}" data-gname="${esc(g.Group.Name)}">✕ Remove</button>` },
      ], d.groups) : empty('Not a direct member of any public group or queue.')}${await groupTools(d)}<div class="note">Direct membership only. Access through roles or nested groups is not listed.</div></details>`;
    }
    html += section('Object permissions', sectionRows(datas, 'objects'), { granted: grantedBy(d.sources.objects), open: !two });
    html += section('Field permissions (FLS)', sectionRows(datas, 'fields'));
    html += section('System permissions', sectionRows(datas, 'system'), { granted: grantedBy(d.sources.system) });
    html += section('Apex classes, Visualforce pages & custom permissions', sectionRows(datas, 'setup'));
    html += section('Tab settings', sectionRows(datas, 'tabs'));
    if (!two) {
      html += `<details><summary>Admin changes to this user (Setup Audit Trail) <span class="cnt">${d.audit.length}</span></summary>${d.audit.length ? table([
        { key: 'CreatedDate', label: 'When', render: (r) => esc(fmtDate(r.CreatedDate)) },
        { key: 'b', label: 'By', render: (r) => esc(r.CreatedBy?.Name || '') },
        { key: 'Section', label: 'Section' },
        { key: 'Display', label: 'Change' },
      ], d.audit) : empty('No changes found in the last 180 days (or you need View Setup).')}</details>`;
    }
    el('out').innerHTML = html;
  }

  function exportCsv() {
    const out = [];
    const names = datas.map((x) => x.user.Name);
    const add = (sec, { ids, rows }) => rows.forEach((r) => out.push({ Section: sec, Item: r.label, ...Object.fromEntries(ids.map((id, i) => [names[i], r.values[id] || ''])), ...(ids.length > 1 ? { Different: r.differs ? 'Yes' : '' } : {}) }));
    add('Assignment', listRows(datas, 'asg'));
    add('Group/Queue', listRows(datas, 'grp'));
    for (const [c, l] of CATEGORIES) add(l, sectionRows(datas, c));
    const cols = ['Section', 'Item', ...names, ...(datas.length > 1 ? ['Different'] : [])];
    download(`user-access-${names.join('-vs-').replace(/[^\w-]+/g, '_')}-${stamp()}.csv`, toCSV(cols, out));
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (a?.dataset.a === 'go') go();
    if (a?.dataset.a === 'csv') exportCsv();
    if (a?.dataset.a === 'gadd') {
      const gid = el('gadd').value;
      if (!/^00G[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(gid)) { toast('Pick a group or queue.', 'warn'); return; }
      const label = el('gadd').selectedOptions[0].textContent;
      if (!(await confirmWrite(conn, `Add ${datas[0].user.Name} to ${label}?`))) return;
      try { await conn.rest('/sobjects/GroupMember/', { method: 'POST', body: { GroupId: gid, UserOrGroupId: datas[0].user.Id } }); toast(`Added to ${label}`, 'ok'); go(); } catch (er) { toast(er.message, 'bad'); }
    }
    const rm = e.target.closest('[data-grm]');
    if (rm) {
      if (!/^011[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(rm.dataset.grm)) return;
      if (!(await confirmWrite(conn, `Remove ${datas[0].user.Name} from ${rm.dataset.gname}?`))) return;
      try { await conn.rest(`/sobjects/GroupMember/${rm.dataset.grm}`, { method: 'DELETE' }); toast(`Removed from ${rm.dataset.gname}`, 'ok'); go(); } catch (er) { toast(er.message, 'bad'); }
    }
  });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="only"]')) { onlyDiffs = e.target.checked; render(); } });

  const api = {
    async receive({ userId }) {
      received = true;
      if (!ID_RE.test(userId || '')) return;
      const r = await conn.query(`SELECT Id, Name, Username, IsActive FROM User WHERE Id = '${userId}'`);
      if (r.records[0]) { pickA.set(r.records[0]); go(); }
    },
  };
  // Opened on its own (menu, Kit): start with the logged-in user.
  setTimeout(() => { if (!received && !el('ua').value && conn.user?.Id) api.receive({ userId: conn.user.Id }); }, 0);
  return api;
}
