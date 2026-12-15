// Bug Report: a screenshot of the Salesforce page plus everything a developer needs (org, user, profile,
// record, browser, error messages on the page, the latest debug log), ready to paste into Jira, Slack or email.
// Opened with Alt+Shift+B or "Report a bug" in the Ctrl+Shift+K navigator. Nothing is sent anywhere.
import { $, esc, fmtDate, spinner, errorBox, toast, copyText, stamp } from '../util.js';
import { writeZip } from '../zip.js';

/** The report as text. fmt: 'md' (Slack, GitHub, Teams) | 'jira' | 'plain' (email). Pure. */
export function formatReport(r, fmt = 'md') {
  const H = { md: (t) => `*${t}*`, jira: (t) => `h3. ${t}`, plain: (t) => `${t.toUpperCase()}` }[fmt];
  const B = { md: (t) => `**${t}**`, jira: (t) => `*${t}*`, plain: (t) => t }[fmt];
  const code = (t) => (fmt === 'jira' ? `{noformat}\n${t}\n{noformat}` : fmt === 'md' ? '```\n' + t + '\n```' : t);
  const hide = new Set(r.hide || []);
  const kv = (k, v) => (v && !hide.has(k) ? `${fmt === 'plain' ? '' : '- '}${B(k)}: ${v}` : '');
  const sec = (title, lines) => { const l = lines.filter(Boolean); return l.length ? [H(title), ...l, ''] : []; };
  const text = (t) => String(t || '').trim();
  return [
    fmt === 'md' ? `## 🐞 ${text(r.title) || 'Bug report'}` : fmt === 'jira' ? `h2. ${text(r.title) || 'Bug report'}` : text(r.title) || 'Bug report', '',
    ...(r.severity ? [`${B('Severity')}: ${r.severity}`, ''] : []),
    ...sec('Steps to reproduce', [text(r.steps)]),
    ...sec('Expected result', [text(r.expected)]),
    ...sec('Actual result', [text(r.actual)]),
    ...sec('Error messages on the page', (r.errors || []).map((e) => `${fmt === 'plain' ? '• ' : '- '}${e}`)),
    ...sec('Where', [kv('Page', r.url), kv('Page title', r.pageTitle), kv('Record', r.record), kv('Time', r.time)]),
    ...sec('Org', [kv('Org', r.org), kv('Org Id', r.orgId), kv('Type', r.orgType), kv('Instance', r.instance)]),
    ...sec('User', [kv('User', r.user), kv('Username', r.username), kv('Profile', r.profile), kv('Role', r.role)]),
    ...sec('Browser', [kv('Browser', r.browser), kv('Screen', r.viewport), kv('Language', r.lang), kv('Time zone', r.tz), kv('SF DevKit', r.devkit)]),
    ...(r.logExcerpt ? sec(`Debug log ${r.logName || ''}`, [code(r.logExcerpt)]) : []),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Errors and exceptions from a debug log, for the report. Pure. */
export function logExcerpt(body, max = 25) {
  const lines = String(body || '').split('\n').filter((l) => /FATAL_ERROR|EXCEPTION_THROWN|VALIDATION_FAIL|VALIDATION_ERROR|FLOW_ELEMENT_ERROR|USER_DEBUG.*\|ERROR\|/.test(l));
  return [...new Set(lines.map((l) => l.replace(/^\d\d:\d\d:\d\d\.\d+ \(\d+\)\|/, '').slice(0, 400)))].slice(0, max).join('\n');
}

function browserName(ua) {
  const m = ua.match(/Edg\/([\d.]+)/) || ua.match(/Chrome\/([\d.]+)/);
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return m ? `${/Edg\//.test(ua) ? 'Edge' : 'Chrome'} ${m[1].split('.')[0]}${os ? ` on ${os}` : ''}` : ua.slice(0, 80);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🐞 Bug Report</h2><p class="sub">On any Salesforce page press <b>Alt+Shift+B</b> (or Ctrl+Shift+K → "Report a bug"). You get a screenshot plus the org, user, profile, record, browser, error messages on the page and the latest debug log, ready to paste into Jira, Slack, Teams or email. Nothing is sent anywhere.</p></div>
    <div data-el="out">${spinner('Reading the report…')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let rep = null;
  let info = {};
  let logBody = '';

  async function init() {
    rep = (await chrome.storage.session.get('bugReport')).bugReport || null;
    if (!rep) rep = { page: {}, img: '', url: '', at: new Date().toISOString() }; // no capture yet: the form still works, with a pasted screenshot
    const p = rep.page || {};
    info = {
      url: rep.url, pageTitle: p.title, time: `${fmtDate(rep.at)} (${p.tz || Intl.DateTimeFormat().resolvedOptions().timeZone})`, errors: p.errors || [],
      browser: browserName(p.ua || navigator.userAgent), viewport: p.viewport, lang: p.lang || navigator.language, tz: p.tz, devkit: chrome.runtime.getManifest().version,
      org: conn.org?.Name || conn.host, orgId: conn.org?.Id, orgType: { prod: 'Production', sbx: 'Sandbox', dev: 'Developer Edition' }[conn.envKind], instance: conn.org?.InstanceName,
      user: conn.user?.Name, username: conn.user?.Username,
    };
    const sameOrg = !rep.host || rep.host.split('.')[0].replace(/--c$/, '').toLowerCase() === conn.host.split('.')[0].toLowerCase();
    if (!sameOrg) info.orgNote = `The page was in ${rep.host}, but DevKit is connected to ${conn.host}. Switch org (top left) for the right user and log details.`;
    try {
      if (conn.user?.Id && sameOrg) {
        const u = (await conn.query(`SELECT Profile.Name, UserRole.Name FROM User WHERE Id = '${conn.user.Id.replace(/\W/g, '')}'`)).records[0];
        info.profile = u?.Profile?.Name; info.role = u?.UserRole?.Name;
      }
      if (p.recordId && sameOrg) {
        const g = await conn.describeGlobal();
        const o = g.sobjects.find((x) => x.keyPrefix === p.recordId.slice(0, 3));
        info.record = `${o ? o.label : p.object || 'Record'} ${p.recordId}`;
        if (o) { try { const d = await conn.describe(o.name); const nf = d.fields.find((f) => f.nameField); if (nf) { const r = (await conn.query(`SELECT ${nf.name} FROM ${o.name} WHERE Id = '${p.recordId}'`)).records[0]; if (r) info.record = `${o.label}: ${r[nf.name]} (${p.recordId})`; } } catch (e) { /* no access */ } }
      }
    } catch (e) { /* details are best effort */ }
    let logs = [];
    try {
      if (conn.user?.Id && sameOrg) {
        const since = new Date(new Date(rep.at).getTime() - 15 * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        logs = (await conn.query(`SELECT Id, Operation, Status, StartTime, LogLength FROM ApexLog WHERE LogUserId = '${conn.user.Id.replace(/\W/g, '')}' AND StartTime >= ${since} ORDER BY StartTime DESC LIMIT 10`, { tooling: true })).records;
      }
    } catch (e) { /* needs View All Data or Manage Users; optional */ }
    draw(logs);
  }

  // ---------- form, screenshot markup, preview ----------
  const SEV = [['🔴 Blocker', 'Blocker: nobody can work'], ['🟠 High', 'High: a main flow is broken'], ['🟡 Medium', 'Medium: there is a workaround'], ['🟢 Low', 'Low: cosmetic']];
  const HIDEABLE = ['Page', 'Record', 'Org Id', 'Username', 'Profile', 'Role', 'Instance', 'Screen'];
  const hide = new Set();
  let severity = '';
  let shapes = []; // screenshot markup: {tool, x, y, w, h, pts}
  let tool = 'box';
  let baseImg = null;
  const DRAFT = 'bugReportDraft';

  function current() {
    return { ...info, title: el('title')?.value, steps: el('steps')?.value, expected: el('expected')?.value, actual: el('actual')?.value, severity, hide: [...hide], logExcerpt: el('uselog')?.checked ? info.logExcerpt : '', logName: info.logName };
  }
  const saveDraft = () => chrome.storage.session.set({ [DRAFT]: { at: rep.at, title: el('title').value, steps: el('steps').value, expected: el('expected').value, actual: el('actual').value, severity, hide: [...hide] } }).catch(() => {});

  function draw(logs) {
    const kv = (k, v) => (v ? `<div class="br-kv${hide.has(k) ? ' off' : ''}"><small class="muted">${esc(k)}</small><div>${esc(v)}</div>${HIDEABLE.includes(k) ? `<button class="link mini" data-hide="${esc(k)}" title="Leave this out of the report">${hide.has(k) ? '👁 Include' : '🙈 Hide'}</button>` : ''}</div>` : '');
    el('out').innerHTML = `
      ${info.orgNote ? `<div class="error-box">⚠️ ${esc(info.orgNote)}</div>` : ''}
      <div class="br-grid">
        <div class="br-card">
          <div class="br-h">📝 Describe the bug</div>
          <label class="br-f">Title <input class="input" data-el="title" placeholder="Short summary, e.g. Save fails on Opportunity with stage Closed Won"></label>
          <div class="br-f">Severity <div class="br-sev">${SEV.map(([l, t]) => `<button class="srch-chip${severity === l ? ' on' : ''}" data-sev="${esc(l)}" title="${esc(t)}">${l}</button>`).join('')}</div></div>
          <label class="br-f">Steps to reproduce <span class="grow"></span><button class="link mini" data-a="autosteps" title="Start the steps with the page you were on">✨ Start from this page</button>
            <textarea class="input" rows="5" data-el="steps" placeholder="1. Open …&#10;2. Click …&#10;3. …"></textarea></label>
          <div class="br-two">
            <label class="br-f">Expected result <textarea class="input" rows="3" data-el="expected" placeholder="What should happen"></textarea></label>
            <label class="br-f">Actual result <textarea class="input" rows="3" data-el="actual" placeholder="What happened instead">${esc((info.errors || []).join('\n'))}</textarea></label>
          </div>
        </div>
        <div class="br-card">
          <div class="br-h">📸 Screenshot <span class="grow"></span>
            <span class="br-tools" data-el="tools" ${rep.img ? '' : 'hidden'}>${[['box', '▭ Box'], ['arrow', '➜ Arrow'], ['pen', '✏️ Pen'], ['blur', '▦ Blur']].map(([k, l]) => `<button class="btn sm${k === tool ? ' on' : ''}" data-tool="${k}" title="${k === 'blur' ? 'Hide private data' : 'Mark the problem'}">${l}</button>`).join('')}<button class="btn sm ghost" data-a="undo" title="Undo">↶</button></span></div>
          <div class="br-shot" data-el="shot"></div>
          <div class="pkf"><label class="btn sm ghost">📁 Upload image<input type="file" accept="image/*" data-el="upl" hidden></label><span class="muted mini">or paste (Ctrl+V) or drop an image here</span></div>
        </div>
      </div>
      <div class="br-card">
        <div class="br-h">🔎 Details collected for you <span class="muted mini">Hide anything you don't want to share</span></div>
        <div class="br-kvs">${kv('Page', info.url)}${kv('Record', info.record)}${kv('Time', info.time)}${kv('Org', `${info.org || ''}${info.orgType ? ` (${info.orgType})` : ''}`)}${kv('Org Id', info.orgId)}${kv('Instance', info.instance)}
          ${kv('User', info.user)}${kv('Username', info.username)}${kv('Profile', info.profile)}${kv('Role', info.role)}${kv('Browser', info.browser)}${kv('Screen', info.viewport)}</div>
        ${(info.errors || []).length ? `<div class="br-errs"><b>⚠ Error messages seen on the page</b><ul>${info.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      </div>
      <div class="br-card">
        <div class="br-h">📜 Debug log <span class="muted mini">last 15 minutes</span> <span class="cnt">${logs.length}</span></div>
        ${logs.length ? `<div class="pkf"><select class="input sm" data-el="log">${logs.map((l) => `<option value="${esc(l.Id)}">${esc(fmtDate(l.StartTime))} · ${esc(l.Operation)} · ${esc(l.Status)} · ${Math.round(l.LogLength / 1024)} KB</option>`).join('')}</select>
          <label class="chk mini"><input type="checkbox" data-el="uselog" checked> Add its errors and exceptions to the report</label></div><pre class="code" data-el="logx" style="max-height:200px;overflow:auto">${spinner('Reading log…')}</pre>`
    : `<p class="muted mini">No debug log for you in the last 15 minutes. Turn on logs in 📜 Debug Logs, repeat the steps, then press Alt+Shift+B again.</p>`}
      </div>
      <div class="br-card">
        <div class="br-h">👀 Preview <span class="grow"></span><span class="br-fmt">${[['md', 'Slack / Teams'], ['jira', 'Jira'], ['plain', 'Email']].map(([k, l]) => `<button class="btn sm${k === 'md' ? ' on' : ''}" data-fmt="${k}">${l}</button>`).join('')}</span></div>
        <pre class="code br-prev" data-el="prev"></pre>
      </div>
      <div class="br-bar">
        <button class="btn primary" data-a="md" title="For Slack, Teams, GitHub">📋 Copy for Slack / Teams</button>
        <button class="btn" data-a="jira">📋 Copy for Jira</button>
        <button class="btn" data-a="plain">📋 Copy for email</button>
        <button class="btn" data-a="img" data-needimg>🖼 Copy screenshot</button>
        <button class="btn" data-a="zip" title="report.md, screenshot.png and the debug log in one zip">📦 Download all</button>
        <button class="btn" data-a="mail">✉ Email</button>
        <span class="grow"></span><button class="btn ghost" data-a="reset" title="Clear the form">🗑 Clear</button>
      </div>`;
    drawShot();
    if (logs.length) loadLog(logs[0].Id);
    chrome.storage.session.get(DRAFT).then((d) => {
      const v = d?.[DRAFT];
      if (v && v.at === rep.at) { ['title', 'steps', 'expected', 'actual'].forEach((k) => { if (v[k]) el(k).value = v[k]; }); severity = v.severity || ''; (v.hide || []).forEach((h) => hide.add(h)); refreshChips(); }
      preview();
    }).catch(() => preview());
  }

  let fmt = 'md';
  const preview = () => { const p = el('prev'); if (p) p.textContent = formatReport(current(), fmt); };
  function refreshChips() {
    root.querySelectorAll('[data-sev]').forEach((b) => b.classList.toggle('on', b.dataset.sev === severity));
    root.querySelectorAll('[data-hide]').forEach((b) => { const k = b.dataset.hide; b.closest('.br-kv').classList.toggle('off', hide.has(k)); b.textContent = hide.has(k) ? '👁 Include' : '🙈 Hide'; });
  }

  // ---------- screenshot with markup ----------
  async function drawShot() {
    const box = el('shot');
    root.querySelectorAll('[data-needimg]').forEach((b) => { b.disabled = !rep.img; });
    el('tools').hidden = !rep.img;
    if (!rep.img) { box.innerHTML = `<div class="br-drop">${rep.imgError ? `No screenshot (${esc(rep.imgError)}).<br>` : ''}📸 Press <b>Alt+Shift+B</b> on the Salesforce page to capture one,<br>or paste / drop / upload an image.</div>`; return; }
    baseImg = new Image(); baseImg.src = rep.img; await baseImg.decode();
    box.innerHTML = '<canvas data-el="cv" aria-label="Screenshot. Drag to draw a box, arrow, line or blur."></canvas>';
    const cv = el('cv'); cv.width = baseImg.naturalWidth; cv.height = baseImg.naturalHeight;
    paint();
    let cur = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; };
    cv.onpointerdown = (e) => { cv.setPointerCapture(e.pointerId); const p = pos(e); cur = { tool, x: p.x, y: p.y, w: 0, h: 0, pts: [p] }; shapes.push(cur); };
    cv.onpointermove = (e) => { if (!cur) return; const p = pos(e); cur.w = p.x - cur.x; cur.h = p.y - cur.y; cur.pts.push(p); paint(); };
    cv.onpointerup = () => { if (cur && Math.abs(cur.w) < 3 && Math.abs(cur.h) < 3 && cur.tool !== 'pen') shapes.pop(); cur = null; paint(); };
  }
  function paint() {
    const cv = el('cv'); if (!cv || !baseImg) return;
    const c = cv.getContext('2d');
    c.drawImage(baseImg, 0, 0);
    const lw = Math.max(3, cv.width / 400);
    for (const s of shapes) {
      const x = Math.min(s.x, s.x + s.w); const y = Math.min(s.y, s.y + s.h); const w = Math.abs(s.w); const h = Math.abs(s.h);
      c.strokeStyle = '#e8432d'; c.fillStyle = '#e8432d'; c.lineWidth = lw; c.lineCap = 'round'; c.lineJoin = 'round';
      if (s.tool === 'blur' && w > 2 && h > 2) { // pixelate: shrink and stretch back, so the text can't be read
        const k = Math.max(8, Math.round(Math.min(w, h) / 6));
        const t = document.createElement('canvas'); t.width = Math.max(1, Math.round(w / k)); t.height = Math.max(1, Math.round(h / k));
        t.getContext('2d').drawImage(cv, x, y, w, h, 0, 0, t.width, t.height);
        c.imageSmoothingEnabled = false; c.drawImage(t, 0, 0, t.width, t.height, x, y, w, h); c.imageSmoothingEnabled = true;
      } else if (s.tool === 'box') c.strokeRect(x, y, w, h);
      else if (s.tool === 'pen') { c.beginPath(); s.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.stroke(); }
      else if (s.tool === 'arrow') {
        const x2 = s.x + s.w; const y2 = s.y + s.h; const a = Math.atan2(s.h, s.w); const hl = lw * 5;
        c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(x2, y2); c.stroke();
        c.beginPath(); c.moveTo(x2, y2); c.lineTo(x2 - hl * Math.cos(a - 0.45), y2 - hl * Math.sin(a - 0.45)); c.lineTo(x2 - hl * Math.cos(a + 0.45), y2 - hl * Math.sin(a + 0.45)); c.closePath(); c.fill();
      }
    }
  }
  async function pngBlob() {
    if (el('cv')) return new Promise((r) => el('cv').toBlob(r, 'image/png'));
    throw new Error('No screenshot yet');
  }
  async function setImage(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
    if (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(url)) { toast('Use a PNG, JPEG, GIF or WebP image', 'bad'); return; }
    rep.img = url; shapes = []; drawShot();
  }

  async function loadLog(id) {
    try {
      logBody = await conn.logBody(id);
      info.logExcerpt = logExcerpt(logBody);
      info.logName = id;
      el('logx').textContent = info.logExcerpt || 'No errors or exceptions in this log.';
      preview();
    } catch (e) { el('logx').innerHTML = errorBox(e); }
  }

  root.addEventListener('click', async (e) => {
    const sv = e.target.closest('[data-sev]');
    if (sv) { severity = severity === sv.dataset.sev ? '' : sv.dataset.sev; refreshChips(); preview(); saveDraft(); return; }
    const hd = e.target.closest('[data-hide]');
    if (hd) { const k = hd.dataset.hide; if (hide.has(k)) hide.delete(k); else hide.add(k); refreshChips(); preview(); saveDraft(); return; }
    const tl = e.target.closest('[data-tool]');
    if (tl) { tool = tl.dataset.tool; root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b === tl)); return; }
    const fm = e.target.closest('[data-fmt]');
    if (fm) { fmt = fm.dataset.fmt; root.querySelectorAll('[data-fmt]').forEach((b) => b.classList.toggle('on', b === fm)); preview(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    try {
      if (['md', 'jira', 'plain'].includes(a)) await copyText(formatReport(current(), a));
      if (a === 'img') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': await pngBlob() })]); toast('Screenshot copied: paste it into Jira, Slack or email', 'ok'); }
      if (a === 'undo') { shapes.pop(); paint(); }
      if (a === 'autosteps') { const st = el('steps'); st.value = `1. Open ${info.pageTitle || 'the page'}${info.url ? ` (${info.url})` : ''}\n2. \n3. `; st.focus(); preview(); saveDraft(); }
      if (a === 'zip') {
        const files = [{ name: 'report.md', data: formatReport(current(), 'md') }];
        if (el('cv')) files.push({ name: 'screenshot.png', data: new Uint8Array(await (await pngBlob()).arrayBuffer()) });
        if (logBody && el('uselog')?.checked) files.push({ name: `debug-log-${info.logName}.log`, data: logBody });
        const u = URL.createObjectURL(writeZip(files)); const l = document.createElement('a'); l.href = u; l.download = `bug-report-${stamp()}.zip`; l.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
      }
      if (a === 'reset') { ['title', 'steps', 'expected', 'actual'].forEach((k) => { el(k).value = ''; }); severity = ''; hide.clear(); shapes = []; paint(); refreshChips(); preview(); chrome.storage.session.remove(DRAFT).catch(() => {}); }
      if (a === 'mail') {
        const body = formatReport(current(), 'plain');
        const href = `mailto:?subject=${encodeURIComponent(`Bug: ${current().title || info.pageTitle || 'Salesforce'}`)}&body=${encodeURIComponent(body.slice(0, 1800))}`;
        await copyText(body); window.open(href, '_blank', 'noopener'); toast('Report copied too: paste the screenshot into the email', 'info');
      }
    } catch (er) { toast(er.message, 'bad'); }
  });
  root.addEventListener('input', (e) => { if (e.target.closest('.br-card textarea, .br-card input[data-el="title"]')) { preview(); saveDraft(); } });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="log"]')) loadLog(e.target.value);
    if (e.target.matches('[data-el="uselog"]')) preview();
    if (e.target.matches('[data-el="upl"]')) { setImage(e.target.files[0]); e.target.value = ''; }
  });
  root.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f && rep) { e.preventDefault(); setImage(f); }
  });
  root.addEventListener('dragover', (e) => { if (e.target.closest('.br-shot')) e.preventDefault(); });
  root.addEventListener('drop', (e) => { if (!e.target.closest('.br-shot')) return; e.preventDefault(); setImage(e.dataTransfer.files[0]); });
  init().catch((e) => { el('out').innerHTML = errorBox(e); });
  return {};
}
