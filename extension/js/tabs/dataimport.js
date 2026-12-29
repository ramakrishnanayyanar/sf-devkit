import { downloadXlsx, readXlsx } from '../xlsx.js';
import { $, esc, spinner, errorBox, table, toCSV, download, stamp, toast, load, save, copyText, errorHint, safeCell } from '../util.js';
import { openFieldAccess } from './fieldaccess.js';
import { confirmWrite } from '../guard.js';
import { runBulk, BULK_AUTO_ROWS } from '../bulk.js';
import { xmlEsc } from '../sf.js';
import { isCmdt, cmdtFields, deployCmdt } from '../cmdt.js';

/** Loose key for matching a column header to a field: 'Close Date' ~ 'CloseDate' ~ 'close_date__c' */
export const normKey = (s) => String(s || '').toLowerCase().replace(/__c$/, '').replace(/[^a-z0-9]/g, '');

/** Best field for a header. memory: {header: fieldName} saved from earlier imports */
export function matchField(header, fields, memory = {}) {
  const h = String(header || '').trim();
  const remembered = memory[h];
  if (remembered && fields.some((f) => f.name === remembered)) return remembered;
  const k = h.toLowerCase();
  const n = normKey(h);
  const f = fields.find((x) => x.name.toLowerCase() === k) || fields.find((x) => x.label.toLowerCase() === k)
    || fields.find((x) => normKey(x.name) === n) || fields.find((x) => normKey(x.label) === n)
    || (n.length > 3 ? fields.find((x) => normKey(x.name) === n + 'id' || normKey(x.label) === n + 'id') : null);
  return f ? f.name : '';
}

/** Resolves what the user typed in a mapping box (API name or label, any case) to a field name. */
export function resolveField(v, fields) {
  const t = String(v || '').trim();
  if (!t) return '';
  const m = /\(([\w.]+)\)\s*$/.exec(t);
  const key = (m ? m[1] : t).toLowerCase();
  const f = fields.find((x) => x.name.toLowerCase() === key) || fields.find((x) => x.label.toLowerCase() === key);
  if (f) return f.name;
  const lk = lookupOf(m ? m[1] : t, fields);
  return lk ? `${lk.rel}.${lk.by}` : null;
}

/** 'Account.Name' -> the lookup field it fills: {ref: 'AccountId', rel: 'Account', by: 'Name', target: 'Account'}. Pure. */
export function lookupOf(name, fields) {
  const m = /^(\w+)\.(\w+)$/.exec(String(name || '').trim());
  if (!m) return null;
  const f = (fields || []).find((x) => x.type === 'reference' && x.relationshipName && x.relationshipName.toLowerCase() === m[1].toLowerCase() && (x.referenceTo || []).length === 1);
  return f ? { ref: f.name, rel: f.relationshipName, by: m[2], target: f.referenceTo[0] } : null;
}

/** Mapping with each Rel.Field lookup column replaced by the lookup field it fills (for required checks and undo). Pure. */
export const effectiveMap = (map, fields) => map.map((f) => (f && f.includes('.') ? lookupOf(f, fields)?.ref || '' : f));

/** Picklist value as Salesforce spells it: matches value or label in any case; multi-select accepts ; or , between values. Pure. */
export function fixPicklist(f, v) {
  const vals = (f?.picklistValues || []).filter((p) => p.active !== false);
  if (!vals.length) return v;
  const one = (x) => { const k = x.trim().toLowerCase(); const p = vals.find((q) => q.value.toLowerCase() === k) || vals.find((q) => (q.label || '').toLowerCase() === k); return p ? p.value : x.trim(); };
  return f.type === 'multipicklist' ? String(v).split(/[;,]/).map(one).filter(Boolean).join(';') : one(String(v));
}

/** RFC 4180 CSV parser (handles quotes, commas and newlines in values). */
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  const firstLine = s.split(/\r?\n/, 1)[0];
  const delim = firstLine.includes('\t') ? '\t' : firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v !== ''));
}

const ACTIONS = { insert: 'Insert', update: 'Update (needs Id)', upsert: 'Upsert (external Id)', delete: 'Delete (needs Id)', undelete: 'Undelete (needs Id)' };
const TOOLING_ACTIONS = { insert: 'Insert', update: 'Update (needs Id)', delete: 'Delete (needs Id)' };
const METADATA_ACTIONS = { deploy: 'Upsert Metadata', mddelete: 'Delete Metadata' };
const NEEDS_ID = ['update', 'delete', 'undelete'];
const DONE = { insert: 'Inserted', update: 'Updated', upsert: 'Upserted', delete: 'Deleted', undelete: 'Undeleted' };
// Result columns added to the right of the data, as Salesforce Inspector does; columns starting with __ are never imported.
const RES_COLS = ['__Status', '__Id', '__Action', '__Errors'];

/** Is it a 15 or 18 character Salesforce Id? */
export const isSfId = (v) => /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(v || '').trim());

/** Why an Id can't be used for this object, or '' if it is fine. prefixes: { '001': 'Account', ... } */
export function idProblem(v, keyPrefix, prefixes = {}) {
  const t = String(v || '').trim();
  if (!t) return 'Id is empty';
  if (!isSfId(t)) return `"${t}" is not a Salesforce Id (15 or 18 letters and digits)`;
  if (keyPrefix && t.slice(0, 3) !== keyPrefix) return `This Id belongs to ${prefixes[t.slice(0, 3)] || `another object (prefix ${t.slice(0, 3)})`}, not this object`;
  return '';
}

/** The column holding record Ids: by header name first, then by values that look like Ids of this object. */
export function detectIdColumn(header, rows, keyPrefix, objName = '') {
  const names = ['id', 'recordid', '18digitid', '18characterid', 'casesafeid', 'sfid', 'salesforceid', normKey(objName) + 'id'];
  let i = header.findIndex((h) => names.includes(normKey(h)));
  if (i >= 0) return i;
  const sample = rows.slice(0, 50);
  i = header.findIndex((h, c) => {
    const vals = sample.map((r) => String(r[c] || '').trim()).filter(Boolean);
    return vals.length && vals.filter((v) => isSfId(v) && (!keyPrefix || v.startsWith(keyPrefix))).length / vals.length >= 0.8;
  });
  return i;
}

/** Excel-style dates (12/31/2026, 31.12.2026, 2026/12/31) to the ISO dates Salesforce wants. Leaves other text alone. */
export function toSfDate(v, type) {
  const t = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t;
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i); // US month/day/year
  let y; let mo; let d; let hh = 0; let mi = 0; let ss = 0;
  if (m) { [mo, d, y] = [+m[1], +m[2], +m[3]]; if (m[4]) { hh = +m[4] % 12 + (/pm/i.test(m[7] || '') ? 12 : m[7] ? 0 : +m[4] >= 12 ? 12 : 0); mi = +m[5]; ss = +(m[6] || 0); } }
  else if ((m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  else if ((m = t.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else return t;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return t;
  const p = (n) => String(n).padStart(2, '0');
  const date = `${y}-${p(mo)}-${p(d)}`;
  return type === 'datetime' ? new Date(`${date}T${p(hh)}:${p(mi)}:${p(ss)}`).toISOString() : date;
}

/** Checks rows against field definitions without saving. -> [{row (1-based sheet row), column, problem}]. Pure.
 *  map: column index -> field name; fields: describe fields; action: insert | update | upsert | delete | undelete */
/**
 * Anonymous Apex that inserts or updates the records, then throws, so Salesforce rolls everything back (records,
 * trigger work, emails, queued jobs). The thrown message carries each row's outcome: "DRY:<i>\tOK" or "DRY:<i>\t<errors>". Pure.
 * Apex source is capped (~32k), so only the rows that fit are sent. -> { apex, sent }
 */
export function dryRunApex(action, recs, maxChars = 24000) {
  if (!['insert', 'update'].includes(action)) throw new Error('The test run works for Insert and Update.');
  const esc = (t) => t.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n');
  let sent = 0; let json = '[]';
  for (let n = 1; n <= recs.length; n++) { const j = esc(JSON.stringify(recs.slice(0, n))); if (j.length > maxChars) break; json = j; sent = n; }
  if (!sent) throw new Error('The first row is too big for a test run.');
  return { sent, apex: `class DryRun extends Exception {}
List<SObject> recs = (List<SObject>) JSON.deserialize('${json}', List<SObject>.class);
Database.SaveResult[] rs = Database.${action}(recs, false);
List<String> out = new List<String>();
for (Integer i = 0; i < rs.size(); i++) {
  if (rs[i].isSuccess()) out.add('DRY:' + i + '\\tOK');
  else { List<String> m = new List<String>(); for (Database.Error e : rs[i].getErrors()) m.add(e.getStatusCode() + ': ' + e.getMessage() + (e.getFields().isEmpty() ? '' : ' (' + String.join(e.getFields(), ', ') + ')')); out.add('DRY:' + i + '\\t' + String.join(m, '; ').replace('\\n', ' ')); }
}
throw new DryRun(String.join(out, '\\n'));` };
}

/** executeAnonymous result of dryRunApex -> [{i, ok, error}] or throws. Pure. */
export function dryRunResult(r) {
  if (r && r.compiled === false) throw new Error(r.compileProblem || 'Could not compile the test run');
  const lines = String(r?.exceptionMessage || '').split('\n').map((l) => /DRY:(\d+)\t(.*)$/.exec(l)).filter(Boolean);
  if (!lines.length) throw new Error(r?.exceptionMessage || 'No result from the test run');
  return lines.map((m) => ({ i: Number(m[1]), ok: m[2] === 'OK', error: m[2] === 'OK' ? '' : m[2] }));
}

export function checkRows(header, data, map, fields, action) {
  const out = [];
  if (action === 'delete' || action === 'undelete') return out;
  const fm = Object.fromEntries(fields.map((f) => [f.name, f]));
  const mapped = new Set(effectiveMap(map, fields).filter(Boolean));
  const required = action === 'insert' ? fields.filter((f) => f.createable && f.nillable === false && !f.defaultedOnCreate && f.type !== 'boolean') : [];
  for (const f of required) if (!mapped.has(f.name)) out.push({ row: '', column: f.name, problem: `Required field ${f.label || f.name} has no column` });
  const num = (v) => /^-?[\d,\s]*\.?\d+$/.test(String(v).replace(/[$€£₹%]/g, '').trim());
  data.forEach((r, i) => {
    const row = i + 2;
    for (const f of required) { const c = effectiveMap(map, fields).indexOf(f.name); if (c >= 0 && String(r[c] ?? '').trim() === '') out.push({ row, column: header[c], problem: `${f.label || f.name} is required` }); }
    map.forEach((name, c) => {
      const f = fm[name]; const v = String(r[c] ?? '').trim();
      if (!f || !v || name === 'Id') return;
      if (['string', 'textarea', 'email', 'phone', 'url', 'encryptedstring'].includes(f.type) && f.length && v.length > f.length) out.push({ row, column: header[c], problem: `${v.length} characters; ${f.label} allows ${f.length}` });
      if (['int', 'double', 'currency', 'percent'].includes(f.type) && !num(v)) out.push({ row, column: header[c], problem: `"${v.slice(0, 40)}" is not a number` });
      if ((f.type === 'date' || f.type === 'datetime') && !/^\d{4}-\d{2}-\d{2}/.test(toSfDate(v, f.type))) out.push({ row, column: header[c], problem: `"${v.slice(0, 40)}" is not a date Salesforce understands (use YYYY-MM-DD)` });
      if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out.push({ row, column: header[c], problem: `"${v.slice(0, 60)}" is not an email address` });
      if (f.type === 'reference' && !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(v)) out.push({ row, column: header[c], problem: `"${v.slice(0, 40)}" is not a record Id` });
      if ((f.type === 'picklist' || f.type === 'multipicklist') && f.restrictedPicklist && f.picklistValues) {
        const ok = new Set(f.picklistValues.filter((p) => p.active).map((p) => p.value));
        const bad = (f.type === 'multipicklist' ? fixPicklist(f, v).split(';') : [fixPicklist(f, v)]).map((x) => x.trim()).filter((x) => x && !ok.has(x));
        if (bad.length) out.push({ row, column: header[c], problem: `"${bad.join(';')}" is not an allowed value of ${f.label}` });
      }
    });
  });
  return out;
}

/**
 * Rows the file repeats: the same Id or External Id twice (update / upsert / delete would hit one record twice,
 * and Salesforce fails the second), or the same full row twice on insert (a copy). Pure.
 */
/** Upsert / delete metadata results: [{fullName, success, created, error}] in request order. */
export function metadataResults(doc) {
  return [...doc.getElementsByTagNameNS('*', 'result')].map((r) => {
    const t = (n) => r.getElementsByTagNameNS('*', n)[0]?.textContent || '';
    return { fullName: t('fullName'), success: t('success') === 'true', created: t('created') === 'true', error: [...r.getElementsByTagNameNS('*', 'errors')].map((e) => e.getElementsByTagNameNS('*', 'message')[0]?.textContent).filter(Boolean).join('; ') };
  });
}
/** Which columns an import needs, and why. md = Custom Metadata. */
export function neededColumns(fields, action, ext = 'Id', md = false) {
  if (action === 'mddelete') return { need: ['DeveloperName'], why: 'Only DeveloperName is used: each named Custom Metadata record is deleted.' };
  if (md) return { need: ['DeveloperName', 'MasterLabel'], why: 'Custom Metadata records are matched by DeveloperName; MasterLabel is the label shown in Setup.' };
  const req = (fields || []).filter((f) => f.createable && f.nillable === false && !f.defaultedOnCreate && f.type !== 'boolean').map((f) => f.name);
  if (action === 'insert') return { need: req, why: req.length ? 'Salesforce rejects a new record when one of these required fields is empty.' : 'This object has no required fields: map only the fields you want to set.' };
  if (action === 'upsert') return { need: [...new Set([ext || 'Id', ...req])], why: `${ext || 'Id'} decides update or insert: a row that matches an existing record is updated, otherwise a new one is created, which then needs the required fields.` };
  return { need: ['Id'], why: action === 'update' ? 'Each row is matched to its record by Id. Map only the fields you want to change.' : `Only the record Id is used to ${action} each row; other columns are ignored.` };
}

export function fileDupes(header, data, map, action, extId = '') {
  const out = [];
  const keyCol = action === 'insert' ? -1 : map.indexOf(action === 'upsert' && extId ? extId : 'Id');
  const seen = new Map();
  data.forEach((r, i) => {
    const isId = keyCol >= 0 && map[keyCol] === 'Id';
    const k = keyCol >= 0 ? (isId ? String(r[keyCol] ?? '').trim().slice(0, 15) : String(r[keyCol] ?? '').trim().toLowerCase()) : JSON.stringify(r.map((x) => String(x ?? '').trim()));
    if (!k || k === '[]' || (keyCol < 0 && r.every((x) => !String(x ?? '').trim()))) return;
    if (seen.has(k)) out.push({ row: i + 2, column: keyCol >= 0 ? header[keyCol] : '(whole row)', problem: keyCol >= 0 ? `Same ${header[keyCol]} as row ${seen.get(k)}: the second one fails or overwrites the first` : `Same as row ${seen.get(k)}: inserts the record twice` });
    else seen.set(k, i + 2);
  });
  return out;
}

/** Failed rows grouped by error message, most common first. res: [{ status, error }]. Pure. */
export function errorSummary(res) {
  const m = new Map();
  res.forEach((x, i) => {
    if (!x || x.status !== 'Failed') return;
    const k = String(x.error || 'Unknown error').replace(/ \[.*\]$/, '');
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(i + 2); // spreadsheet row: header is row 1
  });
  return [...m].map(([error, rows]) => ({ error, rows })).sort((a, b) => b.rows.length - a.rows.length);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  const prod = conn.isProduction;
  let fields = [];
  let header = [];
  let data = [];
  let res = []; // one result per data row: { status, id, action, error }
  let stop = false;
  let running = false;
  let actionTouched = false; // the user picked an action: don't switch it for them

  root.innerHTML = `
    <div class="pane-head"><h2>📥 Data Import</h2>
      <p class="sub">Paste cells from Excel, or load an .xlsx or .csv file. Insert, update, upsert, delete or undelete records. Columns are matched to fields (your mapping is remembered), the Id column is found for you, and each row gets __Status, __Id, __Action and __Errors so you can copy the results back next to your data. Custom Metadata (__mdt) records are deployed.</p></div>
    ${prod ? '<div class="error-box">⚠️ Connected to <b>PRODUCTION</b>: changes are real and immediate.</div>' : ''}
    <div class="card ex-top">
      <div class="ex-r1">
        <label class="ex-lbl" title="Enterprise: your org's records (Account, FieldPermissions…). Tooling: setup objects such as ApexClass, CustomField or ValidationRule, inserted, updated or deleted one row per call."><span><span class="ex-n">1</span>API type</span><select data-el="apitype"><option value="">Enterprise (default)</option><option value="tooling">Tooling</option><option value="metadata">Metadata</option></select></label>
        <label class="ex-lbl"><span><span class="ex-n">2</span>Object</span><input class="input" list="imp-objs" data-el="objq" placeholder="Type to search, e.g. Account or FieldPermissions"><datalist id="imp-objs"></datalist><select data-el="obj" hidden><option value=""></option></select></label>
        <label class="ex-lbl"><span><span class="ex-n">3</span>Action</span><select data-el="action">${Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      </div>
      <label class="ex-lbl" data-el="extWrap" style="display:none;max-width:320px;margin-bottom:10px">External Id field <select data-el="ext"></select></label>
      <div data-el="need" class="imp-need"></div>
      <div class="ex-lbl" style="margin-bottom:4px"><span><span class="ex-n">4</span>Data</span></div>
      <div class="toolbar" style="margin:0 0 6px"><input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-el="file"><span class="muted">First row = field API names or labels. Columns whose header starts with __ are skipped.</span></div>
      <textarea class="code" rows="6" data-el="csv" placeholder="Paste cells from Excel here, for example:&#10;Id&#9;Name&#9;Industry&#10;001xx000003DHPh&#9;Edge Corp&#9;Banking"></textarea>
      <details class="imp-opt"><summary>⚙ Options: batch size, threads, nulls, rules</summary>
        <div class="form-grid">
          <label data-el="apiWrap" title="Bulk API 2.0 suits big loads (10,000+ rows): Salesforce processes the rows in the background. Assignment rules and the duplicate-rule option work only with REST.">Send with <select data-el="api"><option value="auto">Auto (Bulk API from 10,000 rows)</option><option value="rest">REST (200 rows per call)</option><option value="bulk">Bulk API 2.0</option></select></label>
          <label>Batch size <input class="input" type="number" min="1" max="200" value="200" data-el="batch"></label>
          <label>Threads <input class="input" type="number" min="1" max="6" value="4" data-el="threads"></label>
          <label class="chk"><input type="checkbox" data-el="blanks"> Blank cells set field to null</label>
          <label class="chk"><input type="checkbox" data-el="assign"> Run assignment rules (Case, Lead, Account)</label>
          <label class="chk"><input type="checkbox" data-el="dupes"> Save even if a duplicate rule warns</label>
          <label data-el="hdrWrap" style="grid-column:1/-1">Custom headers <textarea class="code" rows="2" data-el="hdrs" placeholder="One per line, Name: value. For example:&#10;Sforce-Auto-Assign: FALSE&#10;Sforce-Duplicate-Rule-Header: allowSave=true"></textarea></label>
        </div>
      </details>
      <div class="toolbar" style="margin-bottom:0"><button class="btn primary" data-a="parse">Preview & map fields →</button><span class="grow"></span><button class="btn" data-a="fieldaccess" title="Give or remove field access for profiles and permission sets: Read, Read & Edit or none. The FieldPermissions rows are made for you.">🔐 Field access helper</button></div>
    </div>
    <details class="card imp-hist" data-el="histbox"><summary>🕘 Recent imports</summary><div data-el="hist" class="muted">No imports yet.</div></details>
    <div data-el="map"></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  let objects = [];
  const prefixes = {};
  const tooling = () => el('apitype').value === 'tooling';
  const mdapi = () => el('apitype').value === 'metadata';
  function loadObjects() {
    objects = [];
    $('#imp-objs', root).innerHTML = '';
    conn.describeGlobal(tooling()).then((g) => {
      g.sobjects.forEach((o) => { if (o.keyPrefix) prefixes[o.keyPrefix] = o.label; });
      objects = g.sobjects.filter((o) => (mdapi() ? isCmdt(o.name) : tooling() || !isCmdt(o.name))).sort((a, b) => a.label.localeCompare(b.label));
      $('#imp-objs', root).innerHTML = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
    }).catch((e) => { el('out').innerHTML = errorBox(e); });
  }
  loadObjects();
  // silent: the caller loads the fields itself (the change handler would clear the mapping being drawn)
  function setObject(o, silent = false) {
    el('objq').value = o.name;
    if (el('obj').value === o.name) return;
    el('obj').innerHTML = `<option value="${esc(o.name)}">${esc(o.name)}</option>`;
    el('obj').value = o.name;
    if (!silent) el('obj').dispatchEvent(new Event('change', { bubbles: true }));
  }
  el('objq').addEventListener('change', async () => {
    const q = el('objq').value.trim(), k = q.toLowerCase();
    let o = objects.find((x) => x.name.toLowerCase() === k) || objects.find((x) => x.label.toLowerCase() === k);
    // Not in the list (e.g. FieldPermissions, ObjectPermissions): describe the typed API name directly, like Inspector does.
    if (!o && /^[A-Za-z][\w]*$/.test(q) && mdapi() === isCmdt(q)) {
      try { const d = await conn.describe(q, tooling()); o = { name: d.name, label: d.label, keyPrefix: d.keyPrefix, createable: d.createable, updateable: d.updateable, deletable: d.deletable }; objects.push(o); } catch (e) { /* not an object */ }
    }
    if (!o) { toast(isCmdt(q) && !mdapi() ? 'Custom Metadata (__mdt): choose API type Metadata' : !isCmdt(q) && mdapi() ? 'API type Metadata lists Custom Metadata (__mdt) types only' : `No object named "${q}" in this org`, 'info'); return; }
    setObject(o);
  });
  const memKey = () => `importMap:${el('obj').value}`;
  const objInfo = () => objects.find((o) => o.name === el('obj').value) || {};

  async function loadFields() {
    const name = el('obj').value;
    fields = [];
    if (!name) return;
    const d = await conn.describe(name, tooling());
    fields = d.fields;
    el('ext').innerHTML = fields.filter((f) => f.externalId || f.idLookup).map((f) => `<option ${f.name === 'Id' ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  }

  function syncAction() {
    const md = isCmdt(el('obj').value);
    el('action').innerHTML = Object.entries(md || mdapi() ? METADATA_ACTIONS : tooling() ? TOOLING_ACTIONS : ACTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    el('extWrap').style.display = el('action').value === 'upsert' ? '' : 'none';
    for (const n of ['apiWrap', 'assign', 'dupes', 'hdrWrap']) (n.endsWith('Wrap') ? el(n) : el(n).closest('label')).style.display = tooling() || mdapi() ? 'none' : '';
    root.querySelector('.imp-opt').style.display = mdapi() ? 'none' : '';
    showNeed();
  }
  function syncExt() { el('extWrap').style.display = el('action').value === 'upsert' ? '' : 'none'; showNeed(); }
  function showNeed() {
    const box = el('need');
    if (!el('obj').value || !fields.length) { box.innerHTML = ''; return; }
    const { need, why } = neededColumns(fields, el('action').value, el('ext').value, isCmdt(el('obj').value));
    const label = (n) => fields.find((f) => f.name === n)?.label || n;
    box.innerHTML = `<b>Columns your data needs:</b> ${need.length ? need.map((n) => `<span class="ex-chip" title="${esc(label(n))}" style="padding-right:9px">${esc(n)}</span>`).join(' ') : '<span class="muted">none required</span>'}<div class="muted" style="margin-top:4px">💡 ${esc(why)}</div>${need.length ? '<button class="btn sm" data-a="template" style="margin-top:6px" title="An Excel file with these columns, ready to fill in">⬇ Template (Excel)</button>' : ''}`;
  }

  function readRows() { return el('csv')._rows || parseCSV(el('csv').value); }

  async function parse() {
    const rows = readRows();
    if (rows.length < 2) { el('map').innerHTML = errorBox('Need a header row and at least one data row.'); return; }
    header = rows[0].map((h) => String(h ?? '').trim());
    data = rows.slice(1);
    res = [];
    el('out').innerHTML = '';
    // No object yet: work it out from an Id column (as Inspector does).
    if (!el('obj').value) {
      const c = detectIdColumn(header, data, '');
      const v = c >= 0 ? String(data.find((r) => isSfId(r[c]))?.[c] || '') : '';
      const o = v && objects.find((x) => x.keyPrefix === v.slice(0, 3));
      if (o) { setObject(o, true); await loadFields(); syncAction(); toast(`Object ${o.label} found from the Ids in column "${header[c]}"`, 'info'); if (data.length) el('action').value = 'update'; syncExt(); }
      else { toast('Choose an object first', 'info'); return; }
    }
    if (!fields.length) await loadFields();
    if (!mdapi() && !actionTouched && el('action').value === 'insert' && !isCmdt(el('obj').value)) {
      const c = detectIdColumn(header, data, objInfo().keyPrefix, el('obj').value);
      if (c >= 0 && data.some((r) => isSfId(r[c]) && String(r[c]).trim().startsWith(objInfo().keyPrefix || ''))) {
        el('action').value = 'update'; syncExt();
        toast(`Column "${header[c]}" holds ${objInfo().label || ''} Ids, so the action is now Update. Change it if you meant something else.`, 'info');
      }
    }
    const action = el('action').value;
    const md = isCmdt(el('obj').value);
    // Insert makes new records with new Ids, so an Id column is never sent: it is skipped, not mapped.
    const usable = fields.filter((f) => (f.name === 'Id' && (md || action !== 'insert')) || (md ? (f.name === 'DeveloperName' || f.name === 'MasterLabel' || /__c$/.test(f.name)) : action === 'insert' ? f.createable : f.updateable || f.createable || f.idLookup));
    const memory = await load(memKey(), {});
    const matched = header.map((h) => (h.startsWith('__') ? '' : h.includes('.') ? (lookupOf(h, fields) ? resolveField(h, fields) : '') : matchField(h, usable, memory)));
    if (!md && !mdapi() && action !== 'insert' && !matched.includes('Id')) {
      const c = detectIdColumn(header, data, objInfo().keyPrefix, el('obj').value);
      if (c >= 0 && !header[c].startsWith('__')) matched[c] = 'Id';
    }
    const idCol = matched.indexOf('Id');
    const needId = NEEDS_ID.includes(action);
    const badIds = idCol >= 0 && needId ? data.filter((r) => idProblem(r[idCol], objInfo().keyPrefix, prefixes)).length : 0;
    el('map').innerHTML = `
      <datalist id="imp-fields">${usable.map((f) => `<option value="${esc(f.name)}">${esc(f.label)} · ${esc(f.type)}</option>`).join('')}${md || action === 'delete' || action === 'undelete' ? '' : usable.filter((f) => f.type === 'reference' && f.relationshipName && (f.referenceTo || []).length === 1).map((f) => `<option value="${esc(f.relationshipName)}.Name">Find ${esc(f.referenceTo[0])} by Name → ${esc(f.name)}</option>`).join('')}</datalist>
      <div data-el="mapwarn"></div>
      <h4>Field mapping · ${data.length.toLocaleString()} rows · ${matched.filter(Boolean).length} of ${header.length} columns will be imported</h4>
      ${action === 'insert' && !md && header.some((h) => /^id$/i.test(String(h).trim())) ? `<div class="note">🔑 Column <b>${esc(header.find((h) => /^id$/i.test(String(h).trim())))}</b> is skipped: Insert creates new records, and Salesforce gives them new Ids. To change the existing records instead, choose <b>Update</b> (or Upsert).</div>` : ''}
      ${needId ? (idCol >= 0
    ? `<div class="${badIds ? 'error-box' : 'ok-box'}">🔑 Record Id column: <b>${esc(header[idCol])}</b> → Id.${badIds ? ` ${badIds} row(s) have a missing or wrong Id; they will be marked Failed and not sent.` : ''}</div>`
    : `<div class="error-box">🔑 ${esc(ACTIONS[action])} needs the record Id. No column was recognised as the Id: type <b>Id</b> in the field box of the column that holds record Ids.</div>`) : ''}
      <p class="muted">Type to search fields by name or label. Leave a box empty to skip that column (shown grey). ${md ? 'DeveloperName is required; MasterLabel is the record label.' : 'To link a parent without its Id, map the column to <b>Account.Name</b> (or any Relationship.Field): the Id is looked up for you.'} Yes/No, 1/0, dates like 12/31/2026 and picklist values in any case are fixed for you.</p>
      ${table([
    { key: 'ok', label: '', render: (r, i) => `<span data-st="${i}">${r.h.startsWith('__') ? '' : matched[i] ? '✅' : '➖'}</span>` },
    { key: 'h', label: 'Column', render: (r, i) => `<b class="${matched[i] ? '' : 'muted'}">${esc(r.h)}</b>${matched[i] === 'Id' ? ' <span class="badge ok">🔑 record Id</span>' : ''}` },
    { key: 'f', label: 'Salesforce field', render: (r, i) => (r.h.startsWith('__') ? '<span class="muted">skipped (result column)</span>' : `<input class="input map ${matched[i] ? 'ok' : ''}" list="imp-fields" data-col="${i}" value="${esc(matched[i])}" placeholder="— skip —">`) },
    { key: 't', label: 'Type', render: (r, i) => { const lk = lookupOf(matched[i], fields); if (lk) return esc(`lookup · ${lk.target} by ${lk.by} → ${lk.ref}`); const f = fields.find((x) => x.name === matched[i]); return esc(f ? f.type + (f.nillable === false && f.createable && !f.defaultedOnCreate && f.type !== 'boolean' ? ' · required' : '') : ''); } },
    { key: 's', label: 'Sample', render: (r, i) => `<span class="${matched[i] ? '' : 'muted'}">${esc((data[0] || [])[i] ?? '')}</span>` },
  ], header.map((h) => ({ h })))}
      <div class="toolbar"><button class="btn" data-a="check" ${METADATA_ACTIONS[action] ? 'hidden' : ''} title="Checks required fields, lengths, numbers, dates, emails, Ids and picklist values against the field definitions. Nothing is saved.">🔍 Check rows first</button>${['insert', 'update'].includes(action) && !md ? '<button class="btn" data-a="dryrun" title="Salesforce saves the first rows for real (validation rules, triggers, flows, duplicate rules) and then undoes everything. Nothing is kept.">🧪 Test run on Salesforce</button>' : ''}<button class="btn primary" data-a="run">▶ Run ${esc(METADATA_ACTIONS[action] || ACTIONS[action] || action)}</button><button class="btn" data-a="stop">■ Stop</button></div>`;
    mapWarn();
  }
  // Live ✅ / ❌ per column, and the required fields that still have no column.
  function mapWarn() {
    const box = el('mapwarn'); if (!box) return;
    const m = currentMap();
    root.querySelectorAll('[data-col]').forEach((inp) => { const c = +inp.dataset.col; const st = root.querySelector(`[data-st="${c}"]`); inp.classList.toggle('ok', !!m[c]); inp.classList.toggle('bad', m[c] === null); if (st) st.textContent = m[c] === null ? '❌' : m[c] ? '✅' : '➖'; });
    const action = el('action').value;
    const eff = new Set(effectiveMap(m, fields).filter(Boolean));
    const need = METADATA_ACTIONS[action] || ['insert', 'upsert'].includes(action) ? neededColumns(fields, action, el('ext').value, isCmdt(el('obj').value)).need : NEEDS_ID.includes(action) ? ['Id'] : [];
    const missing = need.filter((n) => !eff.has(n));
    const unknown = m.filter((x) => x === null).length;
    box.innerHTML = missing.length || unknown ? `<div class="error-box">${missing.length ? `❌ Still needed: ${missing.map((n) => `<b>${esc(n)}</b>`).join(', ')}. Map a column to ${missing.length > 1 ? 'each' : 'it'}${action === 'upsert' ? ' (new rows need the required fields)' : ''}.` : ''}${unknown ? ` ❌ ${unknown} column(s) name a field that does not exist.` : ''}</div>` : need.length ? '<div class="ok-box">✅ Every column the action needs is mapped.</div>' : '';
  }

  function convert(f, v) {
    if (v === '' || v == null) return null;
    v = String(v);
    if (!f) return v;
    if (f.type === 'boolean') return /^(true|1|yes|y|x|✓)$/i.test(v.trim());
    if (f.type === 'picklist' || f.type === 'multipicklist') return fixPicklist(f, v);
    if (['int', 'double', 'currency', 'percent'].includes(f.type)) { const n = Number(v.replace(/[,\s$€£₹%]/g, '')); return isNaN(n) ? v : n; }
    if (f.type === 'date' || f.type === 'datetime') return toSfDate(v, f.type);
    return v;
  }

  const fmtErr = (r) => (r.errors || []).map((e) => `${e.statusCode ? e.statusCode + ': ' : ''}${e.message}${e.fields && e.fields.length ? ' [' + e.fields.join(', ') + ']' : ''}${dupText(e.duplicateResult)}`).join('; ');
  // Salesforce may send which duplicate rule fired and which records it matched.
  const dupIds = (r) => (r.errors || []).flatMap((e) => (e.duplicateResult?.matchResults || []).flatMap((m) => (m.matchRecords || []).map((x) => x.record?.Id).filter(Boolean)));
  function dupText(d) {
    if (!d) return '';
    const ids = (d.matchResults || []).flatMap((m) => (m.matchRecords || []).map((x) => x.record?.Id)).filter(Boolean);
    return ` (rule: ${d.duplicateRule || '?'}; ${d.allowSave ? 'Alert: can be saved anyway' : 'Block: cannot be saved'}${ids.length ? `; matches ${ids.slice(0, 5).join(', ')}` : ''})`;
  }
  let dupRules = null; // active duplicate rules of the object, read after a run that hit DUPLICATES_DETECTED

  const currentMap = () => [...root.querySelectorAll('[data-col]')].reduce((m, s) => { m[+s.dataset.col] = resolveField(s.value, fields); return m; }, header.map(() => ''));
  function checkOnly() {
    const probs = [...checkRows(header, data, currentMap(), fields, el('action').value), ...fileDupes(header, data, currentMap(), el('action').value, el('ext') ? el('ext').value : '')];
    const idCol = header.findIndex((h) => /^id$/i.test(String(h).trim()));
    const withId = idCol >= 0 ? data.filter((r) => String(r[idCol] || '').trim()).length : 0;
    if (el('action').value === 'insert' && withId) probs.unshift({ row: '', column: header[idCol], problem: `${withId} row(s) already have a record Id: Insert makes copies of them, which duplicate rules usually block. Choose Update to change those records.` });
    const rowsBad = new Set(probs.map((p) => p.row).filter(Boolean)).size;
    el('out').innerHTML = probs.length ? `<div class="error-box">🔍 ${probs.length} problem(s) in ${rowsBad} row(s). Nothing was saved. Validation rules, triggers and duplicate rules can still reject rows when you run.</div>
      ${table([{ key: 'row', label: 'Row' }, { key: 'column', label: 'Column' }, { key: 'problem', label: 'Problem' }], probs, { maxRows: 2000 })}`
      : '<div class="ok-box">✅ No problems found in the data. Nothing was saved. Validation rules, triggers and duplicate rules can still reject rows when you run.</div>';
  }

  // 🧪 Test run: the first rows go through Salesforce for real and are rolled back, so validation rules, triggers,
  // flows and duplicate rules all answer, and nothing is kept.
  async function dryRun() {
    const obj = el('obj').value; const action = el('action').value;
    const map = currentMap();
    if (map.some((m) => m === null)) { toast('Fix the unknown field names first', 'bad'); return; }
    if (action === 'update' && map.indexOf('Id') < 0) { toast('Map the column that holds record Ids to Id', 'bad'); return; }
    const fmap = Object.fromEntries(fields.map((f) => [f.name, f]));
    const blanks = el('blanks').checked;
    const first = data.slice(0, 200).map((_, i) => i);
    let looked = { set: new Map(), err: new Map() };
    if (map.some((f) => f && f.includes('.'))) { try { looked = await resolveLookups(map, first); } catch (e) { out0(errorBox(e)); return; } }
    if (looked.err.size) { const [i, msg] = [...looked.err][0]; out0(errorBox(`Row ${i + 2}: ${msg}${looked.err.size > 1 ? ` (and ${looked.err.size - 1} more)` : ''}`)); return; }
    const recs = data.slice(0, 200).map((row, i) => {
      const rec = { attributes: { type: obj }, ...looked.set.get(i) };
      map.forEach((f, c) => { if (!f || f.includes('.') || (f === 'Id' && action === 'insert')) return; const v = convert(fmap[f], row[c] ?? ''); if (v === null && !blanks && f !== 'Id') return; rec[f] = typeof v === 'string' && f === 'Id' ? v.trim() : v; });
      return rec;
    });
    let plan;
    try { plan = dryRunApex(action, recs); } catch (e) { toast(e.message, 'bad'); return; }
    el('out').innerHTML = spinner(`Testing ${plan.sent} row(s) on Salesforce (rolled back)…`);
    try {
      const out = dryRunResult(await conn.executeAnonymous(plan.apex));
      const bad = out.filter((x) => !x.ok);
      el('out').innerHTML = `<div class="${bad.length ? 'error-box' : 'ok-box'}">🧪 Test run on the first ${plan.sent} row(s): <b>${plan.sent - bad.length} would save</b>${bad.length ? `, <b>${bad.length} would fail</b>` : ''}. Everything was rolled back: nothing was saved.${plan.sent < data.length ? ` The other ${(data.length - plan.sent).toLocaleString()} row(s) were not tested.` : ''}</div>
        ${bad.length ? table([{ key: 'row', label: 'Row' }, { key: 'error', label: 'Salesforce says' }], bad.map((x) => ({ row: x.i + 1, error: x.error })), { maxRows: 500 }) : ''}`;
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  // ↩ Undo the last run: delete what was inserted, put back old values of what was updated, undelete what was deleted.
  let undo = null; // {obj, kind: 'delete'|'update'|'undelete', ids?, recs?}
  const PROD_BACKUP_ROWS = 1000;
const UNDO_MAX = 10000; // shortcut: old values are read before an update only up to 10,000 rows; larger runs have no Undo.
  // Tooling API has no collection DML here: one call per row, each answered like a composite result.
  async function toolingRows(obj, action, idx, buildRec, ids) {
    const one = async (i, k) => {
      try {
        const { attributes, Id, ...body } = buildRec(i);
        const base = `/sobjects/${encodeURIComponent(obj)}/`;
        if (action === 'insert') { const r = await conn.tooling(base, { method: 'POST', body }); return { success: true, id: r?.id }; }
        await conn.tooling(base + encodeURIComponent(ids[k]), action === 'delete' ? { method: 'DELETE' } : { method: 'PATCH', body });
        return { success: true, id: ids[k] };
      } catch (e) { return { success: false, errors: [{ statusCode: e.code || '', message: e.message }] }; }
    };
    const out = [];
    for (let k = 0; k < idx.length; k++) out.push(await one(idx[k], k));
    return out;
  }
  // Rel.Field columns -> the parent Id per row. -> { set: Map(row -> {AccountId: id}), err: Map(row -> message) }
  async function resolveLookups(map, rows) {
    const set = new Map(); const err = new Map();
    const lit = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    for (const [c, name] of map.entries()) {
      const lk = name && name.includes('.') ? lookupOf(name, fields) : null;
      if (!lk) continue;
      const vals = [...new Set(rows.map((i) => String(data[i][c] ?? '').trim()).filter(Boolean))];
      const hits = new Map();
      for (let k = 0; k < vals.length; k += 100) {
        out0(spinner(`Looking up ${lk.target} by ${lk.by}: ${k} of ${vals.length}…`));
        const recs = (await conn.query(`SELECT Id, ${lk.by} FROM ${lk.target} WHERE ${lk.by} IN (${vals.slice(k, k + 100).map(lit).join(',')})`)).records;
        for (const r of recs) { const key = String(r[lk.by] ?? '').toLowerCase(); hits.set(key, [...(hits.get(key) || []), r.Id]); }
      }
      for (const i of rows) {
        const v = String(data[i][c] ?? '').trim();
        if (!v) continue;
        const ids = hits.get(v.toLowerCase()) || [];
        if (ids.length === 1) set.set(i, { ...(set.get(i) || {}), [lk.ref]: ids[0] });
        else err.set(i, ids.length ? `"${v}" matches ${ids.length} ${lk.target} records by ${lk.by}: use the Id instead` : `No ${lk.target} has ${lk.by} "${v}"`);
      }
    }
    return { set, err };
  }
  // Production safety: every field of the records about to be deleted, saved to a CSV first.
  async function backupBeforeDelete(obj, ids) {
    const cols = fields.filter((f) => !['base64', 'address', 'location'].includes(f.type)).map((f) => f.name);
    const recs = [];
    for (let i = 0; i < ids.length; i += 200) { out0(spinner(`Backing up ${i} of ${ids.length} records before delete…`)); recs.push(...(await conn.query(`SELECT ${cols.join(', ')} FROM ${obj} WHERE Id IN ('${ids.slice(i, i + 200).join("','")}')`)).records); }
    download(`backup_${obj}_${stamp()}.csv`, toCSV(cols, recs));
    return recs.length;
  }
  async function addHistory(obj, action, rows) {
    try {
      const failed = rows.filter((i) => res[i]?.status === 'Failed');
      const entry = { t: Date.now(), host: conn.host, org: conn.org?.Name || conn.host, apitype: el('apitype').value, obj, action, total: rows.length, ok: rows.filter((i) => res[i]?.status === 'Succeeded').length, bad: failed.length,
        // shortcut: only up to 500 failed rows are kept (in this browser only), enough to fix and retry; older runs keep counts only.
        header, failed: failed.slice(0, 500).map((i) => data[i]) };
      const list = [entry, ...(await load('importHistory', []))].slice(0, 10);
      await save('importHistory', list);
      drawHistory(list);
    } catch (e) { /* history is a convenience */ }
  }
  async function drawHistory(list) {
    list = list || await load('importHistory', []);
    el('hist').innerHTML = list.length ? `<ul class="imp-hl">${list.map((h, k) => `<li><b>${esc(ACTIONS[h.action]?.split(' ')[0] || METADATA_ACTIONS[h.action] || h.action)}</b> ${esc(h.obj)} · ${h.total} rows · <span class="ok-t">${h.ok} ok</span>${h.bad ? ` · <span class="bad-t">${h.bad} failed</span>` : ''} · <span class="muted">${esc(h.org)} · ${new Date(h.t).toLocaleString()}</span>${h.bad && h.failed?.length ? ` <button class="btn sm" data-hist="${k}" title="Puts the failed rows back in the box above so you can fix and run them again">↻ Load failed rows</button>` : ''}</li>`).join('')}</ul><button class="btn sm ghost" data-a="histclear">Clear history</button>` : 'No imports yet.';
  }
  drawHistory();
  async function loadHistory(k) {
    const h = (await load('importHistory', []))[k];
    if (!h) return;
    if (h.host !== conn.host && !confirm(`This import ran in ${h.org}. Load its failed rows here (${conn.org?.Name || conn.host})?`)) return;
    el('apitype').value = h.apitype || ''; loadObjects();
    const o = { name: h.obj, label: h.obj };
    el('csv')._rows = null; el('csv').readOnly = false;
    el('csv').value = [h.header, ...h.failed].map((r) => r.map((v) => String(v ?? '').replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
    setObject(o, true); await loadFields(); syncAction(); el('action').value = h.action; actionTouched = true; syncExt();
    await parse();
    el('csv').scrollIntoView({ block: 'center' });
  }
  async function oldValues(obj, ids, fieldNames) {
    const out = [];
    const cols = [...new Set(['Id', ...fieldNames.filter((f) => f && f !== 'Id')])];
    for (let i = 0; i < ids.length; i += 200) out.push(...(await conn.query(`SELECT ${cols.join(', ')} FROM ${obj} WHERE Id IN ('${ids.slice(i, i + 200).join("','")}')`)).records);
    return out.map(({ attributes, ...r }) => ({ attributes: { type: obj }, ...r }));
  }
  async function runUndo() {
    if (!undo || running) return;
    const n = undo.ids ? undo.ids.length : undo.recs.length;
    const what = { delete: `Delete the ${n} record(s) this import created`, update: `Put back the old values on ${n} record(s)`, undelete: `Restore the ${n} deleted record(s) from the Recycle Bin` }[undo.kind];
    if (!(await confirmWrite(conn, `${what} (${undo.obj}) in ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}?`))) return;
    running = true; let ok = 0; let bad = 0;
    const list = undo.ids || undo.recs;
    for (let i = 0; i < list.length; i += 200) {
      el('out').innerHTML = spinner(`Undoing ${i} of ${list.length}…`);
      const part = list.slice(i, i + 200);
      const r = await (undo.kind === 'delete' ? conn.deleteRecords(part) : undo.kind === 'undelete' ? conn.undeleteRecords(part) : conn.updateRecords(part)).catch((e) => part.map(() => ({ success: false, errors: [{ message: e.message }] })));
      r.forEach((x) => (x.success ? ok++ : bad++));
    }
    running = false; undo = null;
    drawResults();
    toast(`Undo: ${ok} done${bad ? `, ${bad} failed` : ''}`, bad ? 'bad' : 'ok');
  }

  async function run({ onlyFailed = false } = {}) {
    if (running) return;
    const obj = el('obj').value;
    const action = el('action').value;
    const blanks = el('blanks').checked;
    const map = [...root.querySelectorAll('[data-col]')].reduce((m, s) => { m[+s.dataset.col] = resolveField(s.value, fields); return m; }, header.map(() => ''));
    const unknown = [...root.querySelectorAll('[data-col]')].filter((s) => map[+s.dataset.col] === null);
    if (unknown.length) { unknown.forEach((b) => b.classList.add('bad')); toast(`Unknown field: ${unknown[0].value}`, 'bad'); return; }
    const memory = await load(memKey(), {});
    header.forEach((h, i) => { if (h.startsWith('__')) return; if (map[i]) memory[h] = map[i]; else delete memory[h]; });
    save(memKey(), memory).catch(() => {});
    if (action === 'deploy') { await runCmdt(obj, map); return; }
    if (action === 'mddelete') { await runMetadata(obj, map, onlyFailed); return; }
    const idCol = map.indexOf('Id');
    if (NEEDS_ID.includes(action) && idCol < 0) { toast('Map the column that holds record Ids to Id', 'bad'); return; }
    const ext = el('ext').value;
    if (action === 'upsert' && map.indexOf(ext) < 0) { toast(`Map a column to ${ext}`, 'bad'); return; }
    const rowsToRun = data.map((_, i) => i).filter((i) => !onlyFailed || res[i]?.status === 'Failed');
    if (!rowsToRun.length) { toast('Nothing to run', 'info'); return; }
    if (!(await confirmWrite(conn, `${ACTIONS[action].split(' ')[0]} ${rowsToRun.length} ${obj} record(s) in ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}?`))) return;
    const fmap = Object.fromEntries(fields.map((f) => [f.name, f]));
    const hdrs = {};
    if (el('assign').checked) hdrs['Sforce-Auto-Assign'] = 'TRUE';
    if (el('dupes').checked) hdrs['Sforce-Duplicate-Rule-Header'] = 'allowSave=true';
    for (const line of el('hdrs').value.split('\n')) { const m = /^\s*([A-Za-z][\w-]*)\s*:\s*(.+?)\s*$/.exec(line); if (m) hdrs[m[1]] = m[2]; }
    const keyPrefix = objInfo().keyPrefix;
    // Check rows before sending, so one bad Id does not fail a whole batch.
    const send = [];
    for (const i of rowsToRun) {
      const p = NEEDS_ID.includes(action) || (action === 'upsert' && ext === 'Id') ? idProblem(data[i][idCol], keyPrefix, prefixes) : '';
      if (p && !(action === 'upsert' && !String(data[i][idCol] || '').trim())) res[i] = { status: 'Failed', id: '', action: '', error: p };
      else { res[i] = { status: 'Queued', id: '', action: '', error: '' }; send.push(i); }
    }
    let looked = { set: new Map(), err: new Map() };
    if (map.some((f) => f && f.includes('.')) && !['delete', 'undelete'].includes(action)) {
      try { looked = await resolveLookups(map, send); } catch (e) { out0(errorBox(e)); send.forEach((i) => { res[i] = { status: 'Failed', id: '', action: '', error: `Lookup failed: ${e.message}` }; }); drawResults(); return; }
      for (const [i, msg] of looked.err) { res[i] = { status: 'Failed', id: '', action: '', error: msg }; }
      send.splice(0, send.length, ...send.filter((i) => !looked.err.has(i)));
    }
    if (prod && action === 'delete' && send.length >= PROD_BACKUP_ROWS) {
      try { const n = await backupBeforeDelete(obj, send.map((i) => String(data[i][idCol]).trim())); toast(`Backup of ${n} records downloaded before the delete`, 'ok'); }
      catch (e) { out0(errorBox(`Delete stopped: the backup could not be made (${e.message}). Nothing was deleted.`)); send.forEach((i) => { res[i] = { status: 'Skipped', id: '', action: '', error: 'Backup failed, not deleted' }; }); drawResults(); return; }
    }
    const buildRec = (i) => {
      const rec = { attributes: { type: obj } };
      Object.assign(rec, looked.set.get(i));
      map.forEach((f, c) => {
        if (!f || f.includes('.')) return;
        const val = convert(fmap[f], data[i][c] ?? '');
        if (val === null && !blanks && f !== 'Id') return;
        rec[f] = typeof val === 'string' && f === 'Id' ? val.trim() : val;
      });
      if (action === 'insert' || (action === 'upsert' && ext !== 'Id')) delete rec.Id;
      return rec;
    };
    // read old values now so an update can be undone
    undo = null; dupRules = null;
    let before = null;
    if (action === 'update' && send.length <= UNDO_MAX && !tooling()) {
      out0(spinner('Saving the current values so you can undo…'));
      try { before = await oldValues(obj, send.map((i) => String(data[i][idCol]).trim()), effectiveMap(map, fields)); } catch { before = null; }
    }
    const api = el('api').value;
    const bulk = !tooling() && action !== 'undelete' && (api === 'bulk' || (api === 'auto' && send.length >= BULK_AUTO_ROWS));
    if (bulk) {
      stop = false; running = true;
      const out = el('out');
      out.innerHTML = spinner('Starting Bulk API job…');
      try {
        const recs = send.map((i) => {
          if (action === 'delete') return { Id: String(data[i][idCol]).trim() };
          const { attributes, ...r } = buildRec(i); return r;
        });
        const cols = [...new Set(recs.flatMap((r) => Object.keys(r)))];
        const r = await runBulk(conn, { object: obj, operation: action, externalIdFieldName: ext, cols, recs,
          onStatus: (m) => { out.innerHTML = spinner(m); }, shouldStop: () => stop });
        send.forEach((i, k) => {
          const x = r.get(k);
          res[i] = !x ? { status: 'Skipped', id: '', action: '', error: 'Stopped before this row was sent' }
            : { status: x.success ? 'Succeeded' : 'Failed', id: x.id || (idCol >= 0 ? String(data[i][idCol] || '').trim() : ''), action: x.success ? (action === 'upsert' ? (x.created ? 'Inserted' : 'Updated') : DONE[action]) : '', error: x.error || '' };
        });
      } catch (e) {
        const hint = errorHint(e.message);
        send.forEach((i) => { if (res[i].status === 'Queued') res[i] = { status: 'Failed', id: '', action: '', error: `${e.message}${hint ? ` (Try this: ${hint})` : ''}` }; });
      }
      running = false;
      setUndo(obj, action, before);
      drawResults();
      addHistory(obj, action, rowsToRun);
      return;
    }
    const size = Math.max(1, Math.min(200, Number(el('batch').value) || 200));
    const threads = Math.max(1, Math.min(6, Number(el('threads').value) || 4));
    const chunks = [];
    for (let i = 0; i < send.length; i += size) chunks.push(send.slice(i, i + size));
    stop = false; running = true;
    el('out')._results = null;
    let done = 0;
    const out = el('out');
    const progress = () => { out.innerHTML = spinner(`Processing ${done.toLocaleString()} of ${send.length.toLocaleString()} rows…`); };
    progress();
    const worker = async () => {
      while (chunks.length && !stop) {
        const idx = chunks.shift();
        let r;
        try {
          const ids = () => idx.map((i) => String(data[i][idCol]).trim());
          if (tooling()) r = await toolingRows(obj, action, idx, buildRec, ids());
          else if (action === 'delete') r = await conn.deleteRecords(ids());
          else if (action === 'undelete') r = await conn.undeleteRecords(ids());
          else {
            const recs = idx.map(buildRec);
            r = action === 'insert' ? await conn.insertRecords(recs, hdrs) : action === 'update' ? await conn.updateRecords(recs, hdrs) : await conn.upsertRecords(obj, ext, recs, hdrs);
          }
          idx.forEach((i, k) => {
            const x = r[k] || { success: false, errors: [{ message: 'No result returned for this row' }] };
            res[i] = { status: x.success ? 'Succeeded' : 'Failed', id: x.id || (idCol >= 0 ? String(data[i][idCol] || '').trim() : ''), action: x.success ? (action === 'upsert' ? (x.created ? 'Inserted' : 'Updated') : DONE[action]) : '', error: x.success ? '' : fmtErr(x), dups: x.success ? undefined : dupIds(x) };
          });
        } catch (e) {
          const hint = errorHint(e.message);
          idx.forEach((i) => { res[i] = { status: 'Failed', id: '', action: '', error: `${e.message}${hint ? ` (Try this: ${hint})` : ''}` }; });
        }
        done += idx.length;
        progress();
      }
    };
    await Promise.all(Array.from({ length: threads }, worker));
    send.forEach((i) => { if (res[i].status === 'Queued') res[i] = { status: 'Skipped', id: '', action: '', error: 'Stopped before this row was sent' }; });
    running = false;
    setUndo(obj, action, before);
    drawResults();
    addHistory(obj, action, rowsToRun);
  }

  // Results: the pasted data with __Status, __Id, __Action, __Errors on the right; filter by status; copy back to Excel.
  const show = { Succeeded: true, Failed: true, Skipped: true };
  const out0 = (h) => { el('out').innerHTML = h; };
  // after a run: remember what Undo should do
  function setUndo(obj, action, before) {
    const okIds = res.filter((x) => x && x.status === 'Succeeded' && x.id).map((x) => ({ id: x.id, action: x.action }));
    if (!okIds.length) { undo = null; return; }
    if (action === 'insert' || action === 'upsert') { const ids = okIds.filter((x) => x.action === 'Inserted' || action === 'insert').map((x) => x.id); undo = ids.length ? { obj, kind: 'delete', ids } : null; }
    else if (action === 'delete') undo = { obj, kind: 'undelete', ids: okIds.map((x) => x.id) };
    else if (action === 'update' && before) { const done = new Set(okIds.map((x) => x.id)); const recs = before.filter((r) => done.has(r.Id)); undo = recs.length ? { obj, kind: 'update', recs } : null; }
    else undo = null;
  }

  function resultRows() {
    return data.map((r, i) => ({ r, x: res[i], i })).filter((o) => o.x && show[o.x.status]);
  }
  function grid(sep) {
    const lines = [[...header, ...RES_COLS]].concat(resultRows().map((o) => [...header.map((_, c) => o.r[c] ?? ''), o.x.status, o.x.id, o.x.action, o.x.error]));
    const cell = (v) => { const t = safeCell(v); return sep === ',' && /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : sep === '\t' ? t.replace(/[\t\n\r]+/g, ' ') : t; };
    return lines.map((l) => l.map(cell).join(sep)).join('\r\n');
  }
  // Details for DUPLICATES_DETECTED: which rules are active, which records matched, and what to do.
  function dupPanel() {
    const hit = res.map((x, i) => ({ x, i })).filter(({ x }) => x && x.status === 'Failed' && /DUPLICATES_DETECTED/.test(x.error));
    if (!hit.length) return '';
    const obj = el('obj').value; const act = el('action').value;
    if (dupRules === null) {
      dupRules = 'loading';
      conn.query(`SELECT MasterLabel, DeveloperName FROM DuplicateRule WHERE SobjectType = '${obj.replace(/\W/g, '')}' AND IsActive = true ORDER BY MasterLabel`)
        .then((r) => { dupRules = r.records; }).catch(() => { dupRules = []; }).then(drawResults);
    }
    const ids = [...new Set(hit.flatMap(({ x }) => x.dups || []))];
    const idCol = header.findIndex((h) => /^id$/i.test(String(h).trim()));
    const hasIds = act === 'insert' && idCol >= 0 && hit.some(({ i }) => String(data[i][idCol] || '').trim());
    const link = (id) => `<a class="idlink" href="https://${esc(conn.host)}/${esc(id)}" target="_blank" rel="noopener">${esc(id)}</a>`;
    const rules = Array.isArray(dupRules) ? dupRules : [];
    return `<div class="note"><b>🔁 Duplicate rule blocked ${hit.length} row(s)</b>
      <ul>
        <li>${dupRules === 'loading' ? 'Reading the duplicate rules…' : rules.length ? `Active duplicate rule(s) on ${esc(obj)}: ${rules.map((r) => `<b>${esc(r.MasterLabel)}</b>`).join(', ')}. <a href="https://${esc(conn.host)}/lightning/setup/DuplicateRules/home" target="_blank" rel="noopener">Open Duplicate Rules ↗</a>` : `No active duplicate rule found on ${esc(obj)} (it may run on a related object or you cannot read DuplicateRule).`}</li>
        ${ids.length ? `<li>Matching existing record(s): ${ids.slice(0, 20).map(link).join(', ')}${ids.length > 20 ? ` … +${ids.length - 20}` : ''}</li>` : '<li>Salesforce did not say which records matched. Search for the row\'s Name, Email or Phone to find them.</li>'}
        ${hasIds ? `<li>⚠️ Your data has an <b>Id</b> column and the action is <b>Insert</b>, so these rows are copies of records that already exist. To change those records, choose <b>Update</b> instead.</li>` : ''}
        <li>If the rule's action is <b>Alert</b>, tick “Save even if a duplicate rule warns” and click Retry failed. If it is <b>Block</b>, change the matching fields (for example the Name) or ask an admin to set the rule to Alert.</li>
      </ul>${!el('dupes').checked ? '<div class="toolbar"><button class="btn" data-a="dupretry">↻ Retry failed, saving duplicates anyway</button></div>' : ''}</div>`;
  }

  function drawResults() {
    const count = (st) => res.filter((x) => x && x.status === st).length;
    const ok = count('Succeeded'); const bad = count('Failed'); const sk = count('Skipped');
    const rows = resultRows();
    const summary = errorSummary(res);
    el('out').innerHTML = `
      <div class="cards"><div class="card ok"><div class="v">${ok}</div><div class="l">Succeeded</div></div>
        <div class="card ${bad ? 'bad' : ''}"><div class="v">${bad}</div><div class="l">Failed</div></div>
        ${sk ? `<div class="card warn"><div class="v">${sk}</div><div class="l">Skipped (stopped)</div></div>` : ''}</div>
      <div class="toolbar">
        ${['Succeeded', 'Failed', 'Skipped'].map((st) => `<label class="chk"><input type="checkbox" data-show="${st}" ${show[st] ? 'checked' : ''}> ${st} (${count(st)})</label>`).join('')}
        <span class="grow"></span>
        <button class="btn" data-a="copyxl" title="Tab-separated, paste straight into Excel next to your data">📋 Copy (Excel)</button>
        <button class="btn" data-a="copycsv">📋 Copy CSV</button>
        <button class="btn" data-a="dlres">⬇ CSV</button><button class="btn" data-a="dlresx">⬇ Excel</button>
        ${bad ? '<button class="btn primary" data-a="retry">↻ Retry failed</button>' : ''}
        ${undo ? `<button class="btn" data-a="undo" title="${esc({ delete: 'Deletes the records this run created', update: 'Writes back the values the records had before this run', undelete: 'Restores the deleted records from the Recycle Bin' }[undo.kind])}">↩ Undo this run</button>` : ''}
      </div>
      ${summary.length ? `<details open><summary>❌ Why rows failed (${summary.length} different error${summary.length > 1 ? 's' : ''})</summary>${table([
    { key: 'n', label: 'Rows', cls: 'ctr', render: (s) => `<b>${s.rows.length}</b>` },
    { key: 'error', label: 'Error', render: (s) => `<span style="color:var(--bad)">${esc(s.error)}</span>${errorHint(s.error) ? `<div class="muted mini">💡 ${esc(errorHint(s.error))}</div>` : ''}` },
    { key: 'r', label: 'Spreadsheet rows', render: (s) => esc(s.rows.slice(0, 20).join(', ') + (s.rows.length > 20 ? ` … +${s.rows.length - 20} more` : '')) },
  ], summary)}</details>` : ''}
      ${dupPanel()}
      <p class="muted mini">On screen the result columns come first so errors are easy to see. Copy and Download put them on the right of your data, ready to paste next to it in Excel.</p>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Row</th>${[...RES_COLS, ...header].map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
        ${rows.slice(0, 2000).map((o) => `<tr><td class="muted">${o.i + 2}</td>
          <td><span class="badge ${o.x.status === 'Succeeded' ? 'ok' : o.x.status === 'Failed' ? 'bad' : 'warn'}">${esc(o.x.status)}</span></td>
          <td>${isSfId(o.x.id) ? `<a class="idlink" data-id="${esc(o.x.id)}" href="https://${esc(conn.host)}/${esc(o.x.id)}" target="_blank" rel="noopener">${esc(o.x.id)}</a>` : esc(o.x.id)}</td>
          <td>${esc(o.x.action)}</td><td style="color:var(--bad);min-width:220px">${esc(o.x.error)}</td>
          ${header.map((_, c) => `<td>${esc(o.r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>${rows.length > 2000 ? `<p class="muted">Showing 2,000 of ${rows.length.toLocaleString()} rows; Copy and Download include all of them.</p>` : ''}`;
  }

  root.addEventListener('change', async (e) => {
    const sh = e.target.closest('[data-show]');
    if (sh) { show[sh.dataset.show] = sh.checked; drawResults(); return; }
    if (e.target.matches('[data-el="obj"]')) { el('map').innerHTML = ''; try { await loadFields(); } catch (err) { toast(err.message, 'bad'); } syncAction(); }
    if (e.target.matches('[data-el="ext"]')) showNeed();
    if (e.target.matches('[data-el="apitype"]')) { el('objq').value = ''; el('obj').innerHTML = '<option value=""></option>'; fields = []; el('map').innerHTML = ''; actionTouched = false; loadObjects(); syncAction(); return; }
    if (e.target.matches('[data-el="action"]')) { actionTouched = true; syncExt(); if (header.length) parse().catch((err) => toast(err.message, 'bad')); }
    if (e.target.matches('[data-el="file"]') && e.target.files[0]) {
      const f = e.target.files[0];
      try {
        if (/\.xlsx$/i.test(f.name)) {
          const rows = await readXlsx(f);
          el('csv')._rows = rows;
          el('csv').value = `(${f.name}: ${Math.max(rows.length - 1, 0)} rows from the first sheet)`;
          el('csv').readOnly = true;
        } else { el('csv')._rows = null; el('csv').readOnly = false; el('csv').value = await f.text(); }
        parse().catch((err) => toast(err.message, 'bad'));
      } catch (err) { toast(err.message, 'bad'); }
    }
    const mi = e.target.closest('[data-col]');
    if (mi) { const r = resolveField(mi.value, fields); mi.classList.toggle('bad', r === null); mi.classList.toggle('ok', !!r); if (r) mi.value = r; }
  });
  el('csv').addEventListener('focus', () => { if (el('csv')._rows) { el('csv')._rows = null; el('csv').readOnly = false; el('csv').value = ''; el('file').value = ''; } });
  // Pasting data maps it straight away.
  el('csv').addEventListener('paste', () => setTimeout(() => parse().catch((err) => toast(err.message, 'bad')), 0));

  // Delete Custom Metadata records: Metadata API type CustomMetadata, fullName = Type.DeveloperName (type without __mdt).
  async function runMetadata(obj, map, onlyFailed) {
    const di = map.indexOf('DeveloperName');
    if (di < 0) { toast('Map a column to DeveloperName', 'bad'); return; }
    const base = obj.replace(/__mdt$/, '');
    const rows = data.map((_, i) => i).filter((i) => String(data[i][di] || '').trim() && (!onlyFailed || res[i]?.status === 'Failed'));
    if (!rows.length) { toast('No rows with a DeveloperName', 'info'); return; }
    if (!(await confirmWrite(conn, `Delete ${rows.length} ${obj} record(s) in ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}? Deleted Custom Metadata records cannot be restored from here.`))) return;
    rows.forEach((i) => { res[i] = { status: 'Queued', id: '', action: '', error: '' }; });
    running = true; stop = false;
    for (let k = 0; k < rows.length && !stop; k += 10) { // the Metadata API takes 10 components per call
      const part = rows.slice(k, k + 10);
      el('out').innerHTML = spinner(`Delete Metadata: ${k} of ${rows.length}…`);
      try {
        const out = metadataResults(await conn.soap(`<met:deleteMetadata><met:type>CustomMetadata</met:type>${part.map((i) => `<met:fullNames>${xmlEsc(`${base}.${String(data[i][di]).trim()}`)}</met:fullNames>`).join('')}</met:deleteMetadata>`));
        part.forEach((i, j) => { const x = out[j] || { success: false, error: 'No result returned for this row' }; res[i] = { status: x.success ? 'Succeeded' : 'Failed', id: String(data[i][di]).trim(), action: x.success ? 'Deleted' : '', error: x.error }; });
      } catch (e) { part.forEach((i) => { res[i] = { status: 'Failed', id: '', action: '', error: e.message }; }); }
    }
    rows.forEach((i) => { if (res[i].status === 'Queued') res[i] = { status: 'Skipped', id: '', action: '', error: 'Stopped before this row was sent' }; });
    running = false; undo = null;
    drawResults();
  }
  async function runCmdt(obj, map) {
    const di = map.indexOf('DeveloperName');
    if (di < 0) { toast('Map a column to DeveloperName', 'bad'); return; }
    if (!(await confirmWrite(conn, `Deploy ${data.length} ${obj} record(s) to ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}? Records with the same DeveloperName are overwritten.`))) return;
    const recs = data.map((r) => { const o = {}; map.forEach((f, c) => { if (f) o[f] = r[c] ?? ''; }); return o; });
    const d = fields.find(() => true) ? { fields } : await conn.describe(obj);
    try {
      const res = await deployCmdt(conn, obj, recs, cmdtFields(d).filter((f) => map.includes(f.name)), { onStatus: (s) => { el('out').innerHTML = spinner(`${s}…`); } });
      const errs = new Map(res.errors.map((x) => [x.name, x.error]));
      const results = recs.map((r) => ({ _status: errs.has(String(r.DeveloperName || '').trim()) || res.status === 'Failed' ? 'Error' : 'Success', _id: r.DeveloperName, _error: errs.get(String(r.DeveloperName || '').trim()) || (res.status === 'Failed' && !errs.size ? 'Deploy failed' : ''), ...Object.fromEntries(header.map((h, c) => [h, data[recs.indexOf(r)][c]])) }));
      const cols = [{ key: '_status', label: 'Result' }, { key: '_id', label: 'DeveloperName' }, { key: '_error', label: 'Error' }, ...header.map((h) => ({ key: h, label: h }))];
      const ok = results.filter((r) => r._status !== 'Error').length;
      el('out').innerHTML = `<div class="cards"><div class="card ok"><div class="v">${ok}</div><div class="l">Deployed</div></div><div class="card ${results.length - ok ? 'bad' : ''}"><div class="v">${results.length - ok}</div><div class="l">Failed</div></div><div class="card"><div class="v sm">${esc(res.status)}</div><div class="l">Deploy ${esc(res.id || '')}</div></div></div>
        <div class="toolbar"><button class="btn" data-a="dlres">⬇ Download results CSV</button><button class="btn" data-a="dlresx">⬇ Results Excel</button></div>
        ${table(cols.map((c) => (c.key === '_status' ? { ...c, render: (r) => `<span class="badge ${r._status === 'Error' ? 'bad' : 'ok'}">${esc(r._status)}</span>` } : c)), results, { maxRows: 1000 })}`;
      el('out')._results = { cols, results };
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  root.addEventListener('input', (e) => { if (e.target.matches('[data-col]')) mapWarn(); });
  root.addEventListener('click', (e) => {
    const hb = e.target.closest('[data-hist]');
    if (hb) { loadHistory(+hb.dataset.hist).catch((err) => toast(err.message, 'bad')); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'parse') parse().catch((err) => toast(err.message, 'bad'));
    if (a.dataset.a === 'fieldaccess') openFieldAccess(conn, el('obj').value && !isCmdt(el('obj').value) && !tooling() ? el('obj').value : '');
    if (a.dataset.a === 'histclear') save('importHistory', []).then(() => drawHistory([]));
    if (a.dataset.a === 'template') {
      const { need } = neededColumns(fields, el('action').value, el('ext').value, isCmdt(el('obj').value));
      downloadXlsx(`${el('obj').value}_${el('action').value}_template.xlsx`, need.map((n) => ({ key: n, label: n })), [], el('obj').value.slice(0, 30));
    }
    if (a.dataset.a === 'run') run();
    if (a.dataset.a === 'retry') run({ onlyFailed: true });
    if (a.dataset.a === 'check') checkOnly();
    if (a.dataset.a === 'dryrun') dryRun();
    if (a.dataset.a === 'dupretry') { el('dupes').checked = true; run({ onlyFailed: true }); }
    if (a.dataset.a === 'undo') runUndo();
    if (a.dataset.a === 'stop') { stop = true; toast('Stopping after the batches already sent', 'info'); }
    if (a.dataset.a === 'copyxl') copyText(grid('\t'));
    if (a.dataset.a === 'copycsv') copyText(grid(','));
    const cmdt = el('out')._results; // Custom Metadata deploy keeps its own result table
    if (a.dataset.a === 'dlres') { if (cmdt) download(`import_results_${stamp()}.csv`, toCSV(cmdt.cols.map((c) => ({ key: c.key, label: c.label })), cmdt.results)); else download(`import_results_${stamp()}.csv`, grid(',')); }
    if (a.dataset.a === 'dlresx') {
      if (cmdt) { downloadXlsx(`import_results_${stamp()}.xlsx`, cmdt.cols, cmdt.results, 'Results'); return; }
      const cols = [...header, ...RES_COLS].map((h, i) => ({ key: `c${i}`, label: h }));
      const rows = resultRows().map((o) => Object.fromEntries([...header.map((_, c) => o.r[c] ?? ''), o.x.status, o.x.id, o.x.action, o.x.error].map((v, i) => [`c${i}`, v])));
      downloadXlsx(`import_results_${stamp()}.xlsx`, cols, rows, 'Results');
    }
  });
  return {};
}
