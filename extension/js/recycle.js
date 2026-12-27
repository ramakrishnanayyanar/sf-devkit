// Deleted records still in the Recycle Bin (queryAll, IsDeleted = true), newest first.
export const DEFAULT_OBJECTS = 'Account, Contact, Lead, Opportunity, Case, Task, Event';

/** -> { rows: [{ id, object, name, when, by }], failed: ['Obj: message'] } */
export async function deletedRecords(conn, objects, { limit = 2000, onObject = () => {} } = {}) {
  const rows = []; const failed = [];
  for (const obj of objects) {
    onObject(obj);
    try {
      const nameField = ((await conn.describe(obj)).fields.find((f) => f.nameField) || { name: 'Id' }).name;
      const r = await conn.query(`SELECT Id, ${nameField === 'Id' ? '' : `${nameField}, `}LastModifiedDate, LastModifiedBy.Name FROM ${obj} WHERE IsDeleted = true ORDER BY LastModifiedDate DESC LIMIT ${limit}`, { all: true, max: limit });
      for (const x of r.records) rows.push({ id: x.Id, object: obj, name: x[nameField] || x.Id, when: x.LastModifiedDate, by: x.LastModifiedBy?.Name || '' });
    } catch (e) { failed.push(`${obj}: ${e.message}`); }
  }
  rows.sort((a, b) => String(b.when).localeCompare(String(a.when)));
  return { rows, failed };
}
