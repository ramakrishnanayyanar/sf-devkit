// Delete dialog shared by SOQL and Data Export: org-name confirmation, progress with Stop, result with failures.
import { modal, table, toCSV, download, stamp } from './util.js';
import { confirmWrite } from './guard.js';
import { deleteIds } from './massdelete.js';

/** Resolves {ok, errors, deleted:Set} or null when cancelled. */
export async function deleteWithDialog(conn, ids, object) {
  if (!ids.length) return null;
  if (!(await confirmWrite(conn, `Delete ${ids.length.toLocaleString()} ${object || ''} record(s) in ${conn.org?.Name || conn.host}?\n\nThey go to the Recycle Bin (kept about 15 days). Triggers, flows and cascade deletes (child records) run as in Salesforce.`, { typeName: true }))) return null;
  const body = modal(`🗑 Deleting ${ids.length.toLocaleString()} record(s)`, '<div data-dp></div>');
  const ctl = new AbortController();
  const t0 = performance.now();
  const draw = (done) => {
    const pct = Math.round((done / ids.length) * 100);
    body.querySelector('[data-dp]').innerHTML = `<div class="ex-bar"><span style="width:${pct}%"></span></div>
      <div class="toolbar"><span class="muted mini">${done.toLocaleString()} of ${ids.length.toLocaleString()} · ${pct}% · ${Math.round((performance.now() - t0) / 1000)}s</span><span class="grow"></span><button class="btn sm" data-stop>⏹ Stop</button></div>`;
    body.querySelector('[data-stop]').onclick = () => ctl.abort();
  };
  draw(0);
  const r = await deleteIds(conn, ids, { onProgress: draw, signal: ctl.signal });
  const failed = new Set(r.errors.map((e) => e.id));
  const sentCount = Math.min(ids.length, r.ok + r.errors.length);
  const deleted = new Set(ids.filter((id, i) => i < sentCount && !failed.has(id)));
  body.querySelector('[data-dp]').innerHTML = `<div class="${r.errors.length ? 'error-box' : 'ok-box'}">${r.stopped ? '⏹ Stopped. ' : ''}✅ ${r.ok.toLocaleString()} deleted${r.errors.length ? ` · ❌ ${r.errors.length.toLocaleString()} failed` : ''}${r.stopped ? ` · ${(ids.length - sentCount).toLocaleString()} not sent` : ''}.</div>
    ${r.errors.length ? `${table([{ key: 'id', label: 'Id' }, { key: 'error', label: 'Error' }], r.errors, { maxRows: 500, host: conn.host })}<div class="toolbar"><button class="btn sm" data-dl>⬇ Failures CSV</button></div>` : ''}
    <p class="muted mini">Restore from the Recycle Bin in Salesforce, or with Data Import → Undelete.</p>`;
  const dl = body.querySelector('[data-dl]');
  if (dl) dl.onclick = () => download(`delete_failures_${stamp()}.csv`, toCSV(['id', 'error'], r.errors));
  return { ...r, deleted };
}
