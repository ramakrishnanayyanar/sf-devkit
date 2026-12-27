// Bulk API 2.0 query: Salesforce runs the query on its side and returns CSV in pages. No URL length limit, few API calls, rows never all in memory.

/** Drops the header line of every CSV page after the first. Pure. */
export function stripHeader(csv) {
  const i = csv.indexOf('\n');
  return i < 0 ? '' : csv.slice(i + 1);
}

/**
 * Runs a Bulk API 2.0 query and hands each CSV page to write(text).
 * onStatus({stage:'job'|'download', state, processed, rows, total, bytes}); signal aborts (and aborts the job).
 * Returns {jobId, rows}.
 */
export async function bulkQueryCsv(conn, soql, { all = false, write, onStatus = () => {}, signal, pollMs = 2000, pageSize = 50000 }) {
  const job = await conn.rest('/jobs/query', { method: 'POST', body: { operation: all ? 'queryAll' : 'query', query: soql, contentType: 'CSV', columnDelimiter: 'COMMA', lineEnding: 'LF' } });
  const abort = () => conn.rest(`/jobs/query/${job.id}`, { method: 'PATCH', body: { state: 'Aborted' } }).catch(() => {});
  const stopped = () => { if (signal && signal.aborted) { abort(); throw new Error('Stopped'); } };
  let info = job;
  while (info.state !== 'JobComplete') {
    stopped();
    if (info.state === 'Failed' || info.state === 'Aborted') throw new Error(`Bulk query ${info.state.toLowerCase()}: ${info.errorMessage || 'no reason given'}`);
    onStatus({ stage: 'job', id: job.id, state: info.state, processed: info.numberRecordsProcessed || 0 });
    await new Promise((r) => setTimeout(r, pollMs));
    info = await conn.rest(`/jobs/query/${job.id}`);
  }
  const total = info.numberRecordsProcessed || 0;
  let locator = ''; let rows = 0; let bytes = 0; let first = true;
  do {
    stopped();
    onStatus({ stage: 'download', rows, total, bytes });
    const r = await conn.rest(`/jobs/query/${job.id}/results?maxRecords=${pageSize}${locator ? `&locator=${encodeURIComponent(locator)}` : ''}`, { text: true, accept: 'text/csv', withHeaders: true });
    const page = first ? r.text : stripHeader(r.text);
    first = false;
    if (page) await write(page.endsWith('\n') || !page ? page : page + '\n');
    bytes += page.length;
    rows += Number(r.headers.get('Sforce-NumberOfRecords') || 0);
    locator = r.headers.get('Sforce-Locator');
  } while (locator && locator !== 'null');
  onStatus({ stage: 'download', rows, total, bytes });
  return { jobId: job.id, rows };
}

/** COUNT() version of a query (same FROM and WHERE) and its LIMIT, or null when it has a subquery or GROUP BY. Pure. */
export function countQuery(soql) {
  const m = String(soql).match(/^\s*SELECT\s+([\s\S]+?)\s+FROM\s+(\w+)\b([\s\S]*)$/i);
  if (!m || /\(\s*SELECT\b/i.test(m[1]) || /\bGROUP\s+BY\b/i.test(m[3])) return null;
  const limit = (m[3].match(/\bLIMIT\s+(\d+)/i) || [])[1];
  const where = m[3].replace(/\bORDER\s+BY[\s\S]*$/i, '').replace(/\bLIMIT\s+\d+[\s\S]*$/i, '').replace(/\bOFFSET\s+\d+/i, '').trim();
  return { soql: `SELECT COUNT() FROM ${m[2]}${where ? ' ' + where : ''}`, idSoql: `SELECT Id FROM ${m[2]}${where ? ' ' + where : ''}${limit ? ` LIMIT ${limit}` : ''}`, object: m[2], limit: limit ? Number(limit) : null };
}

/**
 * How to export n rows × fields columns. Pure.
 * Rows read over REST live in browser memory as objects (~80 bytes a cell); a tab stops at about 2–4 GB,
 * and an Excel file built in the browser needs far more per cell, so big ones go to the Bulk API instead.
 * -> { way: 'normal' | 'bulk' | 'toobig', cells, heapMb }
 */
export function exportPlan(n, fields, mode, wide = false) {
  if (n === null || n === undefined) return { way: 'normal', cells: null, heapMb: null };
  const cells = n * Math.max(1, fields);
  const heapMb = Math.round((cells * 80) / 1048576);
  // shortcut: thresholds are rough, from Chrome's per-tab memory; tune if users hit limits below them.
  if (heapMb > 1500 || (mode === 'xlsx' && cells > 5_000_000)) return { way: 'toobig', cells, heapMb };
  if ((mode === 'csv' && (n > 10000 || (wide && n > 2000))) || (mode === 'xlsx' && n > 100000)) return { way: 'bulk', cells, heapMb };
  return { way: 'normal', cells, heapMb };
}

/** Number of columns in a SELECT list (top level only). Pure. */
export function selectFieldCount(soql) {
  const t = String(soql).replace(/^\s*SELECT\s+/i, '');
  let depth = 0; let n = 1;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '(') depth++; else if (ch === ')') depth--;
    else if (ch === ',' && !depth) n++;
    else if (!depth && /\s/.test(ch) && /^\s+FROM\s/i.test(t.slice(i, i + 7))) return n;
  }
  return 0;
}

/** A COUNT() query with nothing else (what SOQL watches may run in the background). Pure. */
export const isCountQuery = (q) => /^\s*SELECT\s+COUNT\(\)\s+FROM\s+\w+\b[^;]*$/i.test(String(q || ''));
