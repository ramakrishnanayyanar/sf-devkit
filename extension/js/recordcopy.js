// Copy records (with chosen child records) from one org to another. Builds a plan first, then
// inserts parents, maps their new Ids, and inserts children pointing at the new parents.

const SYSTEM = new Set(['Id', 'IsDeleted', 'CreatedById', 'CreatedDate', 'LastModifiedById', 'LastModifiedDate', 'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'MasterRecordId', 'JigsawCompanyId', 'Jigsaw', 'PhotoUrl', 'CleanStatus']);

/**
 * Which fields of an object to copy into the target org.
 * opts.parentField: lookup on this (child) object that points at the copied parent; opts.ownerMode 'me'|'drop'
 * -> {copy:[name], recordType:boolean, owner:boolean, parentField, skipped:[{name, reason}]}
 */
export function fieldPlan(srcDesc, tgtDesc, { parentField = '', ownerMode = 'me' } = {}) {
  const tgt = new Map((tgtDesc.fields || []).map((f) => [f.name.toLowerCase(), f]));
  const copy = []; const skipped = [];
  let recordType = false; let owner = false;
  for (const f of srcDesc.fields || []) {
    if (SYSTEM.has(f.name) || f.calculated || f.autoNumber) continue;
    const t = tgt.get(f.name.toLowerCase());
    if (!t) { skipped.push({ name: f.name, reason: 'Not in the target org' }); continue; }
    if (!t.createable) { if (f.createable) skipped.push({ name: f.name, reason: 'Read-only in the target org' }); continue; }
    if (f.name === 'RecordTypeId') { recordType = true; continue; }
    if (f.name === 'OwnerId') { owner = ownerMode === 'me'; continue; }
    if (f.type === 'reference') {
      if (parentField && f.name === parentField) continue; // set from the id map
      skipped.push({ name: f.name, reason: `Lookup to ${(f.referenceTo || []).join('/')} (the Id is different in the target org)` });
      continue;
    }
    if (['address', 'location'].includes(f.type)) continue; // parts are copied separately
    copy.push(t.name);
  }
  return { copy, recordType, owner, parentField, skipped };
}

/** Record to insert. ctx: {idMap, rtMap: sourceRtId -> targetRtId, userId} */
export function buildRecord(src, type, plan, ctx) {
  const r = { attributes: { type } };
  for (const f of plan.copy) if (src[f] !== undefined && src[f] !== null) r[f] = src[f];
  if (plan.recordType && src.RecordTypeId && ctx.rtMap && ctx.rtMap[src.RecordTypeId]) r.RecordTypeId = ctx.rtMap[src.RecordTypeId];
  if (plan.owner && ctx.userId) r.OwnerId = ctx.userId;
  if (plan.parentField) {
    const p = src[plan.parentField];
    if (p && ctx.idMap.has(p)) r[plan.parentField] = ctx.idMap.get(p);
    else return null; // parent was not copied
  }
  return r;
}

/** Record types: source id -> target id, matched by DeveloperName. */
export async function recordTypeMap(src, tgt, type) {
  const q = `SELECT Id, DeveloperName FROM RecordType WHERE SobjectType = '${type}'`;
  const [a, b] = await Promise.all([src.query(q), tgt.query(q)]);
  const byName = new Map((b.records || []).map((r) => [r.DeveloperName, r.Id]));
  return Object.fromEntries((a.records || []).filter((r) => byName.has(r.DeveloperName)).map((r) => [r.Id, byName.get(r.DeveloperName)]));
}

/** Inserts with the composite collections API, 200 per call. -> [{srcId, ok, id, errors}] */
export async function insertAll(conn, items) {
  const out = [];
  for (let i = 0; i < items.length; i += 200) {
    const part = items.slice(i, i + 200);
    const res = await conn.rest('/composite/sobjects', { method: 'POST', body: { allOrNone: false, records: part.map((x) => x.rec) } });
    (res || []).forEach((r, j) => out.push({ srcId: part[j].srcId, ok: !!r.success, id: r.id, errors: (r.errors || []).map((e) => `${e.statusCode || ''}: ${e.message}${e.fields && e.fields.length ? ` (${e.fields.join(', ')})` : ''}`) }));
  }
  return out;
}

export async function deleteAll(conn, ids) {
  let n = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const res = await conn.rest(`/composite/sobjects?ids=${part.join(',')}&allOrNone=false`, { method: 'DELETE' });
    n += (res || []).filter((r) => r.success).length;
  }
  return n;
}

/**
 * spec: {object, where, limit, children:[{relationshipName, childSObject, field}], ownerMode}
 * Returns a plan with the source records loaded (nothing written yet).
 */
export async function preparePlan(src, tgt, spec, onStatus = () => {}) {
  onStatus('Reading the objects in both orgs');
  const [sd, td] = await Promise.all([src.describe(spec.object), tgt.describe(spec.object)]);
  const parentPlan = fieldPlan(sd, td, { ownerMode: spec.ownerMode });
  const fieldsFor = (plan, extra = []) => [...new Set(['Id', ...plan.copy, ...(plan.recordType ? ['RecordTypeId'] : []), ...extra])];
  onStatus(`Reading ${spec.object} records`);
  const limit = Math.min(+spec.limit || 50, 200);
  const parents = (await src.query(`SELECT ${fieldsFor(parentPlan).join(', ')} FROM ${spec.object}${spec.where ? ` WHERE ${spec.where}` : ''} LIMIT ${limit}`)).records || [];
  const children = [];
  for (const c of spec.children || []) {
    onStatus(`Reading ${c.childSObject} records`);
    const [cs, ct] = await Promise.all([src.describe(c.childSObject), tgt.describe(c.childSObject).catch(() => null)]);
    if (!ct) { children.push({ ...c, error: 'This object does not exist in the target org', records: [] }); continue; }
    const plan = fieldPlan(cs, ct, { parentField: c.field, ownerMode: spec.ownerMode });
    const ids = parents.map((p) => `'${p.Id}'`);
    let records = [];
    for (let i = 0; i < ids.length; i += 200) {
      const r = await src.query(`SELECT ${fieldsFor(plan, [c.field]).join(', ')} FROM ${c.childSObject} WHERE ${c.field} IN (${ids.slice(i, i + 200).join(',')}) LIMIT 2000`);
      records = records.concat(r.records || []);
    }
    children.push({ ...c, plan, records: records.slice(0, 2000) });
  }
  return { spec, parentPlan, parents, children };
}

/** Writes the plan into the target org. -> {parents:[results], children:[{childSObject, results}], created:[{type,id}]} */
export async function executePlan(src, tgt, plan, onStatus = () => {}) {
  const userId = tgt.userId || (tgt.user && tgt.user.Id);
  const rtCache = {};
  const rtFor = async (type) => { if (!(type in rtCache)) rtCache[type] = await recordTypeMap(src, tgt, type).catch(() => ({})); return rtCache[type]; };
  const idMap = new Map();
  const created = [];
  onStatus(`Creating ${plan.parents.length} ${plan.spec.object}`);
  const rtP = plan.parentPlan.recordType ? await rtFor(plan.spec.object) : {};
  const pItems = plan.parents.map((p) => ({ srcId: p.Id, rec: buildRecord(p, plan.spec.object, plan.parentPlan, { idMap, rtMap: rtP, userId }) }));
  const pRes = await insertAll(tgt, pItems);
  pRes.forEach((r) => { if (r.ok) { idMap.set(r.srcId, r.id); created.push({ type: plan.spec.object, id: r.id }); } });
  const childResults = [];
  for (const c of plan.children) {
    if (c.error || !c.records.length) { childResults.push({ childSObject: c.childSObject, results: [], error: c.error }); continue; }
    onStatus(`Creating ${c.records.length} ${c.childSObject}`);
    const rt = c.plan.recordType ? await rtFor(c.childSObject) : {};
    const items = c.records.map((r) => ({ srcId: r.Id, rec: buildRecord(r, c.childSObject, c.plan, { idMap, rtMap: rt, userId }) })).filter((x) => x.rec);
    const res = await insertAll(tgt, items);
    res.forEach((r) => { if (r.ok) created.push({ type: c.childSObject, id: r.id }); });
    childResults.push({ childSObject: c.childSObject, results: res });
  }
  return { parents: pRes, children: childResults, created };
}
