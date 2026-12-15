// Access Studio → Groups & Queues: public groups and queues, their members, who is really inside, and add/remove members.
import { $, esc, spinner, errorBox, empty, table, toast, debounce } from '../util.js';
import { confirmWrite } from '../guard.js';
import { chunk, idList } from '../access-core.js';
import { roleSubtree, memberKind } from '../permmgr-core.js';

const KIND = { user: '👤 User', group: '👥 Public group', role: '🏷 Role', roleSubs: '🌳 Role and subordinates', queue: '📥 Queue' };

export function mountGroups(pane, ctx) {
  const { conn } = ctx;
  let groups = []; let byId = new Map(); let roles = null; let users = new Map(); let sel = null; let members = []; let filter = 'all';
  pane.innerHTML = `
    <div class="pm">
      <div class="pm-left">
        <div class="seg"><button class="btn sm primary" data-f="all">All</button><button class="btn sm" data-f="Regular">Public groups</button><button class="btn sm" data-f="Queue">Queues</button></div>
        <input class="input" data-el="q" placeholder="Search…" style="width:100%;margin:8px 0">
        <div data-el="list" class="pm-list">${spinner()}</div>
      </div>
      <div class="pm-right" data-el="detail">${empty('Pick a public group or queue.')}</div>
    </div>`;
  const el = (n) => $(`[data-el="${n}"]`, pane);
  const confirm2 = (msg) => confirmWrite(conn, msg, { typeName: true });

  async function init() {
    // Role groups are needed to name role members; personal/other system groups are skipped.
    groups = (await conn.query("SELECT Id, Name, DeveloperName, Type, RelatedId, DoesIncludeBosses, Email FROM Group WHERE Type IN ('Regular', 'Queue', 'Role', 'RoleAndSubordinates', 'RoleAndSubordinatesInternal') ORDER BY Name", { max: 50000 })).records;
    byId = new Map(groups.map((g) => [g.Id, g]));
    drawList();
  }
  async function loadRoles() { if (!roles) roles = (await conn.query('SELECT Id, Name, DeveloperName, ParentRoleId FROM UserRole ORDER BY Name', { max: 20000 })).records; return roles; }
  const roleName = (id) => (roles || []).find((r) => r.Id === id)?.Name || id;

  function drawList() {
    const q = el('q').value.trim().toLowerCase();
    const list = groups.filter((g) => (g.Type === 'Regular' || g.Type === 'Queue') && (filter === 'all' || g.Type === filter) && (!q || `${g.Name} ${g.DeveloperName}`.toLowerCase().includes(q)));
    el('list').innerHTML = `<div class="muted mini">${list.length} shown</div>` + list.map((g) => `<button class="pkrow${sel && sel.Id === g.Id ? ' on' : ''}" data-pick="${g.Id}"><span><b>${esc(g.Name || g.DeveloperName)}</b><br><small class="muted">${g.Type === 'Queue' ? 'Queue' : 'Public group'} · ${esc(g.DeveloperName || '')}</small></span></button>`).join('');
  }

  async function pick(id) {
    sel = byId.get(id); drawList();
    el('detail').innerHTML = spinner('Reading members…');
    try {
      await loadRoles();
      const [gm, qs] = await Promise.all([
        conn.query(`SELECT Id, UserOrGroupId FROM GroupMember WHERE GroupId = '${id}'`, { max: 50000 }),
        sel.Type === 'Queue' ? conn.query(`SELECT SobjectType FROM QueueSobject WHERE QueueId = '${id}'`).then((r) => r.records.map((x) => x.SobjectType)).catch(() => []) : [],
      ]);
      const uids = gm.records.map((m) => m.UserOrGroupId).filter((x) => x.startsWith('005') && !users.has(x));
      for (const g of chunk(uids, 200)) (await conn.query(`SELECT Id, Name, Username, IsActive, UserRole.Name FROM User WHERE Id IN (${idList(g)})`)).records.forEach((u) => users.set(u.Id, u));
      members = gm.records.map((m) => {
        const k = memberKind(m.UserOrGroupId, byId);
        const g = byId.get(m.UserOrGroupId); const u = users.get(m.UserOrGroupId);
        const name = k.kind === 'user' ? (u ? u.Name : m.UserOrGroupId) : k.roleId ? roleName(k.roleId) : g ? g.Name || g.DeveloperName : m.UserOrGroupId;
        return { gmId: m.Id, id: m.UserOrGroupId, ...k, name, detail: k.kind === 'user' && u ? `${u.Username}${u.IsActive ? '' : ' · inactive'}` : k.internal ? 'internal only' : '' };
      }).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      draw(qs);
    } catch (e) { el('detail').innerHTML = errorBox(e); }
  }

  function draw(qs) {
    el('detail').innerHTML = `
      <div class="toolbar"><h3 style="margin:0">${esc(sel.Name)}</h3><span class="badge muted">${sel.Type === 'Queue' ? 'Queue' : 'Public group'}</span>${sel.DoesIncludeBosses ? '<span class="badge muted">grants access to managers</span>' : ''}<span class="grow"></span>
        <a class="mini" href="${esc(conn.baseUrl)}/${sel.Id}" target="_blank" rel="noopener">Open in Setup ↗</a></div>
      ${sel.Type === 'Queue' ? `<p class="mini">Can own: ${qs.length ? qs.map((o) => `<code>${esc(o)}</code>`).join(' ') : '<span class="muted">no objects</span>'}${sel.Email ? ` · email ${esc(sel.Email)}` : ''}</p>` : ''}
      <h4>Members (${members.length})</h4>
      <div class="toolbar"><select class="input sm" data-el="addk"><option value="user">User</option><option value="group">Public group</option><option value="role">Role</option><option value="roleSubs">Role and subordinates</option></select>
        <input class="input" list="gq-cand" data-el="addv" placeholder="Type to search…" style="min-width:260px"><datalist id="gq-cand"></datalist><button class="btn sm" data-a="add">＋ Add member</button></div>
      ${members.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Type</th><th>Member</th><th></th><th></th></tr></thead><tbody>
        ${members.map((m) => `<tr><td>${KIND[m.kind] || esc(m.kind)}</td><td><b>${esc(m.name)}</b> <small class="muted">${esc(m.detail)}</small></td>
          <td>${m.kind === 'user' ? '' : `<button class="link" data-who="${m.kind}|${m.roleId || m.id}">Who is in it ▸</button>`}</td><td><button class="btn sm danger" data-rm="${m.gmId}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : empty('No members.')}
      <div data-el="who"></div>`;
    el('addk').addEventListener('change', candidates);
    el('addv').addEventListener('input', debounce(candidates, 250));
  }

  // candidates for the add box
  let cand = [];
  async function candidates() {
    const k = el('addk').value; const q = el('addv').value.trim().replace(/['\\%_]/g, '');
    if (k === 'user') {
      if (q.length < 2) return;
      cand = (await conn.query(`SELECT Id, Name, Username FROM User WHERE IsActive = true AND (Name LIKE '%${q}%' OR Username LIKE '%${q}%') ORDER BY Name LIMIT 50`)).records.map((u) => ({ id: u.Id, label: `${u.Name} (${u.Username})` }));
    } else if (k === 'group') cand = groups.filter((g) => g.Type === 'Regular' && g.Id !== sel.Id).map((g) => ({ id: g.Id, label: g.Name || g.DeveloperName }));
    else cand = (await loadRoles()).map((r) => ({ id: r.Id, label: r.Name }));
    $('#gq-cand', pane).innerHTML = cand.slice(0, 300).map((c) => `<option value="${esc(c.label)}">`).join('');
  }
  async function add() {
    const k = el('addk').value; const v = el('addv').value.trim();
    if (!cand.length) await candidates();
    const c = cand.find((x) => x.label === v);
    if (!c) { toast('Pick a name from the list', 'info'); return; }
    let target = c.id;
    if (k === 'role' || k === 'roleSubs') {
      const types = k === 'role' ? ['Role'] : ['RoleAndSubordinatesInternal', 'RoleAndSubordinates'];
      const g = groups.find((x) => x.RelatedId === c.id && types.includes(x.Type)) || groups.find((x) => x.RelatedId === c.id && x.Type === types[types.length - 1]);
      if (!g) { toast('Salesforce has no group for that role yet', 'bad'); return; }
      target = g.Id;
    }
    if (members.some((m) => m.id === target)) { toast('Already a member', 'info'); return; }
    if (!(await confirm2(`Add ${KIND[k].replace(/^\S+ /, '').toLowerCase()} "${c.label}" to ${sel.Name}?`))) return;
    try { await conn.rest('/sobjects/GroupMember', { method: 'POST', body: { GroupId: sel.Id, UserOrGroupId: target } }); toast('Added', 'ok'); pick(sel.Id); } catch (e) { toast(e.message, 'bad'); }
  }
  async function remove(gmId) {
    const m = members.find((x) => x.gmId === gmId);
    if (!(await confirm2(`Remove "${m.name}" from ${sel.Name}?`))) return;
    const r = await conn.deleteRecords([gmId]);
    if (r[0].success) { toast('Removed', 'ok'); pick(sel.Id); } else toast(r[0].errors.map((e) => e.message).join('; '), 'bad');
  }

  // Who is in it: users in a nested group (one level, open more with ▸), a role, or a role and everything below it.
  let whoSeen = new Set();
  async function who(kind, id, into = el('who'), top = true) {
    if (top) whoSeen = new Set([sel.Id]);
    const seen = whoSeen;
    into.innerHTML = spinner();
    try {
      if (kind === 'group') {
        if (seen.has(id)) { into.innerHTML = '<span class="muted mini">↺ already open higher up</span>'; return; }
        seen.add(id);
        const gm = (await conn.query(`SELECT UserOrGroupId FROM GroupMember WHERE GroupId = '${id}'`, { max: 50000 })).records.map((m) => m.UserOrGroupId);
        const us = gm.filter((x) => x.startsWith('005')); const others = gm.filter((x) => !x.startsWith('005'));
        const ul = [];
        for (const g of chunk(us, 200)) ul.push(...(await conn.query(`SELECT Name, Username, UserRole.Name, IsActive FROM User WHERE Id IN (${idList(g)})`)).records);
        into.innerHTML = `<div class="pm-who"><b>${esc((byId.get(id) || {}).Name || id)}</b>: ${ul.length} user(s)${others.length ? `, ${others.length} nested` : ''}
          ${ul.length ? table([{ key: 'Name', label: 'User' }, { key: 'Username', label: 'Username' }, { key: 'r', label: 'Role', render: (u) => esc(u.UserRole ? u.UserRole.Name : '') }, { key: 'a', label: 'Active', render: (u) => (u.IsActive ? '✔' : 'no') }], ul) : ''}
          ${others.map((o) => { const k = memberKind(o, byId); const nm = k.roleId ? roleName(k.roleId) : (byId.get(o) || {}).Name || o; return `<div>${KIND[k.kind] || ''} ${esc(nm)} <button class="link" data-nest="${k.kind}|${k.roleId || o}">▸</button><div data-into></div></div>`; }).join('')}</div>`;
        return;
      }
      const rs = await loadRoles();
      const ids = kind === 'role' ? new Set([id]) : roleSubtree(rs, id);
      const ul = [];
      for (const g of chunk([...ids], 200)) ul.push(...(await conn.query(`SELECT Name, Username, UserRole.Name FROM User WHERE IsActive = true AND UserRoleId IN (${idList(g)}) ORDER BY UserRole.Name, Name`, { max: 50000 })).records);
      into.innerHTML = `<div class="pm-who"><b>${esc(roleName(id))}</b>${kind === 'roleSubs' ? ` and ${ids.size - 1} role(s) below` : ''}: ${ul.length} active user(s)
        ${ul.length ? table([{ key: 'Name', label: 'User' }, { key: 'Username', label: 'Username' }, { key: 'r', label: 'Role', render: (u) => esc(u.UserRole ? u.UserRole.Name : '') }], ul, { maxRows: 3000 }) : ''}</div>`;
    } catch (e) { into.innerHTML = errorBox(e); }
  }

  pane.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]');
    if (f) { filter = f.dataset.f; pane.querySelectorAll('[data-f]').forEach((b) => b.classList.toggle('primary', b === f)); drawList(); return; }
    const p = e.target.closest('[data-pick]'); if (p) { pick(p.dataset.pick); return; }
    const w = e.target.closest('[data-who]'); if (w) { const [k, id] = w.dataset.who.split('|'); who(k, id); return; }
    const s = e.target.closest('[data-nest]');
    if (s) { const [k, id] = s.dataset.nest.split('|'); who(k, id, s.parentElement.querySelector('[data-into]'), false); return; }
    const rm = e.target.closest('[data-rm]'); if (rm) { remove(rm.dataset.rm).catch((er) => toast(er.message, 'bad')); return; }
    if (e.target.closest('[data-a="add"]')) add().catch((er) => toast(er.message, 'bad'));
  });
  el('q').addEventListener('input', debounce(drawList, 150));
  init().catch((e) => { el('list').innerHTML = errorBox(e); });
}
