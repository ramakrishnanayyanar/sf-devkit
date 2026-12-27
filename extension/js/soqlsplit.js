// Very long SELECT lists overflow the URL of a GET query (HTTP 431 / 414). Split the field list into several queries and join the rows by Id.

/** Fields at the top level of the SELECT list, split on commas outside parentheses. */
function topLevel(list) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of list) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** {fields, object, tail} when the query can be split safely (plain fields, no aggregates, no GROUP BY), else null. Pure. */
export function parseSplittable(soql) {
  const m = String(soql).match(/^\s*SELECT\s+([\s\S]+?)\s+FROM\s+(\w+)\b([\s\S]*)$/i);
  if (!m) return null;
  const fields = topLevel(m[1]);
  // Subqueries, functions, TYPEOF and FIELDS() cannot be split field by field.
  if (fields.some((f) => /[()\s]/.test(f)) || /\bGROUP\s+BY\b/i.test(m[3])) return null;
  return { fields, object: m[2], tail: m[3] };
}

/** Field chunks whose query stays under maxChars once URL-encoded. Id goes in every chunk. Pure. */
export function fieldChunks(fields, object, maxChars = 6000) {
  const rest = fields.filter((f) => f.toLowerCase() !== 'id');
  const chunks = []; let cur = []; let len = 0;
  const base = encodeURIComponent(`SELECT Id FROM ${object} WHERE Id IN ()`).length + 200 * 24; // room for 200 Ids
  for (const f of rest) {
    const add = encodeURIComponent(`, ${f}`).length;
    if (cur.length && base + len + add > maxChars) { chunks.push(cur); cur = []; len = 0; }
    cur.push(f); len += add;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/** Copies b's fields into a, merging nested relationship objects (Owner.Name from one query, Owner.Email from another). */
export function mergeRecord(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (k === 'attributes') continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object') mergeRecord(a[k], v);
    else a[k] = v;
  }
  return a;
}

/**
 * FIELDS(ALL) / FIELDS(CUSTOM) only work with LIMIT 200 or less, and never in the Bulk API.
 * Swap them for the object's real field names so any LIMIT works. Returns null when nothing needs changing. Pure.
 * fields: describe().fields.  always: expand even with a small LIMIT (for the Bulk API).
 */
export function expandFields(soql, fields, always = false) {
  const m = String(soql).match(/^(\s*SELECT\s+)([\s\S]+?)(\s+FROM\s+\w+\b)([\s\S]*)$/i);
  if (!m || !/\bFIELDS\s*\(\s*(ALL|CUSTOM)\s*\)/i.test(m[2])) return null;
  const lim = m[4].match(/\bLIMIT\s+(\d+)/i);
  if (!always && lim && Number(lim[1]) <= 200) return null;
  // Compound address / location fields are left out: their parts are fields of their own.
  const plain = fields.filter((f) => f.type !== 'address' && f.type !== 'location');
  const out = []; const seen = new Set();
  const add = (n) => { const k = n.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(n); } };
  for (const item of topLevel(m[2])) {
    const fx = item.match(/^FIELDS\s*\(\s*(ALL|CUSTOM|STANDARD)\s*\)$/i);
    if (!fx) { add(item); continue; }
    const kind = fx[1].toUpperCase();
    plain.filter((f) => kind === 'ALL' || (kind === 'CUSTOM' ? f.custom : !f.custom)).forEach((f) => add(f.name));
  }
  return `${m[1]}${out.join(', ')}${m[3]}${m[4]}`;
}
