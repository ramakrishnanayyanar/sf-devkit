import { attachSuggest } from '../suggest.js';
import { $, esc, spinner, errorBox, load, save, toast } from '../util.js';
import { explainHtml } from '../explainer.js';
import { renderLog } from './logs.js';
import { confirmWrite } from '../guard.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>⚡ Execute Anonymous Apex</h2>
      <p class="sub">Runs in the selected org as you. Ctrl/⌘ + Enter to execute. Code suggestions as you type (Ctrl + Space). ⚠️ DML here changes real data — be careful in production.</p></div>
    <textarea class="code" rows="12" spellcheck="false" data-el="code"></textarea>
    <div class="toolbar">
      <button class="btn primary" data-a="exec">▶ Execute</button>
      <label class="chk"><input type="checkbox" data-el="withlog" checked> Capture debug log</label>
      <span class="grow"></span>
      <span class="muted" data-el="env"></span>
    </div>
    <div data-el="result"></div>
    <div data-el="log"></div>`;
  const code = $('[data-el="code"]', root);
  const result = $('[data-el="result"]', root);
  const logEl = $('[data-el="log"]', root);
  const withLog = $('[data-el="withlog"]', root);
  $('[data-el="env"]', root).textContent = conn.org ? `${({ sbx: 'Sandbox', dev: 'Developer Edition', prod: 'PRODUCTION' })[conn.envKind]} · ${conn.org.Name}` : '';

  load('apexLast', "System.debug('Hello from SF DevKit: ' + UserInfo.getUserName());").then((v) => { code.value = v; });

  async function exec() {
    const body = code.value;
    if (!body.trim()) return;
    if (conn.isProduction && /\b(insert|update|delete|upsert|undelete|merge|Database\.)/i.test(body)
      && !(await confirmWrite(conn, 'This looks like it changes data in PRODUCTION. Run anyway?'))) return;
    save('apexLast', body);
    result.innerHTML = spinner('Executing…');
    logEl.innerHTML = '';
    const started = new Date(Date.now() - 5000);
    try {
      if (withLog.checked) {
        try { await conn.ensureTraceFlag(30); } catch (e) { toast('Could not enable debug log: ' + e.message, 'bad'); }
      }
      const r = await conn.executeAnonymous(body);
      if (!r.compiled) {
        result.innerHTML = `<div class="error-box">Compile error at line ${esc(r.line)}, column ${esc(r.column)}:<br>${esc(r.compileProblem)}</div>${explainHtml(r.compileProblem, esc)}`;
      } else if (!r.success) {
        result.innerHTML = `<div class="error-box">Runtime exception: ${esc(r.exceptionMessage)}<pre class="msg">${esc(r.exceptionStackTrace || '')}</pre></div>${explainHtml(r.exceptionMessage, esc)}`;
      } else {
        result.innerHTML = '<div class="ok-box">✅ Executed successfully.</div>';
      }
      if (withLog.checked && r.compiled) await fetchLog(started);
    } catch (e) {
      result.innerHTML = errorBox(e);
    }
  }

  async function fetchLog(since) {
    logEl.innerHTML = spinner('Fetching debug log…');
    try {
      let rec = null;
      for (let i = 0; i < 4 && !rec; i++) {
        const r = await conn.query(`SELECT Id, StartTime, LogLength FROM ApexLog WHERE LogUserId = '${conn.user.Id}' ORDER BY StartTime DESC LIMIT 1`, { tooling: true });
        const cand = r.records[0];
        if (cand && new Date(cand.StartTime) >= since) rec = cand;
        else await new Promise((res) => setTimeout(res, 1000));
      }
      if (!rec) { logEl.innerHTML = '<p class="note">No debug log found (trace flag may be missing).</p>'; return; }
      const body = await conn.logBody(rec.Id);
      renderLog(logEl, body, `apex_${rec.Id}.log`, true);
    } catch (e) { logEl.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => { if (e.target.closest('[data-a="exec"]')) exec(); });
  attachSuggest(code, { lang: () => 'apex', conn: () => conn });
  code.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); exec(); }
    if (e.key === 'Tab') { e.preventDefault(); code.setRangeText('    ', code.selectionStart, code.selectionEnd, 'end'); }
  });
  return {};
}
