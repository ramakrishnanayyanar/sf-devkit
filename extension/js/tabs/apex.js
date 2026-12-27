import { attachSuggest } from '../suggest.js';
import { $, esc, spinner, errorBox, load, save, stamp } from '../util.js';
import { explainHtml } from '../explainer.js';
import { renderLog } from './logs.js';
import { confirmWrite } from '../guard.js';
import { highlight, runFacts } from '../codeedit.js';
import { aiFixButton } from '../ai.js';
import { looksSecret } from '../more.js';
import { modal, toast } from '../util.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>⚡ Execute Anonymous Apex</h2>
      <p class="sub">Runs in the selected org as you. Ctrl/⌘ + Enter to execute. Code suggestions as you type (Ctrl + Space). ⚠️ DML here changes real data — be careful in production.</p></div>
    <div class="ced apex-ed"><pre class="ced-gut" data-el="gut">1</pre>
      <div class="ced-area"><pre class="ced-hl" data-el="hl"><code></code></pre><textarea class="ced-ta" spellcheck="false" data-el="code" aria-label="Apex code"></textarea></div></div>
    <div class="toolbar">
      <button class="btn primary" data-a="exec">▶ Execute</button>
      <button class="btn" data-a="execsel" title="Run only the selected lines">▶ Execute highlighted</button>
      <label class="chk"><input type="checkbox" data-el="withlog" checked> Capture debug log</label>
      <select class="input sm" data-el="snip" title="Your saved scripts and the last 20 runs"><option value="">📚 Snippets & history…</option></select>
      <button class="btn sm ghost" data-a="savesnip" title="Save this script with a name">💾 Save as snippet</button>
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

  // Line numbers and colours, as in the Code Editor; a compile error marks its line.
  const gut = $('[data-el="gut"]', root); const hl = $('[data-el="hl"]', root);
  let errLine = 0;
  const paint = () => {
    const n = code.value.split('\n').length;
    gut.innerHTML = Array.from({ length: n }, (_, i) => (i + 1 === errLine ? `<span class="err">${i + 1}</span>` : ranLines.has(i + 1) ? `<span class="ran" title="Ran">${i + 1}</span>` : String(i + 1))).join('\n');
    $('code', hl).innerHTML = (code.value.length < 200000 ? highlight('apex', code.value) : esc(code.value)) + '\n';
    sync();
  };
  const sync = () => { hl.style.transform = `translate(${-code.scrollLeft}px, ${-code.scrollTop}px)`; gut.style.transform = `translateY(${-code.scrollTop}px)`; };
  let ranLines = new Set();
  code.addEventListener('input', () => { errLine = 0; ranLines = new Set(); paint(); });
  code.addEventListener('scroll', sync);
  load('apexLast', "System.debug('Hello from SF DevKit: ' + UserInfo.getUserName());").then((v) => { code.value = v; paint(); });

  // 📚 Snippets (named, kept) and history (the last 20 runs), per browser.
  const SNIP = 'apexSnippets'; const HIST = 'apexHistory';
  async function drawSnips() {
    const [sn, hi] = await Promise.all([load(SNIP, []).catch(() => []), load(HIST, []).catch(() => [])]);
    $('[data-el="snip"]', root).innerHTML = `<option value="">📚 Snippets & history…</option>${sn.length ? `<optgroup label="Saved">${sn.map((x, i) => `<option value="s${i}">${esc(x.name)}</option>`).join('')}</optgroup>` : ''}${hi.length ? `<optgroup label="Recent runs">${hi.map((x, i) => `<option value="h${i}">${esc(new Date(x.when).toLocaleString())} · ${esc(x.code.replace(/\s+/g, ' ').slice(0, 50))}</option>`).join('')}</optgroup>` : ''}${sn.length ? '<option value="manage">🗑 Delete a snippet…</option>' : ''}${hi.length ? '<option value="clear">🧹 Clear history</option>' : ''}`;
  }
  async function remember(text) {
    if (looksSecret(text)) { toast('Not kept in history: the code seems to hold a password, key or token.', 'info'); return; }
    const hi = (await load(HIST, []).catch(() => [])).filter((x) => x.code !== text);
    await save(HIST, [{ when: Date.now(), code: text }, ...hi].slice(0, 20)).catch(() => {});
    drawSnips();
  }
  $('[data-el="snip"]', root).addEventListener('change', async (e) => {
    const v = e.target.value; e.target.value = '';
    if (!v) return;
    const sn = await load(SNIP, []).catch(() => []);
    if (v === 'clear') { await save(HIST, []); drawSnips(); toast('History cleared', 'ok'); return; }
    if (v === 'manage') {
      const body = modal('Delete a snippet', sn.map((x, i) => `<div class="toolbar"><b>${esc(x.name)}</b><span class="grow"></span><button class="btn sm danger" data-del="${i}">🗑 Delete</button></div>`).join(''), { wide: false });
      body.addEventListener('click', async (ev) => { const d = ev.target.closest('[data-del]'); if (!d) return; sn.splice(+d.dataset.del, 1); await save(SNIP, sn); body.closest('.modal').remove(); drawSnips(); toast('Deleted', 'ok'); });
      return;
    }
    const src = v[0] === 's' ? sn[+v.slice(1)]?.code : (await load(HIST, []).catch(() => []))[+v.slice(1)]?.code;
    if (src == null) return;
    if (code.value.trim() && code.value !== src && !confirm('Replace the code in the box with this one?')) return;
    code.value = src; paint();
  });
  root.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-a="savesnip"]')) return;
    if (looksSecret(code.value) && !confirm('This code seems to hold a password, key or token. Snippets are kept unencrypted in this browser. Save anyway?')) return;
    const name = (prompt('Name for this snippet:') || '').trim();
    if (!name) return;
    const sn = (await load(SNIP, []).catch(() => [])).filter((x) => x.name !== name);
    await save(SNIP, [{ name, code: code.value }, ...sn].slice(0, 100));
    drawSnips(); toast(`Saved "${name}"`, 'ok');
  });
  drawSnips();

  async function exec(onlySelected = false) {
    const sel = code.value.slice(code.selectionStart, code.selectionEnd);
    if (onlySelected && !sel.trim()) { result.innerHTML = '<div class="card warn">Select the lines to run first.</div>'; return; }
    const body = onlySelected ? sel : code.value;
    // Error lines count from the selection's first line.
    const lineBase = onlySelected ? code.value.slice(0, code.selectionStart).split('\n').length - 1 : 0;
    if (!body.trim()) return;
    if (conn.isProduction && /\b(insert|update|delete|upsert|undelete|merge|Database\.)/i.test(body)
      && !(await confirmWrite(conn, 'This looks like it changes data in PRODUCTION. Run anyway?'))) return;
    save('apexLast', code.value);
    remember(body);
    result.innerHTML = spinner('Executing…');
    logEl.innerHTML = '';
    const started = new Date(Date.now() - 60000); // wide, as the PC clock can be ahead of Salesforce's
    try {
      // With the log: the SOAP call returns the log in its answer, so no trace flag or ApexLog lookup is needed.
      const r = withLog.checked
        ? await conn.executeAnonymousWithLog(body, [['Apex_code', 'FINEST'], ['Apex_profiling', 'INFO'], ['Callout', 'INFO'], ['Db', 'INFO'], ['System', 'DEBUG'], ['Validation', 'INFO'], ['Workflow', 'INFO']])
        : await conn.executeAnonymous(body);
      if (r.debugLog) { const fx = runFacts(r.debugLog); ranLines = new Set([...fx.lines].map((x) => x + lineBase)); paint(); }
      if (!r.compiled) {
        if (Number(r.line) > 0) { errLine = Number(r.line) + lineBase; paint(); }
        result.innerHTML = `<div class="error-box">Compile error at line ${esc(Number(r.line) > 0 ? Number(r.line) + lineBase : r.line)}, column ${esc(r.column)}:<br>${esc(r.compileProblem)}</div>${explainHtml(r.compileProblem, esc)}${aiFixButton({ type: 'Anonymous Apex', line: Number(r.line) > 0 ? Number(r.line) + lineBase : '', message: `${r.compileProblem}\n\nCode:\n${body.slice(0, 20000)}` })}`;
      } else if (!r.success) {
        result.innerHTML = `<div class="error-box">Runtime exception: ${esc(r.exceptionMessage)}<pre class="msg">${esc(r.exceptionStackTrace || '')}</pre></div>${explainHtml(r.exceptionMessage, esc)}${aiFixButton({ type: 'Anonymous Apex', message: `${r.exceptionMessage}\n${r.exceptionStackTrace || ''}\n\nCode:\n${body.slice(0, 20000)}` })}`;
      } else {
        result.innerHTML = '<div class="ok-box">✅ Executed successfully.</div>';
      }
      if (withLog.checked && r.compiled) {
        if (r.debugLog) renderLog(logEl, r.debugLog, `apex_${stamp()}.log`, true);
        else { try { await conn.ensureTraceFlag(30); } catch { /* fallback below says so */ } await fetchLog(started); }
      }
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

  root.addEventListener('click', (e) => { if (e.target.closest('[data-a="exec"]')) exec(); if (e.target.closest('[data-a="execsel"]')) exec(true); });
  attachSuggest(code, { lang: () => 'apex', conn: () => conn });
  code.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); exec(); }
    if (e.key === 'Tab') { e.preventDefault(); code.setRangeText('    ', code.selectionStart, code.selectionEnd, 'end'); paint(); }
  });
  return {};
}
