// Pure helpers for Data Export's filter builder and result display.
const QUOTED = new Set(['string', 'picklist', 'multipicklist', 'id', 'reference', 'email', 'phone', 'url', 'textarea', 'combobox', 'encryptedstring']);
const DATEY = new Set(['date', 'datetime']);
export const OPS = [
  ['=', 'equals'], ['!=', 'not equal'], ['>', 'greater than'], ['<', 'less than'], ['>=', 'at least'], ['<=', 'at most'],
  ['contains', 'contains'], ['starts', 'starts with'], ['in', 'is one of (comma list)'], ['blank', 'is empty'], ['notblank', 'is not empty'],
];
const q = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const lit = (type, v) => {
  v = String(v).trim();
  if (QUOTED.has(type)) return q(v);
  if (type === 'boolean') return /^(true|yes|1)$/i.test(v) ? 'true' : 'false';
  if (DATEY.has(type)) { if (/^[A-Z_]+(:\d+)?$/.test(v) || /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2}))?$/.test(v)) return v; throw new Error('Use a date like 2026-01-31 or TODAY, LAST_N_DAYS:30'); }
  if (!/^-?\d+(\.\d+)?$/.test(v)) throw new Error('Use a number');
  return v;
};
/** One WHERE condition from the builder. field: {name, type}. Throws a friendly message on a bad value. */
export function condition(field, op, value) {
  if (!field || !/^[A-Za-z]\w*(\.\w+)*$/.test(field.name)) throw new Error('Pick a field');
  const n = field.name, t = field.type;
  if (op === 'blank') return `${n} = null`;
  if (op === 'notblank') return `${n} != null`;
  if (String(value ?? '').trim() === '') throw new Error('Type a value');
  if (op === 'contains' || op === 'starts') { if (!QUOTED.has(t)) throw new Error('Contains works on text fields'); const v = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`); return `${n} LIKE '${op === 'contains' ? '%' : ''}${v}%'`; }
  if (op === 'in') { const vs = String(value).split(',').map((x) => x.trim()).filter(Boolean); return `${n} ${t === 'multipicklist' ? 'INCLUDES' : 'IN'} (${vs.map((x) => lit(t, x)).join(', ')})`; }
  if (t === 'multipicklist' && op === '=') return `${n} INCLUDES (${lit(t, value)})`;
  return `${n} ${op} ${lit(t, value)}`;
}
/** Adds a condition to an existing WHERE text with AND. */
export const addCondition = (where, c) => (String(where || '').trim() ? `${String(where).trim()} AND ${c}` : c);
/** For showing only: ISO dates and date-times as local, readable text. */
export function readable(v) {
  if (typeof v !== 'string') return v;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{4}|[+-]\d{2}:\d{2})$/.test(v)) { const d = new Date(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')); return isNaN(d) ? v : d.toLocaleString(); }
  return v;
}

/** WHERE from the builder's conditions: all AND, all OR, or custom logic like "1 AND (2 OR 3)". Pure. */
export function composeWhere(conds, logic = 'AND', custom = '') {
  if (!conds.length) return '';
  if (logic !== 'CUSTOM') return conds.join(` ${logic === 'OR' ? 'OR' : 'AND'} `); // each condition is one comparison, so no brackets needed
  const t = String(custom || '').trim();
  if (!t) throw new Error('Type the filter logic, e.g. 1 AND (2 OR 3)');
  if (!/^[\d\s()]*(\s*(AND|OR|NOT)\s*[\d\s()]*)*$/i.test(t) || /[^\d\s()ANDORTandort]/.test(t)) throw new Error('Filter logic can use numbers, AND, OR, NOT and brackets only');
  let depth = 0; for (const ch of t) { if (ch === '(') depth++; if (ch === ')' && --depth < 0) break; }
  if (depth !== 0) throw new Error('Brackets in the filter logic do not match');
  const used = new Set();
  const out = t.replace(/\d+/g, (n) => { const i = Number(n); if (i < 1 || i > conds.length) throw new Error(`Filter ${i} does not exist (there are ${conds.length})`); used.add(i); return `(${conds[i - 1]})`; });
  const missing = conds.map((_, i) => i + 1).filter((i) => !used.has(i));
  if (missing.length) throw new Error(`Filter logic leaves out ${missing.join(', ')}`);
  return out.replace(/\s+/g, ' ').replace(/\b(and|or|not)\b/gi, (w) => w.toUpperCase());
}
