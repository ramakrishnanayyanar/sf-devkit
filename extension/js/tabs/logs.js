import { $, esc, fmtDate, spinner, errorBox, empty, table, download, toast, debounce, modal } from '../util.js';
import { replaySteps, unitClass } from '../more.js';
import { ENTITY_TYPES, CATEGORIES, CAT_LABEL, LEVELS, DEFAULT_LEVEL, traceFlagBody } from '../traceflag.js';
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
      <pre class="log" data-l="body" ${debugOnlyDefault ? '' : 'hidden'}></pre>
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
      <label class="chk" title="Checks for new logs every 5 seconds while this page is open"><input type="checkbox" data-el="live"> 🔴 Live</label>
      <label class="chk" title="Open each new log as it arrives"><input type="checkbox" data-el="autoopen"> Open new logs</label>
      <label class="chk" title="Only logs whose request ended in an error"><input type="checkbox" data-el="errs"> ❌ Errors only</label>
      <button class="btn" data-a="trace">🐞 Enable my debug logs (1 hr)</button>
      <button class="btn" data-a="newflag" title="Trace a user, the Automated Process or Platform Integration user, or an Apex class or trigger, with the debug level you choose">＋ New trace flag</button>
      <span class="grow"></span>
      <button class="btn" data-a="delold" title="Debug logs count against the org's log storage. Deletes everyone's logs older than the days you choose.">🧹 Delete old logs…</button>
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
  let recs = []; let fresh = []; let liveT = 0;

  // Active trace flags (who is being logged now), with a Stop button.
  async function loadFlags() {
    try {
      const flags = (await conn.query(`SELECT Id, TracedEntityId, LogType, ExpirationDate FROM TraceFlag WHERE ExpirationDate > ${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')} ORDER BY ExpirationDate DESC`, { tooling: true })).records;
      if (!flags.length) { flagsEl.innerHTML = ''; return; }
      const userIds = flags.map((f) => f.TracedEntityId).filter((id) => /^005/.test(id));
      const names = {};
      if (userIds.length) (await conn.query(`SELECT Id, Name FROM User WHERE Id IN (${userIds.map((id) => `'${id.replace(/\W/g, '')}'`).join(',')})`)).records.forEach((u) => { names[u.Id] = u.Name; });
      for (const [pre, obj] of [['01p', 'ApexClass'], ['01q', 'ApexTrigger']]) {
        const ids = flags.map((f) => f.TracedEntityId).filter((id) => id.startsWith(pre));
        if (ids.length) (await conn.query(`SELECT Id, Name FROM ${obj} WHERE Id IN (${ids.map((id) => `'${id.replace(/\W/g, '')}'`).join(',')})`)).records.forEach((r) => { names[r.Id] = `${r.Name} (${obj === 'ApexClass' ? 'class' : 'trigger'})`; });
      }
      flagsEl.innerHTML = `<details open><summary>🟢 Debug logs being recorded now (${flags.length})</summary>${table([
        { key: 'w', label: 'For', render: (f) => esc(names[f.TracedEntityId] || f.TracedEntityId) + (f.TracedEntityId === conn.user?.Id ? ' <span class="badge muted">you</span>' : '') },
        { key: 'LogType', label: 'Type' },
        { key: 'ExpirationDate', label: 'Until', render: (f) => esc(fmtDate(f.ExpirationDate)) },
        { key: 'x', label: '', render: (f) => `<button class="btn sm ghost" data-stopflag="${esc(f.Id)}">■ Stop</button>` },
      ], flags)}</details>`;
    } catch (e) { flagsEl.innerHTML = ''; } // needs View Setup; the list is optional
  }

  async function refresh() {
    if (!recs.length) list.innerHTML = spinner('Loading logs…');
    try {
      const conds = [mine.checked && conn.user ? `LogUserId = '${conn.user.Id}'` : '', $('[data-el="errs"]', root).checked ? "Status != 'Success'" : ''].filter(Boolean);
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const before = new Set(recs.map((r) => r.Id));
      recs = (await conn.query(`SELECT Id, LogUser.Name, Operation, Request, Status, LogLength, StartTime, DurationMilliseconds FROM ApexLog ${where} ORDER BY StartTime DESC LIMIT 100`, { tooling: true })).records;
      fresh = before.size ? recs.filter((r) => !before.has(r.Id)).map((r) => r.Id) : [];
      if (fresh.length && $('[data-el="autoopen"]', root).checked) open(fresh[0]);
      if (!recs.length) { list.innerHTML = empty('No logs. Click "Enable my debug logs", then do something in Salesforce.'); return; }
      list.innerHTML = table([
        { key: 'StartTime', label: 'Time', render: (r) => esc(fmtDate(r.StartTime)) },
        { key: 'u', label: 'User', render: (r) => esc(r.LogUser?.Name || '') },
        { key: 'Operation', label: 'Operation' },
        { key: 'Status', label: 'Status', render: (r) => r.Status === 'Success' ? esc(r.Status) : `<span class="err-n">${esc(r.Status)}</span>` },
        { key: 'DurationMilliseconds', label: 'ms' },
        { key: 'LogLength', label: 'Size', render: (r) => `${Math.round((r.LogLength || 0) / 1024)} KB` },
      ], recs, { rowAttrs: (r) => `class="clickable${fresh.includes(r.Id) ? ' row-new' : ''}" data-log="${esc(r.Id)}"${fresh.includes(r.Id) ? ' style="background:rgba(46,160,67,.12)"' : ''}` });
    } catch (e) { list.innerHTML = errorBox(e); }
  }

  // 🔴 Live: refresh every 5 s while the box is ticked and this page is shown.
  const tick = () => { clearTimeout(liveT); if (!$('[data-el="live"]', root).checked) return; liveT = setTimeout(async () => { if (root.isConnected && !document.hidden && root.offsetParent) await refresh(); tick(); }, 5000); };
  root.addEventListener('change', (e) => {
    if (e.target.dataset.el === 'live') { if (e.target.checked) { refresh(); tick(); } else clearTimeout(liveT); }
    if (e.target.dataset.el === 'errs') refresh();
  });

  async function open(id) {
    view.innerHTML = spinner('Loading log…');
    try {
      const body = await conn.logBody(id);
      renderLog(view, body, `${id}.log`, false, (flow) => ctx.go('flowviz', { log: body, flow }));
      view.insertAdjacentHTML('afterbegin', '<div class="toolbar"><button class="btn sm primary" data-a="replay" title="Walk through the code line by line, with the variables at each step (like the Apex Replay Debugger)">⏯ Step through</button></div>');
      view.lastBody = body;
      view.scrollIntoView({ behavior: 'smooth' });
    } catch (e) { view.innerHTML = errorBox(e); }
  }

  // ⏯ Step through a log: each executed line with its code and the variables at that point.
  async function replay(body) {
    const steps = replaySteps(body);
    if (!steps.length) { toast('No steps in this log. Set Apex Code to FINER or FINEST (＋ New trace flag) and run again.', 'info'); return; }
    const bodies = new Map();
    const src = async (cls) => {
      if (!cls) return null;
      if (!bodies.has(cls)) bodies.set(cls, conn.query(`SELECT Body FROM ApexClass WHERE Name = '${cls.replace(/\W/g, '')}' LIMIT 1`).then((r) => (r.records[0]?.Body || '').split('\n')).catch(() => null));
      return bodies.get(cls);
    };
    const box = modal(`⏯ Step through (${steps.length} steps)`, `<div class="toolbar"><button class="btn sm" data-r="first">⏮</button><button class="btn sm" data-r="prev">◀ Back</button><button class="btn sm primary" data-r="next">Next ▶</button><button class="btn sm" data-r="last">⏭</button>
      <input type="range" min="0" max="${steps.length - 1}" value="0" data-r="pos" style="flex:1"><span class="muted mini" data-r="n"></span></div>
      <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px"><div><div class="muted mini" data-r="unit"></div><pre class="log" data-r="code" style="min-height:260px;max-height:55vh;overflow:auto"></pre></div>
      <div><b>Variables</b><div data-r="vars" style="max-height:55vh;overflow:auto"></div></div></div>`);
    let i = 0;
    const show = async () => {
      const st = steps[i];
      box.querySelector('[data-r="n"]').textContent = `Step ${i + 1} of ${steps.length} · line ${st.line}`;
      box.querySelector('[data-r="pos"]').value = i;
      box.querySelector('[data-r="unit"]').textContent = `${st.unit}${st.event !== 'STATEMENT_EXECUTE' ? ` · ${st.event} ${st.detail.slice(0, 160)}` : ''}`;
      const lines = await src(unitClass(st.unit));
      box.querySelector('[data-r="code"]').innerHTML = lines
        ? lines.map((l, k) => (k + 1 >= st.line - 6 && k + 1 <= st.line + 6 ? `<span${k + 1 === st.line ? ' style="background:rgba(11,92,171,.18);display:block;font-weight:600"' : ''}>${String(k + 1).padStart(4)}  ${esc(l)}</span>` : '')).filter(Boolean).join('\n')
        : `<span class="muted">Line ${st.line} of ${esc(st.unit)}${/anonymous/.test(st.unit) ? ' (your anonymous code)' : ' (trigger or managed code: source not shown)'}</span>`;
      const v = Object.entries(st.vars || {});
      box.querySelector('[data-r="vars"]').innerHTML = v.length ? `<table class="grid mini"><tbody>${v.map(([k, x]) => `<tr><td><b>${esc(k)}</b></td><td><code>${esc(String(x).slice(0, 300))}</code></td></tr>`).join('')}</tbody></table>` : '<span class="muted mini">No variables yet (needs Apex Code at FINEST).</span>';
    };
    box.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]')?.dataset.r;
      if (r === 'next') i = Math.min(i + 1, steps.length - 1); else if (r === 'prev') i = Math.max(i - 1, 0); else if (r === 'first') i = 0; else if (r === 'last') i = steps.length - 1; else return;
      show();
    });
    box.querySelector('[data-r="pos"]').addEventListener('input', (e) => { i = +e.target.value; show(); });
    box.tabIndex = -1; box.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { i = Math.min(i + 1, steps.length - 1); show(); } if (e.key === 'ArrowLeft') { i = Math.max(i - 1, 0); show(); } });
    show(); box.focus();
  }

  async function deleteMine(olderDays = 0) {
    if (!conn.user) return;
    // shortcut: 2,000 logs per click (the query cap here); click again for more
    const where = olderDays ? `StartTime < LAST_N_DAYS:${olderDays}` : `LogUserId = '${conn.user.Id}'`;
    const ids = (await conn.query(`SELECT Id FROM ApexLog WHERE ${where}`, { tooling: true, max: 2000 })).records.map((r) => r.Id);
    if (!ids.length) { toast(olderDays ? `No logs older than ${olderDays} days` : 'No logs to delete', 'info'); return; }
    if (olderDays ? !(await confirmWrite(conn, `Delete ${ids.length} debug log(s) older than ${olderDays} days, from all users?${ids.length === 2000 ? ' (2,000 at a time: click again for more)' : ''}`)) : !confirm(`Delete ${ids.length} of your debug logs?`)) return;
    let done = 0;
    for (let i = 0; i < ids.length; i += 10) {
      await Promise.all(ids.slice(i, i + 10).map((id) => conn.tooling(`/sobjects/ApexLog/${id}`, { method: 'DELETE' }).then(() => done++).catch(() => {})));
    }
    toast(`Deleted ${done} logs`, 'ok');
    view.innerHTML = '';
    refresh();
  }

  // ＋ New trace flag: the same choices as Setup > Debug Logs > New, in one dialog.
  async function newFlag() {
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date(); const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const body = modal('New trace flag', `
      <div class="form-grid">
        <label>Traced entity type <select class="input" data-n="type">${Object.entries(ENTITY_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label data-n="namebox">Traced entity name <input class="input" data-n="name" list="tfNames" autocomplete="off" placeholder="Type a user's name…"><datalist id="tfNames"></datalist></label>
        <label>Start <input class="input" type="datetime-local" data-n="start" value="${local}"></label>
        <label>For <select class="input" data-n="min"><option value="30">30 min</option><option value="60" selected>1 hour</option><option value="240">4 hours</option><option value="720">12 hours</option><option value="1440">24 hours (most allowed)</option></select></label>
        <label>Debug level <select class="input" data-n="level"><option value="">Loading…</option></select></label>
      </div>
      <div data-n="newlevel" hidden class="card">
        <div class="toolbar"><label>New debug level name <input class="input" data-n="lvname" value="SF_DevKit_Custom" placeholder="Letters, numbers, underscores"></label>
          <button class="btn sm" data-n="lvreset" title="Developer Console's levels">↺ Reset</button></div>
        <div class="form-grid">${CATEGORIES.map((c) => `<label>${CAT_LABEL[c] || c} <select class="input" data-cat="${c}">${LEVELS.map((l) => `<option${l === DEFAULT_LEVEL[c] ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`).join('')}</div>
      </div>
      <p class="muted mini" data-n="hint">Class and trigger flags only change the detail while that code runs; logs are still recorded only for users who are being traced.</p>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-n="save">💾 Save</button></div>`, { wide: false });
    const q = (n) => $(`[data-n="${n}"]`, body);
    const levelSel = q('level');
    try {
      const lv = (await conn.query('SELECT Id, DeveloperName, ApexCode, Database, Workflow FROM DebugLevel ORDER BY DeveloperName', { tooling: true })).records;
      levelSel.innerHTML = lv.map((l) => `<option value="${esc(l.Id)}"${l.DeveloperName === 'SF_DevKit' ? ' selected' : ''}>${esc(l.DeveloperName)} (Apex ${esc(l.ApexCode)}, DB ${esc(l.Database)}, Workflow ${esc(l.Workflow)})</option>`).join('') + '<option value="new">＋ New debug level…</option>';
      if (!lv.length) levelSel.value = 'new';
    } catch (e) { levelSel.innerHTML = '<option value="new">＋ New debug level…</option>'; }
    q('lvreset').onclick = () => body.querySelectorAll('[data-cat]').forEach((x) => { x.value = DEFAULT_LEVEL[x.dataset.cat]; });
    levelSel.onchange = () => { q('newlevel').hidden = levelSel.value !== 'new'; };
    levelSel.onchange();
    const users = userPicker(q('name'), $('#tfNames', body), conn, { activeOnly: true });
    let code = {};
    const onType = async () => {
      const t = q('type').value;
      q('namebox').hidden = t === 'auto' || t === 'integ';
      q('hint').hidden = !(t === 'cls' || t === 'trg');
      q('name').value = '';
      q('name').placeholder = t === 'user' ? "Type a user's name…" : `Type the ${t === 'cls' ? 'class' : 'trigger'} name…`;
      if (t === 'cls' || t === 'trg') {
        const obj = t === 'cls' ? 'ApexClass' : 'ApexTrigger';
        const r = await conn.query(`SELECT Id, Name FROM ${obj} WHERE NamespacePrefix = null ORDER BY Name`, { max: 5000 }).catch(() => ({ records: [] }));
        code = Object.fromEntries(r.records.map((x) => [x.Name, x.Id]));
        $('#tfNames', body).innerHTML = r.records.map((x) => `<option value="${esc(x.Name)}">`).join('');
      }
    };
    q('type').onchange = onType;
    q('save').onclick = async () => {
      const t = q('type').value; const btn = q('save');
      try {
        let entityId;
        if (t === 'user') entityId = users.get()?.Id;
        else if (t === 'cls' || t === 'trg') entityId = code[q('name').value.trim()];
        else {
          const ut = t === 'auto' ? 'AutomatedProcess' : 'CloudIntegrationUser';
          entityId = (await conn.query(`SELECT Id FROM User WHERE UserType = '${ut}' LIMIT 1`)).records[0]?.Id;
          if (!entityId) throw new Error(`This org has no ${ENTITY_TYPES[t]} user.`);
        }
        if (!entityId) throw new Error(t === 'user' ? 'Pick a user from the list.' : 'Pick a name from the list.');
        if (t !== 'cls' && t !== 'trg' && entityId !== conn.user?.Id && !(await confirmWrite(conn, `Record debug logs for ${ENTITY_TYPES[t]}${t === 'user' ? ` ${users.get().Name}` : ''}? Logs can show the data that runs through.`))) return;
        btn.disabled = true;
        let levelId = levelSel.value;
        if (levelId === 'new') {
          const name = q('lvname').value.trim();
          if (!/^[A-Za-z]\w{0,79}$/.test(name) || /__/.test(name) || /_$/.test(name)) throw new Error('Debug level name: letters, numbers and single underscores, starting with a letter and not ending with _.');
          const lvBody = { DeveloperName: name, MasterLabel: name };
          body.querySelectorAll('[data-cat]').forEach((s) => { lvBody[s.dataset.cat] = s.value; });
          levelId = (await conn.tooling('/sobjects/DebugLevel/', { method: 'POST', body: lvBody }).catch((err) => {
            if (!/DataAccess|Nba|Wave/i.test(err.message)) throw err;
            // An older org without these rows: save the rest.
            const { DataAccess, Nba, Wave, ...rest } = lvBody; // eslint-disable-line no-unused-vars
            return conn.tooling('/sobjects/DebugLevel/', { method: 'POST', body: rest });
          })).id;
        }
        const rec = traceFlagBody({ type: t, entityId, start: q('start').value, minutes: q('min').value, levelId, selfId: conn.user?.Id });
        // Salesforce allows one flag per entity and log type: update it instead of failing on the overlap.
        const old = (await conn.query(`SELECT Id FROM TraceFlag WHERE TracedEntityId = '${entityId}' AND LogType = '${rec.LogType}'`, { tooling: true })).records[0];
        if (old) await conn.tooling(`/sobjects/TraceFlag/${old.Id}`, { method: 'PATCH', body: { StartDate: rec.StartDate, ExpirationDate: rec.ExpirationDate, DebugLevelId: rec.DebugLevelId } });
        else await conn.tooling('/sobjects/TraceFlag/', { method: 'POST', body: rec });
        body.closest('.modal').remove();
        toast(`Trace flag ${old ? 'updated' : 'saved'}, until ${new Date(rec.ExpirationDate).toLocaleString()}`, 'ok');
        loadFlags();
      } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
    };
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (a) {
      if (a.dataset.a === 'refresh') refresh();
      if (a.dataset.a === 'newflag') newFlag().catch((err) => toast(err.message, 'bad'));
      if (a.dataset.a === 'replay' && view.lastBody) replay(view.lastBody);
      if (a.dataset.a === 'delmine') deleteMine().catch((err) => toast(err.message, 'bad'));
      if (a.dataset.a === 'delold') {
        const d = parseInt(prompt('Delete debug logs older than how many days? (all users)', '7'), 10);
        if (d > 0) deleteMine(d).catch((err) => toast(err.message, 'bad'));
      }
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
