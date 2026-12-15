// Visual query builder -> SOQL text (pure).

export const OPS = {
  eq: '=', ne: '!=', gt: '>', ge: '>=', lt: '<', le: '<=',
  like: 'contains', starts: 'starts with', nlike: 'does not contain',
  in: 'in (a, b, c)', nin: 'not in (a, b, c)', null: 'is blank', nnull: 'is not blank', includes: 'includes (multi-picklist)', excludes: 'excludes',
};

const NUMBER_T = /^(int|double|currency|percent|long)$/;
const TEXT_T = /^(string|email|phone|url|textarea|combobox|encryptedstring)$/;
const DATE_LABELS = { eq: 'on', ne: 'not on', gt: 'after', ge: 'on or after', lt: 'before', le: 'on or before' };
/** Operators that fit a field type, as [key, label]. Pure. */
export function opsFor(type = 'string') {
  const SYM = { ne: '≠', ge: '≥', le: '≤' };
  const L = (keys, labels = {}) => keys.map((k) => [k, labels[k] || SYM[k] || OPS[k]]);
  if (type === 'boolean') return L(['eq', 'ne'], { eq: 'is', ne: 'is not' });
  if (type === 'id' || type === 'reference') return L(['eq', 'ne', 'in', 'nin', 'null', 'nnull']);
  if (type === 'picklist') return L(['eq', 'ne', 'in', 'nin', 'null', 'nnull'], { in: 'is any of', nin: 'is none of' });
  if (type === 'multipicklist') return L(['includes', 'excludes', 'eq', 'null', 'nnull'], { includes: 'includes any of', excludes: 'excludes all of', eq: 'is exactly' });
  if (NUMBER_T.test(type)) return L(['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'in', 'null', 'nnull']);
  if (type === 'date' || type === 'datetime') return L(['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'null', 'nnull'], DATE_LABELS);
  if (TEXT_T.test(type)) return L(['eq', 'ne', 'like', 'starts', 'nlike', 'in', 'nin', 'null', 'nnull']);
  return L(Object.keys(OPS));
}
export const DATE_LITERALS = ['TODAY', 'YESTERDAY', 'TOMORROW', 'THIS_WEEK', 'LAST_WEEK', 'NEXT_WEEK', 'THIS_MONTH', 'LAST_MONTH', 'NEXT_MONTH', 'LAST_90_DAYS', 'NEXT_90_DAYS', 'THIS_QUARTER', 'LAST_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'THIS_FISCAL_YEAR'];
export const DATE_N = ['LAST_N_DAYS', 'NEXT_N_DAYS', 'N_DAYS_AGO', 'LAST_N_MONTHS', 'NEXT_N_MONTHS', 'LAST_N_YEARS'];
const NUM = /^(int|double|currency|percent|long)$/;
const BARE = /^(boolean|date|datetime|time)$|^(int|double|currency|percent|long)$/;
const DATE_LIT = /^(TODAY|YESTERDAY|TOMORROW|(LAST|THIS|NEXT)_(WEEK|MONTH|QUARTER|YEAR|FISCAL_QUARTER|FISCAL_YEAR)|LAST_90_DAYS|NEXT_90_DAYS|(LAST|NEXT)_N_(DAYS|WEEKS|MONTHS|QUARTERS|YEARS):\d+|N_(DAYS|WEEKS|MONTHS|YEARS)_AGO:\d+)$/i;

const str = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const likeEsc = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`);

/** One value as a SOQL literal for a field type (string, picklist, date, number, boolean…). */
export function literal(v, type = 'string') {
  const s = String(v ?? '').trim();
  if (/^null$/i.test(s)) return 'null';
  if (type === 'boolean') return /^(true|yes|1)$/i.test(s) ? 'true' : 'false';
  if ((type === 'date' || type === 'datetime') && DATE_LIT.test(s)) return s.toUpperCase();
  if (type === 'datetime' && /^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00Z`;
  if (BARE.test(type)) {
    if (NUM.test(type) && !/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`"${s}" is not a number`);
    if (type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`"${s}" is not a date (YYYY-MM-DD or TODAY, LAST_N_DAYS:30…)`);
    return s;
  }
  return str(s);
}

/** One condition -> "Field op value". */
export function condition({ field, op, value, type }) {
  if (!field) throw new Error('Pick a field for every condition');
  const list = () => `(${String(value || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => literal(x, type)).join(', ')})`;
  switch (op) {
    case 'null': return `${field} = null`;
    case 'nnull': return `${field} != null`;
    case 'like': return `${field} LIKE '%${likeEsc(value)}%'`;
    case 'nlike': return `(NOT ${field} LIKE '%${likeEsc(value)}%')`;
    case 'starts': return `${field} LIKE '${likeEsc(value)}%'`;
    case 'in': return `${field} IN ${list()}`;
    case 'nin': return `${field} NOT IN ${list()}`;
    case 'includes': return `${field} INCLUDES ${list()}`;
    case 'excludes': return `${field} EXCLUDES ${list()}`;
    default:
      // A plain date against a date/time field compares the calendar day.
      if (type === 'datetime' && /^\d{4}-\d{2}-\d{2}$/.test(String(value).trim())) return `DAY_ONLY(${field}) ${OPS[op] || '='} ${String(value).trim()}`;
      return `${field} ${OPS[op] || '='} ${literal(value, type)}`;
  }
}

/** Filter logic like "1 AND (2 OR 3)"; empty = all ANDed. Checks numbers and brackets. */
export function whereClause(conds, logic = '') {
  if (!conds.length) return '';
  const parts = conds.map(condition);
  const l = String(logic || '').trim();
  if (!l) return parts.join(' AND ');
  if (!/^[\d\s()]*((AND|OR|NOT)[\d\s()]*)*$/i.test(l)) throw new Error('Filter logic can use only numbers, AND, OR, NOT and brackets');
  let depth = 0;
  for (const c of l) { depth += c === '(' ? 1 : c === ')' ? -1 : 0; if (depth < 0) break; }
  if (depth) throw new Error('Filter logic brackets do not match');
  const used = new Set();
  const out = l.replace(/\d+/g, (n) => {
    const i = Number(n) - 1;
    if (!parts[i]) throw new Error(`Filter logic uses ${n} but there are only ${parts.length} condition(s)`);
    used.add(i); return `(${parts[i]})`;
  }).replace(/\s+/g, ' ').replace(/\b(and|or|not)\b/gi, (w) => w.toUpperCase());
  const miss = parts.map((_, i) => i).filter((i) => !used.has(i));
  if (miss.length) throw new Error(`Filter logic does not use condition ${miss.map((i) => i + 1).join(', ')}`);
  return out;
}

/** {object, fields[], subs[{rel, fields}], count, conds[], logic, orderBy, dir, nulls, limit} -> SOQL */
export function buildSoql({ object, fields = [], subs = [], count = false, conds = [], logic = '', orderBy = '', dir = 'ASC', nulls = '', limit = '' }) {
  if (!object) throw new Error('Pick an object');
  const f = [...(fields.length ? fields : ['Id']), ...subs.filter((x) => x.fields.length).map((x) => `(SELECT ${x.fields.join(', ')} FROM ${x.rel})`)];
  let s = `SELECT ${count ? 'COUNT()' : f.join(', ')}\nFROM ${object}`;
  const w = whereClause(conds, logic);
  if (w) s += `\nWHERE ${w}`;
  if (orderBy && !count) s += `\nORDER BY ${orderBy} ${dir === 'DESC' ? 'DESC' : 'ASC'}${nulls ? ` NULLS ${nulls}` : ''}`;
  if (String(limit).trim()) {
    if (!/^\d+$/.test(String(limit).trim())) throw new Error('Limit must be a whole number');
    s += `\nLIMIT ${String(limit).trim()}`;
  }
  return s;
}

/** Object and plain field names of a simple query, to start the builder from the editor. Pure. */
export function parseSimple(soql) {
  const flat = String(soql || '').replace(/\w*\s*\([^()]*\)/g, ''); // drop subqueries and functions first
  const m = /^\s*select\s+([\s\S]+?)\s+from\s+([A-Za-z0-9_]+)/i.exec(flat);
  if (!m) return null;
  const fields = m[1].split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_.]+$/.test(x));
  return { object: m[2], fields };
}
