// ⧉ Clone a permission set: its user and system permissions, object and field access, and its
// Apex classes, Visualforce pages, apps, custom permissions and the rest (SetupEntityAccess).

const OBJ_KEYS = ['PermissionsRead', 'PermissionsCreate', 'PermissionsEdit', 'PermissionsDelete', 'PermissionsViewAllRecords', 'PermissionsModifyAllRecords', 'PermissionsViewAllFields'];

/** The child records to insert under the new permission set. */
export function cloneChildren(newId, { objects = [], fields = [], setup = [] }, objKeys = OBJ_KEYS) {
  return [
    ...objects.map((o) => ({ attributes: { type: 'ObjectPermissions' }, ParentId: newId, SobjectType: o.SobjectType, ...Object.fromEntries(objKeys.filter((k) => k in o).map((k) => [k, !!o[k]])) })),
    ...fields.map((f) => ({ attributes: { type: 'FieldPermissions' }, ParentId: newId, SobjectType: f.SobjectType, Field: f.Field, PermissionsRead: !!f.PermissionsRead, PermissionsEdit: !!f.PermissionsEdit })),
    ...setup.map((x) => ({ attributes: { type: 'SetupEntityAccess' }, ParentId: newId, SetupEntityId: x.SetupEntityId })),
  ];
}

/** API name from a label: letters, numbers and single underscores, starting with a letter. */
export function apiName(label) {
  const n = String(label || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return (/^[A-Za-z]/.test(n) ? n : `PS_${n}`).slice(0, 80).replace(/_$/, '');
}

/** -> { id, copied, failed: [message] } */
export async function clonePermissionSet(conn, psId, { label, name, description }, onStatus = () => {}) {
  onStatus('Reading the permission set…');
  const d = await conn.describe('PermissionSet');
  const perms = d.fields.filter((f) => f.type === 'boolean' && f.createable && /^Permissions/.test(f.name)).map((f) => f.name);
  const src = (await conn.query(`SELECT Id, LicenseId, ${perms.join(', ')} FROM PermissionSet WHERE Id = '${psId}'`)).records[0];
  const body = { Label: label, Name: name, Description: description || '' };
  if (src.LicenseId) body.LicenseId = src.LicenseId;
  for (const p of perms) if (src[p]) body[p] = true;
  const newId = (await conn.rest('/sobjects/PermissionSet/', { method: 'POST', body })).id;
  const q = (s) => conn.query(s, { max: 200000 }).then((r) => r.records);
  onStatus('Reading object, field and setup access…');
  const objKeys = (await conn.describe('ObjectPermissions')).fields.filter((f) => f.type === 'boolean' && f.createable && /^Permissions/.test(f.name)).map((f) => f.name);
  const [objects, fields, setup] = await Promise.all([
    q(`SELECT SobjectType, ${objKeys.join(', ')} FROM ObjectPermissions WHERE ParentId = '${psId}'`),
    q(`SELECT SobjectType, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId = '${psId}'`),
    q(`SELECT SetupEntityId FROM SetupEntityAccess WHERE ParentId = '${psId}'`),
  ]);
  const kids = cloneChildren(newId, { objects, fields, setup }, objKeys);
  // Objects first: field access needs the object access to be there.
  const order = ['ObjectPermissions', 'FieldPermissions', 'SetupEntityAccess'];
  let copied = 0; const failed = [];
  for (const t of order) {
    const list = kids.filter((k) => k.attributes.type === t);
    for (let i = 0; i < list.length; i += 200) {
      onStatus(`Copying ${t} ${Math.min(i + 200, list.length)} of ${list.length}…`);
      const r = await conn.insertRecords(list.slice(i, i + 200));
      r.forEach((x, j) => { if (x.success) copied++; else failed.push(`${t} ${list[i + j].SobjectType || ''}${list[i + j].Field ? ` ${list[i + j].Field}` : ''}: ${(x.errors || []).map((e) => e.message).join('; ')}`); });
    }
  }
  return { id: newId, copied, total: kids.length, failed };
}
