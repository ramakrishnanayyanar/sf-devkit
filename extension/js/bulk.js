// Bulk API 2.0 ingest: big loads (insert, update, upsert, delete) as CSV jobs, results mapped back to each row.
import { parseCSV } from './tabs/dataimport.js';

export const BULK_AUTO_ROWS = 10000;            // Auto uses Bulk API from this many rows
const JOB_BYTES = 90 * 1024 * 1024;             // Salesforce takes up to 100 MB per job upload
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One CSV cell. null -> #N/A (Bulk API's way to blank a field). */
export function bulkCell(v) {
  if (v === null) return '#N/A';
  if (v === undefined) return '';
  const s = typeof v === 'boolean' ? String(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Records -> CSV jobs (each under the size limit). -> [{csv, rows:[index into recs]}] */
export function bulkCsvJobs(cols, recs, maxBytes = JOB_BYTES) {
  const head = cols.map(bulkCell).join(',') + '\r\n';
  const jobs = [];
  let cur = { parts: [head], rows: [], bytes: head.length };
  recs.forEach((r, i) => {
    const line = cols.map((c) => bulkCell(r[c])).join(',') + '\r\n';
    if (cur.rows.length && cur.bytes + line.length * 3 > maxBytes) { jobs.push(cur); cur = { parts: [head], rows: [], bytes: head.length }; }
    cur.parts.push(line); cur.rows.push(i); cur.bytes += line.length * 3; // *3: worst-case UTF-8 size
  });
  if (cur.rows.length) jobs.push(cur);
  return jobs.map((j) => ({ csv: j.parts.join(''), rows: j.rows }));
}

// Salesforce echoes the sent values in the result files; the joined values find the row again.
const keyOf = (vals) => vals.join('\u0001');

/** Maps Bulk API result CSVs back to row indexes. -> Map(row -> {success, id, created, error}) */
export function mapBulkResults(cols, recs, rows, successCsv, failedCsv, unprocessedCsv = '') {
  const waiting = new Map();
  rows.forEach((i) => {
    const k = keyOf(cols.map((c) => (recs[i][c] === null ? '#N/A' : recs[i][c] === undefined ? '' : String(recs[i][c]))));
    if (!waiting.has(k)) waiting.set(k, []);
    waiting.get(k).push(i);
  });
  const out = new Map();
  const take = (csv, fn) => {
    const t = parseCSV(csv || '');
    if (t.length < 2) return;
    const h = t[0];
    const pos = cols.map((c) => h.indexOf(c));
    for (const line of t.slice(1)) {
      const k = keyOf(pos.map((p) => (p < 0 ? '' : line[p] ?? '')));
      const i = waiting.get(k)?.shift();
      if (i !== undefined) out.set(i, fn(line, h));
    }
  };
  take(successCsv, (l, h) => ({ success: true, id: l[h.indexOf('sf__Id')], created: l[h.indexOf('sf__Created')] === 'true' }));
  take(failedCsv, (l, h) => ({ success: false, id: l[h.indexOf('sf__Id')] || '', error: l[h.indexOf('sf__Error')] || 'Failed' }));
  take(unprocessedCsv, () => ({ success: false, id: '', error: 'Not processed: the job stopped before this row' }));
  return out;
}

/** Runs a Bulk API 2.0 load. recs: plain objects (field -> value). -> Map(row -> result) */
export async function runBulk(conn, { object, operation, externalIdFieldName, cols, recs, onStatus = () => {}, shouldStop = () => false }) {
  const results = new Map();
  const base = `/jobs/ingest`;
  for (const [n, job] of bulkCsvJobs(cols, recs).entries()) {
    if (shouldStop()) break;
    const tag = (s) => onStatus(`Bulk job ${n + 1}: ${s}`);
    tag('creating');
    const j = await conn.rest(`${base}/`, { method: 'POST', body: { object, operation, contentType: 'CSV', lineEnding: 'CRLF', columnDelimiter: 'COMMA', ...(operation === 'upsert' ? { externalIdFieldName } : {}) } });
    try {
      tag(`uploading ${job.rows.length.toLocaleString()} rows`);
      await conn.rest(`${base}/${j.id}/batches/`, { method: 'PUT', blob: new Blob([job.csv], { type: 'text/csv' }), contentType: 'text/csv' });
      await conn.rest(`${base}/${j.id}/`, { method: 'PATCH', body: { state: 'UploadComplete' } });
    } catch (e) {
      await conn.rest(`${base}/${j.id}/`, { method: 'PATCH', body: { state: 'Aborted' } }).catch(() => {});
      throw e;
    }
    let info = {};
    for (let wait = 2000; ; wait = Math.min(wait * 1.5, 15000)) {
      await sleep(wait);
      info = await conn.rest(`${base}/${j.id}/`);
      tag(`${info.state} · ${Number(info.numberRecordsProcessed || 0).toLocaleString()} of ${job.rows.length.toLocaleString()} processed`);
      if (/^(JobComplete|Failed|Aborted)$/.test(info.state)) break;
      if (shouldStop()) { await conn.rest(`${base}/${j.id}/`, { method: 'PATCH', body: { state: 'Aborted' } }).catch(() => {}); }
    }
    const csv = (p) => conn.rest(`${base}/${j.id}/${p}/`, { text: true, accept: 'text/csv' }).catch(() => '');
    const [ok, bad, un] = await Promise.all([csv('successfulResults'), csv('failedResults'), csv('unprocessedrecords')]);
    const m = mapBulkResults(cols, recs, job.rows, ok, bad, un);
    for (const i of job.rows) results.set(i, m.get(i) || { success: false, id: '', error: info.state === 'Failed' ? `Bulk job failed: ${info.errorMessage || ''}` : 'No result returned for this row' });
  }
  return results;
}
