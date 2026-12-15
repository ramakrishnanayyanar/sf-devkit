export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
export function isIdColumn(col, v) {
  return typeof v === 'string' && (col === 'Id' || /Id$/.test(col)) && ID_RE.test(v) && /\d/.test(v);
}

/** Flattens nested relationship objects: {Owner:{Name:'x'}} -> {'Owner.Name':'x'} */
export function flattenRecord(rec, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(rec || {})) {
    if (k === 'attributes') continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ('records' in v && 'totalSize' in v) out[key] = `[${v.totalSize} records]`;
      else flattenRecord(v, key, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** Union of keys in first-seen order, dropping parent keys that also have children. */
export function columnsOf(rows) {
  const seen = new Set();
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
  return cols.filter((c) => !cols.some((o) => o.startsWith(c + '.')));
}

/** Stops Excel from running text that starts like a formula (CSV injection). Real numbers stay as they are. */
export function safeCell(v) {
  const s = String(v ?? '');
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d[\d.,eE+-]*$/.test(s) ? "'" + s : s;
}

export function toCSV(columns, rows) {
  const cell = (v) => {
    if (v == null) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : safeCell(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => cell(typeof c === 'string' ? c : c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => cell(typeof c === 'string' ? r[c] : (c.csv ? c.csv(r) : r[c.key]))).join(','));
  return '﻿' + [head, ...body].join('\r\n');
}

export function download(filename, content, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export async function copyText(text) {
  await navigator.clipboard.writeText(text);
  toast('Copied to clipboard', 'ok');
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

export function fmtDate(v) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return String(v);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function fmtDuration(ms) {
  if (ms == null || isNaN(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function pct(n, d) {
  if (!d) return null;
  return Math.round((n / d) * 1000) / 10;
}

export function statusBadge(status) {
  const s = String(status || '');
  const cls = /^Succeeded$/i.test(s) ? 'ok'
    : /Partial/i.test(s) ? 'warn'
      : /Failed|Error/i.test(s) ? 'bad'
        : /InProgress|Pending|Canceling|Queued|Processing/i.test(s) ? 'info'
          : 'muted';
  return `<span class="badge ${cls}">${esc(s || '—')}</span>`;
}

export function bar(percent) {
  if (percent == null) return '';
  const cls = percent >= 90 ? 'ok' : percent >= 75 ? 'warn' : 'bad';
  return `<div class="bar ${cls}"><span style="width:${Math.min(100, Math.max(0, percent))}%"></span></div>`;
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Skeleton rows under the message: the page feels quicker than a lone spinner. Screen readers hear only the message.
export const spinner = (msg = 'Loading…') => `<div class="loading" role="status"><span class="spin"></span>${esc(msg)}</div><div class="skel" aria-hidden="true"><i></i><i></i><i></i><i></i></div>`;
// "Try this" hints for common Salesforce errors. Pure; tested in Node.
const HINTS = [
  [/INVALID_SESSION_ID|Session expired|session is invalid/i, 'Your Salesforce session ended. Open the org in a browser tab, log in again, then click ⟳ next to the org name.'],
  [/MALFORMED_QUERY|unexpected token|expecting a/i, 'Check the SOQL: commas between fields, quotes around text values, and the object name after FROM.'],
  [/INVALID_FIELD|No such column/i, 'A field name is wrong or hidden from you. Check the API name (custom fields end in __c) and the field-level security of your profile.'],
  [/INVALID_TYPE|sObject type .* is not supported/i, 'The object name is wrong, or your user cannot see that object.'],
  [/INSUFFICIENT_ACCESS|insufficient access|INSUFFICIENT_PRIVILEGES/i, 'Your user lacks a permission for this. Ask an admin, or check with 🛡 Permissions which permission set grants it.'],
  [/REQUEST_LIMIT_EXCEEDED|TotalRequests Limit/i, 'The org used up its daily API calls. See 📊 Org Limits; the count resets over 24 hours.'],
  [/QUERY_TIMEOUT|took too long|Your query request was running for too long/i, 'Filter on an indexed field (Id, Name, CreatedDate, an External Id) or ask for fewer rows.'],
  [/can ?not be aggregated|does not support aggregate|not supported for aggregate|cannot be grouped|COUNT\(/i, 'This field type cannot be counted with SOQL (for example long text or encrypted fields). It is skipped.'],
  [/Network error|Failed to fetch|NetworkError/i, 'The org could not be reached. Check your internet or VPN, and that you are still logged in to the org.'],
  [/UNABLE_TO_LOCK_ROW|ENTITY_IS_LOCKED/i, 'Another process is updating the same record. Wait a moment and try again.'],
  [/FIELD_CUSTOM_VALIDATION_EXCEPTION/i, 'A validation rule blocked the change. The message after the code says which rule.'],
  [/REQUIRED_FIELD_MISSING/i, 'A required field is empty. Fill it in, or include it in the import mapping.'],
  [/STRING_TOO_LONG/i, 'A value is longer than the field allows. Shorten it or check the field length in 🗂 Object & Field Explorer.'],
  [/DUPLICATE_VALUE/i, 'A unique or External Id field already has this value on another record.'],
  [/URI Too Long|414|431|Request Header Fields Too Large/i, 'The request is too long. Pick fewer fields or a shorter filter.'],
  [/API_DISABLED_FOR_ORG|API is not enabled/i, 'This org or user has no API access (the "API Enabled" permission is needed).'],
];
/** Sort key for a cell: numbers (1,234 / 85% / 120 ms) as numbers, empty cells last. Pure. */
export function cellKey(text) {
  const s = String(text || '').trim();
  if (!s || s === '—' || s === 'null') return null;
  const n = s.replace(/,/g, '').replace(/\s*(%|ms|s|KB|MB)$/i, '');
  return /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : s.toLowerCase();
}

export function errorHint(msg) { const s = String(msg || ''); const h = HINTS.find(([re]) => re.test(s)); return h ? h[1] : ''; }
export const errorBox = (e) => {
  const msg = String(e && e.message ? e.message : e);
  const hint = errorHint(msg);
  return `<div class="error-box"><div class="emsg">⚠️ ${esc(msg)}</div>${hint ? `<div class="ehint">💡 Try this: ${esc(hint)}</div>` : ''}<button class="btn sm ghost" data-copyerr title="Copy the error text">📋 Copy error</button></div>`;
};
export const empty = (msg, icon = '🗂️') => `<div class="empty"><div class="empty-ico" aria-hidden="true">${icon}</div>${esc(msg)}</div>`;

export async function load(key, def) {
  const o = await chrome.storage.local.get(key);
  return o[key] ?? def;
}
export async function save(key, val) {
  await chrome.storage.local.set({ [key]: val });
}

export function toast(msg, type = 'info') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.classList.add('hide'), 3000);
  setTimeout(() => t.remove(), 3500);
}

/**
 * Renders a data table. columns: [{key,label,render?(row)->html, cls?}]
 * rows: plain objects. Returns HTML string.
 */
export function table(columns, rows, { maxRows = 2000, rowAttrs, host } = {}) {
  const shown = rows.slice(0, maxRows);
  const head = columns.map((c) => `<th>${esc(c.label ?? c.key)}${c.head || ''}<span class="col-rs" aria-hidden="true"></span></th>`).join('');
  const body = shown.map((r, i) => {
    const attrs = rowAttrs ? rowAttrs(r, i) : '';
    const tds = columns.map((c) => {
      if (c.render) return `<td class="${c.cls || ''}">${c.render(r, i)}</td>`;
      return `<td class="${c.cls || ''}">${cellHtml(c.key, r[c.key], host)}</td>`;
    }).join('');
    return `<tr ${attrs}>${tds}</tr>`;
  }).join('');
  const more = rows.length > maxRows
    ? `<div class="note">Showing first ${maxRows.toLocaleString()} of ${rows.length.toLocaleString()} rows. Export CSV to get all rows.</div>` : '';
  // A filter box for longer tables; app.js shows it only when the screen has no filter of its own.
  const filter = rows.length > 10 ? `<div class="tfilter-wrap" hidden><input class="input sm tfilter" placeholder="Filter these ${Math.min(rows.length, maxRows).toLocaleString()} rows…"></div>` : '';
  // Column picker and row density for wider tables (handled in app.js for every table).
  const tools = columns.length > 4 && rows.length ? '<div class="tbl-tools"><button class="btn sm ghost" data-tcols title="Show or hide columns">▥ Columns</button><button class="btn sm ghost" data-tdense title="Compact or comfortable rows">↕ Density</button></div>' : '';
  return `${filter}${tools}<div class="table-wrap"><table class="grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
}

export function cellHtml(col, v, host) {
  if (v == null) return '<span class="null">null</span>';
  if (typeof v === 'boolean') return v ? '<span class="t">true</span>' : '<span class="f">false</span>';
  if (host && isIdColumn(col, v)) return `<a class="idlink" data-id="${esc(v)}" href="https://${esc(host)}/${esc(v)}" target="_blank" rel="noopener">${esc(v)}</a>`;
  if (typeof v === 'object') return `<code>${esc(JSON.stringify(v))}</code>`;
  return esc(v);
}

/** Simple modal dialog. Returns the body element. */
export function modal(title, html, { wide = true, stack = false } = {}) {
  // stack: open on top of the current box (a confirm asked from inside a dialog) instead of replacing it.
  if (!stack) document.querySelectorAll('.modal').forEach((m) => m.remove());
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="modal-box ${wide ? 'wide' : ''}"><div class="modal-head"><b>${esc(title)}</b><button class="btn sm ghost" data-close>✕</button></div><div class="modal-body">${html}</div></div>`;
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.remove(); });
  document.addEventListener('keydown', function onEsc(e) { if (e.key === 'Escape') { m.remove(); document.removeEventListener('keydown', onEsc); } });
  document.body.appendChild(m);
  return m.querySelector('.modal-body');
}

/** Very small markdown renderer for AI answers: code blocks, inline code, bold, lists, paragraphs. */
export function mdLite(text) {
  const parts = String(text || '').split(/```(\w*)\n?([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < parts.length; i += 3) {
    const prose = esc(parts[i])
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/^#{1,4}\s*(.+)$/gm, '<h4>$1</h4>')
      .replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>')
      .replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, '<ul>$1</ul>')
      .split(/\n{2,}/).map((p) => (p.trim() ? (/^<(h4|ul)/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`) : '')).join('');
    html += prose;
    if (i + 2 < parts.length) {
      html += `<div class="codeblock"><div class="cb-head"><span>${esc(parts[i + 1] || 'code')}</span><button class="btn sm ghost" data-copycode>Copy</button></div><pre class="msg">${esc(parts[i + 2])}</pre></div>`;
    }
  }
  return html;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-copycode]');
    if (b) copyText(b.closest('.codeblock').querySelector('pre').textContent);
  });
}
