// Per-column filters for query results (pure: no DOM). All active filters are ANDed.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export const PICK_MAX = 50; // a text column with at most this many distinct values gets a value list

/** Guess a column's kind from its values: boolean, number, date, datetime, picklist or text. */
export function inferKind(values) {
  const vs = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!vs.length) return 'text';
  if (vs.every((v) => typeof v === 'boolean')) return 'boolean';
  if (vs.every((v) => typeof v === 'number')) return 'number';
  if (vs.every((v) => typeof v === 'string' && DATE_RE.test(v))) return 'date';
  if (vs.every((v) => typeof v === 'string' && DT_RE.test(v))) return 'datetime';
  return new Set(vs.map(String)).size <= PICK_MAX ? 'picklist' : 'text';
}

/** Distinct values of a column, most common first (for picklist choices). */
export function distinctValues(rows, col) {
  const n = new Map();
  for (const r of rows) { const v = r[col] == null || r[col] === '' ? '' : String(r[col]); n.set(v, (n.get(v) || 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }));
}

export const RELATIVE = ['TODAY', 'YESTERDAY', 'TOMORROW', 'THIS_WEEK', 'LAST_WEEK', 'THIS_MONTH', 'LAST_MONTH', 'THIS_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'LAST_N_DAYS', 'NEXT_N_DAYS'];

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** [from, to] as YYYY-MM-DD (inclusive, local time) for a relative date word, like SOQL date literals. */
export function relativeRange(word, n = 7, now = new Date()) {
  const t = addDays(now, 0);
  const wk = addDays(t, -t.getDay()); // weeks start Sunday, as in SOQL
  const y = t.getFullYear(), m = t.getMonth(), q = Math.floor(m / 3) * 3;
  const r = {
    TODAY: [t, t], YESTERDAY: [addDays(t, -1), addDays(t, -1)], TOMORROW: [addDays(t, 1), addDays(t, 1)],
    THIS_WEEK: [wk, addDays(wk, 6)], LAST_WEEK: [addDays(wk, -7), addDays(wk, -1)],
    THIS_MONTH: [new Date(y, m, 1), new Date(y, m + 1, 0)], LAST_MONTH: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    THIS_QUARTER: [new Date(y, q, 1), new Date(y, q + 3, 0)],
    THIS_YEAR: [new Date(y, 0, 1), new Date(y, 11, 31)], LAST_YEAR: [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)],
    LAST_N_DAYS: [addDays(t, -n), t], NEXT_N_DAYS: [t, addDays(t, n)],
  }[word];
  return r && r.map(ymd);
}

// Datetimes come back in UTC; compare on the local calendar day the user sees.
const dayOf = (v, kind) => (kind === 'datetime' ? ymd(new Date(v)) : String(v).slice(0, 10));

/** Does one value pass one filter? f = {kind, op, value, value2, values, n}. */
export function test(v, f) {
  const blank = v === null || v === undefined || v === '';
  if (f.op === 'blank') return blank;
  if (f.op === 'notblank') return !blank;
  switch (f.kind) {
    case 'boolean': return f.op === 'true' ? v === true : v === false;
    case 'picklist': return (f.values || []).includes(blank ? '' : String(v));
    case 'number': {
      if (blank) return false;
      const x = Number(v), a = Number(f.value), b = Number(f.value2);
      return { eq: x === a, ne: x !== a, gt: x > a, ge: x >= a, lt: x < a, le: x <= a, between: x >= a && x <= b }[f.op] ?? true;
    }
    case 'date': case 'datetime': {
      if (blank) return false;
      const d = dayOf(v, f.kind);
      if (f.op === 'on') return d === f.value;
      if (f.op === 'before') return d < f.value;
      if (f.op === 'after') return d > f.value;
      if (f.op === 'between') return (!f.value || d >= f.value) && (!f.value2 || d <= f.value2);
      if (f.op === 'relative') { const r = relativeRange(f.value, Number(f.n) || 7, f.now); return !r || (d >= r[0] && d <= r[1]); }
      return true;
    }
    default: {
      const s = blank ? '' : String(v).toLowerCase(), q = String(f.value ?? '').toLowerCase();
      return { contains: s.includes(q), starts: s.startsWith(q), eq: s === q, ne: s !== q, notcontains: !s.includes(q) }[f.op] ?? true;
    }
  }
}

/** Rows passing every filter in map col -> filter. */
export function applyFilters(rows, filters) {
  const fs = [...filters.entries()];
  return fs.length ? rows.filter((r) => fs.every(([c, f]) => test(r[c], f))) : rows;
}

/** Short words for a filter chip, e.g. "Amount > 1000". */
export function describe(col, f) {
  const OP = { contains: 'contains', notcontains: 'does not contain', starts: 'starts with', eq: '=', ne: '≠', gt: '>', ge: '≥', lt: '<', le: '≤', on: 'on', before: 'before', after: 'after' };
  if (f.op === 'blank') return `${col} is blank`;
  if (f.op === 'notblank') return `${col} is not blank`;
  if (f.kind === 'boolean') return `${col} = ${f.op}`;
  if (f.kind === 'picklist') { const v = (f.values || []).map((x) => x || '(blank)'); return `${col} in ${v.length > 2 ? `${v.slice(0, 2).join(', ')} +${v.length - 2}` : v.join(', ')}`; }
  if (f.op === 'between') return `${col} ${f.value || '…'} – ${f.value2 || '…'}`;
  if (f.op === 'relative') return `${col} ${/_N_/.test(f.value) ? f.value.replace('_N_', `_${f.n || 7}_`) : f.value}`;
  return `${col} ${OP[f.op] || f.op} ${f.value}`;
}

const COLL = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Sort all rows by one column (blanks last, stable). Returns a new array. */
export function sortRows(rows, col, dir = 'asc') {
  const s = dir === 'desc' ? -1 : 1;
  const blank = (v) => v === null || v === undefined || v === '';
  return rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => {
    const x = a[col], y = b[col];
    if (blank(x) || blank(y)) return blank(x) === blank(y) ? i - j : blank(x) ? 1 : -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : COLL.compare(String(x), String(y));
    return s * c || i - j;
  }).map(([r]) => r);
}

/** Quick numbers for one column: filled, blank, distinct, top values, and sum/avg/min/max for numbers. */
export function columnStats(rows, col) {
  const vals = rows.map((r) => r[col]).filter((v) => v !== null && v !== undefined && v !== '');
  const top = distinctValues(rows, col);
  const st = { rows: rows.length, filled: vals.length, blank: rows.length - vals.length, distinct: top.filter((t) => t.value !== '').length, top: top.slice(0, 15) };
  const nums = vals.filter((v) => typeof v === 'number');
  if (nums.length && nums.length === vals.length) {
    const sum = nums.reduce((a, b) => a + b, 0);
    Object.assign(st, { sum, avg: sum / nums.length, min: nums.reduce((a, b) => (b < a ? b : a)), max: nums.reduce((a, b) => (b > a ? b : a)) });
  } else if (vals.length) {
    const sorted = vals.map(String).sort(COLL.compare);
    // Dates and date-times sort as text; other text gets its A–Z ends plus shortest / longest length.
    const kind = sorted.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v)) ? 'date' : 'text';
    const lens = sorted.map((v) => v.length);
    Object.assign(st, { kind, min: sorted[0], max: sorted[sorted.length - 1] }, kind === 'text' ? { minLen: Math.min(...lens), maxLen: Math.max(...lens) } : {});
  }
  return st;
}
