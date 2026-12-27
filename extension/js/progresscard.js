// Progress card shared by Data Export and SOQL: steps, bar, rows/s, time left and a Stop button (data-a="stopx").
import { esc } from './util.js';
import { bulkQueryCsv } from './bulkquery.js';

export const fmtSecs = (s) => (s < 60 ? `${Math.max(1, Math.round(s))}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

// p.stage: start | rows {n,t} | job {state,processed} | download {rows,total,bytes} | fields {part,parts,done,of} | file {n}
export function progressCard({ verb = 'Reading', last = 'Building the file', bigHint = 'Large export: Stop and use ⚡ Bulk CSV (large). It is much faster and uses far fewer API calls.' } = {}) {
  let d0 = 0; let t2 = null;
  const render = (p, t0) => {
    const secs = (performance.now() - t0) / 1000;
    let title; let pct = null; let detail = ''; let hint = '';
    if (p.stage === 'start') title = 'Starting the query…';
    else if (p.stage === 'rows') {
      title = `Step 1 · ${verb} records`; pct = p.t ? Math.min(100, (p.n / p.t) * 100) : null;
      const rate = p.n / Math.max(secs, 0.1);
      detail = `${p.n.toLocaleString()} of ${p.t.toLocaleString()} rows · ${Math.round(rate).toLocaleString()} rows/s${pct && pct < 100 ? ` · about ${fmtSecs((p.t - p.n) / Math.max(rate, 1))} left` : ''}`;
      if (p.t > 50000 && bigHint) hint = bigHint;
    } else if (p.stage === 'job') {
      title = 'Step 1 · Salesforce is running the query'; detail = `Job ${p.id ? p.id + ' ' : ''}${p.state}${p.processed ? ` · ${p.processed.toLocaleString()}${p.expect ? ` of ~${p.expect.toLocaleString()}` : ''} rows ready` : p.expect ? ` · ~${p.expect.toLocaleString()} rows to read` : ''}. Big queries (many fields or rows) can take several minutes here; you can also watch the job in Setup → Bulk Data Load Jobs.`;
    } else if (p.stage === 'download') {
      if (!p.rows) d0 = performance.now();
      title = 'Step 2 · Downloading the CSV'; pct = p.total ? Math.min(100, (p.rows / p.total) * 100) : null;
      const rate = p.rows / Math.max((performance.now() - (d0 || t0)) / 1000, 0.1);
      detail = `${p.rows.toLocaleString()} of ${p.total.toLocaleString()} rows · ${(p.bytes / 1048576).toFixed(1)} MB${p.rows ? ` · ${Math.round(rate).toLocaleString()} rows/s · about ${fmtSecs((p.total - p.rows) / Math.max(rate, 1))} left` : ''}`;
    } else if (p.stage === 'fields') {
      title = `Step 2 · Reading more fields (part ${p.part} of ${p.parts})`;
      const total = (p.parts - 1) * p.of; const done = (p.part - 2) * p.of + p.done;
      pct = total ? (done / total) * 100 : null;
      if (!t2 || t2.t0 !== t0) t2 = { t0, at: performance.now(), done };
      const per = (performance.now() - t2.at) / 1000 / Math.max(done - t2.done, 1);
      const left = done > t2.done ? per * (total - done) : null;
      detail = `The field list is too long for one request, so it is read in ${p.parts} parts. ${p.done.toLocaleString()} of ${p.of.toLocaleString()} rows in this part${left !== null ? ` · about ${fmtSecs(left)} left` : ''}.`;
    } else { title = `Step 3 · ${last}`; pct = 100; detail = `${p.n.toLocaleString()} rows`; }
    return `<div class="card ex-prog"><div class="toolbar"><b>⏳ ${esc(title)}</b><span class="grow"></span><span class="muted mini">${fmtSecs(secs)} elapsed</span>${p.stage !== 'file' ? '<button class="btn sm" data-a="stopx">⏹ Stop</button>' : ''}</div>
      <div class="ex-bar${pct === null ? ' ind' : ''}"><span style="width:${pct === null ? 30 : pct.toFixed(1)}%"></span></div><div class="muted mini">${esc(detail)}${pct !== null ? ` · ${Math.floor(pct)}%` : ''}</div>${hint ? `<div class="mini" style="margin-top:6px">💡 ${esc(hint)}</div>` : ''}</div>`;
  };
  render.reset = () => { d0 = 0; t2 = null; };
  return render;
}

// Bulk API 2.0 query streamed to a CSV file (save dialog where the browser allows, else a download). Needs a fresh click.
export async function saveBulkCsv(conn, soql, name, { all = false, signal, onStatus } = {}) {
  let file = null; const parts = [];
  if (window.showSaveFilePicker) {
    try { file = await (await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'CSV file', accept: { 'text/csv': ['.csv'] } }] })).createWritable(); }
    catch (e) { if (e.name === 'AbortError') return null; file = null; }
  }
  let started = false;
  try {
    const write = async (t) => { const out = started ? t : '﻿' + t; started = true; if (file) await file.write(out); else parts.push(out); };
    if (conn.expandSoql) soql = await conn.expandSoql(soql, true); // the Bulk API has no FIELDS()
    const r = await bulkQueryCsv(conn, soql, { all, write, signal, pageSize: file ? 100000 : 50000, onStatus });
    if (file) await file.close();
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
    return r;
  } catch (e) { if (file) await file.abort().catch(() => {}); throw e; }
}
