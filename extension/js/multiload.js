// Multi-object load: one workbook, one sheet per object, loaded in sheet order.
// A "_Ref" column names a row; "@Name" in a later sheet is replaced with that row's new record Id.
import { toSfDate } from './tabs/dataimport.js';

export const REF = '_ref';

/** Field value for the API from a cell, by field type. '' -> undefined (left out). */
export function cellValue(f, v) {
  const s = String(v ?? '');
  if (s.trim() === '') return undefined;
  if (/^#N\/A$|^null$/i.test(s.trim())) return null;
  if (!f) return s;
  if (f.type === 'boolean') return /^(true|1|yes|y)$/i.test(s.trim());
  if (['int', 'double', 'currency', 'percent'].includes(f.type)) { const n = Number(s.replace(/[,\s$€£₹%]/g, '')); return isNaN(n) ? s : n; }
  if (f.type === 'date' || f.type === 'datetime') return toSfDate(s, f.type);
  return s;
}

/** Sheet -> plan: {object, header, rows, refCol, unknown[], op}. objects: describeGlobal sobjects. */
export function planSheet(sheet, objects) {
  const n = sheet.name.trim().toLowerCase();
  const o = objects.find((x) => x.name.toLowerCase() === n) || objects.find((x) => x.label.toLowerCase() === n) || objects.find((x) => x.labelPlural?.toLowerCase() === n);
  const [header = [], ...rows] = sheet.rows;
  const refCol = header.findIndex((h) => String(h).trim().toLowerCase() === REF);
  const idCol = header.findIndex((h) => String(h).trim().toLowerCase() === 'id');
  const hasIds = idCol >= 0 && rows.some((r) => String(r[idCol] || '').trim());
  return { sheet: sheet.name, object: o?.name || '', header: header.map((h) => String(h).trim()), rows, refCol, idCol, op: !o ? 'skip' : hasIds ? 'update' : 'insert', ext: '' };
}

/** Replaces "@Ref" cells with Ids. -> {value} or {error} */
export function resolveRef(v, refs) {
  const s = String(v ?? '').trim();
  if (!s.startsWith('@') || s.length < 2) return { value: v };
  const r = refs.get(s.slice(1).toLowerCase());
  if (r === undefined) return { error: `${s}: no row with _Ref "${s.slice(1)}" in an earlier sheet` };
  if (!r.id) return { error: `${s}: that row failed, so this one was not sent` };
  return { value: r.id };
}

/** Builds the API record for one row. fields: Map(lowercase name -> describe field). -> {rec} or {error} */
export function buildRecord(plan, row, fields, refs) {
  const rec = { attributes: { type: plan.object } };
  for (const [c, h] of plan.header.entries()) {
    if (!h || c === plan.refCol || h.startsWith('__')) continue;
    const f = fields.get(h.toLowerCase());
    const r = resolveRef(row[c], refs);
    if (r.error) return { error: r.error };
    const v = cellValue(f, r.value);
    if (v !== undefined) rec[f ? f.name : h] = v;
  }
  if (plan.op === 'insert' || (plan.op === 'upsert' && plan.ext !== 'Id')) delete rec.Id;
  return { rec };
}

const fmtErr = (x) => (x.errors || []).map((e) => `${e.statusCode ? `${e.statusCode}: ` : ''}${e.message}${e.fields?.length ? ` [${e.fields.join(', ')}]` : ''}`).join('; ') || 'Failed';

/** Loads every planned sheet in order. -> [{sheet, row (spreadsheet row number), ref, status, id, error}] */
export async function runPlans(conn, plans, { onStatus = () => {}, shouldStop = () => false, headers } = {}) {
  const refs = new Map();
  const out = [];
  for (const p of plans) {
    if (p.op === 'skip') continue;
    const fields = new Map((await conn.describe(p.object)).fields.map((f) => [f.name.toLowerCase(), f]));
    const items = p.rows.map((row, k) => ({ k, ref: p.refCol >= 0 ? String(row[p.refCol] || '').trim() : '', ...buildRecord(p, row, fields, refs) }));
    const result = (it, x) => {
      const r = { sheet: p.sheet, row: it.k + 2, ref: it.ref, status: x.success ? 'Succeeded' : 'Failed', id: x.id || '', error: x.success ? '' : x.error || fmtErr(x) };
      if (it.ref) refs.set(it.ref.toLowerCase(), { id: x.success ? (x.id || (p.idCol >= 0 ? String(p.rows[it.k][p.idCol]).trim() : '')) : '' });
      out.push(r);
    };
    items.filter((it) => it.error).forEach((it) => result(it, { success: false, error: it.error }));
    const send = items.filter((it) => !it.error);
    for (let i = 0; i < send.length; i += 200) {
      if (shouldStop()) { send.slice(i).forEach((it) => result(it, { success: false, error: 'Stopped before this row was sent' })); break; }
      const part = send.slice(i, i + 200);
      onStatus(`${p.sheet} → ${p.object}: ${Math.min(i + 200, send.length).toLocaleString()} of ${send.length.toLocaleString()}`);
      try {
        const recs = part.map((it) => it.rec);
        const r = p.op === 'insert' ? await conn.insertRecords(recs, headers) : p.op === 'update' ? await conn.updateRecords(recs, headers) : await conn.upsertRecords(p.object, p.ext, recs, headers);
        part.forEach((it, j) => result(it, r[j] || { success: false, error: 'No result returned for this row' }));
      } catch (e) { part.forEach((it) => result(it, { success: false, error: e.message })); }
    }
  }
  return out.sort((a, b) => plans.findIndex((p) => p.sheet === a.sheet) - plans.findIndex((p) => p.sheet === b.sheet) || a.row - b.row);
}
