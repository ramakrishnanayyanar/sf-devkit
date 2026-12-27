// Query history and saved-query helpers for the SOQL tab (pure, no DOM).

export const HISTORY_MAX = 300;

/** Main object of a SOQL query (subqueries ignored), 'SOSL' for FIND, '' if unknown. */
export function objectOf(q) {
  if (/^\s*find\s/i.test(q || '')) return 'SOSL';
  const flat = String(q || '').replace(/\([^()]*\)/g, ' ');
  const m = /\bfrom\s+([A-Za-z0-9_]+)/i.exec(flat);
  return m ? m[1] : '';
}

/** Add a run to the front of history; the same query text moves up instead of repeating. */
export function addRun(hist, { q, tooling = false, rows = null, ms = null, org = '', at = Date.now() }) {
  const prev = hist.find((h) => h.q === q && (h.org || '') === org);
  const item = { q, tooling, rows, ms, org, at, object: objectOf(q), runs: ((prev && prev.runs) || 0) + 1 };
  return [item, ...hist.filter((h) => h !== prev)].slice(0, HISTORY_MAX);
}

export const ROW_RANGES = { '': [0, Infinity], zero: [0, 0], small: [1, 100], mid: [101, 2000], big: [2001, Infinity] };

/** Filter history by text (query or object), object, row range key, days back and org. */
export function filterHistory(hist, { text = '', object = '', rows = '', days = 0, org = '', slow = false, now = Date.now() } = {}) {
  const t = text.trim().toLowerCase();
  const [lo, hi] = ROW_RANGES[rows] || ROW_RANGES[''];
  return hist.filter((h) => (!t || h.q.toLowerCase().includes(t) || (h.object || '').toLowerCase().includes(t))
    && (!object || (h.object || objectOf(h.q)) === object)
    && (!rows || (typeof h.rows === 'number' && h.rows >= lo && h.rows <= hi))
    && (!days || (h.at && now - h.at <= days * 86400000))
    && (!org || !h.org || h.org === org)
    && (!slow || (h.ms || 0) >= SLOW_MS));
}
/** A query slower than this is flagged 🐢 in history. */
export const SLOW_MS = 3000;
/** Hint for a query that reads a lot without a filter (likely slow or non-selective as data grows). Pure. */
export function queryHint(q, rows, ms) {
  const s = String(q || '');
  if (/\bCOUNT\(\)/i.test(s)) return '';
  const noWhere = !/\bWHERE\b/i.test(s); const noLimit = !/\bLIMIT\b/i.test(s);
  if (noWhere && noLimit && rows > 2000) return `Read ${rows.toLocaleString()} rows with no WHERE or LIMIT. Add a filter on an indexed field (Id, Name, CreatedDate, an External Id) or a LIMIT.`;
  if (ms >= SLOW_MS) return `Took ${(ms / 1000).toFixed(1)} s. Try 🧭 Plan to see whether Salesforce can use an index for this filter.`;
  return '';
}

/** Distinct values of a key, sorted, for filter dropdowns. */
export const distinct = (list, key) => [...new Set(list.map((x) => x[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));

/** Folder names with counts; '' is "Unfiled". */
export function folders(saved) {
  const n = new Map();
  for (const s of saved) n.set(s.folder || '', (n.get(s.folder || '') || 0) + 1);
  return [...n.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0]))).map(([name, count]) => ({ name, count }));
}

/** Saved queries in a folder (null = all) matching text in name, query, folder or object. */
export function filterSaved(saved, { folder = null, text = '' } = {}) {
  const t = text.trim().toLowerCase();
  return saved.filter((s) => (folder === null || (s.folder || '') === folder)
    && (!t || [s.name, s.q, s.folder, objectOf(s.q)].some((v) => (v || '').toLowerCase().includes(t))));
}

/** Insert or update (by id) a saved query. Older entries without an id get one. */
export function upsertSaved(saved, item, now = Date.now()) {
  const list = saved.map((s, i) => (s.id ? s : { ...s, id: `s${now}${i}` }));
  const i = item.id ? list.findIndex((s) => s.id === item.id) : -1;
  if (i >= 0) { list[i] = { ...list[i], ...item, updated: now }; return list; }
  return [{ ...item, id: item.id || `s${now}${Math.random().toString(36).slice(2, 6)}`, created: now, updated: now }, ...list];
}

/** Give every saved query an id (older saves have none). */
export const withIds = (saved) => saved.map((s, i) => (s.id ? s : { ...s, id: `s${i}${Date.now()}` }));

/** Merge imported saved queries; skips ones already present (same name + query). */
export function mergeSaved(saved, incoming) {
  const key = (s) => `${s.name}\n${s.q}`;
  const have = new Set(saved.map(key));
  const add = (Array.isArray(incoming) ? incoming : []).filter((s) => s && typeof s.q === 'string' && typeof s.name === 'string' && !have.has(key(s)));
  return [...add.map((s, i) => ({ name: s.name, q: s.q, tooling: !!s.tooling, folder: String(s.folder || ''), id: `s${Date.now()}${i}i` })), ...saved];
}
