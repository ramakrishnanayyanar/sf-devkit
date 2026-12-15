// Event Log Files: download the daily / hourly event logs (logins, API calls, reports, Apex...) as CSV.
import { $, esc, spinner, errorBox, empty, table, download, fmtDate } from '../util.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  root.innerHTML = `
    <div class="pane-head"><h2>📒 Event Log Files</h2><p class="sub">Salesforce keeps logs of logins, API calls, report exports, Apex runs and more (Event Monitoring). Every org has Login, Logout, API Total Usage and a few others for 1 day; the full set needs the Event Monitoring licence. Download any file as CSV.</p></div>
    <div class="toolbar"><select data-el="type" class="input"><option value="">All event types</option></select>
      <select data-el="days" class="input"><option value="1">Last day</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option></select>
      <button class="btn" data-a="refresh">⟳ Refresh</button></div>
    <div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function refresh() {
    const days = Number(el('days').value) || 7;
    try {
      const r = await conn.query(`SELECT Id, EventType, LogDate, LogFileLength, Interval, Sequence FROM EventLogFile WHERE LogDate = LAST_N_DAYS:${days} ORDER BY LogDate DESC, EventType LIMIT 2000`);
      rows = r.records;
      const types = [...new Set(rows.map((x) => x.EventType))].sort();
      const cur = el('type').value;
      el('type').innerHTML = '<option value="">All event types</option>' + types.map((t) => `<option ${t === cur ? 'selected' : ''}>${esc(t)}</option>`).join('');
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }
  function draw() {
    const t = el('type').value;
    const list = rows.filter((x) => !t || x.EventType === t);
    el('out').innerHTML = list.length ? table([
      { key: 'EventType', label: 'Event type' },
      { key: 'LogDate', label: 'Date', cls: 'nowrap', render: (x) => esc(fmtDate(x.LogDate)) },
      { key: 'Interval', label: 'Interval' },
      { key: 'LogFileLength', label: 'Size', render: (x) => `${Math.max(1, Math.round((x.LogFileLength || 0) / 1024)).toLocaleString()} KB` },
      { key: 'a', label: '', render: (x) => `<button class="btn sm" data-dl="${esc(x.Id)}" data-n="${esc(`${x.EventType}_${String(x.LogDate).slice(0, 10)}${x.Interval === 'Hourly' ? `_${x.Sequence}` : ''}`)}">⬇ CSV</button>` },
    ], list) : empty(rows.length ? 'No files of this type.' : 'No event log files in this period. Without the Event Monitoring licence only some types are kept, for one day.');
  }
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="type"]')) draw(); if (e.target.matches('[data-el="days"]')) refresh(); });
  root.addEventListener('click', async (e) => {
    const d = e.target.closest('[data-dl]');
    if (d) {
      if (!/^0AT[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(d.dataset.dl)) return;
      d.disabled = true; d.textContent = '⏳';
      try { const csv = await conn.rest(`/sobjects/EventLogFile/${d.dataset.dl}/LogFile`, { text: true }); download(`${d.dataset.n.replace(/[^\w.-]/g, '_')}.csv`, csv, 'text/csv'); } catch (er) { el('out').insertAdjacentHTML('afterbegin', errorBox(er)); }
      d.disabled = false; d.textContent = '⬇ CSV';
      return;
    }
    if (e.target.closest('[data-a="refresh"]')) refresh();
  });
  refresh();
  return {};
}
