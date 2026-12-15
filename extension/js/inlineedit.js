// Inline editing of SOQL results: value conversion and update payloads. Pure functions.

/** Converts the text a user typed into the right JSON value for a field type. Throws on bad input. */
export function coerce(text, field) {
  const t = field ? field.type : 'string';
  const s = text == null ? '' : String(text).trim();
  if (s === '') {
    if (t === 'boolean') return false;
    if (field && field.nillable === false && t !== 'boolean') throw new Error(`${field.name} is required`);
    return null;
  }
  switch (t) {
    case 'boolean':
      if (/^(true|yes|1|✓)$/i.test(s)) return true;
      if (/^(false|no|0)$/i.test(s)) return false;
      throw new Error('Use true or false');
    case 'int': {
      if (!/^-?\d+$/.test(s)) throw new Error('Whole number expected');
      return parseInt(s, 10);
    }
    case 'double': case 'currency': case 'percent': {
      const n = Number(s.replace(/,/g, ''));
      if (!Number.isFinite(n)) throw new Error('Number expected');
      return n;
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('Date as YYYY-MM-DD');
      return s;
    case 'datetime': {
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) throw new Error('Date/time expected, e.g. 2026-11-26T10:00:00Z');
      return d.toISOString();
    }
    case 'reference': case 'id':
      if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(s)) throw new Error('Record Id expected (15 or 18 characters)');
      return s;
    case 'picklist':
      if (field.restrictedPicklist && field.picklistValues && !field.picklistValues.some((p) => p.value === s)) throw new Error('Not one of the picklist values');
      return s;
    default:
      if (field && field.length && s.length > field.length) throw new Error(`Too long (max ${field.length})`);
      return s;
  }
}

/** Columns that can be edited: top-level, updateable fields of the object. */
export function editableColumns(cols, describe) {
  const by = new Map((describe.fields || []).map((f) => [f.name.toLowerCase(), f]));
  return cols.filter((c) => !c.includes('.')).map((c) => by.get(c.toLowerCase())).filter((f) => f && f.updateable && !f.calculated && f.type !== 'address' && f.type !== 'location');
}

/** changes: Map("rowIndex|field" -> {row, field, old, value}); meta[row] = {type, id}. -> [{attributes:{type}, Id, ...fields}] */
export function buildUpdates(changes, meta) {
  const byRow = new Map();
  for (const ch of changes.values()) {
    const m = meta[ch.row];
    if (!m || !m.id) continue;
    const rec = byRow.get(ch.row) || { attributes: { type: m.type }, Id: m.id };
    rec[ch.field] = ch.value;
    byRow.set(ch.row, rec);
  }
  return [...byRow.entries()].map(([row, rec]) => ({ row, rec }));
}

/** The update that puts the old values back. */
export function buildUndo(changes, meta) {
  const back = new Map();
  for (const [k, ch] of changes) back.set(k, { ...ch, value: ch.old === undefined ? null : ch.old, old: ch.value });
  return buildUpdates(back, meta);
}

/** Saves with the composite sObject collections API, 200 per call, allOrNone=false. -> [{row, ok, errors}] */
export async function saveUpdates(conn, updates) {
  const out = [];
  for (let i = 0; i < updates.length; i += 200) {
    const part = updates.slice(i, i + 200);
    const res = await conn.rest('/composite/sobjects', { method: 'PATCH', body: { allOrNone: false, records: part.map((u) => u.rec) } });
    (res || []).forEach((r, j) => out.push({ row: part[j].row, ok: !!r.success, errors: (r.errors || []).map((e) => `${e.statusCode ? e.statusCode + ': ' : ''}${e.message}${e.fields && e.fields.length ? ` (${e.fields.join(', ')})` : ''}`) }));
  }
  return out;
}
