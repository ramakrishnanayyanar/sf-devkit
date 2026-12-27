import { $, esc, spinner, errorBox, empty, table, toast, toCSV, download, stamp } from '../util.js';
import { confirmWrite } from '../guard.js';
import { readXlsx } from '../xlsx.js';
import { parseCSV } from './dataimport.js';

/** Usernames, emails or user Ids from pasted text (one per line, or comma separated). */
export function parseUsers(text) {
  return [...new Set(String(text || '').split(/[\n,;\t]+/).map((s) => s.trim()).filter(Boolean))];
}
const q = (l) => l.map((s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',');
const like = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`);
const USER_FIELDS = 'Id, Name, Username, Email, IsActive, ProfileId, Profile.Name, UserRoleId, UserRole.Name';

/** Finds users by Id, username or email. -> {users, missing:[text]} */
export async function findUsers(conn, keys) {
  const ids = keys.filter((k) => /^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(k));
  const rest = keys.filter((k) => !ids.includes(k));
  const found = [];
  for (let i = 0; i < Math.max(ids.length, rest.length); i += 200) {
    const parts = [];
    if (ids.slice(i, i + 200).length) parts.push(`Id IN (${q(ids.slice(i, i + 200))})`);
    if (rest.slice(i, i + 200).length) parts.push(`Username IN (${q(rest.slice(i, i + 200))}) OR Email IN (${q(rest.slice(i, i + 200))})`);
    found.push(...(await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE ${parts.join(' OR ')}`)).records);
  }
  const hit = (k) => found.some((u) => u.Id.startsWith(k.slice(0, 15)) || u.Username.toLowerCase() === k.toLowerCase() || String(u.Email).toLowerCase() === k.toLowerCase());
  return { users: [...new Map(found.map((u) => [u.Id, u])).values()], missing: keys.filter((k) => !hit(k)) };
}

/** User keys from a CSV/Excel table: a column named Id/Username/Email, else the first column. */
export function keysFromTable(rows) {
  if (!rows.length) return [];
  const h = rows[0].map((c) => String(c).trim().toLowerCase());
  const col = ['id', 'userid', 'username', 'email'].map((n) => h.indexOf(n)).find((i) => i >= 0);
  return parseUsers((col >= 0 ? rows.slice(1) : rows).map((r) => r[col >= 0 ? col : 0]).join('\n'));
}

export const KIND = {
  ps: { label: 'Permission sets', obj: 'PermissionSetAssignment', ref: 'PermissionSetId', who: 'AssigneeId', expires: true },
  psg: { label: 'Permission set groups', obj: 'PermissionSetAssignment', ref: 'PermissionSetGroupId', who: 'AssigneeId', expires: true },
  group: { label: 'Public groups', obj: 'GroupMember', ref: 'GroupId', who: 'UserOrGroupId' },
  queue: { label: 'Queues', obj: 'GroupMember', ref: 'GroupId', who: 'UserOrGroupId' },
  psl: { label: 'Permission set licenses', obj: 'PermissionSetLicenseAssign', ref: 'PermissionSetLicenseId', who: 'AssigneeId' },
};

/** What to do for every user × item. has: Map("userId15|itemId15" -> assignment Id). -> [{user, item, todo, assignId}] */
export function planAssign(users, items, has, add) {
  const out = [];
  for (const u of users) for (const it of items) {
    const a = has.get(`${u.Id.slice(0, 15)}|${it.id.slice(0, 15)}`); // queries may return 15 or 18 character Ids
    const todo = add ? (a ? 'Skip: already has it' : !u.IsActive ? 'Skip: inactive user' : 'Add') : (a ? 'Remove' : 'Skip: does not have it');
    out.push({ user: u, item: it, todo, assignId: a || '' });
  }
  return out;
}

/** Records to insert for the "Add" rows. expires: 'YYYY-MM-DD' or ''; expType: field type from describe. */
export function addRecords(plan, expires = '', expType = 'date') {
  return plan.filter((p) => p.todo === 'Add').map((p) => {
    const k = KIND[p.item.kind];
    const r = { attributes: { type: k.obj }, [k.who]: p.user.Id, [k.ref]: p.item.id };
    if (expires && k.expires) r.ExpirationDate = expType === 'datetime' ? `${expires}T23:59:59.000Z` : expires;
    return r;
  });
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let mode = 'name';
  let items = [];
  let kind = 'ps';
  const users = new Map();      // picked users
  const chosen = new Map();     // picked items id -> item
  let expType = 'date';

  root.innerHTML = `
    <div class="pane-head"><h2>👥 Bulk Assign</h2>
      <p class="sub">Give or take back permission sets, permission set groups, public groups, queues and permission set licenses, for one user or many at once.</p></div>
    <div class="pk3">
      <div class="pkc"><div class="pkh">1 · Find users</div><div data-el="modes"></div>
        <label class="chk mini"><input type="checkbox" data-el="active" checked> Active users only</label></div>
      <div class="pkc"><div class="pkh" data-el="fhead">Matching users</div>
        <div data-el="find"></div>
        <div class="pkf"><span class="muted mini" data-el="rshown"></span><span class="grow"></span><button class="btn sm ghost" data-a="utick">Tick shown</button><button class="btn sm ghost" data-a="uuntick">Untick</button></div>
        <div data-el="rlist"></div></div>
      <div class="pkc"><div class="pkh">Selected users <span class="muted" data-el="ucount"></span></div><div data-el="ulist"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="uclear">Clear all</button></div></div>
    </div>
    <div class="pk3">
      <div class="pkc"><div class="pkh">2 · What to give or take back</div><div data-el="kinds">${spinner()}</div>
        <div class="ba-clone"><button class="btn sm" data-a="clonebtn" title="Pick a user and copy everything they have">👤 Copy access from a user…</button>
          <div data-el="clonebox" hidden><input class="input sm" data-el="cq" placeholder="Type the name of the user to copy…" autocomplete="off"><div class="cs-sug" data-el="csug"></div></div>
          <div data-el="clonenote"></div></div></div>
      <div class="pkc"><div class="pkh">3 · All <span data-el="khead">permission sets</span></div>
        <input class="input sm" data-el="iq" placeholder="Filter by name…">
        <div class="pkf"><span class="muted mini" data-el="ishown"></span><span class="grow"></span><button class="btn sm ghost" data-a="tick">Tick shown</button><button class="btn sm ghost" data-a="untick">Untick</button></div>
        <div data-el="ilist"></div></div>
      <div class="pkc"><div class="pkh">4 · Selected <span class="muted" data-el="icount"></span></div><div data-el="ichosen"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="iclear">Clear all</button></div></div>
    </div>
    <div class="card"><b>5 · Add or remove</b>
      <div class="toolbar"><label>Expires (optional, permission sets and their groups) <input class="input" type="date" data-el="exp"></label>
        <span class="grow"></span><button class="btn primary" data-a="add">Add to user(s)…</button><button class="btn" data-a="remove">Remove from user(s)…</button></div>
    </div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const out = el('out');

  // ---------- step 1: users (search as you type) ----------
  const MODES = [['name', '🔤 By name'], ['username', '✉️ By username / email'], ['profile', '👤 By profile'], ['role', '🏢 By role'], ['query', '🔍 By a query'], ['file', '📄 From a CSV / Excel file']];
  let profiles = []; let roles = [];
  let results = [];          // users shown in the middle column
  let picked = null;         // chosen profile / role {Id, Name}
  let seq = 0;               // ignores answers to older keystrokes
  let timer;
  const active = () => (el('active').checked ? ' AND IsActive = true' : '');
  Promise.all([conn.query('SELECT Id, Name FROM Profile ORDER BY Name').then((r) => r.records).catch(() => []), conn.query('SELECT Id, Name FROM UserRole ORDER BY Name').then((r) => r.records).catch(() => [])])
    .then(([p, r]) => { profiles = p; roles = r; if (mode === 'profile' || mode === 'role') drawResults(); });

  function drawModes() {
    el('modes').innerHTML = MODES.map(([k, l]) => `<button class="pkrow${k === mode ? ' on' : ''}" data-m="${k}"><span>${l}</span></button>`).join('');
  }
  function drawFind() {
    picked = null; results = [];
    el('find').innerHTML = {
      name: '<input class="input sm" data-el="fv" placeholder="Type a name… (e.g. ann, bob ray)" autocomplete="off">',
      username: '<textarea class="code" rows="2" data-el="fv" placeholder="Type part of a username or email, or paste a list (one per line)"></textarea>',
      profile: '<input class="input sm" data-el="fv" placeholder="Type a profile name…" autocomplete="off">',
      role: '<input class="input sm" data-el="fv" placeholder="Type a role name…" autocomplete="off">',
      query: '<textarea class="code" rows="3" data-el="fv" placeholder="SELECT Id FROM User WHERE Department = \'Sales\'"></textarea><div class="pkf"><button class="btn sm" data-a="find">Run</button></div>',
      file: '<input type="file" accept=".csv,.xlsx,.txt" data-el="fv"><div class="muted mini">A column named Id, Username or Email (or the first column)</div>',
    }[mode];
    el('fhead').textContent = { profile: 'Profiles', role: 'Roles' }[mode] || 'Matching users';
    drawResults();
    el('fv')?.focus();
  }
  // Middle column: profiles/roles to pick from, or the matching users with checkboxes.
  function drawResults() {
    const list = mode === 'profile' ? profiles : mode === 'role' ? roles : null;
    if (list && !picked) {
      const f = (el('fv')?.value || '').toLowerCase();
      const hits = list.filter((x) => !f || x.Name.toLowerCase().includes(f));
      el('rshown').textContent = `${hits.length} of ${list.length}`;
      el('rlist').innerHTML = hits.slice(0, 300).map((x) => `<button class="pkrow" data-pick="${esc(x.Id)}"><span>${esc(x.Name)}</span><span class="muted">›</span></button>`).join('') || empty('No match');
      return;
    }
    el('rshown').textContent = results.length ? `${results.length} user(s)${picked ? ` in ${picked.Name}` : ''}` : '';
    el('rlist').innerHTML = (picked ? `<button class="btn sm ghost" data-a="back">‹ Back to ${mode === 'profile' ? 'profiles' : 'roles'}</button>` : '')
      + (results.length ? results.slice(0, 2000).map((u) => `<label class="pkm"><input type="checkbox" data-u="${esc(u.Id)}" ${users.has(u.Id) ? 'checked' : ''}><span>${u.IsActive === false ? '⚪ ' : ''}${esc(u.Name)}<small class="muted">${esc(u.Username)}${u.Profile?.Name ? ` · ${esc(u.Profile.Name)}` : ''}</small></span></label>`).join('')
        : empty(mode === 'name' || mode === 'username' ? 'Start typing to see users.' : 'No users yet.'));
  }
  function drawUsers() {
    el('ucount').textContent = users.size ? `${users.size}` : '';
    el('ulist').innerHTML = users.size ? [...users.values()].sort((a, b) => a.Name.localeCompare(b.Name)).map((u) => `<div class="pkm2"><span>${u.IsActive === false ? '⚪ ' : ''}${esc(u.Name)} <small class="muted">${esc(u.Username)}</small></span><button class="btn sm ghost" data-urm="${esc(u.Id)}" aria-label="Remove ${esc(u.Name)}">✕</button></div>`).join('')
      : empty('No users picked yet.', '👥');
    drawResults();
  }
  async function search() {
    const v = el('fv'); if (!v) return;
    const my = ++seq;
    const t = v.value.trim();
    try {
      let found = []; let missing = [];
      if (mode === 'name') {
        const words = parseUsers(t).filter((w) => w.length >= 2);
        if (words.length) found = (await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE (${words.map((w) => `Name LIKE '%${like(w)}%'`).join(' OR ')})${active()} ORDER BY Name LIMIT 300`)).records;
      } else if (mode === 'username') {
        const keys = parseUsers(t);
        if (keys.length > 1 || /\n/.test(v.value)) ({ users: found, missing } = await findUsers(conn, keys));
        else if (t.length >= 2) found = (await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE (Username LIKE '%${like(t)}%' OR Email LIKE '%${like(t)}%')${active()} ORDER BY Username LIMIT 300`)).records;
      } else if ((mode === 'profile' || mode === 'role') && picked) {
        found = (await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE ${mode === 'profile' ? 'ProfileId' : 'UserRoleId'} = '${picked.Id}'${active()} ORDER BY Name`, { max: 50000 })).records;
      } else if (mode === 'query') {
        if (!/^select\b/i.test(t)) { toast('Write a SELECT query that returns user Ids', 'info'); return; }
        const r = (await conn.query(t, { max: 50000 })).records;
        const ids = [...new Set(r.flatMap((x) => Object.values(x)).filter((x) => typeof x === 'string' && /^005[a-zA-Z0-9]{12,15}$/.test(x)))];
        ({ users: found, missing } = await findUsers(conn, ids));
      } else if (mode === 'file') {
        const f = v.files[0]; if (!f) return;
        const rows = /\.xlsx$/i.test(f.name) ? await readXlsx(f) : parseCSV(await f.text());
        ({ users: found, missing } = await findUsers(conn, keysFromTable(rows)));
      }
      if (my !== seq) return;
      if (el('active').checked) found = found.filter((u) => u.IsActive !== false);
      results = found;
      drawResults();
      if (missing.length) toast(`Not found: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`, 'info');
    } catch (e) { if (my === seq) toast(e.message, 'bad'); }
  }

  // ---------- step 2: what ----------
  Promise.all([
    conn.query("SELECT Id, Label FROM PermissionSet WHERE IsOwnedByProfile = false AND (Type = null OR Type IN ('Regular', 'Session', 'Standard')) ORDER BY Label", { max: 5000 }).then((r) => r.records.map((x) => ({ kind: 'ps', id: x.Id, label: x.Label }))),
    conn.query('SELECT Id, MasterLabel FROM PermissionSetGroup ORDER BY MasterLabel').then((r) => r.records.map((x) => ({ kind: 'psg', id: x.Id, label: x.MasterLabel }))).catch(() => []),
    conn.query("SELECT Id, Name, DeveloperName, Type FROM Group WHERE Type IN ('Regular', 'Queue') ORDER BY Name", { max: 10000 }).then((r) => r.records.map((x) => ({ kind: x.Type === 'Queue' ? 'queue' : 'group', id: x.Id, label: x.Name || x.DeveloperName }))),
    conn.query('SELECT Id, MasterLabel, TotalLicenses, UsedLicenses FROM PermissionSetLicense ORDER BY MasterLabel').then((r) => r.records.map((x) => ({ kind: 'psl', id: x.Id, label: `${x.MasterLabel} (${x.UsedLicenses}/${x.TotalLicenses} used)` }))).catch(() => []),
    conn.describe('PermissionSetAssignment').then((d) => { expType = (d.fields.find((f) => f.name === 'ExpirationDate') || {}).type || ''; }).catch(() => {}),
  ]).then(([a, b, c, d]) => { items = [...a, ...b, ...c, ...d]; drawItems(); }).catch((e) => { el('ilist').innerHTML = errorBox(e); });

  const ICON = { ps: '🔑', psg: '🧩', group: '👥', queue: '📥', psl: '🎫' };
  const shownItems = () => { const f = el('iq').value.toLowerCase(); return items.filter((i) => i.kind === kind && (!f || i.label.toLowerCase().includes(f))); };
  function drawItems() {
    const nSel = (k) => [...chosen.values()].filter((i) => i.kind === k).length;
    el('kinds').innerHTML = Object.entries(KIND).map(([k, v]) => `<button class="pkrow${k === kind ? ' on' : ''}" data-k="${k}"><span>${ICON[k]} ${v.label}</span><span>${nSel(k) ? `<span class="pkb">${nSel(k)}</span> ` : ''}<span class="muted">${items.filter((i) => i.kind === k).length}</span></span></button>`).join('');
    el('khead').textContent = KIND[kind].label.toLowerCase();
    const list = shownItems();
    const all = items.filter((i) => i.kind === kind).length;
    el('ishown').textContent = `${list.length} of ${all} shown`;
    el('ilist').innerHTML = list.slice(0, 2000).map((i) => `<label class="pkm"><input type="checkbox" value="${esc(i.id)}" ${chosen.has(i.id) ? 'checked' : ''}><span>${esc(i.label)}</span></label>`).join('')
      || empty(all ? 'Nothing matches this filter.' : `No ${KIND[kind].label.toLowerCase()} in this org.`);
    const kinds = Object.keys(KIND).filter((k) => nSel(k));
    el('icount').textContent = chosen.size ? `${chosen.size} item(s)` : '';
    el('ichosen').innerHTML = kinds.length ? kinds.map((k) => `<div class="pksel"><button class="pkrow" data-k="${k}"><b>${ICON[k]} ${KIND[k].label}</b><span class="muted">${nSel(k)}</span></button>
      ${[...chosen.values()].filter((i) => i.kind === k).sort((a, b) => a.label.localeCompare(b.label)).map((i) => `<div class="pkm2"><span>${esc(i.label)}</span><button class="btn sm ghost" data-irm="${esc(i.id)}" title="Remove" aria-label="Remove ${esc(i.label)}">✕</button></div>`).join('')}</div>`).join('')
      : empty('Nothing selected yet.', '🗂️');
    el('exp').disabled = chosen.size > 0 && ![...chosen.values()].some((i) => KIND[i.kind].expires);
  }

  // ---------- copy access from a user ("clone user") ----------
  let cloneSrc = null;
  let cseq = 0;
  async function cloneSearch() {
    const t = el('cq').value.trim(); const my = ++cseq;
    if (t.length < 2) { el('csug').innerHTML = ''; return; }
    const r = (await conn.query(`SELECT ${USER_FIELDS} FROM User WHERE (Name LIKE '%${like(t)}%' OR Username LIKE '%${like(t)}%') ORDER BY IsActive DESC, Name LIMIT 20`)).records;
    if (my !== cseq) return;
    el('csug').innerHTML = r.map((u) => `<button class="cs-opt" data-src="${esc(u.Id)}"><b>${u.IsActive ? '' : '⚪ '}${esc(u.Name)}</b><small class="muted">${esc(u.Username)} · ${esc(u.Profile?.Name || '')}</small></button>`).join('') || '<div class="muted mini cs-none">No user found</div>';
    el('csug')._users = r;
  }
  async function cloneFrom(u) {
    el('clonebox').hidden = true;
    el('clonenote').innerHTML = spinner(`Reading ${esc(u.Name)}'s access…`);
    try {
      const id = u.Id;
      const [psa, gm, psl] = await Promise.all([
        conn.query(`SELECT PermissionSetId, PermissionSetGroupId FROM PermissionSetAssignment WHERE AssigneeId = '${id}' AND PermissionSet.IsOwnedByProfile = false`, { max: 5000 }),
        conn.query(`SELECT GroupId FROM GroupMember WHERE UserOrGroupId = '${id}' AND Group.Type IN ('Regular', 'Queue')`, { max: 5000 }),
        conn.query(`SELECT PermissionSetLicenseId FROM PermissionSetLicenseAssign WHERE AssigneeId = '${id}'`, { max: 5000 }).catch(() => ({ records: [] })),
      ]);
      const ids = new Set([...psa.records.map((r) => r.PermissionSetGroupId || r.PermissionSetId), ...gm.records.map((r) => r.GroupId), ...psl.records.map((r) => r.PermissionSetLicenseId)].filter(Boolean).map((x) => x.slice(0, 15)));
      const found = items.filter((i) => ids.has(i.id.slice(0, 15)));
      found.forEach((i) => chosen.set(i.id, i));
      cloneSrc = u;
      drawItems();
      const count = (k) => found.filter((i) => i.kind === k).length;
      el('clonenote').innerHTML = `<div class="ba-cn">✅ Copied from <b>${esc(u.Name)}</b>: ${Object.keys(KIND).map((k) => (count(k) ? `${count(k)} ${KIND[k].label.toLowerCase()}` : '')).filter(Boolean).join(', ') || 'nothing (no extra access)'}.
        <label class="chk mini"><input type="checkbox" data-el="cloneprof"> Also give the same profile (<b>${esc(u.Profile?.Name || '—')}</b>)${u.UserRole?.Name ? ` and role (<b>${esc(u.UserRole.Name)}</b>)` : ''}</label></div>`;
    } catch (e) { el('clonenote').innerHTML = errorBox(e); }
  }
  /** Users whose profile or role differ from the user being copied. */
  const profilePlan = () => (cloneSrc && el('cloneprof')?.checked ? [...users.values()].filter((u) => u.Id !== cloneSrc.Id && (u.ProfileId !== cloneSrc.ProfileId || (cloneSrc.UserRoleId && u.UserRoleId !== cloneSrc.UserRoleId))) : []);

  // ---------- step 3: preview and run ----------
  async function preview(add) {
    if (!users.size || !chosen.size) { toast('Pick at least one user (step 1) and one item (step 2)', 'info'); return; }
    if (add && el('exp').value && !expType) { toast('This org does not support expiry dates on assignments', 'info'); return; }
    out.innerHTML = spinner('Checking current assignments…');
    try {
      const uids = [...users.keys()];
      const has = new Map();
      const byObj = new Map();
      for (const it of chosen.values()) { const k = KIND[it.kind]; const key = `${k.obj}|${k.ref}|${k.who}`; if (!byObj.has(key)) byObj.set(key, []); byObj.get(key).push(it.id); }
      for (const [key, ids] of byObj) {
        const [obj, ref, who] = key.split('|');
        for (let i = 0; i < uids.length; i += 200) {
          const r = await conn.query(`SELECT Id, ${ref}, ${who} FROM ${obj} WHERE ${ref} IN (${q(ids)}) AND ${who} IN (${q(uids.slice(i, i + 200))})`, { max: 100000 });
          r.records.forEach((x) => { if (x[who] && x[ref]) has.set(`${x[who].slice(0, 15)}|${x[ref].slice(0, 15)}`, x.Id); });
        }
      }
      const plan = planAssign([...users.values()], [...chosen.values()], has, add);
      const work = plan.filter((p) => /^(Add|Remove)$/.test(p.todo));
      const prof = add ? profilePlan() : [];
      const profRows = prof.map((u) => ({ user: u, item: { label: `Profile ${cloneSrc.Profile?.Name || ''}${cloneSrc.UserRoleId ? `, role ${cloneSrc.UserRole?.Name || ''}` : ''}`, kind: 'ps' }, todo: `Change from ${u.Profile?.Name || '—'}${cloneSrc.UserRoleId ? ` / ${u.UserRole?.Name || 'no role'}` : ''}` }));
      out.innerHTML = `<div class="card"><b>${work.length}</b> to ${add ? 'add' : 'remove'}${prof.length ? ` · <b>${prof.length}</b> profile/role change(s)` : ''} · ${plan.length - work.length} skipped
        <button class="btn primary" data-a="run" ${work.length || prof.length ? '' : 'disabled'}>${add ? 'Add' : 'Remove'} ${work.length} assignment(s)${prof.length ? ` + ${prof.length} profile change(s)` : ''}</button></div>`
        + (profRows.length ? table([{ key: 'u', label: 'User', render: (p) => `${esc(p.user.Name)} <span class="muted mini">${esc(p.user.Username)}</span>` }, { key: 'i', label: 'Profile / role', render: (p) => `<b>${esc(p.item.label)}</b>` }, { key: 'todo', label: 'Now', render: (p) => `<span class="muted">${esc(p.todo)}</span>` }], profRows) : '') + `
        ${table([{ key: 'u', label: 'User', render: (p) => `${esc(p.user.Name)} <span class="muted mini">${esc(p.user.Username)}</span>` }, { key: 'i', label: 'Item', render: (p) => `${esc(p.item.label)} <span class="muted mini">${esc(KIND[p.item.kind].label)}</span>` }, { key: 'todo', label: 'Will do', render: (p) => (/^Skip/.test(p.todo) ? `<span class="muted">${esc(p.todo)}</span>` : `<b>${esc(p.todo)}</b>`) }], plan, { maxRows: 5000 })}`;
      out.querySelector('[data-a="run"]').onclick = () => run(add, work, prof);
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  async function run(add, work, prof = []) {
    if (!(await confirmWrite(conn, `${add ? 'Add' : 'Remove'} ${work.length} assignment(s) for ${users.size} user(s)${prof.length ? ` and change the profile${cloneSrc.UserRoleId ? '/role' : ''} of ${prof.length} user(s) to match ${cloneSrc.Name}` : ''}?`))) return;
    const results = [];
    const undo = { del: [], readd: [], prof: [] }; // ↩ what reverses this run
    // Profile first (licenses follow the profile), then licenses, then the permission sets that may need them.
    for (let i = 0; i < prof.length; i += 200) {
      const part = prof.slice(i, i + 200);
      try {
        const r = await conn.updateRecords(part.map((u) => ({ attributes: { type: 'User' }, Id: u.Id, ProfileId: cloneSrc.ProfileId, ...(cloneSrc.UserRoleId ? { UserRoleId: cloneSrc.UserRoleId } : {}) })));
        part.forEach((u, k) => { if (r[k]?.success) undo.prof.push({ attributes: { type: 'User' }, Id: u.Id, ProfileId: u.ProfileId, ...(cloneSrc.UserRoleId ? { UserRoleId: u.UserRoleId || null } : {}) }); });
        part.forEach((u, k) => results.push({ user: u.Username, item: `Profile ${cloneSrc.Profile?.Name || ''}`, action: 'Change', status: r[k]?.success ? 'Succeeded' : 'Failed', error: r[k]?.success ? '' : (r[k]?.errors || []).map((e) => e.message).join('; ') }));
      } catch (e) { part.forEach((u) => results.push({ user: u.Username, item: 'Profile', action: 'Change', status: 'Failed', error: e.message })); }
    }
    const order = ['PermissionSetLicenseAssign', 'PermissionSetAssignment', 'GroupMember'];
    const groups = new Map(order.map((o) => [o, []]));
    for (const p of work) groups.get(KIND[p.item.kind].obj).push(p);
    for (const list of groups.values()) {
      for (let i = 0; i < list.length; i += 200) {
        const part = list.slice(i, i + 200);
        out.querySelector('[data-a="run"]').textContent = `Working… ${results.length} of ${work.length}`;
        try {
          const r = add ? await conn.insertRecords(addRecords(part, el('exp').value, expType)) : await conn.deleteRecords(part.map((p) => p.assignId));
          part.forEach((p, k) => { if (r[k]?.success) { if (add) undo.del.push(r[k].id); else undo.readd.push({ ...p, todo: 'Add' }); } });
          part.forEach((p, k) => results.push({ user: p.user.Username, item: p.item.label, action: add ? 'Add' : 'Remove', status: r[k]?.success ? 'Succeeded' : 'Failed', error: r[k]?.success ? '' : (r[k]?.errors || []).map((e) => e.message).join('; ') }));
        } catch (e) { part.forEach((p) => results.push({ user: p.user.Username, item: p.item.label, action: add ? 'Add' : 'Remove', status: 'Failed', error: e.message })); }
      }
    }
    const bad = results.filter((r) => r.status === 'Failed');
    const nUndo = undo.del.length + undo.readd.length + undo.prof.length;
    out.innerHTML = `<div class="card ${bad.length ? 'warn' : 'ok'}">${results.length - bad.length} done · ${bad.length} failed <button class="btn sm" data-a="rescsv">⬇ Results CSV</button>${nUndo ? ` <button class="btn sm" data-a="undo">↩ Undo (${nUndo})</button>` : ''}</div>${bad.length ? table([{ key: 'user', label: 'User' }, { key: 'item', label: 'Item' }, { key: 'error', label: 'Error' }], bad) : ''}`;
    out.querySelector('[data-a="rescsv"]').onclick = () => download(`bulk-assign-${stamp()}.csv`, toCSV(['user', 'item', 'action', 'status', 'error'], results));
    const ub = out.querySelector('[data-a="undo"]');
    if (ub) ub.onclick = async () => {
      if (!(await confirmWrite(conn, `Undo this run? ${undo.del.length ? `${undo.del.length} added assignment(s) are removed. ` : ''}${undo.readd.length ? `${undo.readd.length} removed assignment(s) are added back (without expiry dates). ` : ''}${undo.prof.length ? `${undo.prof.length} user(s) get their old profile/role back.` : ''}`))) return;
      ub.disabled = true; ub.textContent = 'Undoing…';
      let ok = 0; let fail = 0;
      const tally = (r) => r.forEach((x) => (x.success ? ok++ : fail++));
      try {
        for (let i = 0; i < undo.readd.length; i += 200) tally(await conn.insertRecords(addRecords(undo.readd.slice(i, i + 200))));
        const del = [...undo.del].reverse(); // permission sets before the licenses they need
        for (let i = 0; i < del.length; i += 200) tally(await conn.deleteRecords(del.slice(i, i + 200)));
        for (let i = 0; i < undo.prof.length; i += 200) tally(await conn.updateRecords(undo.prof.slice(i, i + 200)));
      } catch (e) { toast(e.message, 'bad'); }
      ub.textContent = `↩ Undone: ${ok} ok${fail ? `, ${fail} failed` : ''}`;
      toast(`Undo: ${ok} ok${fail ? `, ${fail} failed` : ''}`, fail ? 'bad' : 'ok');
    };
    toast(`${results.length - bad.length} done${bad.length ? `, ${bad.length} failed` : ''}`, bad.length ? 'bad' : 'ok');
  }

  root.addEventListener('click', (e) => {
    const m = e.target.closest('[data-m]');
    if (m) { mode = m.dataset.m; drawModes(); drawFind(); return; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { picked = (mode === 'profile' ? profiles : roles).find((x) => x.Id === pk.dataset.pick); results = []; el('rlist').innerHTML = spinner(); search(); return; }
    const k = e.target.closest('[data-k]');
    if (k) { kind = k.dataset.k; drawItems(); return; }
    const urm = e.target.closest('[data-urm]');
    if (urm) { users.delete(urm.dataset.urm); drawUsers(); return; }
    const irm = e.target.closest('[data-irm]');
    if (irm) { chosen.delete(irm.dataset.irm); drawItems(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'find') search();
    if (a === 'back') { picked = null; results = []; drawResults(); }
    if (a === 'uclear') { users.clear(); drawUsers(); }
    if (a === 'clonebtn') { el('clonebox').hidden = !el('clonebox').hidden; if (!el('clonebox').hidden) el('cq').focus(); }
    const src = e.target.closest('[data-src]');
    if (src) { const u = (el('csug')._users || []).find((x) => x.Id === src.dataset.src); if (u) cloneFrom(u); }
    if (a === 'utick') { results.forEach((u) => users.set(u.Id, u)); drawUsers(); }
    if (a === 'uuntick') { results.forEach((u) => users.delete(u.Id)); drawUsers(); }
    if (a === 'tick') { shownItems().forEach((i) => chosen.set(i.id, i)); drawItems(); }
    if (a === 'untick') { shownItems().forEach((i) => chosen.delete(i.id)); drawItems(); }
    if (a === 'iclear') { chosen.clear(); cloneSrc = null; el('clonenote').innerHTML = ''; drawItems(); }
    if (a === 'add') preview(true);
    if (a === 'remove') preview(false);
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="fv"]') && mode === 'file') search();
    if (e.target.matches('[data-u]')) { const u = results.find((x) => x.Id === e.target.dataset.u); if (e.target.checked) users.set(u.Id, u); else users.delete(u.Id); drawUsers(); }
    if (e.target.matches('[data-el="active"]')) search();
    if (e.target.closest('[data-el="ilist"]')) { const it = items.find((i) => i.id === e.target.value); if (e.target.checked) chosen.set(it.id, it); else chosen.delete(it.id); drawItems(); }
  });
  let ctimer;
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="cq"]')) { clearTimeout(ctimer); ctimer = setTimeout(cloneSearch, 250); } });
  // Search as you type (name, username, profile/role filter); a query runs on Ctrl+Enter or Run.
  root.addEventListener('input', (e) => {
    if (!e.target.matches('[data-el="fv"]') || mode === 'file') return;
    if (mode === 'profile' || mode === 'role') { picked = null; drawResults(); return; }
    if (mode === 'query') return;
    clearTimeout(timer); timer = setTimeout(search, 250);
  });
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.matches('[data-el="fv"]')) search(); });
  el('iq').addEventListener('input', drawItems);
  drawModes(); drawFind(); drawUsers();
  return { receive({ userId }) { if (userId) findUsers(conn, [userId]).then(({ users: u }) => { u.forEach((x) => users.set(x.Id, x)); drawUsers(); }); } };
}
