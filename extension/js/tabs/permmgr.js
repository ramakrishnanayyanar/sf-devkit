// Access Studio → Permission Manager: view, edit, assign and create Profiles, Permission Sets, Permission Set Groups and Custom Permissions.
// Every change waits as "pending" until Save, and Save asks for the org name (in every org).
import { $, esc, spinner, errorBox, empty, table, toast, debounce, modal } from '../util.js';
import { clonePermissionSet } from '../psclone.js';
import { confirmWrite } from '../guard.js';
import { OBJ_PERMS, loadSets, loadSnapshots, applyObjDeps, applyFieldDeps, cloneSnaps, diffChanges, changeCount, saveChanges, unapplied, undoChanges, insertCollection, apiName, setName, chunk, idList } from '../access-core.js';
import { setKind, editBlock, listItems, parseAccessMeta, accessMetaXml, setRecordType, isIp, ipNum } from '../permmgr-core.js';

const SCOPES = [['all', 'All'], ['profile', 'Profiles'], ['ps', 'Permission Sets'], ['psg', 'Permission Set Groups'], ['cp', 'Custom Permissions']];
const KIND_LABEL = { profile: 'Profile', ps: 'Permission set', psg: 'Permission set group', cp: 'Custom permission' };
const SETUP = {
  TabSet: { label: 'Apps', soql: "SELECT ApplicationId Id, Label Name FROM AppMenuItem WHERE Type = 'TabSet'" },
  ApexClass: { label: 'Apex classes', soql: 'SELECT Id, Name, NamespacePrefix FROM ApexClass' },
  ApexPage: { label: 'Visualforce pages', soql: 'SELECT Id, Name, NamespacePrefix FROM ApexPage' },
  CustomPermission: { label: 'Custom permissions', soql: 'SELECT Id, DeveloperName Name, NamespacePrefix FROM CustomPermission' },
  ConnectedApplication: { label: 'Connected apps', soql: 'SELECT Id, Name FROM ConnectedApplication' },
};
const xmlEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const box = (on, changed, dis, attrs) => `<input type="checkbox" ${attrs} ${on ? 'checked' : ''} ${dis ? 'disabled' : ''} class="${changed ? 'pm-chg' : ''}">`;

export function mountManager(pane, ctx) {
  const { conn } = ctx;
  let sets = []; let setsById = {}; let psgs = []; let cps = null; let can = {};
  let scope = 'all'; let sel = null; let tab = 'allows'; let section = 'objects';
  let snap = null; let editing = false; let setupRows = []; let setupPend = { add: new Map(), del: new Set() };
  let meta = null; let metaOrig = null; let profileNames = null; let layoutNames = null;
  let fieldObj = ''; let fieldDesc = null; const rtCache = {}; let showAllSys = false; let objNames = null;

  pane.innerHTML = `
    <div class="pm">
      <div class="pm-left">
        <div class="seg" style="flex-wrap:wrap">${SCOPES.map(([k, l]) => `<button class="btn sm${k === scope ? ' primary' : ''}" data-scope="${k}">${l}</button>`).join('')}</div>
        <input class="input" data-el="q" placeholder="Search…" style="width:100%;margin:8px 0">
        <button class="btn sm" data-a="new" style="width:100%;margin-bottom:8px">＋ New permission set / group / custom permission</button>
        <div data-el="list" class="pm-list">${spinner()}</div>
      </div>
      <div class="pm-right" data-el="detail">${empty('Pick a profile, permission set, group or custom permission on the left.')}</div>
    </div>`;
  const el = (n) => $(`[data-el="${n}"]`, pane);
  const confirm2 = (msg) => confirmWrite(conn, msg, { typeName: true });

  async function init() {
    const [s, g, perm] = await Promise.all([
      loadSets(conn),
      conn.query('SELECT Id, DeveloperName, MasterLabel, Status, Description FROM PermissionSetGroup ORDER BY MasterLabel').then((r) => r.records).catch(() => []),
      conn.query('SELECT PermissionsManageProfilesPermissionsets, PermissionsAssignPermissionSets, PermissionsManageUsers FROM UserPermissionAccess').then((r) => r.records[0] || {}).catch(() => ({})),
    ]);
    sets = s; setsById = Object.fromEntries(s.map((x) => [x.Id, x])); psgs = g;
    can = { manage: perm.PermissionsManageProfilesPermissionsets, assign: perm.PermissionsAssignPermissionSets !== false || perm.PermissionsManageUsers, users: perm.PermissionsManageUsers };
    drawList();
  }
  async function loadCps() {
    if (!cps) cps = (await conn.query('SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Description FROM CustomPermission ORDER BY MasterLabel')).records;
    return cps;
  }

  // ---------- left list ----------
  async function drawList() {
    const q = el('q').value.trim().toLowerCase();
    let items;
    if (scope === 'cp') { await loadCps(); items = cps.map((c) => ({ id: c.Id, label: c.MasterLabel, kind: 'cp', sub: `${c.NamespacePrefix ? c.NamespacePrefix + '__' : ''}${c.DeveloperName}` })); } else items = listItems(sets, psgs, scope);
    const shown = items.filter((i) => !q || `${i.label} ${i.sub}`.toLowerCase().includes(q));
    el('list').innerHTML = `<div class="muted mini">${shown.length} of ${items.length}</div>` + shown.slice(0, 600).map((i) => `<button class="pkrow${sel && sel.id === i.id ? ' on' : ''}" data-pick="${i.kind}|${i.id}"><span><b>${esc(i.label)}</b><br><small class="muted">${esc(i.sub)}</small></span></button>`).join('');
  }

  // ---------- pending changes ----------
  let lastUndo = null;
  const sysChanges = () => (snap && editing ? diffChanges(snap.orig, snap.edit, [sel.psId]) : { system: [], objects: [], fields: [] });
  function metaChanges() {
    if (!meta || !metaOrig) return { rts: [], layouts: [], ip: false };
    const o = new Map(metaOrig.recordTypes.map((r) => [r.recordType, r]));
    const rts = meta.recordTypes.filter((r) => { const b = o.get(r.recordType); return !b || b.visible !== r.visible || b.default !== r.default; });
    const lo = new Map(metaOrig.layouts.map((l) => [`${l.layout.split('-')[0]}|${l.recordType}`, l.layout]));
    const layouts = meta.layouts.filter((l) => lo.get(`${l.layout.split('-')[0]}|${l.recordType}`) !== l.layout);
    return { rts, layouts, ip: JSON.stringify(meta.ipRanges) !== JSON.stringify(metaOrig.ipRanges) };
  }
  function pendingCount() {
    const m = metaChanges();
    return changeCount(sysChanges()) + setupPend.add.size + setupPend.del.size + m.rts.length + m.layouts.length + (m.ip ? 1 : 0);
  }

  // ---------- open an item ----------
  async function pick(kind, id) {
    if (editing && pendingCount() && !confirm('Discard your unsaved changes?')) return;
    editing = false; snap = null; meta = null; metaOrig = null; setupPend = { add: new Map(), del: new Set() }; fieldObj = ''; fieldDesc = null;
    if (kind === 'cp') { const c = cps.find((x) => x.Id === id); sel = { kind, id, label: c.MasterLabel, cp: c }; tab = 'given'; }
    else if (kind === 'psg') { const g = psgs.find((x) => x.Id === id); const agg = sets.find((s) => s.PermissionSetGroupId === id); sel = { kind, id, label: g.MasterLabel, psg: g, psId: agg ? agg.Id : null, ps: agg }; tab = 'allows'; }
    else { const ps = setsById[id]; sel = { kind, id, label: kind === 'profile' ? (ps.Profile ? ps.Profile.Name : ps.Label) : ps.Label, psId: id, ps }; tab = 'allows'; }
    section = 'objects';
    drawList(); drawDetail();
  }

  async function loadSnap() {
    if (!sel.psId) { snap = { orig: null }; return; }
    el('body').innerHTML = spinner('Reading permissions…');
    const r = await loadSnapshots(conn, [sel.psId], { categories: ['system', 'objects', 'fields', 'tabs'], onStatus: (t) => { const b = el('body'); if (b) b.innerHTML = spinner(t); } });
    snap = { orig: r.snaps, edit: cloneSnaps(r.snaps), labels: r.labels };
    await loadSetup();
  }
  async function loadSetup() {
    const r = await conn.query(`SELECT Id, SetupEntityId, SetupEntityType FROM SetupEntityAccess WHERE ParentId = '${sel.psId}'`, { max: 50000 });
    const names = {};
    const byType = {};
    for (const x of r.records) (byType[x.SetupEntityType] || (byType[x.SetupEntityType] = [])).push(x.SetupEntityId);
    await Promise.all(Object.entries(byType).filter(([t]) => SETUP[t]).map(async ([t, ids]) => {
      for (const g of chunk(ids, 200)) {
        const where = t === 'TabSet' ? ` AND ApplicationId IN (${idList(g)})` : ` WHERE Id IN (${idList(g)})`;
        try { (await conn.query(SETUP[t].soql + where)).records.forEach((x) => { names[x.Id || x.ApplicationId] = (x.NamespacePrefix ? x.NamespacePrefix + '__' : '') + x.Name; }); } catch { /* names optional */ }
      }
    }));
    setupRows = r.records.filter((x) => SETUP[x.SetupEntityType]).map((x) => ({ seaId: x.Id, id: x.SetupEntityId, type: x.SetupEntityType, name: names[x.SetupEntityId] || x.SetupEntityId }));
  }

  // ---------- detail ----------
  function tabsFor() {
    if (sel.kind === 'cp') return [['given', '🔗 Given by'], ['cpusers', '👥 Users']];
    const t = [['allows', '✅ What it allows'], ['users', '👥 Assigned users']];
    if (sel.kind !== 'profile') t.push(['assign', '➕ Assign to users']);
    if (sel.kind === 'psg') t.push(['members', '🧩 Permission sets in group']);
    return t;
  }
  function drawDetail() {
    const block = sel.kind === 'cp' ? '' : sel.kind === 'psg' ? editBlock({ Type: 'Group' }) : editBlock(sel.ps, can.manage === undefined ? undefined : !!can.manage);
    const n = pendingCount();
    const setupLink = sel.kind === 'profile' ? `${conn.baseUrl}/${sel.ps.ProfileId}` : sel.kind === 'psg' ? `${conn.baseUrl}/lightning/setup/PermSetGroups/page?address=%2F${sel.id}` : sel.kind === 'cp' ? `${conn.baseUrl}/${sel.id}` : `${conn.baseUrl}/${sel.id}`;
    el('detail').innerHTML = `
      <div class="toolbar" style="align-items:center"><h3 style="margin:0">${esc(sel.label)}</h3><span class="badge muted">${KIND_LABEL[sel.kind]}${sel.kind === 'profile' ? (sel.ps.IsCustom ? ' · custom' : ' · standard') : ''}</span>
        <a class="mini" href="${esc(setupLink)}" target="_blank" rel="noopener">Open in Setup ↗</a><span class="grow"></span>
        ${tab === 'allows' && sel.kind !== 'psg' ? (editing ? `<button class="btn primary" data-a="save" ${n ? '' : 'disabled'}>💾 Save ${n || ''} change${n === 1 ? '' : 's'}</button><button class="btn" data-a="discard">✕ Stop editing</button>` : `<button class="btn" data-a="edit" ${block ? `disabled title="${esc(block)}"` : ''}>✏️ Edit…</button>${sel.kind === 'ps' ? '<button class="btn" data-a="clone" title="A new permission set with all of this one\'s permissions and access">⧉ Clone</button>' : ''}`) : ''}</div>
      ${tab === 'allows' && block && sel.kind !== 'psg' ? `<div class="muted mini">🔒 ${esc(block)}</div>` : ''}
      ${editing ? '<div class="note mini">Editing: changes stay pending (outlined) until you click Save. Salesforce rules are applied for you: Edit needs Read, Modify All needs View All + Edit + Delete.</div>' : ''}
      <div class="subtabs pm-tabs">${tabsFor().map(([k, l]) => `<button class="pm-tab${k === tab ? ' sel' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
      <div data-el="body"></div>`;
    drawBody().catch((e) => { el('body').innerHTML = errorBox(e); });
  }
  async function drawBody() {
    if (tab === 'allows') return drawAllows();
    if (tab === 'users') return drawUsers();
    if (tab === 'assign') return drawAssign();
    if (tab === 'members') return drawMembers();
    if (tab === 'given') return drawGiven();
    if (tab === 'cpusers') return drawCpUsers();
  }

  // ---------- What it allows ----------
  function sections() {
    const s = [['objects', 'Object access'], ['fields', 'Field access'], ['system', 'User & system permissions'], ['setup', 'Apps, classes & more'], ['rt', 'Record types']];
    if (sel.kind === 'profile') s.push(['layouts', 'Page layouts'], ['ip', 'Login IP ranges']);
    return sel.kind === 'psg' ? s.filter(([k]) => k !== 'rt') : s;
  }
  async function drawAllows() {
    if (!snap) await loadSnap();
    if (!sel.psId) { el('body').innerHTML = '<div class="note">This group has not been calculated yet. Open it in Setup and recalculate.</div>'; return; }
    el('body').innerHTML = `<div class="seg" style="flex-wrap:wrap;margin-bottom:10px">${sections().map(([k, l]) => `<button class="btn sm${k === section ? ' primary' : ''}" data-sec="${k}">${l}</button>`).join('')}</div><div data-el="sec"></div>`;
    ({ objects: drawObjects, fields: drawFields, system: drawSystem, setup: drawSetup, rt: drawRt, layouts: drawLayouts, ip: drawIp })[section]();
  }
  const S = () => snap.edit[sel.psId];
  const O = () => snap.orig[sel.psId];

  function drawObjects() {
    const objs = Object.keys(S().objects).filter((o) => editing || OBJ_PERMS.some(([k]) => S().objects[o][k])).sort();
    el('sec').innerHTML = `${editing ? `<div class="toolbar"><input class="input sm" list="pm-objs" data-el="addobj" placeholder="Add object (API name)"><datalist id="pm-objs"></datalist><button class="btn sm" data-a="addobj">＋ Add object</button></div>` : ''}
      <input class="input sm" data-el="objq" placeholder="Filter objects…" style="margin-bottom:6px">
      ${objs.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Object</th>${OBJ_PERMS.map(([, l]) => `<th class="ctr">${l}</th>`).join('')}</tr></thead><tbody>
      ${objs.map((o) => `<tr data-row="${esc(o.toLowerCase())}"><td><code>${esc(o)}</code></td>${OBJ_PERMS.map(([k]) => { const now = !!S().objects[o][k]; const was = !!(O().objects[o] || {})[k]; return `<td class="ctr">${box(now, now !== was, !editing, `data-op="${esc(o)}|${k}"`)}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div><p class="muted mini" data-el="objnone" hidden>No object matches the filter.</p>` : empty(editing ? 'No object access yet. Add an object above.' : 'This one gives no object access (no Read, Create, Edit or Delete on any object). Permission sets like this usually switch on only user and system permissions: see "User & system permissions".')}`;
    if (editing) objList().then((l) => { const d = $('#pm-objs', pane); if (d) d.innerHTML = l.map((n) => `<option value="${esc(n)}">`).join(''); });
    el('objq').addEventListener('input', () => { const q = el('objq').value.toLowerCase(); el('sec').querySelectorAll('tr[data-row]').forEach((tr) => { tr.hidden = q && !tr.dataset.row.includes(q); }); const none = $('[data-el="objnone"]', pane); if (none) none.hidden = !!el('sec').querySelector('tr[data-row]:not([hidden])'); });
  }
  async function objList() { if (!objNames) objNames = (await conn.describeGlobal()).sobjects.filter((s) => s.queryable && !s.customSetting && !/(__History|__Share|__Feed|__ChangeEvent|__mdt|History|Share|Feed|ChangeEvent)$/.test(s.name)).map((s) => s.name).sort(); return objNames; }

  async function drawFields() {
    const withPerms = [...new Set(Object.values(S().fields).map((f) => f.sobject))].sort();
    // Objects this one gives access to, and those with field permissions: shown as chips, first one opened.
    const mine = [...new Set([...Object.keys(S().objects).filter((o) => OBJ_PERMS.some(([k]) => S().objects[o][k])), ...withPerms])].sort();
    if (!fieldObj && mine.length) fieldObj = mine[0];
    const chips = mine.length ? `<div class="seg" style="flex-wrap:wrap;margin:0 0 8px">${mine.slice(0, 40).map((o) => `<button class="btn sm${o === fieldObj ? ' primary' : ''}" data-fo="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : '';
    el('sec').innerHTML = chips + `<div class="toolbar"><input class="input sm" list="pm-fobjs" data-el="fobj" placeholder="Object, e.g. Account" value="${esc(fieldObj)}"><datalist id="pm-fobjs">${withPerms.map((n) => `<option value="${esc(n)}">`).join('')}</datalist><button class="btn sm" data-a="fobj">Show fields</button>
      ${editing && fieldObj ? '<button class="btn sm" data-a="allread">All Read</button><button class="btn sm" data-a="alledit">All Edit</button><button class="btn sm" data-a="nonef">None</button>' : ''}</div><div data-el="flist">${fieldObj ? spinner() : empty('This one gives no object access yet. Type an object to see its fields.')}</div>`;
    objList().then((l) => { const d = $('#pm-fobjs', pane); if (d) d.innerHTML = [...new Set([...withPerms, ...l])].map((n) => `<option value="${esc(n)}">`).join(''); }).catch(() => {});
    if (!fieldObj) return;
    try {
      if (!fieldDesc || fieldDesc.name !== fieldObj) fieldDesc = await conn.describe(fieldObj);
    } catch (e) {
      // Some setup objects (UserExternalCredential and the like) can't be described: they have no field permissions.
      el('flist').innerHTML = /NOT_FOUND|INVALID_TYPE|does not exist/i.test(e.message)
        ? empty(`${fieldObj} has no fields that take field permissions (Salesforce doesn't list its fields). Its access is only the object access.`)
        : errorBox(e);
      return;
    }
    const fs = fieldDesc.fields.filter((f) => f.permissionable).sort((a, b) => a.label.localeCompare(b.label));
    el('flist').innerHTML = fs.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Field</th><th>API name</th><th class="ctr">Read</th><th class="ctr">Edit</th></tr></thead><tbody>
      ${fs.map((f) => { const k = `${fieldObj}.${f.name}`; const now = S().fields[k] || {}; const was = O().fields[k] || {}; const noEdit = f.calculated || (!f.updateable && !f.createable);
        return `<tr><td>${esc(f.label)}</td><td><code>${esc(f.name)}</code></td><td class="ctr">${box(now.read, !!now.read !== !!was.read, !editing, `data-fp="${esc(k)}|read"`)}</td><td class="ctr">${box(now.edit, !!now.edit !== !!was.edit, !editing || noEdit, `data-fp="${esc(k)}|edit"${noEdit ? ' title="Read-only field (formula or system)"' : ''}`)}</td></tr>`; }).join('')}</tbody></table></div>`
      : empty('No fields on this object take field permissions (required and system fields are not listed).');
  }

  function drawSystem() {
    const labels = snap.labels;
    const all = Object.keys(labels).sort((a, b) => labels[a].localeCompare(labels[b]));
    const list = editing || showAllSys ? all : all.filter((p) => S().system.has(p));
    el('sec').innerHTML = `<div class="toolbar"><input class="input sm" data-el="sysq" placeholder="Filter permissions…">${editing ? '' : `<label class="chk"><input type="checkbox" data-el="sysall" ${showAllSys ? 'checked' : ''}> Show all (${all.length})</label>`}<span class="muted mini">${S().system.size} enabled</span></div>
      <div class="pm-sys">${list.map((p) => `<label class="pkm" data-row="${esc(labels[p].toLowerCase())}">${box(S().system.has(p), S().system.has(p) !== O().system.has(p), !editing, `data-sp="${esc(p)}"`)} ${esc(labels[p])}</label>`).join('') || empty('None enabled.')}</div>`;
    el('sysq').addEventListener('input', () => { const q = el('sysq').value.toLowerCase(); el('sec').querySelectorAll('[data-row]').forEach((r) => { r.hidden = q && !r.dataset.row.includes(q); }); });
    const sa = el('sysall'); if (sa) sa.addEventListener('change', () => { showAllSys = sa.checked; drawSystem(); });
  }

  function drawSetup() {
    const rows = [...setupRows, ...[...setupPend.add.values()]];
    el('sec').innerHTML = Object.entries(SETUP).map(([t, d]) => {
      const list = rows.filter((r) => r.type === t).sort((a, b) => a.name.localeCompare(b.name));
      return `<h4>${d.label} (${list.length})</h4>
        ${editing ? `<div class="toolbar"><input class="input sm" list="pm-se-${t}" data-sein="${t}" placeholder="Add ${esc(d.label.toLowerCase())}…"><datalist id="pm-se-${t}"></datalist><button class="btn sm" data-seadd="${t}">＋ Add</button></div>` : ''}
        <div class="pm-sys">${list.map((r) => { const gone = setupPend.del.has(r.seaId); const added = !r.seaId; return `<label class="pkm">${box(!gone, gone || added, !editing, `data-se="${esc(r.seaId || 'new:' + r.id)}"`)} ${esc(r.name)}</label>`; }).join('') || '<span class="muted mini">None</span>'}</div>`;
    }).join('') + (Object.keys(S().tabs).length ? `<h4>Tab settings (${Object.keys(S().tabs).length})</h4>${table([{ key: 'k', label: 'Tab' }, { key: 'v', label: 'Visibility' }], Object.entries(S().tabs).map(([k, v]) => ({ k, v })))}<p class="muted mini">Change tab settings in Setup.</p>` : '');
    if (editing) for (const t of Object.keys(SETUP)) setupCandidates(t).then((l) => { const d = $(`#pm-se-${t}`, pane); if (d) d.innerHTML = l.map((x) => `<option value="${esc(x.name)}">`).join(''); }).catch(() => {});
  }
  const candCache = {};
  async function setupCandidates(t) {
    if (!candCache[t]) candCache[t] = (await conn.query(SETUP[t].soql, { max: 20000 })).records.map((x) => ({ id: x.Id || x.ApplicationId, name: (x.NamespacePrefix ? x.NamespacePrefix + '__' : '') + x.Name }));
    return candCache[t];
  }

  // ----- Metadata API parts: record types, layouts, login IP ranges -----
  async function metaFullName() {
    if (sel.kind !== 'profile') return (sel.ps.NamespacePrefix ? sel.ps.NamespacePrefix + '__' : '') + sel.ps.Name;
    if (!profileNames) profileNames = new Map((await conn.listMetadata(['Profile'])).map((p) => [p.id.slice(0, 15), p.fullName]));
    return profileNames.get(String(sel.ps.ProfileId).slice(0, 15)) || sel.ps.Profile.Name;
  }
  async function loadMeta() {
    if (meta) return;
    el('sec').innerHTML = spinner('Reading through the Metadata API…');
    const type = sel.kind === 'profile' ? 'Profile' : 'PermissionSet';
    const full = await metaFullName();
    const doc = await conn.soap(`<met:readMetadata><met:type>${type}</met:type><met:fullNames>${xmlEsc(full)}</met:fullNames></met:readMetadata>`);
    meta = parseAccessMeta(doc) || { fullName: full, recordTypes: [], layouts: [], ipRanges: [] };
    meta.fullName = meta.fullName || full;
    metaOrig = JSON.parse(JSON.stringify(meta));
  }
  async function drawRt() {
    await loadMeta();
    const prof = sel.kind === 'profile';
    // Also every active record type of the objects this one gives access to, so you can switch them on here.
    const objs = Object.keys(S().objects).filter((x) => OBJ_PERMS.some(([k]) => S().objects[x][k]));
    const need = objs.filter((x) => !(x in rtCache));
    if (need.length) {
      try {
        const r = await conn.query(`SELECT SobjectType, DeveloperName, NamespacePrefix FROM RecordType WHERE IsActive = true AND SobjectType IN ('${need.map((x) => x.replace(/\W/g, '')).join("','")}') ORDER BY DeveloperName`);
        need.forEach((x) => { rtCache[x] = []; });
        r.records.forEach((x) => (rtCache[x.SobjectType] ||= []).push(`${x.SobjectType}.${x.NamespacePrefix ? `${x.NamespacePrefix}__` : ''}${x.DeveloperName}`));
      } catch { need.forEach((x) => { rtCache[x] = []; }); }
    }
    const have = new Set(meta.recordTypes.map((r) => r.recordType));
    const rows = [...meta.recordTypes, ...objs.flatMap((x) => rtCache[x] || []).filter((n) => !have.has(n)).map((n) => ({ recordType: n, visible: false, default: false }))];
    const byObj = new Map(); for (const r of rows) (byObj.get(r.recordType.split('.')[0]) || byObj.set(r.recordType.split('.')[0], []).get(r.recordType.split('.')[0])).push(r);
    const o = new Map(metaOrig.recordTypes.map((r) => [r.recordType, r]));
    el('sec').innerHTML = byObj.size ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Object</th><th>Record type</th><th class="ctr">Can use</th>${prof ? '<th class="ctr">Default</th>' : ''}</tr></thead><tbody>
      ${[...byObj].sort().map(([obj, list]) => list.map((r, i) => { const b = o.get(r.recordType) || {}; return `<tr><td>${i ? '' : `<b>${esc(obj)}</b>`}</td><td>${esc(r.recordType.split('.').slice(1).join('.'))}</td><td class="ctr">${box(r.visible, r.visible !== b.visible, !editing, `data-rt="${esc(r.recordType)}|visible"`)}</td>${prof ? `<td class="ctr"><input type="radio" name="rtd-${esc(obj)}" data-rt="${esc(r.recordType)}|default" ${r.default ? 'checked' : ''} ${editing ? '' : 'disabled'} class="${r.default !== b.default ? 'pm-chg' : ''}"></td>` : ''}</tr>`; }).join('')).join('')}</tbody></table></div>`
      : empty(objs.length ? `No record types are set here, and none of the ${objs.length} object(s) it gives access to has an active record type (checked: ${objs.slice(0, 12).join(', ')}${objs.length > 12 ? '…' : ''}).` : 'No record types are set here. Give access to an object first (Object access); its record types then show here.');
  }
  async function drawLayouts() {
    await loadMeta();
    if (editing && !layoutNames) { try { layoutNames = (await conn.listMetadata(['Layout'])).map((l) => l.fullName).sort(); } catch { layoutNames = []; } }
    const o = new Map(metaOrig.layouts.map((l) => [`${l.layout.split('-')[0]}|${l.recordType}`, l.layout]));
    el('sec').innerHTML = meta.layouts.length ? table([{ key: 'obj', label: 'Object', render: (l) => `<b>${esc(l.layout.split('-')[0])}</b>` }, { key: 'recordType', label: 'Record type', render: (l) => esc(l.recordType ? l.recordType.split('.').slice(1).join('.') : 'Master / no record type') },
      { key: 'layout', label: 'Layout', render: (l) => { const obj = l.layout.split('-')[0]; const k = `${obj}|${l.recordType}`; const chg = o.get(k) !== l.layout;
        return editing ? `<select class="input sm ${chg ? 'pm-chg' : ''}" data-lay="${esc(k)}">${(layoutNames || []).filter((n) => n.startsWith(obj + '-')).map((n) => `<option ${n === l.layout ? 'selected' : ''}>${esc(n)}</option>`).join('') || `<option>${esc(l.layout)}</option>`}</select>` : esc(l.layout.split('-').slice(1).join('-')); } }], meta.layouts, { maxRows: 3000 }) : empty('No layout assignments.');
  }
  async function drawIp() {
    await loadMeta();
    el('sec').innerHTML = `${meta.ipRanges.length ? table([{ key: 'startAddress', label: 'Start' }, { key: 'endAddress', label: 'End' }, { key: 'description', label: 'Description' }, ...(editing ? [{ key: 'x', label: '', render: (r) => `<button class="btn sm danger" data-iprm="${meta.ipRanges.indexOf(r)}">Remove</button>` }] : [])], meta.ipRanges) : empty('No login IP ranges: users of this profile can log in from any IP (subject to org settings).')}
      ${editing ? `<div class="toolbar"><input class="input sm" data-el="ips" placeholder="Start IP"><input class="input sm" data-el="ipe" placeholder="End IP"><input class="input sm" data-el="ipd" placeholder="Description"><button class="btn sm" data-a="ipadd">＋ Add range</button></div>${metaChanges().ip ? '<div class="mini" style="color:var(--warn)">IP ranges changed (pending).</div>' : ''}` : ''}`;
  }

  // ⧉ Clone: a new permission set with everything this one gives.
  function cloneSel() {
    const body = modal(`⧉ Clone ${sel.label}`, `<div class="form-grid"><label>Label <input class="input" data-n="l" value="${esc(sel.label)} (copy)"></label><label>API name <input class="input" data-n="n" value="${esc(apiName(`${sel.label} copy`))}"></label></div>
      <label>Description <input class="input" data-n="d" value="Copy of ${esc(sel.label)}"></label>
      <p class="muted mini">Copies user and system permissions, object and field access, Apex classes, Visualforce pages, apps, custom permissions and the rest. Users are not assigned.</p>
      <div class="toolbar"><span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-n="go">⧉ Clone</button></div><div data-n="res"></div>`, { wide: false });
    const g = (n) => body.querySelector(`[data-n="${n}"]`);
    g('l').addEventListener('input', () => { if (!g('n').dataset.typed) g('n').value = apiName(g('l').value); });
    g('n').addEventListener('input', () => { g('n').dataset.typed = '1'; });
    g('go').onclick = async () => {
      const label = g('l').value.trim(); const name = g('n').value.trim();
      if (!label || !/^[A-Za-z]\w*$/.test(name) || /__/.test(name) || /_$/.test(name)) { toast('Label is required; API name: letters, numbers and single underscores', 'bad'); return; }
      if (conn.isProduction && !(await confirmWrite(conn, `Create permission set ${label} in PRODUCTION?`))) return;
      g('go').disabled = true;
      try {
        const r = await clonePermissionSet(conn, sel.psId, { label, name, description: g('d').value }, (st) => { g('res').innerHTML = spinner(esc(st)); });
        g('res').innerHTML = `<div class="${r.failed.length ? 'warn-box' : 'ok-box'}">✅ Created <b>${esc(label)}</b>, ${r.copied} of ${r.total} access records copied.${r.failed.length ? `<details><summary>${r.failed.length} not copied</summary><ul class="mini">${r.failed.slice(0, 50).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}</div>`;
        toast('Permission set cloned', 'ok');
        try { await init(); } catch { /* the list refreshes next time */ }
      } catch (e) { g('res').innerHTML = errorBox(e); g('go').disabled = false; }
    };
  }

  // ---------- Save ----------
  async function save() {
    const changes = sysChanges();
    const m = metaChanges();
    const n = pendingCount();
    if (!n) return;
    const lines = [changes.system.length && `${changes.system.length} user/system permission(s)`, changes.objects.length && `${changes.objects.length} object permission row(s)`, changes.fields.length && `${changes.fields.length} field permission(s)`,
      (setupPend.add.size || setupPend.del.size) && `${setupPend.add.size} access added, ${setupPend.del.size} removed (apps, classes…)`, m.rts.length && `${m.rts.length} record type setting(s)`, m.layouts.length && `${m.layouts.length} layout assignment(s)`, m.ip && 'login IP ranges'].filter(Boolean);
    if (!(await confirm2(`Save ${n} change(s) to ${sel.label}?\n\n• ${lines.join('\n• ')}`))) return;
    el('body').innerHTML = spinner('Saving…');
    const log = []; const errors = [];
    // ↩ Undo keeps what the permissions were before this save (system, object and field permissions).
    lastUndo = changeCount(changes) ? { changes, orig: snap.orig, psId: sel.psId, label: sel.label, objs: [...new Set([...changes.objects, ...changes.fields].map((c) => c.sobject))] } : null;
    try {
      if (changeCount(changes)) { const r = await saveChanges(conn, changes, setsById, (t) => log.push(t)); r.errors.forEach((e) => errors.push({ item: e.item, error: e.error })); }
      if (setupPend.add.size) { const r = await insertCollection(conn, 'SetupEntityAccess', [...setupPend.add.values()].map((x) => ({ ParentId: sel.psId, SetupEntityId: x.id }))); log.push(`Access added: ${r.ok}`); r.errors.forEach((e) => errors.push({ item: `Add ${e.record.SetupEntityId}`, error: e.error })); }
      if (setupPend.del.size) {
        const ids = [...setupPend.del]; let ok = 0;
        for (const g of chunk(ids, 200)) (await conn.deleteRecords(g)).forEach((r, i) => (r.success ? ok++ : errors.push({ item: `Remove ${g[i]}`, error: (r.errors || []).map((e) => e.message).join('; ') })));
        log.push(`Access removed: ${ok}`);
      }
      if (m.rts.length || m.layouts.length || m.ip) {
        const objs = new Set(m.rts.map((r) => r.recordType.split('.')[0]));
        const type = sel.kind === 'profile' ? 'Profile' : 'PermissionSet';
        const xml = accessMetaXml(type, meta.fullName, { recordTypes: meta.recordTypes.filter((r) => objs.has(r.recordType.split('.')[0])), layouts: m.layouts, ipRanges: m.ip ? meta.ipRanges : undefined });
        const doc = await conn.soap(`<met:updateMetadata>${xml}</met:updateMetadata>`);
        const res = [...doc.getElementsByTagNameNS('*', 'result')][0];
        const okm = res && [...res.children].find((c) => c.localName === 'success')?.textContent === 'true';
        if (okm) log.push('Record types / layouts / IP ranges saved');
        else errors.push({ item: 'Metadata (record types, layouts, IP ranges)', error: [...(res ? res.getElementsByTagNameNS('*', 'message') : [])].map((x) => x.textContent).join('; ') || 'Failed' });
      }
      if (changeCount(changes)) { // read back: report what Salesforce did not keep
        const objs = [...new Set([...changes.objects, ...changes.fields].map((c) => c.sobject))];
        const ids = [...new Set([...changes.system, ...changes.objects, ...changes.fields].map((c) => c.psId))];
        const { snaps } = await loadSnapshots(conn, ids, { categories: objs.length ? ['system', 'objects', 'fields'] : ['system'], objects: objs });
        const told = new Set(errors.map((e) => String(e.item)));
        unapplied(changes, snaps).filter((item) => !told.has(item.split(':')[0])).forEach((item) => errors.push({ item, error: 'Not in the org after saving: Salesforce did not keep this change (for a field, check the object access).' }));
      }
    } catch (e) { errors.push({ item: 'Save', error: e.message }); }
    // Reload what the org now has.
    snap = null; meta = null; metaOrig = null; setupPend = { add: new Map(), del: new Set() };
    editing = !!errors.length; // keep editing open when something failed, so the user can fix and retry
    drawDetail();
    const msg = `<div class="${errors.length ? 'error-box' : 'ok-box'}">${errors.length ? `⚠️ Saved with ${errors.length} problem(s). Everything else was saved and checked.` : '✅ All changes saved.'} ${esc(log.join(' · '))}${lastUndo ? ' <button class="btn sm" data-undo>↩ Undo these permission changes</button>' : ''}</div>${errors.length ? table([{ key: 'item', label: 'Change' }, { key: 'error', label: 'Error' }], errors) : ''}`;
    setTimeout(() => { const b = el('body'); if (b) b.insertAdjacentHTML('afterbegin', msg); }, 50);
  }

  async function undoLast() {
    const u = lastUndo; if (!u || u.psId !== sel?.psId) return;
    if (!(await confirm2(`Undo the last save on ${u.label}? The system, object and field permissions you changed go back to what they were before.`))) return;
    el('body').innerHTML = spinner('Undoing…');
    let msg;
    try {
      const { snaps: now } = await loadSnapshots(conn, [u.psId], { categories: u.objs.length ? ['system', 'objects', 'fields'] : ['system'], objects: u.objs });
      const back = undoChanges(u.changes, now, u.orig, [u.psId]);
      const r = changeCount(back) ? await saveChanges(conn, back, setsById) : { errors: [] };
      lastUndo = null;
      msg = r.errors.length ? `<div class="error-box">⚠️ Undo finished with ${r.errors.length} problem(s).</div>${table([{ key: 'item', label: 'Change' }, { key: 'error', label: 'Error' }], r.errors)}` : `<div class="ok-box">↩ Undone: ${changeCount(back)} permission change(s) put back.</div>`;
    } catch (err) { msg = `<div class="error-box">${esc(err.message)}</div>`; }
    snap = null; editing = false; drawDetail();
    setTimeout(() => { const b = el('body'); if (b) b.insertAdjacentHTML('afterbegin', msg); }, 50);
  }

  // ---------- Assigned users ----------
  let assigned = [];
  async function drawUsers() {
    el('body').innerHTML = spinner('Reading users…');
    if (sel.kind === 'profile') {
      assigned = (await conn.query(`SELECT Id, Name, Username, IsActive, UserRole.Name, LastLoginDate FROM User WHERE ProfileId = '${sel.ps.ProfileId}' ORDER BY IsActive DESC, Name`, { max: 50000 })).records.map((u) => ({ id: u.Id, userId: u.Id, name: u.Name, username: u.Username, active: u.IsActive, extra: u.UserRole ? u.UserRole.Name : '', last: u.LastLoginDate }));
    } else {
      const where = sel.kind === 'psg' ? `PermissionSetGroupId = '${sel.id}'` : `PermissionSetId = '${sel.id}'`;
      const q = (f) => conn.query(`SELECT Id, AssigneeId, Assignee.Name, Assignee.Username, Assignee.IsActive, Assignee.Profile.Name${f} FROM PermissionSetAssignment WHERE ${where} ORDER BY Assignee.Name`, { max: 50000 });
      const r = await q(', ExpirationDate').catch(() => q(''));
      assigned = r.records.map((a) => ({ id: a.Id, userId: a.AssigneeId, name: a.Assignee ? a.Assignee.Name : '', username: a.Assignee ? a.Assignee.Username : '', active: a.Assignee && a.Assignee.IsActive, extra: a.Assignee && a.Assignee.Profile ? a.Assignee.Profile.Name : '', exp: a.ExpirationDate ? String(a.ExpirationDate).slice(0, 10) : '' }));
    }
    const prof = sel.kind === 'profile';
    const profiles = sets.filter((s) => s.IsOwnedByProfile && s.ProfileId !== (sel.ps && sel.ps.ProfileId)).map((s) => [s.ProfileId, s.Profile ? s.Profile.Name : s.Label]).sort((a, b) => a[1].localeCompare(b[1]));
    el('body').innerHTML = `<div class="toolbar"><input class="input sm" data-el="uq" placeholder="Filter users…"><span class="muted mini">${assigned.length} user(s), ${assigned.filter((u) => u.active).length} active</span><span class="grow"></span>
        <button class="btn sm" data-a="uall">Select all shown</button>
        ${prof ? `<select class="input sm" data-el="toprof"><option value="">Move selected to profile…</option>${profiles.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</select><button class="btn sm" data-a="umove" ${can.users === false ? 'disabled title="Needs Manage Users"' : ''}>Move</button>` : `<button class="btn sm danger" data-a="uremove">Remove selected</button>`}</div>
      ${assigned.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th></th><th>User</th><th>Username</th><th>${prof ? 'Role' : 'Profile'}</th>${prof ? '<th>Last login</th>' : '<th>Expires</th>'}<th>Active</th></tr></thead><tbody>
      ${assigned.map((u) => `<tr data-row="${esc(`${u.name} ${u.username} ${u.extra}`.toLowerCase())}"><td><input type="checkbox" data-u="${u.id}"></td><td><a href="${esc(conn.baseUrl)}/${u.userId}?noredirect=1&isUserEntityOverride=1" target="_blank" rel="noopener">${esc(u.name)}</a></td><td>${esc(u.username)}</td><td>${esc(u.extra)}</td><td>${esc(prof ? String(u.last || '').slice(0, 10) : u.exp)}</td><td>${u.active ? '✔' : '<span class="muted">no</span>'}</td></tr>`).join('')}</tbody></table></div>` : empty('Nobody.')}`;
    el('uq').addEventListener('input', () => { const q = el('uq').value.toLowerCase(); el('body').querySelectorAll('tr[data-row]').forEach((tr) => { tr.hidden = q && !tr.dataset.row.includes(q); }); });
  }
  const pickedUsers = () => [...el('body').querySelectorAll('[data-u]:checked')].map((c) => c.dataset.u);
  async function removeAssignments() {
    const ids = pickedUsers();
    if (!ids.length) { toast('Tick the users first', 'info'); return; }
    if (!(await confirm2(`Remove ${sel.label} from ${ids.length} user(s)?`))) return;
    let ok = 0; const errs = [];
    for (const g of chunk(ids, 200)) (await conn.deleteRecords(g)).forEach((r) => (r.success ? ok++ : errs.push((r.errors || []).map((e) => e.message).join('; '))));
    toast(`${ok} removed${errs.length ? `, ${errs.length} failed: ${errs[0]}` : ''}`, errs.length ? 'bad' : 'ok');
    drawUsers();
  }
  async function moveProfile() {
    const ids = pickedUsers(); const to = el('toprof').value;
    if (!ids.length || !to) { toast('Tick users and pick a profile', 'info'); return; }
    const toName = el('toprof').selectedOptions[0].textContent;
    if (!(await confirm2(`Move ${ids.length} user(s) from ${sel.label} to ${toName}? Their permissions change at once.`))) return;
    let ok = 0; const errs = [];
    for (const g of chunk(ids, 200)) (await conn.updateRecords(g.map((Id) => ({ attributes: { type: 'User' }, Id, ProfileId: to })))).forEach((r) => (r.success ? ok++ : errs.push((r.errors || []).map((e) => e.message).join('; '))));
    toast(`${ok} moved${errs.length ? `, ${errs.length} failed: ${errs[0]}` : ''}`, errs.length ? 'bad' : 'ok');
    drawUsers();
  }

  // ---------- Assign to users ----------
  let found = []; let expType = null;
  async function drawAssign() {
    if (expType === null) { try { const f = (await conn.describe('PermissionSetAssignment')).fields.find((x) => x.name === 'ExpirationDate'); expType = f ? f.type : ''; } catch { expType = ''; } }
    el('body').innerHTML = `<div class="toolbar"><select class="input sm" data-el="aby"><option value="name">Name or username</option><option value="profile">Profile</option><option value="role">Role</option><option value="group">Public group</option></select>
        <input class="input" data-el="aq" placeholder="Type at least 2 letters…" style="min-width:260px"><button class="btn sm" data-a="afind">Search</button></div>
      <div data-el="ares">${empty('Search active users to assign.')}</div>`;
    el('aq').addEventListener('keydown', (e) => { if (e.key === 'Enter') findUsers(); });
  }
  async function findUsers() {
    const q = el('aq').value.trim().replace(/['\\%_]/g, '');
    if (q.length < 2) { toast('Type at least 2 letters', 'info'); return; }
    el('ares').innerHTML = spinner('Searching…');
    const by = el('aby').value; const like = `'%${q}%'`;
    const base = 'SELECT Id, Name, Username, Profile.Name, UserRole.Name FROM User WHERE IsActive = true AND ';
    let users;
    if (by === 'group') {
      const gm = (await conn.query(`SELECT UserOrGroupId FROM GroupMember WHERE Group.Type = 'Regular' AND (Group.Name LIKE ${like} OR Group.DeveloperName LIKE ${like})`, { max: 20000 })).records.map((m) => m.UserOrGroupId).filter((id) => id.startsWith('005'));
      users = [];
      for (const g of chunk([...new Set(gm)], 200)) users.push(...(await conn.query(`${base}Id IN (${idList(g)})`)).records);
    } else {
      const w = { name: `(Name LIKE ${like} OR Username LIKE ${like})`, profile: `Profile.Name LIKE ${like}`, role: `UserRole.Name LIKE ${like}` }[by];
      users = (await conn.query(`${base}${w} ORDER BY Name LIMIT 2000`)).records;
    }
    const have = new Set((await conn.query(`SELECT AssigneeId FROM PermissionSetAssignment WHERE ${sel.kind === 'psg' ? `PermissionSetGroupId = '${sel.id}'` : `PermissionSetId = '${sel.id}'`}`, { max: 50000 })).records.map((a) => a.AssigneeId));
    found = users.map((u) => ({ ...u, has: have.has(u.Id) }));
    el('ares').innerHTML = found.length ? `<div class="toolbar"><button class="btn sm" data-a="aall">Select all</button>${expType ? `<label class="mini">Expires on (optional) <input type="date" class="input sm" data-el="aexp"></label>` : ''}<span class="grow"></span><button class="btn primary" data-a="ago" ${can.assign === false ? 'disabled title="Needs Assign Permission Sets"' : ''}>Assign to selected</button></div>
      ${table([{ key: 'x', label: '', render: (u) => (u.has ? '✔' : `<input type="checkbox" data-au="${u.Id}">`) }, { key: 'Name', label: 'User' }, { key: 'Username', label: 'Username' }, { key: 'p', label: 'Profile', render: (u) => esc(u.Profile ? u.Profile.Name : '') }, { key: 'r', label: 'Role', render: (u) => esc(u.UserRole ? u.UserRole.Name : '') }, { key: 'h', label: '', render: (u) => (u.has ? '<span class="muted mini">already assigned</span>' : '') }], found, { maxRows: 2000 })}` : empty('No active users found.');
  }
  async function assign() {
    const ids = [...el('ares').querySelectorAll('[data-au]:checked')].map((c) => c.dataset.au);
    if (!ids.length) { toast('Tick the users first', 'info'); return; }
    const exp = el('aexp') && el('aexp').value;
    if (!(await confirm2(`Assign ${sel.label} to ${ids.length} user(s)${exp ? ` until ${exp}` : ''}?`))) return;
    const key = sel.kind === 'psg' ? 'PermissionSetGroupId' : 'PermissionSetId';
    const expVal = exp ? (expType === 'date' ? exp : `${exp}T23:59:59.000Z`) : undefined;
    const r = await insertCollection(conn, 'PermissionSetAssignment', ids.map((AssigneeId) => ({ AssigneeId, [key]: sel.id, ...(expVal ? { ExpirationDate: expVal } : {}) })));
    const names = new Map(found.map((u) => [u.Id, u.Name]));
    el('ares').innerHTML = `<div class="${r.errors.length ? 'error-box' : 'ok-box'}">${r.ok} assigned${r.errors.length ? `, ${r.errors.length} failed` : ''}.</div>${r.errors.length ? table([{ key: 'u', label: 'User' }, { key: 'error', label: 'Error' }], r.errors.map((e) => ({ u: names.get(e.record.AssigneeId) || e.record.AssigneeId, error: e.error }))) : ''}`;
  }

  // ---------- Permission sets in a group ----------
  async function drawMembers() {
    el('body').innerHTML = spinner();
    const comps = (await conn.query(`SELECT Id, PermissionSetId, PermissionSet.Label, PermissionSet.Name, PermissionSet.Type FROM PermissionSetGroupComponent WHERE PermissionSetGroupId = '${sel.id}'`)).records;
    const inIds = new Set(comps.map((c) => c.PermissionSetId));
    const avail = sets.filter((s) => setKind(s) === 'ps' && !inIds.has(s.Id));
    el('body').innerHTML = `<p class="muted mini">Status: <b>${esc(sel.psg.Status || '')}</b>. Salesforce recalculates the group after a change; that can take a minute.</p>
      <div class="toolbar"><input class="input" list="pm-psadd" data-el="psadd" placeholder="Add permission set…" style="min-width:280px"><datalist id="pm-psadd">${avail.map((s) => `<option value="${esc(s.Label)}">${esc(s.Name)}</option>`).join('')}</datalist><button class="btn sm" data-a="psadd">＋ Add to group</button></div>
      ${comps.length ? table([{ key: 'l', label: 'Permission set', render: (c) => esc(c.PermissionSet ? c.PermissionSet.Label : c.PermissionSetId) }, { key: 't', label: 'Type', render: (c) => esc(c.PermissionSet ? c.PermissionSet.Type || '' : '') }, { key: 'x', label: '', render: (c) => `<button class="btn sm danger" data-psrm="${c.Id}">Remove</button>` }], comps) : empty('No permission sets in this group.')}`;
    el('body').avail = avail;
  }

  // ---------- Custom permission: given by / users ----------
  async function drawGiven() {
    el('body').innerHTML = spinner();
    const sea = (await conn.query(`SELECT Id, ParentId FROM SetupEntityAccess WHERE SetupEntityId = '${sel.id}'`, { max: 50000 })).records;
    const rows = sea.map((s) => ({ seaId: s.Id, ps: setsById[s.ParentId] || { Id: s.ParentId, Label: s.ParentId } }));
    const have = new Set(rows.map((r) => r.ps.Id));
    const grantable = sets.filter((s) => !have.has(s.Id) && !editBlock(s));
    el('body').innerHTML = `${sel.cp.Description ? `<p class="muted">${esc(sel.cp.Description)}</p>` : ''}
      <div class="toolbar"><input class="input" list="pm-cpg" data-el="cpg" placeholder="Grant to a permission set or custom profile…" style="min-width:320px"><datalist id="pm-cpg">${grantable.map((s) => `<option value="${esc(setName(s))}">`).join('')}</datalist><button class="btn sm" data-a="cpgrant">＋ Grant</button></div>
      ${rows.length ? table([{ key: 'n', label: 'Given by', render: (r) => esc(setName(r.ps)) }, { key: 'k', label: 'Type', render: (r) => esc(KIND_LABEL[setKind(r.ps)] || (setKind(r.ps) === 'group' ? 'Permission set group' : '')) },
        { key: 'x', label: '', render: (r) => (setKind(r.ps) === 'group' ? '<span class="muted mini">via its permission sets</span>' : editBlock(r.ps) ? `<span class="muted mini" title="${esc(editBlock(r.ps))}">read-only</span>` : `<button class="btn sm danger" data-cprm="${r.seaId}">Revoke</button>`) }], rows) : empty('Nobody has this custom permission yet.')}`;
    el('body').grantable = grantable;
  }
  async function drawCpUsers() {
    el('body').innerHTML = spinner('Finding users…');
    const parents = (await conn.query(`SELECT ParentId FROM SetupEntityAccess WHERE SetupEntityId = '${sel.id}'`, { max: 50000 })).records.map((s) => s.ParentId);
    const rows = [];
    if (parents.length) {
      for (const g of chunk(parents, 200)) {
        const r = await conn.query(`SELECT AssigneeId, Assignee.Name, Assignee.Username, PermissionSetId, PermissionSetGroupId FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSetId IN (${idList(g)})`, { max: 100000 });
        r.records.forEach((a) => rows.push({ user: a.Assignee.Name, username: a.Assignee.Username, via: setName(setsById[a.PermissionSetId] || {}) || a.PermissionSetId }));
      }
      const comps = (await conn.query(`SELECT PermissionSetGroupId, PermissionSetGroup.MasterLabel, PermissionSetId FROM PermissionSetGroupComponent WHERE PermissionSetId IN (${idList(parents.slice(0, 500))})`).catch(() => ({ records: [] }))).records;
      const groups = new Map(comps.map((c) => [c.PermissionSetGroupId, `Group: ${c.PermissionSetGroup ? c.PermissionSetGroup.MasterLabel : ''} (has ${setName(setsById[c.PermissionSetId] || {})})`]));
      for (const g of chunk([...groups.keys()], 200)) {
        const r = await conn.query(`SELECT Assignee.Name, Assignee.Username, PermissionSetGroupId FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSetGroupId IN (${idList(g)})`, { max: 100000 });
        r.records.forEach((a) => rows.push({ user: a.Assignee.Name, username: a.Assignee.Username, via: groups.get(a.PermissionSetGroupId) }));
      }
    }
    rows.sort((a, b) => a.user.localeCompare(b.user));
    el('body').innerHTML = `<p class="muted mini">${new Set(rows.map((r) => r.username)).size} active user(s) have it.</p>${rows.length ? table([{ key: 'user', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'via', label: 'Through' }], rows, { maxRows: 5000 }) : empty('No active user has it.')}`;
  }

  // ---------- New ----------
  function openNew() {
    const grantable = sets.filter((s) => !editBlock(s));
    el('detail').innerHTML = `<h3>＋ New</h3>
      <div class="seg" style="margin-bottom:10px"><button class="btn sm primary" data-nt="ps">Permission set</button><button class="btn sm" data-nt="psg">Permission set group</button><button class="btn sm" data-nt="cp">Custom permission</button></div>
      <div class="form-grid" style="max-width:560px"><label>Label <input class="input" data-el="nl"></label><label>API name <input class="input" data-el="nn"></label>
        <label data-cp hidden>Description <textarea class="input" data-el="nd" rows="2"></textarea></label></div>
      <div data-cp hidden><h4>Give it at once to</h4><input class="input sm" data-el="ngq" placeholder="Filter…"><div class="pm-sys" style="max-height:240px;overflow:auto">${grantable.map((s) => `<label class="pkm" data-row="${esc(setName(s).toLowerCase())}"><input type="checkbox" data-ng="${s.Id}"> ${esc(setName(s))}</label>`).join('')}</div></div>
      <div class="toolbar"><button class="btn primary" data-a="create">Create</button></div><div data-el="nres"></div>`;
    el('detail').nt = 'ps';
    el('nl').addEventListener('input', () => { if (!el('nn').dataset.touched) el('nn').value = apiName(el('nl').value); });
    el('nn').addEventListener('input', () => { el('nn').dataset.touched = '1'; });
    el('ngq').addEventListener('input', () => { const q = el('ngq').value.toLowerCase(); el('detail').querySelectorAll('[data-row]').forEach((r) => { r.hidden = q && !r.dataset.row.includes(q); }); });
  }
  async function create() {
    const t = el('detail').nt; const label = el('nl').value.trim(); const name = el('nn').value.trim();
    if (!label || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || /__|_$/.test(name)) { toast('Give a label and a valid API name (letters, digits, single underscores)', 'bad'); return; }
    const grants = t === 'cp' ? [...el('detail').querySelectorAll('[data-ng]:checked')].map((c) => c.dataset.ng) : [];
    if (!(await confirm2(`Create ${KIND_LABEL[t]} "${label}" (${name})${grants.length ? ` and give it to ${grants.length} permission set(s)/profile(s)` : ''}?`))) return;
    el('nres').innerHTML = spinner('Creating…');
    try {
      let newId;
      if (t === 'ps') newId = (await conn.rest('/sobjects/PermissionSet', { method: 'POST', body: { Label: label, Name: name } })).id;
      if (t === 'psg') newId = (await conn.rest('/sobjects/PermissionSetGroup', { method: 'POST', body: { MasterLabel: label, DeveloperName: name } })).id;
      if (t === 'cp') {
        const doc = await conn.soap(`<met:createMetadata><met:metadata xsi:type="met:CustomPermission" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><met:fullName>${xmlEsc(name)}</met:fullName><met:description>${xmlEsc(el('nd').value)}</met:description><met:isLicensed>false</met:isLicensed><met:label>${xmlEsc(label)}</met:label></met:metadata></met:createMetadata>`);
        const ok = [...doc.getElementsByTagNameNS('*', 'success')][0]?.textContent === 'true';
        if (!ok) throw new Error([...doc.getElementsByTagNameNS('*', 'message')].map((x) => x.textContent).join('; ') || 'Create failed');
        const cp = (await conn.query(`SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Description FROM CustomPermission WHERE DeveloperName = '${name}' AND NamespacePrefix = null`)).records[0];
        newId = cp.Id; if (cps) cps.push(cp); else await loadCps();
        if (grants.length) { const r = await insertCollection(conn, 'SetupEntityAccess', grants.map((ParentId) => ({ ParentId, SetupEntityId: newId }))); if (r.errors.length) toast(`${r.errors.length} grant(s) failed: ${r.errors[0].error}`, 'bad'); }
      }
      toast(`${KIND_LABEL[t]} created`, 'ok');
      if (t !== 'cp') await init(); else drawList();
      scope = t; pane.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('primary', b.dataset.scope === scope));
      if (t === 'psg') { await drawList(); pick('psg', newId); } else if (t === 'ps') { await drawList(); pick('ps', newId); } else { await drawList(); pick('cp', newId); }
    } catch (e) { el('nres').innerHTML = errorBox(e); }
  }

  // ---------- events ----------
  pane.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-undo]') && lastUndo) { undoLast(); return; }
    const sc = t.closest('[data-scope]');
    if (sc) { scope = sc.dataset.scope; pane.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('primary', b === sc)); drawList(); return; }
    const pk = t.closest('[data-pick]');
    if (pk) { const [k, id] = pk.dataset.pick.split('|'); pick(k, id); return; }
    const tb = t.closest('[data-tab]');
    if (tb) { if (editing && pendingCount() && !confirm('Discard your unsaved changes?')) return; if (editing) { editing = false; snap = null; meta = null; setupPend = { add: new Map(), del: new Set() }; } tab = tb.dataset.tab; drawDetail(); return; }
    const sec = t.closest('[data-sec]');
    if (sec) { section = sec.dataset.sec; drawAllows(); return; }
    const nt = t.closest('[data-nt]');
    if (nt) { el('detail').nt = nt.dataset.nt; el('detail').querySelectorAll('[data-nt]').forEach((b) => b.classList.toggle('primary', b === nt)); el('detail').querySelectorAll('[data-cp]').forEach((x) => { x.hidden = nt.dataset.nt !== 'cp'; }); return; }
    const seadd = t.closest('[data-seadd]');
    if (seadd) {
      const ty = seadd.dataset.seadd; const v = pane.querySelector(`[data-sein="${ty}"]`).value.trim();
      const c = (await setupCandidates(ty)).find((x) => x.name === v);
      if (!c) { toast('Pick a name from the list', 'info'); return; }
      if (setupRows.some((r) => r.id === c.id) || setupPend.add.has(c.id)) { toast('Already there', 'info'); return; }
      setupPend.add.set(c.id, { id: c.id, type: ty, name: c.name }); drawDetail(); return;
    }
    const iprm = t.closest('[data-iprm]');
    if (iprm) { meta.ipRanges.splice(+iprm.dataset.iprm, 1); drawDetail(); return; }
    const psrm = t.closest('[data-psrm]');
    if (psrm) { if (await confirm2(`Remove this permission set from ${sel.label}?`)) { const r = await conn.deleteRecords([psrm.dataset.psrm]); toast(r[0].success ? 'Removed. Salesforce is recalculating the group.' : r[0].errors.map((x) => x.message).join('; '), r[0].success ? 'ok' : 'bad'); drawMembers(); } return; }
    const cprm = t.closest('[data-cprm]');
    if (cprm) { if (await confirm2(`Revoke ${sel.label} from this permission set / profile?`)) { const r = await conn.deleteRecords([cprm.dataset.cprm]); toast(r[0].success ? 'Revoked' : r[0].errors.map((x) => x.message).join('; '), r[0].success ? 'ok' : 'bad'); drawGiven(); } return; }
    const fo = t.closest('[data-fo]');
    if (fo) { fieldObj = fo.dataset.fo; fieldDesc = null; drawFields(); return; }
    const a = t.closest('[data-a]')?.dataset.a;
    if (!a) return;
    try {
      if (a === 'new') openNew();
      if (a === 'create') await create();
      if (a === 'edit') { editing = true; drawDetail(); }
      if (a === 'clone') cloneSel();
      if (a === 'discard') { if (pendingCount() && !confirm('Discard your unsaved changes?')) return; editing = false; snap = null; meta = null; metaOrig = null; setupPend = { add: new Map(), del: new Set() }; drawDetail(); }
      if (a === 'save') await save();
      if (a === 'addobj') { const o = el('addobj').value.trim(); if (!(await objList()).includes(o)) { toast('Pick an object from the list', 'info'); return; } if (!S().objects[o]) S().objects[o] = Object.fromEntries(OBJ_PERMS.map(([k]) => [k, false])); S().objects[o] = applyObjDeps(S().objects[o], 'PermissionsRead', true); drawDetail(); }
      if (a === 'fobj') { fieldObj = el('fobj').value.trim(); fieldDesc = null; drawFields(); }
      if (a === 'allread' || a === 'alledit' || a === 'nonef') {
        for (const f of fieldDesc.fields.filter((x) => x.permissionable)) {
          const k = `${fieldObj}.${f.name}`; const noEdit = f.calculated || (!f.updateable && !f.createable);
          S().fields[k] = { ...(a === 'nonef' ? { read: false, edit: false } : a === 'allread' ? applyFieldDeps(S().fields[k], 'read', true) : applyFieldDeps(S().fields[k], noEdit ? 'read' : 'edit', true)), sobject: fieldObj };
        }
        drawDetail();
      }
      if (a === 'ipadd') {
        const s = el('ips').value.trim(); const en = el('ipe').value.trim();
        if (!isIp(s) || !isIp(en) || ipNum(en) < ipNum(s)) { toast('Enter a valid IPv4 start and end (end ≥ start)', 'bad'); return; }
        meta.ipRanges.push({ startAddress: s, endAddress: en, description: el('ipd').value.trim() }); drawDetail();
      }
      if (a === 'uall') el('body').querySelectorAll('tr:not([hidden]) [data-u]').forEach((c) => { c.checked = true; });
      if (a === 'uremove') await removeAssignments();
      if (a === 'umove') await moveProfile();
      if (a === 'afind') await findUsers();
      if (a === 'aall') el('ares').querySelectorAll('[data-au]').forEach((c) => { c.checked = true; });
      if (a === 'ago') await assign();
      if (a === 'psadd') {
        const v = el('psadd').value.trim(); const ps = el('body').avail.find((s) => s.Label === v || s.Name === v);
        if (!ps) { toast('Pick a permission set from the list', 'info'); return; }
        if (!(await confirm2(`Add ${ps.Label} to ${sel.label}?`))) return;
        const r = await insertCollection(conn, 'PermissionSetGroupComponent', [{ PermissionSetGroupId: sel.id, PermissionSetId: ps.Id }]);
        toast(r.errors.length ? r.errors[0].error : 'Added. Salesforce is recalculating the group.', r.errors.length ? 'bad' : 'ok'); drawMembers();
      }
      if (a === 'cpgrant') {
        const v = el('cpg').value.trim(); const ps = el('body').grantable.find((s) => setName(s) === v);
        if (!ps) { toast('Pick from the list', 'info'); return; }
        if (!(await confirm2(`Grant ${sel.label} to ${setName(ps)}?`))) return;
        const r = await insertCollection(conn, 'SetupEntityAccess', [{ ParentId: ps.Id, SetupEntityId: sel.id }]);
        toast(r.errors.length ? r.errors[0].error : 'Granted', r.errors.length ? 'bad' : 'ok'); drawGiven();
      }
    } catch (er) { toast(er.message, 'bad'); }
  });
  pane.addEventListener('change', (e) => {
    const t = e.target;
    if (!editing && !t.matches('[data-el], [data-u], [data-au], [data-ng]')) return;
    if (t.dataset.op) { const [o, k] = t.dataset.op.split('|'); S().objects[o] = applyObjDeps(S().objects[o], k, t.checked); drawObjects(); refreshHead(); }
    if (t.dataset.fp) { const i = t.dataset.fp.lastIndexOf('|'); const k = t.dataset.fp.slice(0, i); const key = t.dataset.fp.slice(i + 1); S().fields[k] = { ...applyFieldDeps(S().fields[k], key, t.checked), sobject: k.split('.')[0] }; drawFields(); refreshHead(); }
    if (t.dataset.sp) { if (t.checked) S().system.add(t.dataset.sp); else S().system.delete(t.dataset.sp); t.classList.toggle('pm-chg', S().system.has(t.dataset.sp) !== O().system.has(t.dataset.sp)); refreshHead(); }
    if (t.dataset.se) { const v = t.dataset.se; if (v.startsWith('new:')) { if (!t.checked) setupPend.add.delete(v.slice(4)); drawSetup(); } else { if (t.checked) setupPend.del.delete(v); else setupPend.del.add(v); t.classList.toggle('pm-chg', !t.checked); } refreshHead(); }
    if (t.dataset.rt) { const [rt, key] = t.dataset.rt.split('|'); meta.recordTypes = setRecordType(meta.recordTypes, rt, key, key === 'default' ? true : t.checked); drawRt(); refreshHead(); }
    if (t.dataset.lay) { const [obj, rt] = t.dataset.lay.split('|'); const l = meta.layouts.find((x) => x.layout.split('-')[0] === obj && x.recordType === rt); if (l) l.layout = t.value; drawLayouts(); refreshHead(); }
  });
  function refreshHead() {
    const b = pane.querySelector('[data-a="save"]'); if (!b) return;
    const n = pendingCount(); b.disabled = !n; b.textContent = `💾 Save ${n || ''} change${n === 1 ? '' : 's'}`;
  }
  pane.querySelector('[data-el="q"]').addEventListener('input', debounce(drawList, 150));
  init().catch((e) => { el('list').innerHTML = errorBox(e); });
}
