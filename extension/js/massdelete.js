// Deletes records by Id with the sObject Collections API (200 per call, 4 calls at a time). Records go to the Recycle Bin.

/** Ids from rows (any column named Id), unique, 15/18-char record Ids only. Pure. */
export const idsOf = (rows) => [...new Set(rows.map((r) => r.Id).filter((id) => /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(id || ''))))];

/** -> {ok, errors:[{id, error}]}. onProgress(done, total); signal stops between batches (already sent batches stay deleted). */
export async function deleteIds(conn, ids, { onProgress = () => {}, signal } = {}) {
  let next = 0; let done = 0; let ok = 0; const errors = [];
  const worker = async () => {
    while (next < ids.length) {
      if (signal && signal.aborted) return;
      const batch = ids.slice(next, next + 200); next += 200;
      let res;
      try { res = await conn.deleteRecords(batch); } catch (e) { res = batch.map(() => ({ success: false, errors: [{ message: e.message }] })); }
      res.forEach((r, i) => (r.success ? ok++ : errors.push({ id: batch[i], error: (r.errors || []).map((x) => `${x.statusCode ? x.statusCode + ': ' : ''}${x.message}`).join('; ') })));
      done += batch.length; onProgress(done, ids.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { ok, errors, stopped: !!(signal && signal.aborted) };
}
