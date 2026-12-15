import { $, esc, fmtDate, spinner, errorBox, empty, table, download, toast, debounce } from '../util.js';
import { renderAnalysis } from '../loganalyzer.js';
import { userPicker } from '../userpick.js';
import { confirmWrite } from '../guard.js';

/** Renders a debug log body with filters into `el`. */
export function renderLog(el, body, filename, debugOnlyDefault = false, onFlow = null) {
  const lines = String(body || '').split('\n');
  const flowNames = onFlow ? [...new Set([...String(body || '').matchAll(/\|FLOW_START_INTERVIEW_BEGIN\|[^|]*\|([^\r\n|]+)/g)].map((m) => m[1].trim()))] : [];
  el.innerHTML = `
    <div class="log-box">
      <div class="toolbar">
        <b>Debug log</b> <span class="muted">${lines.length.toLocaleString()} lines</span>
        <span class="seg"><button class="btn sm ${debugOnlyDefault ? '' : 'primary'}" data-view="an">📊 Analysis</button><button class="btn sm ${debugOnlyDefault ? 'primary' : ''}" data-view="raw">📄 Raw log</button></span>
        <span data-l="rawtools" ${debugOnlyDefault ? '' : 'hidden'}>
        <label class="chk"><input type="checkbox" data-l="debug" ${debugOnlyDefault ? 'checked' : ''}> USER_DEBUG only</label>
        <label class="chk"><input type="checkbox" data-l="err"> Errors / exceptions</label>
        <label class="chk"><input type="checkbox" data-l="soql"> SOQL / DML</label>
        <input class="input sm" placeholder="Search…" data-l="q"></span>
        <span class="grow"></span>
        ${flowNames.slice(0, 6).map((f) => `<button class="btn sm" data-flow="${esc(f)}" title="Show the path this run took in the Flow Visualizer">🌊 ${esc(f)}</button>`).join('')}
        <button class="btn sm" data-l="dl">⬇ Download</button>
      </div>
      <div data-l="an" ${debugOnlyDefault ? 'hidden' : ''}></div>
      <pre class="log" data-l="body" ${debugOnlyDefault ? 'hidden' : ''}></pre>
    </div>`;
  const pre = $('[data-l="body"]', el);
  const v = (k) => $(`[data-l="${k}"]`, el);
  const draw = () => {
    const q = v('q').value.toLowerCase();
    const want = [];
    if (v('debug').checked) want.push(/\|USER_DEBUG\|/);
    if (v('err').checked) want.push(/EXCEPTION|FATAL_ERROR|\|ERROR\|/);
    if (v('soql').checked) want.push(/SOQL_EXECUTE|DML_BEGIN/);
    const shown = lines.filter((l) => (!want.length || want.some((re) => re.test(l))) && (!q || l.toLowerCase().includes(q)));
    pre.innerHTML = shown.slice(0, 20000).map((l) => {
      const cls = /EXCEPTION|FATAL_ERROR/.test(l) ? 'l-err' : /\|USER_DEBUG\|/.test(l) ? 'l-dbg' : /SOQL_EXECUTE|DML_BEGIN/.test(l) ? 'l-soql' : '';
      return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
    }).join('\n') || '<span class="muted">No matching lines.</span>';
  };
  let analysed = false;
  const show = (view) => {
    const an = view === 'an';
    v('an').hidden = !an; pre.hidden = an; v('rawtools').hidden = an;
    el.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('primary', b.dataset.view === view));
    if (an && !analysed) { analysed = true; try { renderAnalysis(v('an'), body); } catch (e) { v('an').innerHTML = `<div class="error">Could not analyse this log: ${esc(e.message)}</div>`; } }
  };
  el.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  if (!debugOnlyDefault) show('an');
  el.onchange = draw;
  v('q').addEventListener('input', debounce(draw, 200));
  v('dl').addEventListener('click', () => download(filename, body, 'text/plain'));
  el.querySelectorAll('[data-flow]').forEach((b) => b.addEventListener('click', () => onFlow(b.dataset.flow)));
  draw();
}

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📜 Debug Logs</h2><p class="sub">Click a log to open it.</p></div>
    <div class="toolbar">
      <label class="chk"><input type="checkbox" data-el="mine" checked> Only my logs</label>
      <button class="btn" data-a="refresh">⟳ Refresh</button>
      <button class="btn" data-a="trace">🐞 Enable my debug logs (1 hr)</button>
      <span class="grow"></span>
      <button class="btn danger" data-a="delmine">🗑 Delete my logs</button>
    </div>
    <div class="toolbar">
      <b>Debug logs for another user</b>
      <input class="input" data-el="tu" list="traceUsers" placeholder="Type a user's name…" autocomplete="off"><datalist id="traceUsers"></datalist>
      <select class="input" data-el="tmin" title="Salesforce allows at most 24 hours"><option value="30">30 min</option><option value="60" selected>1 hour</option><option value="240">4 hours</option><option value="720">12 hours</option><option value="1440">24 hours</option></select>
      <button class="btn" data-a="traceuser">🐞 Enable</button>
    </div>
    <div data-el="flags"></div>
    <div data-el="list"></div>
    <div data-el="view"></div>`;
  const list = $('[data-el="list"]', root);
  const view = $('[data-el="view"]', root);
  const mine = $('[data-el="mine"]', root);
  const flagsEl = $('[data-el="flags"]', root);
  const tracePick = userPicker($('[data-el="tu"]', root), $('#traceUsers', root), conn, { activeOnly: true });
  let recs = [];

  // Active trace flags (who is being logged now), with a Stop button.
  async function loadFlags() {
    try {
      const flags = (await conn.query(`SELECT Id, TracedEntityId, LogType, ExpirationDate FROM TraceFlag WHERE ExpirationDate > ${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')} ORDER BY ExpirationDate DESC`, { tooling: true })).records;
      if (!flags.length) { flagsEl.innerHTML = ''; return; }
      const userIds = flags.map((f) => f.TracedEntityId).filter((id) => /^005/.test(id));
      const names = {};
      if (userIds.length) (await conn.query(`SELECT Id, Name FROM User WHERE Id IN (${userIds.map((id) => `'${id.replace(/\W/g, '')}'`).join(',')})`)).records.forEach((u) => { names[u.Id] = u.Name; });
      flagsEl.innerHTML = `<details open><summary>🟢 Debug logs being recorded now (${flags.length})</summary>${table([
        { key: 'w', label: 'For', render: (f) => esc(names[f.TracedEntityId] || f.TracedEntityId) + (f.TracedEntityId === conn.user?.Id ? ' <span class="badge muted">you</span>' : '') },
        { key: 'LogType', label: 'Type' },
        { key: 'ExpirationDate', label: 'Until', render: (f) => esc(fmtDate(f.ExpirationDate)) },
        { key: 'x', label: '', render: (f) => `<button class="btn sm ghost" data-stopflag="${esc(f.Id)}">■ Stop</button>` },
      ], flags)}</details>`;
    } catch (e) { flagsEl.innerHTML = ''; } // needs View Setup; the list is optional
  }

  async function refresh() {
    list.innerHTML = spinner('Loading logs…');
    try {
      const where = mine.checked && conn.user ? `WHERE LogUserId = '${conn.user.Id}'` : '';
      recs = (await conn.query(`SELECT Id, LogUser.Name, Operation, Request, Status, LogLength, StartTime, DurationMilliseconds FROM ApexLog ${where} ORDER BY StartTime DESC LIMIT 100`, { tooling: true })).records;
      if (!recs.length) { list.innerHTML = empty('No logs. Click "Enable my debug logs", then do something in Salesforce.'); return; }
      list.innerHTML = table([
        { key: 'StartTime', label: 'Time', render: (r) => esc(fmtDate(r.StartTime)) },
        { key: 'u', label: 'User', render: (r) => esc(r.LogUser?.Name || '') },
        { key: 'Operation', label: 'Operation' },
        { key: 'Status', label: 'Status', render: (r) => r.Status === 'Success' ? esc(r.Status) : `<span class="err-n">${esc(r.Status)}</span>` },
        { key: 'DurationMilliseconds', label: 'ms' },
        { key: 'LogLength', label: 'Size', render: (r) => `${Math.round((r.LogLength || 0) / 1024)} KB` },
      ], recs, { rowAttrs: (r) => `class="clickable" data-log="${esc(r.Id)}"` });
    } catch (e) { list.innerHTML = errorBox(e); }
  }

  async function open(id) {
    view.innerHTML = spinner('Loading log…');
    try {
      const body = await conn.logBody(id);
      renderLog(view, body, `${id}.log`, false, (flow) => ctx.go('flowviz', { log: body, flow }));
      view.scrollIntoView({ behavior: 'smooth' });
    } catch (e) { view.innerHTML = errorBox(e); }
  }

  async function deleteMine() {
    if (!conn.user) return;
    const ids = (await conn.query(`SELECT Id FROM ApexLog WHERE LogUserId = '${conn.user.Id}'`, { tooling: true, max: 2000 })).records.map((r) => r.Id);
    if (!ids.length) { toast('No logs to delete', 'info'); return; }
    if (!confirm(`Delete ${ids.length} of your debug logs?`)) return;
    let done = 0;
    for (let i = 0; i < ids.length; i += 10) {
      await Promise.all(ids.slice(i, i + 10).map((id) => conn.tooling(`/sobjects/ApexLog/${id}`, { method: 'DELETE' }).then(() => done++).catch(() => {})));
    }
    toast(`Deleted ${done} logs`, 'ok');
    view.innerHTML = '';
    refresh();
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (a) {
      if (a.dataset.a === 'refresh') refresh();
      if (a.dataset.a === 'delmine') deleteMine().catch((err) => toast(err.message, 'bad'));
      if (a.dataset.a === 'trace') {
        try { const r = await conn.ensureTraceFlag(60); toast(`Debug logs on until ${r.expires.toLocaleTimeString()}`, 'ok'); loadFlags(); } catch (err) { toast(err.message, 'bad'); }
      }
      if (a.dataset.a === 'traceuser') {
        const u = tracePick.get();
        if (!u) { toast('Pick a user from the list.', 'warn'); return; }
        // Another user's logs can hold their record data: production asks for the org name.
        if (u.Id !== conn.user?.Id && !(await confirmWrite(conn, `Record debug logs for ${u.Name}? Their logs can show the data they work with.`))) return;
        try {
          const r = await conn.ensureTraceFlag(Number($('[data-el="tmin"]', root).value), u.Id);
          toast(`Debug logs on for ${u.Name} until ${r.expires.toLocaleString()}. Untick "Only my logs" to see them.`, 'ok');
          loadFlags();
        } catch (err) { toast(err.message, 'bad'); }
      }
      return;
    }
    const stop = e.target.closest('[data-stopflag]');
    if (stop) {
      if (!confirm('Stop recording debug logs for this one? Logs already recorded stay.')) return;
      try { await conn.tooling(`/sobjects/TraceFlag/${stop.dataset.stopflag.replace(/\W/g, '')}`, { method: 'DELETE' }); toast('Stopped', 'ok'); loadFlags(); } catch (err) { toast(err.message, 'bad'); }
      return;
    }
    const row = e.target.closest('[data-log]');
    if (row) open(row.dataset.log);
  });
  mine.addEventListener('change', refresh);
  refresh();
  loadFlags();
  return {};
}
