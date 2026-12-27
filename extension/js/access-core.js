// Access Studio: data loading and pure helpers for comparing and migrating
// Profiles, Permission Sets and Permission Set Groups.
// Everything here reads through the SFConnection passed in; nothing is sent elsewhere.

export const OBJ_PERMS = [
  ['PermissionsRead', 'Read'], ['PermissionsCreate', 'Create'], ['PermissionsEdit', 'Edit'],
  ['PermissionsDelete', 'Delete'], ['PermissionsViewAllRecords', 'View All'], ['PermissionsModifyAllRecords', 'Modify All'],
];

export const RISKY_PERMS = [
  ['PermissionsModifyAllData', 'Modify All Data'],
  ['PermissionsViewAllData', 'View All Data'],
  ['PermissionsManageUsers', 'Manage Users'],
  ['PermissionsManageProfilesPermissionsets', 'Manage Profiles and Permission Sets'],
  ['PermissionsAssignPermissionSets', 'Assign Permission Sets'],
  ['PermissionsCustomizeApplication', 'Customize Application'],
  ['PermissionsAuthorApex', 'Author Apex'],
  ['PermissionsManageSharing', 'Manage Sharing'],
  ['PermissionsResetPasswords', 'Reset User Passwords'],
  ['PermissionsManageInternalUsers', 'Manage Internal Users'],
  ['PermissionsExportReport', 'Export Reports'],
  ['PermissionsApiEnabled', 'API Enabled'],
  ['PermissionsViewSetup', 'View Setup and Configuration'],
];

export const CATEGORIES = [
  ['system', 'System permissions'],
  ['objects', 'Object permissions'],
  ['fields', 'Field permissions (FLS)'],
  ['setup', 'Apex classes, Visualforce pages & custom permissions'],
  ['tabs', 'Tab settings'],
];

const SETUP_TYPES = {
  ApexClass: { soql: 'SELECT Id, Name, NamespacePrefix FROM ApexClass', label: 'Apex class' },
  ApexPage: { soql: 'SELECT Id, Name, NamespacePrefix FROM ApexPage', label: 'Visualforce page' },
  CustomPermission: { soql: 'SELECT Id, DeveloperName AS Name, NamespacePrefix FROM CustomPermission', label: 'Custom permission' },
  ConnectedApplication: { soql: 'SELECT Id, Name FROM ConnectedApplication', label: 'Connected app' },
};

/** Salesforce returns placeholder Ids (000000…) for permissions that are not stored records; they can't be updated, only inserted. */
export const realId = (id) => !!id && !/^0{6}/.test(id);

export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export const idList = (ids) => ids.map((id) => `'${String(id).replace(/[^a-zA-Z0-9]/g, '')}'`).join(',');

/** Turns a label into a valid Salesforce API name. */
export function apiName(label) {
  let n = String(label || '').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/__+/g, '_');
  if (!n) n = 'Permission_Set';
  if (!/^[A-Za-z]/.test(n)) n = 'PS_' + n;
  return n.slice(0, 80).replace(/_+$/, '');
}

/** Human label for a permission field like PermissionsModifyAllData -> "Modify All Data". */
export function permLabel(field, labels) {
  if (labels && labels[field]) return labels[field];
  return field.replace(/^Permissions/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/** Display name for a PermissionSet row (profile-owned or not). */
export function setName(ps) {
  if (!ps) return '';
  if (!ps) return 'Permission set';
  if (ps.IsOwnedByProfile) return `Profile: ${(ps.Profile && ps.Profile.Name) || ps.Label}`;
  if (ps.Type === 'Group' || ps.PermissionSetGroupId) return `Group: ${ps.Label}`;
  if (ps.Type === 'Muting') return `Muting: ${ps.Label}`;
  return ps.Label;
}

/** Boolean Permissions* fields of PermissionSet, with labels, from a describe result. */
export function systemPermFields(describe) {
  const out = [];
  const labels = {};
  for (const f of describe.fields || []) {
    if (f.type === 'boolean' && /^Permissions[A-Z]/.test(f.name)) {
      out.push(f.name);
      labels[f.name] = f.label;
    }
  }
  return { fields: out, labels, updateable: new Set((describe.fields || []).filter((f) => f.updateable && /^Permissions[A-Z]/.test(f.name)).map((f) => f.name)) };
}

/** Lists every permission set the user can see, profile-owned ones included. */
export async function loadSets(conn) {
  const base = 'Id, Name, Label, Description, IsOwnedByProfile, ProfileId, Profile.Name, NamespacePrefix, IsCustom, License.Name, PermissionSetGroupId';
  let r;
  try {
    r = await conn.query(`SELECT ${base}, Type FROM PermissionSet ORDER BY Label`);
  } catch (e) {
    r = await conn.query(`SELECT ${base} FROM PermissionSet ORDER BY Label`);
  }
  return r.records;
}

export function emptySnapshot() {
  return { system: new Set(), objects: {}, fields: {}, setup: {}, tabs: {}, objectIds: {}, fieldIds: {} };
}

/**
 * Loads the permissions held by each permission set id.
 * opts.categories: subset of system|objects|fields|setup|tabs
 * opts.objects: optional list of sObject API names to limit object/field permissions
 * Returns { snaps: {psId: snapshot}, labels, setupNames }
 */
export async function loadSnapshots(conn, ids, { categories = ['system', 'objects'], objects = [], onStatus = () => {} } = {}) {
  const snaps = Object.fromEntries(ids.map((id) => [id, emptySnapshot()]));
  const cats = new Set(categories);
  const objFilter = objects.length ? ` AND SobjectType IN (${objects.map((o) => `'${o.replace(/[^\w]/g, '')}'`).join(',')})` : '';
  let labels = {};
  const setupNames = {};

  if (cats.has('system')) {
    onStatus('Reading system permissions…');
    const d = systemPermFields(await conn.describe('PermissionSet'));
    labels = d.labels;
    // Hundreds of fields: split so the query URL stays short.
    for (const fieldGroup of chunk(d.fields, 120)) {
      for (const idGroup of chunk(ids, 100)) {
        const r = await conn.query(`SELECT Id, ${fieldGroup.join(', ')} FROM PermissionSet WHERE Id IN (${idList(idGroup)})`);
        for (const rec of r.records) {
          for (const f of fieldGroup) if (rec[f] === true) snaps[rec.Id].system.add(f);
        }
      }
    }
  }
  if (cats.has('objects')) {
    onStatus('Reading object permissions…');
    for (const idGroup of chunk(ids, 100)) {
      const r = await conn.query(`SELECT Id, ParentId, SobjectType, ${OBJ_PERMS.map((p) => p[0]).join(', ')} FROM ObjectPermissions WHERE ParentId IN (${idList(idGroup)})${objFilter}`, { max: 500000 });
      for (const rec of r.records) {
        snaps[rec.ParentId].objects[rec.SobjectType] = Object.fromEntries(OBJ_PERMS.map(([k]) => [k, !!rec[k]]));
        if (realId(rec.Id)) snaps[rec.ParentId].objectIds[rec.SobjectType] = rec.Id;
      }
    }
  }
  if (cats.has('fields')) {
    for (const idGroup of chunk(ids, 50)) {
      onStatus('Reading field permissions…');
      const r = await conn.query(`SELECT Id, ParentId, SobjectType, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${idList(idGroup)})${objFilter}`, {
        max: 1000000, onProgress: (n) => onStatus(`Reading field permissions… ${n.toLocaleString()}`),
      });
      for (const rec of r.records) {
        snaps[rec.ParentId].fields[rec.Field] = { read: !!rec.PermissionsRead, edit: !!rec.PermissionsEdit, sobject: rec.SobjectType };
        if (realId(rec.Id)) snaps[rec.ParentId].fieldIds[rec.Field] = rec.Id;
      }
    }
  }
  if (cats.has('setup')) {
    onStatus('Reading Apex, Visualforce and custom permission access…');
    const byType = {};
    for (const idGroup of chunk(ids, 100)) {
      const r = await conn.query(`SELECT ParentId, SetupEntityId, SetupEntityType FROM SetupEntityAccess WHERE ParentId IN (${idList(idGroup)})`, { max: 500000 });
      for (const rec of r.records) {
        const t = rec.SetupEntityType;
        if (!SETUP_TYPES[t]) continue;
        (byType[t] || (byType[t] = new Set())).add(rec.SetupEntityId);
        const s = snaps[rec.ParentId].setup;
        (s[t] || (s[t] = new Set())).add(rec.SetupEntityId);
      }
    }
    for (const [t, idSet] of Object.entries(byType)) {
      for (const g of chunk([...idSet], 200)) {
        try {
          const r = await conn.query(`${SETUP_TYPES[t].soql} WHERE Id IN (${idList(g)})`);
          for (const rec of r.records) setupNames[rec.Id] = (rec.NamespacePrefix ? rec.NamespacePrefix + '__' : '') + rec.Name;
        } catch (e) { /* names are optional */ }
      }
    }
  }
  if (cats.has('tabs')) {
    onStatus('Reading tab settings…');
    for (const idGroup of chunk(ids, 100)) {
      try {
        const r = await conn.query(`SELECT ParentId, Name, Visibility FROM PermissionSetTabSetting WHERE ParentId IN (${idList(idGroup)})`, { max: 500000 });
        for (const rec of r.records) snaps[rec.ParentId].tabs[rec.Name] = rec.Visibility;
      } catch (e) { /* not available in every org */ }
    }
  }
  return { snaps, labels, setupNames };
}

const objCell = (o) => {
  if (!o) return '';
  return OBJ_PERMS.filter(([k]) => o[k]).map(([, l]) => l).join(', ');
};

/**
 * Builds comparison rows for one category.
 * Returns [{ key, group, label, values: {psId: displayString}, differs }]
 */
export function compareRows(snaps, ids, category, { labels = {}, setupNames = {} } = {}) {
  const rows = [];
  const add = (key, group, label, valueFor) => {
    const values = {};
    for (const id of ids) values[id] = valueFor(snaps[id]);
    const uniq = new Set(Object.values(values));
    rows.push({ key, group, label, values, differs: uniq.size > 1 });
  };
  if (category === 'system') {
    const all = new Set(ids.flatMap((id) => [...snaps[id].system]));
    for (const f of [...all].sort((a, b) => permLabel(a, labels).localeCompare(permLabel(b, labels)))) {
      add(f, 'System', permLabel(f, labels), (s) => (s.system.has(f) ? '✔' : ''));
    }
  } else if (category === 'objects') {
    const all = new Set(ids.flatMap((id) => Object.keys(snaps[id].objects)));
    for (const o of [...all].sort()) add(o, 'Object', o, (s) => objText(s.objects[o]));
  } else if (category === 'fields') {
    const all = new Set(ids.flatMap((id) => Object.keys(snaps[id].fields)));
    for (const f of [...all].sort()) {
      add(f, f.split('.')[0], f, (s) => {
        const x = s.fields[f];
        if (!x) return '';
        return x.edit ? 'Edit' : x.read ? 'Read' : '';
      });
    }
  } else if (category === 'setup') {
    const all = new Map();
    for (const id of ids) {
      for (const [t, set] of Object.entries(snaps[id].setup)) for (const eid of set) all.set(eid, t);
    }
    const name = (eid) => setupNames[eid] || eid;
    for (const [eid, t] of [...all.entries()].sort((a, b) => (a[1] + name(a[0])).localeCompare(b[1] + name(b[0])))) {
      add(eid, SETUP_TYPES[t] ? SETUP_TYPES[t].label : t, name(eid), (s) => (s.setup[t] && s.setup[t].has(eid) ? '✔' : ''));
    }
  } else if (category === 'tabs') {
    const all = new Set(ids.flatMap((id) => Object.keys(snaps[id].tabs)));
    for (const t of [...all].sort()) add(t, 'Tab', t, (s) => s.tabs[t] || '');
  }
  return rows;
}

/** Stable text fingerprint of system + object permissions, used to spot duplicate permission sets. */
export function fingerprint(snap) {
  const sys = [...snap.system].sort().join(',');
  const obj = Object.keys(snap.objects).sort().map((o) => `${o}:${OBJ_PERMS.map(([k]) => (snap.objects[o][k] ? 1 : 0)).join('')}`).join(';');
  return `${sys}|${obj}`;
}

export function isEmptySnapshot(snap) {
  return !snap.system.size && !Object.keys(snap.objects).length;
}

/** Groups ids whose fingerprints match (only groups of 2+). */
export function findDuplicates(snaps, ids) {
  const by = {};
  for (const id of ids) {
    if (isEmptySnapshot(snaps[id])) continue;
    const fp = fingerprint(snaps[id]);
    (by[fp] || (by[fp] = [])).push(id);
  }
  return Object.values(by).filter((g) => g.length > 1);
}

/** Merges several snapshots (a user's total access). sources maps permission -> [psId]. */
export function mergeSnapshots(snaps, ids) {
  const merged = emptySnapshot();
  const sources = { system: {}, objects: {} };
  for (const id of ids) {
    const s = snaps[id];
    if (!s) continue;
    for (const p of s.system) {
      merged.system.add(p);
      (sources.system[p] || (sources.system[p] = [])).push(id);
    }
    for (const [o, perms] of Object.entries(s.objects)) {
      const m = merged.objects[o] || (merged.objects[o] = Object.fromEntries(OBJ_PERMS.map(([k]) => [k, false])));
      let any = false;
      for (const [k] of OBJ_PERMS) if (perms[k]) { m[k] = true; any = true; }
      if (any) (sources.objects[o] || (sources.objects[o] = [])).push(id);
    }
    for (const [f, x] of Object.entries(s.fields || {})) {
      const m = merged.fields[f] || (merged.fields[f] = { read: false, edit: false, sobject: x.sobject });
      if (x.read) m.read = true;
      if (x.edit) m.edit = true;
    }
    for (const [t, set] of Object.entries(s.setup || {})) {
      const m = merged.setup[t] || (merged.setup[t] = new Set());
      for (const v of set) m.add(v);
    }
    for (const [t, v] of Object.entries(s.tabs || {})) {
      if (!merged.tabs[t] || v === 'DefaultOn') merged.tabs[t] = v;
    }
  }
  return { merged, sources };
}

/**
 * What to put in a new permission set so it carries a profile's access.
 * baseline: optional snapshot to subtract (for example the Minimum Access profile).
 */
export function migrationPlan(profileSnap, baseline, { updateable } = {}) {
  const base = baseline || emptySnapshot();
  const system = [...profileSnap.system].filter((p) => !base.system.has(p) && (!updateable || updateable.has(p))).sort();
  const skippedSystem = [...profileSnap.system].filter((p) => !base.system.has(p) && updateable && !updateable.has(p)).sort();
  const objects = [];
  for (const [o, perms] of Object.entries(profileSnap.objects)) {
    const b = base.objects[o] || {};
    const extra = OBJ_PERMS.some(([k]) => perms[k] && !b[k]);
    if (extra) objects.push({ SobjectType: o, ...Object.fromEntries(OBJ_PERMS.map(([k]) => [k, !!perms[k]])) });
  }
  const fields = [];
  for (const [f, x] of Object.entries(profileSnap.fields)) {
    const b = base.fields[f] || {};
    if ((x.read && !b.read) || (x.edit && !b.edit)) fields.push({ Field: f, SobjectType: x.sobject || f.split('.')[0], PermissionsRead: x.read || x.edit, PermissionsEdit: x.edit });
  }
  const setup = [];
  for (const [t, set] of Object.entries(profileSnap.setup)) {
    for (const eid of set) if (!(base.setup[t] && base.setup[t].has(eid))) setup.push({ SetupEntityId: eid, type: t });
  }
  const tabs = Object.entries(profileSnap.tabs).filter(([t, v]) => base.tabs[t] !== v).map(([Name, Visibility]) => ({ Name, Visibility }));
  objects.sort((a, b) => a.SobjectType.localeCompare(b.SobjectType));
  fields.sort((a, b) => a.Field.localeCompare(b.Field));
  return { system, skippedSystem, objects, fields, setup, tabs };
}

/**
 * Applies a list of boolean permissions to a permission set with PATCH, splitting the list
 * whenever Salesforce refuses a batch so one bad permission does not block the rest.
 * Returns { applied: [perm], failed: [{perm, error}] }
 */
export async function applySystemPerms(patch, perms) {
  const applied = [];
  const failed = [];
  async function go(list) {
    if (!list.length) return;
    try {
      await patch(Object.fromEntries(list.map((p) => [p, true])));
      applied.push(...list);
    } catch (e) {
      if (list.length === 1) { failed.push({ perm: list[0], error: e.message || String(e) }); return; }
      const mid = Math.ceil(list.length / 2);
      await go(list.slice(0, mid));
      await go(list.slice(mid));
    }
  }
  // Big batches first; dependent permissions usually travel together.
  for (const g of chunk(perms, 100)) await go(g);
  return { applied, failed };
}

/** Inserts records with the sObject Collections API, 200 at a time, keeping going on errors. */
export async function insertCollection(conn, type, records, onProgress = () => {}) {
  let ok = 0;
  const errors = [];
  let done = 0;
  for (const g of chunk(records, 200)) {
    const body = { allOrNone: false, records: g.map((r) => ({ attributes: { type }, ...r })) };
    const res = await conn.rest('/composite/sobjects', { method: 'POST', body });
    res.forEach((r, i) => {
      if (r.success) ok++;
      else {
        const msg = (r.errors || []).map((e) => e.message).join('; ');
        // Already present (e.g. the permission came along with another one) is not a failure.
        if (/duplicate|already exists/i.test(msg)) ok++;
        else errors.push({ record: g[i], error: msg });
      }
    });
    done += g.length;
    onProgress(done, records.length);
  }
  return { ok, errors };
}


// ---------------------------------------------------------------------------
// Editing: change permissions in the grid, then save only what changed.

const OBJ_KEYS = OBJ_PERMS.map(([k]) => k);
const NO_OBJ = () => Object.fromEntries(OBJ_KEYS.map((k) => [k, false]));

/** Keeps object permissions valid: Edit needs Read, Modify All needs View All + Edit + Delete, and so on. */
export function applyObjDeps(perms, key, value) {
  const p = { ...NO_OBJ(), ...perms, [key]: value };
  if (value) {
    if (key !== 'PermissionsRead') p.PermissionsRead = true;
    if (key === 'PermissionsDelete') p.PermissionsEdit = true;
    if (key === 'PermissionsModifyAllRecords') Object.assign(p, { PermissionsEdit: true, PermissionsDelete: true, PermissionsViewAllRecords: true });
  } else {
    if (key === 'PermissionsRead') return NO_OBJ();
    if (key === 'PermissionsEdit') Object.assign(p, { PermissionsDelete: false, PermissionsModifyAllRecords: false });
    if (key === 'PermissionsDelete' || key === 'PermissionsViewAllRecords') p.PermissionsModifyAllRecords = false;
  }
  return p;
}

/** Field permissions: Edit needs Read; removing Read removes Edit. */
export function applyFieldDeps(cur, key, value) {
  const f = { read: !!(cur && cur.read), edit: !!(cur && cur.edit), [key]: value };
  if (key === 'edit' && value) f.read = true;
  if (key === 'read' && !value) f.edit = false;
  return f;
}

/** Deep copy of the editable parts of snapshots. */
export function cloneSnaps(snaps) {
  const out = {};
  for (const [id, s] of Object.entries(snaps)) {
    out[id] = {
      ...s,
      system: new Set(s.system),
      objects: Object.fromEntries(Object.entries(s.objects).map(([k, v]) => [k, { ...v }])),
      fields: Object.fromEntries(Object.entries(s.fields).map(([k, v]) => [k, { ...v }])),
    };
  }
  return out;
}

/**
 * Lists what changed between the loaded snapshots and the edited copy.
 * Returns { system: [{psId, perm, value}], objects: [{psId, sobject, id, before, after}], fields: [{psId, field, sobject, id, before, after}] }
 */
export function diffChanges(orig, edit, ids) {
  const out = { system: [], objects: [], fields: [] };
  for (const psId of ids) {
    const a = orig[psId];
    const b = edit[psId];
    const perms = new Set([...a.system, ...b.system]);
    for (const perm of perms) if (a.system.has(perm) !== b.system.has(perm)) out.system.push({ psId, perm, value: b.system.has(perm) });
    const objs = new Set([...Object.keys(a.objects), ...Object.keys(b.objects)]);
    for (const o of objs) {
      const before = { ...NO_OBJ(), ...(a.objects[o] || {}) };
      const after = { ...NO_OBJ(), ...(b.objects[o] || {}) };
      if (OBJ_KEYS.some((k) => before[k] !== after[k])) out.objects.push({ psId, sobject: o, id: a.objectIds[o] || null, before, after });
    }
    const fields = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);
    for (const f of fields) {
      const before = { read: !!(a.fields[f] && a.fields[f].read), edit: !!(a.fields[f] && a.fields[f].edit) };
      const after = { read: !!(b.fields[f] && b.fields[f].read), edit: !!(b.fields[f] && b.fields[f].edit) };
      if (before.read !== after.read || before.edit !== after.edit) out.fields.push({ psId, field: f, sobject: f.split('.')[0], id: a.fieldIds[f] || null, before, after });
    }
  }
  return out;
}

export const changeCount = (c) => c.system.length + c.objects.length + c.fields.length;

/** Sends updates with the sObject Collections API (PATCH), 200 at a time. */
export async function updateCollection(conn, type, records) {
  let ok = 0;
  const errors = [];
  for (const g of chunk(records, 200)) {
    const res = await conn.rest('/composite/sobjects', { method: 'PATCH', body: { allOrNone: false, records: g.map((r) => ({ attributes: { type }, ...r })) } });
    res.forEach((r, i) => {
      if (r.success) ok++;
      // Setting every permission to false makes Salesforce delete the record; that is the intended result.
      else if ((r.errors || []).some((e) => /ENTITY_IS_DELETED|INVALID_CROSS_REFERENCE_KEY|deleted/i.test(e.statusCode + ' ' + e.message))) ok++;
      else errors.push({ record: g[i], error: (r.errors || []).map((e) => e.message).join('; ') });
    });
  }
  return { ok, errors };
}

/**
 * Writes the changes to the org.
 * setsById: PermissionSet rows (to know which ones belong to a profile).
 * System permissions of a profile are saved on the Profile record; everything else on the permission set.
 */
export async function saveChanges(conn, changes, setsById, log = () => {}) {
  const result = { ok: 0, errors: [] };
  // System permissions, one PATCH per permission set or profile.
  const bySet = {};
  for (const c of changes.system) (bySet[c.psId] || (bySet[c.psId] = {}))[c.perm] = c.value;
  for (const [psId, body] of Object.entries(bySet)) {
    const ps = setsById[psId] || {};
    const path = ps.IsOwnedByProfile && ps.ProfileId ? `/sobjects/Profile/${ps.ProfileId}` : `/sobjects/PermissionSet/${psId}`;
    const r = await applySystemPermValues((b) => conn.rest(path, { method: 'PATCH', body: b }), body);
    result.ok += r.applied.length;
    r.failed.forEach((f) => result.errors.push({ psId, item: f.perm, error: f.error }));
  }
  if (changes.system.length) log(`System permissions: ${changes.system.length - result.errors.length} saved`);

  for (const [type, list, toRecord, label] of [
    ['ObjectPermissions', changes.objects, (c) => ({ ParentId: c.psId, SobjectType: c.sobject, ...c.after }), 'object'],
    ['FieldPermissions', changes.fields, (c) => ({ ParentId: c.psId, SobjectType: c.sobject, Field: c.field, PermissionsRead: c.after.read, PermissionsEdit: c.after.edit }), 'field'],
  ]) {
    if (!list.length) continue;
    const anyOn = (c) => (type === 'ObjectPermissions' ? OBJ_KEYS.some((k) => c.after[k]) : c.after.read || c.after.edit);
    const updates = list.filter((c) => c.id).map((c) => {
      const r = toRecord(c);
      delete r.ParentId; delete r.SobjectType; delete r.Field;
      return { Id: c.id, ...r };
    });
    const inserts = list.filter((c) => !c.id && anyOn(c)).map(toRecord);
    if (updates.length) {
      const r = await updateCollection(conn, type, updates);
      result.ok += r.ok;
      r.errors.forEach((e) => result.errors.push({ item: `${label}: ${e.record.Id}`, error: e.error }));
    }
    if (inserts.length) {
      const r = await insertCollection(conn, type, inserts);
      result.ok += r.ok;
      r.errors.forEach((e) => result.errors.push({ psId: e.record.ParentId, item: `${label}: ${e.record.Field || e.record.SobjectType}`, error: e.error }));
    }
    log(`${label === 'object' ? 'Object' : 'Field'} permissions: ${updates.length + inserts.length} sent`);
  }
  return result;
}

/** Like applySystemPerms but with explicit true/false values. */
export async function applySystemPermValues(patch, body) {
  const applied = [];
  const failed = [];
  async function go(keys) {
    if (!keys.length) return;
    try {
      await patch(Object.fromEntries(keys.map((k) => [k, body[k]])));
      applied.push(...keys);
    } catch (e) {
      if (keys.length === 1) { failed.push({ perm: keys[0], error: e.message || String(e) }); return; }
      const mid = Math.ceil(keys.length / 2);
      await go(keys.slice(0, mid));
      await go(keys.slice(mid));
    }
  }
  await go(Object.keys(body));
  return { applied, failed };
}

// ---------------------------------------------------------------------------
// Access Trace: where each permission of a user comes from.

/** Normalised "bits" a snapshot grants for one row of a category. */
export function bitsFor(snap, cat, key) {
  if (!snap) return [];
  if (cat === 'system') return snap.system.has(key) ? ['on'] : [];
  if (cat === 'objects') { const o = snap.objects[key]; return o ? OBJ_KEYS.filter((k) => o[k]) : []; }
  if (cat === 'fields') { const f = snap.fields[key]; return f ? [f.read || f.edit ? 'read' : null, f.edit ? 'edit' : null].filter(Boolean) : []; }
  if (cat === 'setup') { for (const set of Object.values(snap.setup || {})) if (set.has(key)) return ['on']; return []; }
  if (cat === 'tabs') { const v = snap.tabs && snap.tabs[key]; return v && v !== 'Hidden' ? [v] : []; }
  return [];
}

/**
 * Status of one assigned permission set for a row, measured against the profile:
 * 'extra' (adds something the profile does not give), 'overlap' (only repeats the profile) or '' (grants nothing here).
 */
export function traceStatus(profileSnap, setSnap, cat, key) {
  const mine = bitsFor(setSnap, cat, key);
  if (!mine.length) return '';
  const base = new Set(bitsFor(profileSnap, cat, key));
  return mine.some((b) => !base.has(b)) ? 'extra' : 'overlap';
}

/** Object permission cell text with Full / No access shorthands. */
export function objText(o) {
  if (!o) return '';
  const on = OBJ_PERMS.filter(([k]) => o[k]).map(([, l]) => l);
  if (on.length === OBJ_PERMS.length) return 'Full access';
  return on.join(', ');
}

/** Does this permission set give anything beyond the base snapshot (system, objects, fields, setup)? */
export function addsBeyond(setSnap, baseSnap) {
  const base = baseSnap || emptySnapshot();
  for (const p of setSnap.system) if (!base.system.has(p)) return true;
  for (const [o, perms] of Object.entries(setSnap.objects)) {
    const b = base.objects[o] || {};
    if (OBJ_KEYS.some((k) => perms[k] && !b[k])) return true;
  }
  for (const [f, x] of Object.entries(setSnap.fields || {})) {
    const b = base.fields[f] || {};
    if ((x.read && !b.read && !b.edit) || (x.edit && !b.edit)) return true;
  }
  for (const [t, set] of Object.entries(setSnap.setup || {})) {
    for (const id of set) if (!(base.setup[t] && base.setup[t].has(id))) return true;
  }
  return false;
}

/**
 * Finds permission set assignments that add nothing beyond the user's profile.
 * assignments: [{userId, profilePsId, psId}]
 * Returns [{psId, profilePsId, users: [userId]}] for redundant pairs.
 */
export function findRedundant(snaps, assignments) {
  const verdict = {};
  const groups = {};
  for (const a of assignments) {
    const k = `${a.psId}|${a.profilePsId}`;
    if (!(k in verdict)) verdict[k] = snaps[a.psId] && snaps[a.profilePsId] ? !addsBeyond(snaps[a.psId], snaps[a.profilePsId]) : false;
    if (verdict[k]) (groups[k] || (groups[k] = { psId: a.psId, profilePsId: a.profilePsId, users: [] })).users.push(a.userId);
  }
  return Object.values(groups).sort((x, y) => y.users.length - x.users.length);
}

// ---------------------------------------------------------------------------
// Baselines: keep a copy of a matrix and see what changed later.

/** Compact form of matrix rows: {key: {label, group, values: {colId: text}}}. */
export function baselineFromRows(rows) {
  return Object.fromEntries(rows.map((r) => [r.key, { label: r.label, group: r.group, values: { ...r.values } }]));
}

/** Differences between a saved baseline and current rows, for the columns present in both. */
export function diffBaseline(baseline, rows, colIds) {
  const now = baselineFromRows(rows);
  const keys = new Set([...Object.keys(baseline), ...Object.keys(now)]);
  const out = [];
  for (const key of keys) {
    const b = baseline[key];
    const n = now[key];
    for (const col of colIds) {
      const before = (b && b.values[col]) || '';
      const after = (n && n.values[col]) || '';
      if (before !== after) {
        out.push({ key, label: (n || b).label, group: (n || b).group, col, before, after, kind: !before ? 'Added' : !after ? 'Removed' : 'Changed' });
      }
    }
  }
  return out.sort((x, y) => x.col.localeCompare(y.col) || x.label.localeCompare(y.label));
}

// ---------------------------------------------------------------------------
// Matrix helpers.

/** Share of columns that grant something on a row, as a whole percentage. */
export function rowCoverage(row, colIds) {
  if (!colIds.length) return 0;
  return Math.round((colIds.filter((c) => row.values[c]).length / colIds.length) * 100);
}

/** Columns that have at least one value among the given rows. */
export function nonEmptyColumns(rows, colIds) {
  return colIds.filter((c) => rows.some((r) => r.values[c]));
}

/** Splits object rows into one row per object permission (Read, Create, ...). */
export function expandObjectRows(rows) {
  const out = [];
  for (const r of rows) {
    for (const [, label] of OBJ_PERMS) {
      const values = Object.fromEntries(Object.entries(r.values).map(([c, v]) => [c, v === 'Full access' || String(v).split(', ').includes(label) ? '✔' : '']));
      out.push({ key: `${r.key}:${label}`, label: `${r.label} · ${label}`, group: r.label, values, differs: new Set(Object.values(values)).size > 1 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Field classification (Setup > Object Manager > field > Data Classification).

export async function loadFieldMeta(conn, objects) {
  const out = {};
  for (const o of objects.slice(0, 30)) {
    const safe = o.replace(/[^\w]/g, '');
    try {
      const r = await conn.query(`SELECT QualifiedApiName, Label, DataType, SecurityClassification, ComplianceGroup, BusinessStatus FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = '${safe}'`, { max: 5000 });
      for (const f of r.records) {
        out[`${safe}.${f.QualifiedApiName}`] = { label: f.Label, type: f.DataType, security: f.SecurityClassification || '', compliance: f.ComplianceGroup || '', status: f.BusinessStatus || '' };
      }
    } catch (e) { /* classification fields need API 46+ and View Setup */ }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Printable report.

const h = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * sections: [{ heading, intro?, columns: [{key,label}], rows: [obj], cellClass?: (row,key)=>cls }]
 * Returns a standalone HTML document.
 */
export function buildReportHtml({ title, org, when, by, sections }) {
  const body = sections.map((s) => `
    <section><h2>${h(s.heading)}</h2>${s.intro ? `<p class="intro">${h(s.intro)}</p>` : ''}
    ${s.rows.length ? `<table><thead><tr>${s.columns.map((c) => `<th>${h(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${s.rows.map((r) => `<tr>${s.columns.map((c) => `<td class="${h(s.cellClass ? s.cellClass(r, c.key) : '')}">${h(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : '<p class="none">Nothing to report.</p>'}
    </section>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${h(title)}</title><style>
  body{font:12px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#181818;margin:28px}
  h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 6px;border-bottom:2px solid #0b5cab;padding-bottom:3px}
  .meta{color:#5c6670;margin-bottom:14px}.intro{color:#5c6670;margin:4px 0 8px}.none{color:#5c6670}
  table{border-collapse:collapse;width:100%;font-size:11px}th,td{border:1px solid #dde1e6;padding:4px 6px;text-align:left;vertical-align:top}
  th{background:#f4f6f9}td.extra{background:#e6f4ea;color:#2e844a;font-weight:600}td.overlap{background:#fff4e0;color:#a96404}
  td.removed{background:#fdecea;color:#c23934}td.added{background:#e6f4ea;color:#2e844a}
  @media print{body{margin:10mm}h2{break-after:avoid}tr{break-inside:avoid}}
  </style></head><body><h1>${h(title)}</h1><div class="meta">Org: ${h(org)} · ${h(when)}${by ? ' · Prepared by ' + h(by) : ''} · Generated with SF DevKit</div>${body}
  <p class="meta">Permissions shown are profile, permission set and permission set group settings. Record sharing (OWD, roles, sharing rules) applies on top and is not included.</p>
  </body></html>`;
}

/** After a save: the changes the org does not show, read back into snaps ({psId: snapshot}). Salesforce can drop a change quietly
 *  (a field permission without access to its object, a duplicate counted as done), so we check rather than trust the response. */
export function unapplied(changes, snaps) {
  const out = [];
  for (const c of changes.system) { const s = snaps[c.psId]; if (s && s.system.has(c.perm) !== c.value) out.push(`${c.perm}: ${c.value ? 'on' : 'off'}`); }
  for (const c of changes.objects) {
    const s = snaps[c.psId]; if (!s) continue;
    const now = { ...NO_OBJ(), ...(s.objects[c.sobject] || {}) };
    const bad = OBJ_KEYS.filter((k) => !!now[k] !== !!c.after[k]);
    if (bad.length) out.push(`${c.sobject}: ${bad.join(', ')}`);
  }
  for (const c of changes.fields) {
    const s = snaps[c.psId]; if (!s) continue;
    const now = s.fields[c.field] || {};
    if (!!now.read !== c.after.read || !!now.edit !== c.after.edit) out.push(`${c.field}: ${c.after.edit ? 'Read + Edit' : c.after.read ? 'Read' : 'no access'}`);
  }
  return out;
}

/** ↩ Undo a saved change: the changes from what the org has now (nowSnaps) back to origSnaps, limited to what was changed. Pure. */
export function undoChanges(saved, nowSnaps, origSnaps, ids) {
  const back = diffChanges(nowSnaps, origSnaps, ids);
  const sys = new Set(saved.system.map((c) => `${c.psId}|${c.perm}`));
  const obj = new Set(saved.objects.map((c) => `${c.psId}|${c.sobject}`));
  const fld = new Set(saved.fields.map((c) => `${c.psId}|${c.field}`));
  return {
    system: back.system.filter((c) => sys.has(`${c.psId}|${c.perm}`)),
    objects: back.objects.filter((c) => obj.has(`${c.psId}|${c.sobject}`)),
    fields: back.fields.filter((c) => fld.has(`${c.psId}|${c.field}`)),
  };
}
