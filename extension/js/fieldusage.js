// Unused fields finder: how many records have a value in each field.
// COUNT(Field) counts only non-null values, so many fields fit in one aggregate query.

const NOT_COUNTABLE = new Set(['textarea', 'address', 'location', 'base64', 'encryptedstring', 'complexvalue', 'json']);
const PER_FIELD = new Set(['boolean']);

/** Splits fields into how they can be counted. */
export function plan(fields) {
  const countable = []; const booleans = []; const skipped = [];
  for (const f of fields) {
    if (f.name === 'Id' || f.compoundFieldName && ['address', 'location'].includes(f.type)) { if (f.name !== 'Id') skipped.push(f); continue; }
    if (f.type === 'textarea' && f.length <= 255 && !f.extraTypeInfo) countable.push(f);
    else if (NOT_COUNTABLE.has(f.type) || (f.type === 'textarea')) skipped.push(f);
    else if (PER_FIELD.has(f.type)) booleans.push(f);
    else if (!f.aggregatable && f.type !== 'reference' && f.type !== 'id') skipped.push(f);
    else countable.push(f);
  }
  return { countable, booleans, skipped };
}

/** Aggregate queries, `size` fields each. where: extra condition or ''. */
export function countQueries(object, fields, where = '', size = 40) {
  const out = [];
  for (let i = 0; i < fields.length; i += size) {
    const part = fields.slice(i, i + size);
    out.push({ fields: part, soql: `SELECT ${part.map((f, j) => `COUNT(${f.name}) c${j}`).join(', ')} FROM ${object}${where ? ` WHERE ${where}` : ''}` });
  }
  return out;
}

/** Rough time before starting (seconds). Calibrated loosely: an aggregate query over N records
 *  takes about 1s + N/300k s, and booleans need one query each. */
export function estimateSeconds(total, countable, booleans, { batchSize = 100, parallel = 4 } = {}) {
  const perQuery = 1 + (total || 0) / 300000;
  const queries = Math.ceil(countable / Math.max(1, batchSize)) + booleans;
  return Math.max(2, Math.round((queries / Math.max(1, parallel)) * perQuery));
}

export function fmtDuration(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60); const s2 = sec % 60;
  if (m < 60) return `${m}m ${String(s2).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Runs async jobs with at most `limit` at a time. */
export async function pool(jobs, limit, signal) {
  let next = 0;
  const worker = async () => { while (next < jobs.length) { if (signal && signal.aborted) return; const k = next++; await jobs[k](); } };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
}

/**
 * -> {total, rows:[{name,label,type,custom,filled,pct,status,note}], stopped, avgMs}
 * opts: where, batchSize (fields per query, start value), parallel (queries at once), only (Set of field names),
 *       onTotal(total, plan), onProgress({done, of, running, failed, avgMs, size}), onStatus(text), signal (AbortSignal)
 *
 * One shared queue feeds `parallel` workers. When a query fails (timeout, or one bad field), the fields go
 * back to the queue and the batch size is halved for the rest of the run, so a slow object speeds up
 * on its own instead of repeating the same slow query. The batch size grows back after clean queries.
 */
// Errors that retrying with fewer fields cannot fix: stop the run and show them.
export const FATAL_RE = /INVALID_SESSION_ID|Session expired|REQUEST_LIMIT_EXCEEDED|API_DISABLED|INSUFFICIENT_ACCESS|INVALID_TYPE|Network error/i;
// Errors meaning "this took too long": worth retrying with fewer fields.
export const SLOW_RE = /QUERY_TIMEOUT|took too long|timed? ?out|EXCEEDED_ID_LIMIT|UNKNOWN_EXCEPTION|503|502/i;

export async function measure(conn, object, describe, opts = {}) {
  const { where = '', batchSize = 100, parallel = 4, only = null, onTotal = () => {}, onProgress = () => {}, onStatus = () => {}, signal = null } = opts;
  const fields = (describe.fields || []).filter((f) => !only || only.has(f.name) || f.name === 'Id');
  const p = plan(fields);
  const w = where ? ` WHERE ${where}` : '';
  onStatus('Counting records');
  let total = null;
  try { total = (await conn.query(`SELECT COUNT() FROM ${object}${w}`)).totalSize; } catch (e) {
    // A very large object can time out on COUNT(); the field counts still work, only the % is unknown.
    if (!SLOW_RE.test(e.message)) throw e;
    onStatus('The record count timed out; counting fields without a total');
  }
  onTotal(total, p);
  const filled = new Map();
  const failed = [];
  const why = {}; // field -> reason it could not be counted
  let fatal = null;
  const of = p.countable.length + p.booleans.length;
  const maxSize = Math.max(1, batchSize);
  const state = { size: maxSize, done: 0, running: 0, clean: 0, times: [] };
  const pendingFields = [...p.countable];
  const pendingBools = [...p.booleans];
  const avgMs = () => (state.times.length ? Math.round(state.times.reduce((a, b) => a + b, 0) / state.times.length) : null);
  const tick = () => onProgress({ done: state.done, of, running: state.running, failed: failed.length, avgMs: avgMs(), size: state.size });

  const runCount = async (part) => {
    const t0 = Date.now();
    const r = await conn.query(`SELECT ${part.map((f, j) => `COUNT(${f.name}) c${j}`).join(', ')} FROM ${object}${w}`);
    state.times.push(Date.now() - t0);
    const rec = (r.records || [])[0] || {};
    part.forEach((f, j) => filled.set(f.name, rec[`c${j}`] || 0));
  };

  const worker = async () => {
    while (!(signal && signal.aborted) && !fatal) {
      if (pendingBools.length) {
        const f = pendingBools.shift();
        state.running++; tick();
        try { const r = await conn.query(`SELECT COUNT() FROM ${object} WHERE ${f.name} = true${where ? ` AND (${where})` : ''}`); filled.set(f.name, r.totalSize); } catch (e) { if (FATAL_RE.test(e.message)) { fatal = e; return; } failed.push(f.name); why[f.name] = e.message; }
        state.running--; state.done++; tick();
        continue;
      }
      if (!pendingFields.length) return;
      const part = pendingFields.splice(0, state.size);
      state.running++; tick();
      try {
        await runCount(part);
        state.running--; state.done += part.length;
        state.clean++;
        if (state.clean >= 3 && state.size < maxSize) { state.size = Math.min(maxSize, state.size + 10); state.clean = 0; }
        tick();
      } catch (e) {
        state.running--;
        if (FATAL_RE.test(e.message)) { fatal = e; return; }
        if (part.length === 1) { failed.push(part[0].name); why[part[0].name] = e.message; state.done += 1; tick(); continue; }
        // Shrink the batch and put these fields back at the front of the queue.
        state.size = Math.max(1, Math.floor(part.length / 2));
        state.clean = 0;
        pendingFields.unshift(...part);
        onStatus(`Slow batch, using ${state.size} fields per query`);
        tick();
      }
    }
  };
  tick();
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, 8)) }, worker));
  if (fatal) throw fatal;
  const stopped = !!(signal && signal.aborted);
  const rows = fields.filter((f) => f.name !== 'Id').map((f) => {
    const n = filled.has(f.name) ? filled.get(f.name) : null;
    const pct = n == null || !total ? null : Math.round((n / total) * 1000) / 10;
    return { name: f.name, label: f.label, type: f.type, custom: !!f.custom, required: !f.nillable && !f.defaultedOnCreate && f.createable, filled: n, pct, note: n == null ? (failed.includes(f.name) ? `Could not count: ${String(why[f.name] || '').replace(/^[A-Z_]+:\s*/, '').slice(0, 140)}` : stopped && !p.skipped.includes(f) ? 'Stopped before this field' : 'Long text, rich text and address fields can\'t be counted') : '' };
  });
  return { total, rows, stopped, avgMs: avgMs() };
}

/** Marks fields worth a look: unused custom fields first. created: {fieldName: ISO date} */
export function classify(rows, total, created = {}) {
  const now = Date.now();
  return rows.map((r) => {
    let status = 'used';
    const age = created[r.name] ? (now - new Date(created[r.name]).getTime()) / 86400000 : null;
    if (r.filled == null) status = 'unknown';
    else if (total === 0) status = 'nodata';
    else if (r.filled === 0) status = r.custom ? 'unused' : 'empty';
    else if (r.pct < 1) status = r.custom ? 'rare' : 'low';
    const candidate = r.custom && (status === 'unused' || status === 'rare') && (age == null || age > 90);
    return { ...r, status, ageDays: age == null ? null : Math.round(age), candidate };
  }).sort((a, b) => Number(b.candidate) - Number(a.candidate) || (a.pct ?? 101) - (b.pct ?? 101) || a.name.localeCompare(b.name));
}
