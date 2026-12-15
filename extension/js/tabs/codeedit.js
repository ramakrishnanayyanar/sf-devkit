import { $, esc, fmtDate, spinner, errorBox, empty, download, toast, load, save, modal } from '../util.js';
import { diffHtml } from '../diff.js';
import { attachSuggest } from '../suggest.js';
import { lineCoverage } from '../testrun.js';
import { highlight, langOf, KINDS, apexSaveBlocked, saveWithContainer, savePatch, TEMPLATES, indentLines, toggleComment, newlineIndent } from '../codeedit.js';

const SOURCES = {
  ApexClass: { q: 'SELECT Id, Name, NamespacePrefix, LastModifiedDate, LastModifiedBy.Name FROM ApexClass ORDER BY Name', label: 'Apex Classes' },
  ApexTrigger: { q: 'SELECT Id, Name, NamespacePrefix, TableEnumOrId, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger ORDER BY Name', label: 'Apex Triggers' },
  LWC: { q: 'SELECT Id, DeveloperName, NamespacePrefix, LastModifiedDate FROM LightningComponentBundle ORDER BY DeveloperName', tooling: true, label: 'Lightning Web Components' },
  Aura: { q: 'SELECT Id, DeveloperName, NamespacePrefix, LastModifiedDate FROM AuraDefinitionBundle ORDER BY DeveloperName', tooling: true, label: 'Aura Components' },
  ApexPage: { q: 'SELECT Id, Name, NamespacePrefix, LastModifiedDate, LastModifiedBy.Name FROM ApexPage ORDER BY Name', label: 'Visualforce Pages' },
  ApexComponent: { q: 'SELECT Id, Name, NamespacePrefix, LastModifiedDate, LastModifiedBy.Name FROM ApexComponent ORDER BY Name', label: 'Visualforce Components' },
};
const HIST_MAX = 10;

export function mount(root, ctx) {
  const { conn } = ctx;
  const isManagedNs = (ns) => (conn.isManaged ? conn.isManaged(ns) : !!ns);
  const files = []; // {kind, id, name, path, lang, original, text, lastModified, errors, bundle}
  let active = -1;
  let sg = null; // autocomplete for the open file
  let listCache = {};
  const blocked = apexSaveBlocked(conn.org);
  const prod = conn.isProduction;

  root.innerHTML = `
    <div class="pane-head"><h2>✏️ Code Editor</h2><p class="sub">Open, edit and save Apex classes, triggers, LWC, Aura and Visualforce right here. Shows a diff before every save, warns if someone else changed the file, keeps your last ${HIST_MAX} versions, shows compile errors on the line, suggests fields and methods as you type (Ctrl + Space), and runs the tests of a test class.</p></div>
    ${blocked ? `<div class="card warn">🔒 <b>Production org.</b> Salesforce doesn't allow saving Apex directly in production. You can open code, use <b>Compile check</b> and <b>Run tests</b>, and edit LWC / Aura / Visualforce. For Apex, deploy from a sandbox with the 🚀 Deploy tab.</div>` : ''}
    <div class="ced-shell">
      <div class="ced-side">
        <select class="input" data-el="src">${Object.entries(SOURCES).map(([k, s]) => `<option value="${k}">${s.label}</option>`).join('')}</select>
        <input class="input" data-el="q" placeholder="Filter…">
        <label class="chk mini"><input type="checkbox" data-el="nomanaged" checked> Hide managed</label>
        ${blocked ? '' : '<button class="btn sm" data-a="new">＋ New Apex class</button>'}
        <div data-el="list" class="ced-list">${spinner('Loading…')}</div>
      </div>
      <div class="ced-main">
        <div class="ced-tabs" data-el="tabs"></div>
        <div class="toolbar ced-bar" data-el="bar" hidden>
          <button class="btn primary sm" data-a="save">💾 Save <span style="opacity:.8;color:inherit;font-size:11px">${navigator.platform.includes('Mac') ? '⌘S' : 'Ctrl+S'}</span></button>
          <button class="btn sm" data-a="check">✔ Compile check</button>
          <button class="btn sm" data-a="diff">± Changes</button>
          <button class="btn sm" data-a="revert">↺ Revert</button>
          <button class="btn sm" data-a="hist">🕘 History</button>
          <button class="btn sm" data-a="test" hidden>🧪 Run tests</button>
          <button class="btn sm" data-a="cov" hidden title="Show which lines the tests run">🟩 Coverage</button>
          <button class="btn sm" data-a="dl">⬇</button>
          <input class="input sm" data-el="find" placeholder="Find" style="width:120px"><input class="input sm" data-el="repl" placeholder="Replace" style="width:110px">
          <button class="btn sm" data-a="next">Next</button><button class="btn sm" data-a="replall">Replace all</button>
          <span class="grow"></span><span class="muted mini" data-el="pos"></span></div>
        <div data-el="editor"><div class="empty">Pick a file on the left. Tip: Tab / Shift+Tab indent, ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+/ comment, ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+S save.</div></div>
        <div data-el="msgs"></div>
      </div>
    </div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // ---------- list ----------
  async function loadList() {
    const src = el('src').value;
    el('list').innerHTML = spinner('Loading…');
    try {
      if (!listCache[src]) listCache[src] = (await conn.query(SOURCES[src].q, { tooling: !!SOURCES[src].tooling })).records || [];
      drawList();
    } catch (e) { el('list').innerHTML = errorBox(e); }
  }
  function drawList() {
    const src = el('src').value;
    const q = el('q').value.trim().toLowerCase();
    const rows = (listCache[src] || []).filter((r) => (!el('nomanaged').checked || !isManagedNs(r.NamespacePrefix)) && (!q || (r.Name || r.DeveloperName).toLowerCase().includes(q)));
    el('list').innerHTML = rows.length ? rows.slice(0, 1500).map((r) => `<a href="#" class="ced-item" data-open="${esc(r.Id)}" title="${esc(fmtDate(r.LastModifiedDate))}${r.LastModifiedBy ? ' · ' + esc(r.LastModifiedBy.Name) : ''}">${esc(isManagedNs(r.NamespacePrefix) ? r.NamespacePrefix + '__' : '')}${esc(r.Name || r.DeveloperName)}${r.TableEnumOrId ? `<span class="muted mini"> ${esc(r.TableEnumOrId)}</span>` : ''}</a>`).join('') : empty('Nothing here.');
  }

  // ---------- open ----------
  async function openItem(id) {
    const src = el('src').value;
    const existing = files.findIndex((f) => f.id === id || f.bundle === id);
    if (existing >= 0) { activate(existing); return; }
    el('editor').innerHTML = spinner('Opening…');
    try {
      if (src === 'LWC' || src === 'Aura') {
        const r = src === 'LWC'
          ? await conn.query(`SELECT Id, FilePath, Format, Source, LastModifiedDate FROM LightningComponentResource WHERE LightningComponentBundleId = '${id}' ORDER BY FilePath`, { tooling: true })
          : await conn.query(`SELECT Id, DefType, Format, Source, LastModifiedDate, AuraDefinitionBundle.DeveloperName FROM AuraDefinition WHERE AuraDefinitionBundleId = '${id}' ORDER BY DefType`, { tooling: true });
        const bundleName = (listCache[src].find((x) => x.Id === id) || {}).DeveloperName;
        const recs = (r.records || []).sort((a, b) => order(a) - order(b));
        for (const x of recs) {
          const path = x.FilePath || `${bundleName}/${bundleName}${auraExt(x.DefType)}`;
          const name = path.split('/').pop();
          files.push(fileObj(src === 'LWC' ? 'LightningComponentResource' : 'AuraDefinition', x.Id, name, path, x.Source || '', x.LastModifiedDate, id));
        }
        activate(files.length - recs.length);
      } else {
        const k = KINDS[src];
        const r = await conn.query(`SELECT Id, Name, ${k.field}, LastModifiedDate, LastModifiedBy.Name FROM ${src} WHERE Id = '${id}'`);
        const x = r.records[0];
        files.push(fileObj(src, x.Id, `${x.Name}.${k.ext}`, `${x.Name}.${k.ext}`, x[k.field] || '', x.LastModifiedDate));
        activate(files.length - 1);
      }
    } catch (e) { el('editor').innerHTML = errorBox(e); }
  }
  const order = (x) => { const p = (x.FilePath || x.DefType || '').toLowerCase(); return /\.js$|controller/.test(p) ? 1 : /\.html$|component/.test(p) ? 0 : /\.css$|style/.test(p) ? 2 : /helper/.test(p) ? 1.5 : 3; };
  const auraExt = (t) => ({ COMPONENT: '.cmp', CONTROLLER: 'Controller.js', HELPER: 'Helper.js', RENDERER: 'Renderer.js', STYLE: '.css', DOCUMENTATION: '.auradoc', DESIGN: '.design', SVG: '.svg', APPLICATION: '.app', EVENT: '.evt', INTERFACE: '.intf' })[t] || '.txt';
  function fileObj(kind, id, name, path, text, lastModified, bundle) {
    return { kind, id, name, path, lang: langOf(path), original: text, text, lastModified, errors: [], bundle };
  }

  // ---------- editor ----------
  function activate(i) {
    active = i;
    const f = files[i];
    drawTabs();
    el('bar').hidden = !f;
    if (!f) { el('editor').innerHTML = '<div class="empty">Pick a file on the left.</div>'; el('msgs').innerHTML = ''; return; }
    $('[data-a="test"]', root).hidden = !(f.kind === 'ApexClass' && /@istest/i.test(f.text));
    $('[data-a="check"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="cov"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="cov"]', root).textContent = f.cov ? `🟩 ${f.cov.pct ?? 0}% covered` : '🟩 Coverage';
    el('editor').innerHTML = `<div class="ced"><pre class="ced-gut" aria-hidden="true"></pre><div class="ced-area"><pre class="ced-hl" aria-hidden="true"><code></code></pre><textarea class="ced-ta" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea></div></div>`;
    const ta = $('.ced-ta', el('editor'));
    ta.value = f.text;
    if (sg) sg.detach();
    sg = attachSuggest(ta, { lang: () => (f.lang === 'apex' ? 'apex' : f.lang === 'js' ? 'js' : 'none'), conn: () => conn });
    paint();
    drawMsgs();
    ta.focus();
  }
  const ta = () => $('.ced-ta', el('editor'));
  let raf = 0;
  function paint() {
    const f = files[active];
    const t = ta();
    if (!f || !t) return;
    const errLines = new Set(f.errors.map((e) => e.line));
    const n = f.text.split('\n').length;
    const cov = f.cov && f.text === f.covText ? f.cov : null;
    $('.ced-gut', el('editor')).innerHTML = Array.from({ length: n }, (_, i) => {
      const ln = i + 1;
      if (errLines.has(ln)) return `<span class="err">${ln}</span>`;
      if (cov && cov.covered.has(ln)) return `<span class="cov" title="Covered by tests">${ln}</span>`;
      if (cov && cov.uncovered.has(ln)) return `<span class="unc" title="Not covered by any test">${ln}</span>`;
      return String(ln);
    }).join('\n');
    $('.ced-hl code', el('editor')).innerHTML = (f.text.length < 400000 ? highlight(f.lang, f.text) : esc(f.text)) + '\n';
    sync();
  }
  function sync() {
    const t = ta();
    if (!t) return;
    $('.ced-hl', el('editor')).style.transform = `translate(${-t.scrollLeft}px, ${-t.scrollTop}px)`;
    $('.ced-gut', el('editor')).style.transform = `translateY(${-t.scrollTop}px)`;
    const upto = t.value.slice(0, t.selectionStart);
    const line = upto.split('\n').length;
    el('pos').textContent = `Ln ${line}, Col ${t.selectionStart - upto.lastIndexOf('\n')} · ${files[active].lang}`;
  }
  /** Puts the cursor at the start of line n (1-based) and scrolls it into view. */
  function gotoLine(n) {
    const t = ta();
    if (!t || active < 0) return;
    const lines = t.value.split('\n');
    const k = Math.min(Math.max(1, n), lines.length);
    const pos = lines.slice(0, k - 1).reduce((a, l) => a + l.length + 1, 0);
    t.focus();
    t.selectionStart = pos; t.selectionEnd = pos + lines[k - 1].length;
    const lh = parseFloat(getComputedStyle(t).lineHeight) || 18;
    t.scrollTop = Math.max(0, (k - 6) * lh);
    t.dispatchEvent(new Event('scroll'));
    changed();
  }
  function setText(text, s, e) {
    const t = ta();
    const f = files[active];
    t.value = text; f.text = text;
    t.selectionStart = s; t.selectionEnd = e ?? s;
    changed();
  }
  function changed() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { paint(); drawTabs(); });
  }
  function drawTabs() {
    el('tabs').innerHTML = files.map((f, i) => `<span class="ced-tab ${i === active ? 'on' : ''}" data-tab="${i}" title="${esc(f.path)}">${esc(f.name)}${f.text !== f.original ? ' <b>●</b>' : ''}<span class="x" data-close="${i}">✕</span></span>`).join('');
  }
  function drawMsgs() {
    const f = files[active];
    el('msgs').innerHTML = f && f.errors.length ? `<div class="card warn"><b>⚠️ ${f.errors.length} problem(s)</b>${f.errors.map((e) => `<div><a href="#" data-line="${e.line}">${e.line ? `Line ${e.line}${e.col ? ':' + e.col : ''}` : '—'}</a> ${esc(e.problem)}</div>`).join('')}</div>` : '';
  }
  function goLine(n) {
    const t = ta(); if (!t) return;
    const lines = t.value.split('\n');
    const pos = lines.slice(0, Math.max(0, n - 1)).reduce((s, l) => s + l.length + 1, 0);
    t.focus(); t.selectionStart = pos; t.selectionEnd = pos + (lines[n - 1] || '').length;
    t.scrollTop = Math.max(0, (n - 8) * 18);
    sync();
  }

  // ---------- save ----------
  async function orgCopy(f) {
    if (f.kind === 'LightningComponentResource' || f.kind === 'AuraDefinition') {
      const r = await conn.query(`SELECT Id, Source, LastModifiedDate FROM ${f.kind} WHERE Id = '${f.id}'`, { tooling: true });
      return { text: r.records[0].Source || '', lastModified: r.records[0].LastModifiedDate, by: '' };
    }
    const k = KINDS[f.kind];
    const r = await conn.query(`SELECT Id, ${k.field}, LastModifiedDate, LastModifiedBy.Name FROM ${f.kind} WHERE Id = '${f.id}'`);
    const x = r.records[0];
    return { text: x[k.field] || '', lastModified: x.LastModifiedDate, by: x.LastModifiedBy ? x.LastModifiedBy.Name : '' };
  }
  async function remember(f, text) {
    const key = `codeHistory:${conn.host}:${f.id}`;
    const h = (await load(key, []).catch(() => [])) || [];
    if (h[0] && h[0].text === text) return;
    h.unshift({ when: Date.now(), text });
    await save(key, h.slice(0, HIST_MAX)).catch(() => {});
  }
  async function doSave(checkOnly = false) {
    const f = files[active];
    if (!f) return;
    const k = KINDS[f.kind];
    if (!checkOnly && k.apex && blocked) { toast('Saving Apex is not allowed in production. Use Compile check, then deploy from a sandbox.', 'bad'); return; }
    if (!checkOnly && f.text === f.original) { toast('No changes to save', 'info'); return; }
    const btn = $(`[data-a="${checkOnly ? 'check' : 'save'}"]`, root);
    if (!checkOnly) {
      let remote;
      try { remote = await orgCopy(f); } catch (e) { toast(e.message, 'bad'); return; }
      const conflict = remote.lastModified && f.lastModified && remote.lastModified !== f.lastModified && remote.text !== f.original;
      const ok = await confirmSave(f, remote, conflict);
      if (!ok) return;
      await remember(f, remote.text);
    }
    btn.disabled = true;
    const label = btn.innerHTML;
    try {
      const res = k.patch ? await savePatch(conn, { kind: f.kind, id: f.id, body: f.text })
        : await saveWithContainer(conn, { kind: f.kind, id: f.id, body: f.text }, { checkOnly, onStatus: (s) => { btn.textContent = `⏳ ${s}…`; } });
      f.errors = res.errors;
      if (res.ok) {
        if (!checkOnly) {
          f.original = f.text;
          try { f.lastModified = (await orgCopy(f)).lastModified; } catch (e) { /* ignore */ }
          if (listCache.ApexClass) delete listCache.ApexClass;
        }
        toast(checkOnly ? '✔ Compiles with no errors' : `💾 Saved ${f.name}`, 'ok');
      } else toast(`${res.errors.length} problem(s), see below`, 'bad');
    } catch (e) { f.errors = [{ line: 0, col: 0, problem: e.message }]; toast(e.message, 'bad'); }
    btn.disabled = false; btn.innerHTML = label;
    paint(); drawTabs(); drawMsgs();
  }
  function confirmSave(f, remote, conflict) {
    return new Promise((resolve) => {
      const body = modal(`Save ${f.name}${prod ? ' to PRODUCTION' : ''}?`, `
        ${conflict ? `<div class="card warn">⚠️ <b>Someone changed this file in the org after you opened it</b>${remote.by ? ` (${esc(remote.by)}, ${esc(fmtDate(remote.lastModified))})` : ''}. The diff below is against the org's <b>current</b> version; saving overwrites their change.</div>` : ''}
        ${prod ? '<div class="card warn">🔴 This is a production org. Make sure this change is tested.</div>' : ''}
        <div class="muted">Changes compared with the org (${esc(conn.org ? conn.org.Name : conn.host)}):</div>
        <div style="max-height:55vh;overflow:auto">${diffHtml(remote.text, f.text, 'In the org', 'Your version')}</div>
        <div class="toolbar"><span class="grow"></span><button class="btn" data-x="no">Cancel</button><button class="btn primary" data-x="yes">💾 ${conflict ? 'Overwrite and save' : 'Save'}</button></div>`);
      const m = body.closest('.modal');
      body.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (!b) return; m.remove(); resolve(b.dataset.x === 'yes'); });
      const obs = new MutationObserver(() => { if (!document.body.contains(m)) { obs.disconnect(); resolve(false); } });
      obs.observe(document.body, { childList: true });
    });
  }

  async function showHistory() {
    const f = files[active];
    const h = (await load(`codeHistory:${conn.host}:${f.id}`, []).catch(() => [])) || [];
    const body = modal(`History: ${f.name}`, h.length ? `<p class="muted">The org's version from before each of your saves here (newest first). Restoring puts it in the editor; it is saved only when you click Save.</p>
      ${h.map((x, i) => `<div class="toolbar"><b>${esc(fmtDate(new Date(x.when).toISOString()))}</b><span class="muted mini">${x.text.split('\n').length} lines</span><span class="grow"></span><button class="btn sm" data-hd="${i}">± Diff</button><button class="btn sm" data-hr="${i}">↺ Restore</button></div>`).join('')}<div data-el="hdiff"></div>`
      : '<div class="empty">No saved versions yet. Each time you save here, the previous version is kept.</div>');
    body.addEventListener('click', (e) => {
      const d = e.target.closest('[data-hd]');
      if (d) { $('[data-el="hdiff"]', body).innerHTML = diffHtml(h[+d.dataset.hd].text, f.text, 'Saved version', 'Editor'); return; }
      const r = e.target.closest('[data-hr]');
      if (r) { body.closest('.modal').remove(); setText(h[+r.dataset.hr].text, 0); toast('Restored in the editor, not saved yet', 'info'); }
    });
  }

  async function runTests() {
    const f = files[active];
    const btn = $('[data-a="test"]', root);
    btn.disabled = true; btn.textContent = '⏳ Running…';
    try {
      const r = await conn.tooling('/runTestsSynchronous/', { method: 'POST', body: { tests: [{ classId: f.id }] } });
      const fails = r.failures || [];
      el('msgs').innerHTML = `<div class="card ${fails.length ? 'warn' : ''}"><b>🧪 ${r.numTestsRun || 0} test(s), ${r.numFailures || 0} failed</b> · ${Math.round((r.totalTime || 0))} ms
        ${(r.successes || []).map((s) => `<div>✅ ${esc(s.methodName)}</div>`).join('')}
        ${fails.map((x) => `<div>❌ <b>${esc(x.methodName)}</b>: ${esc(x.message)}<pre class="log">${esc(x.stackTrace || '')}</pre></div>`).join('')}
        ${(r.codeCoverageWarnings || []).map((w) => `<div class="muted mini">⚠ ${esc(w.message)}</div>`).join('')}</div>`;
    } catch (e) { el('msgs').innerHTML = errorBox(e); }
    btn.disabled = false; btn.textContent = '🧪 Run tests';
  }

  function newClass() {
    const body = modal('New Apex class', `<label>Name <input class="input" data-n="name" placeholder="MyService"></label>
      <label>Template <select class="input" data-n="tpl">${Object.keys(TEMPLATES).map((t) => `<option>${t}</option>`).join('')}</select></label>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-n="go">Create</button></div>`, { wide: false });
    body.addEventListener('click', async (e) => {
      if (!e.target.closest('[data-n="go"]')) return;
      const name = $('[data-n="name"]', body).value.trim();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) || /__/.test(name) || /_$/.test(name)) { toast('Use letters, numbers and single underscores; start with a letter', 'bad'); return; }
      const tpl = $('[data-n="tpl"]', body).value;
      try {
        const r = await conn.tooling('/sobjects/ApexClass', { method: 'POST', body: { Name: name, Body: TEMPLATES[tpl](name) } });
        body.closest('.modal').remove();
        toast(`Created ${name}`, 'ok');
        delete listCache.ApexClass;
        el('src').value = 'ApexClass';
        await loadList();
        await openItem(r.id);
      } catch (err) { toast(err.message, 'bad'); }
    });
  }

  function findNext() {
    const t = ta(); const q = el('find').value;
    if (!t || !q) return;
    let i = t.value.toLowerCase().indexOf(q.toLowerCase(), t.selectionEnd);
    if (i < 0) i = t.value.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) { toast('Not found', 'info'); return; }
    t.focus(); t.selectionStart = i; t.selectionEnd = i + q.length;
    const line = t.value.slice(0, i).split('\n').length;
    t.scrollTop = Math.max(0, (line - 8) * 18); sync();
  }

  // ---------- events ----------
  root.addEventListener('input', (e) => {
    if (e.target.classList.contains('ced-ta')) { files[active].text = e.target.value; changed(); return; }
    if (e.target === el('q')) drawList();
  });
  root.addEventListener('scroll', (e) => { if (e.target.classList && e.target.classList.contains('ced-ta')) sync(); }, true);
  root.addEventListener('keyup', (e) => { if (e.target.classList.contains('ced-ta')) sync(); });
  root.addEventListener('click', (e) => { if (e.target.classList.contains('ced-ta')) sync(); });
  root.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's' && files[active]) { e.preventDefault(); doSave(false); return; }
    if (e.target === el('find') && e.key === 'Enter') { e.preventDefault(); findNext(); return; }
    if (!e.target.classList.contains('ced-ta')) return;
    const t = e.target;
    if (e.key === 'Tab') {
      e.preventDefault();
      if (t.selectionStart === t.selectionEnd && !e.shiftKey) { const s = t.selectionStart; setText(t.value.slice(0, s) + '    ' + t.value.slice(s), s + 4); return; }
      const r = indentLines(t.value, t.selectionStart, t.selectionEnd, e.shiftKey); setText(r.text, r.start, r.end); return;
    }
    if (e.key === 'Enter' && !mod) { e.preventDefault(); const s = t.selectionStart; const ins = newlineIndent(t.value, s); setText(t.value.slice(0, s) + ins + t.value.slice(t.selectionEnd), s + ins.length); return; }
    if (mod && e.key === '/') { e.preventDefault(); const r = toggleComment(t.value, t.selectionStart, t.selectionEnd, files[active].lang); setText(r.text, r.start, r.end); }
  });
  root.addEventListener('change', (e) => {
    if (e.target === el('src')) { el('q').value = ''; loadList(); }
    if (e.target === el('nomanaged')) drawList();
  });
  root.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { e.preventDefault(); openItem(o.dataset.open); return; }
    const c = e.target.closest('[data-close]');
    if (c) {
      const i = +c.dataset.close;
      if (files[i].text !== files[i].original && !confirm(`Close ${files[i].name} without saving?`)) return;
      files.splice(i, 1);
      activate(i < active ? active - 1 : i === active ? Math.min(i, files.length - 1) : active);
      return;
    }
    const tb = e.target.closest('[data-tab]');
    if (tb) { activate(+tb.dataset.tab); return; }
    const ln = e.target.closest('[data-line]');
    if (ln) { e.preventDefault(); goLine(+ln.dataset.line); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const f = files[active];
    const act = a.dataset.a;
    if (act === 'new') newClass();
    if (!f) return;
    if (act === 'save') doSave(false);
    if (act === 'check') doSave(true);
    if (act === 'test') runTests();
    if (act === 'cov') {
      if (f.cov) { f.cov = null; paint(); a.textContent = '🟩 Coverage'; return; }
      a.textContent = '⏳…';
      lineCoverage(conn, f.id).then((c) => {
        if (!c) { toast('No coverage yet for this file. Run its tests in 🧪 Test Runner first.', 'info'); a.textContent = '🟩 Coverage'; return; }
        f.cov = c; f.covText = f.text; paint();
        a.textContent = `🟩 ${c.pct ?? 0}% covered`;
        toast(`${c.covered.size} lines covered, ${c.uncovered.size} not covered (red line numbers)`, 'ok');
      }).catch((err) => { toast(err.message, 'bad'); a.textContent = '🟩 Coverage'; });
    }
    if (act === 'hist') showHistory();
    if (act === 'dl') download(f.name, f.text, 'text/plain');
    if (act === 'next') findNext();
    if (act === 'replall') {
      const q = el('find').value; if (!q) return;
      const n = f.text.split(q).length - 1;
      if (!n) { toast('Not found', 'info'); return; }
      setText(f.text.split(q).join(el('repl').value), 0); toast(`Replaced ${n}`, 'ok');
    }
    if (act === 'revert' && f.text !== f.original && confirm('Discard your changes to this file?')) setText(f.original, 0);
    if (act === 'diff') modal(`Changes: ${f.name}`, f.text === f.original ? '<div class="empty">No changes.</div>' : diffHtml(f.original, f.text, 'When opened', 'Now'));
  });
  window.addEventListener('beforeunload', (e) => { if (files.some((f) => f.text !== f.original)) { e.preventDefault(); e.returnValue = ''; } });

  loadList();
  return {
    // {arg: 'lwc:invoiceCard' | 'lwc:ns__name' | 'apex:ClassName' | 'apex:ClassName:42' | 'trigger:Name:7'}
    // from the in-page LWC Inspector, the navigator and deploy / test error links.
    async receive({ arg } = {}) {
      // id:<Id> from the on-page Kit menu (an Apex class, trigger, VF page / component, LWC or Aura setup page).
      const byId = String(arg || '').match(/^id:((01p|01q|066|099|0Rb|0Ab)[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?)$/);
      if (byId) {
        el('src').value = { '01p': 'ApexClass', '01q': 'ApexTrigger', '066': 'ApexPage', '099': 'ApexComponent', '0Rb': 'LWC', '0Ab': 'Aura' }[byId[2]];
        el('q').value = '';
        await loadList();
        const src = el('src').value;
        const hit = (listCache[src] || []).find((r) => r.Id.slice(0, 15) === byId[1].slice(0, 15));
        if (!hit) { toast('This code was not found in the connected org (switch org at the top, or it is managed package code)', 'info'); return; }
        await openItem(hit.Id);
        return;
      }
      const m = String(arg || '').match(/^(lwc|apex|trigger):(?:(\w+?)__)?(\w+?)(?::(\d{1,6}))?$/);
      if (!m) return;
      const src = { lwc: 'LWC', apex: 'ApexClass', trigger: 'ApexTrigger' }[m[1]];
      el('src').value = src; el('q').value = m[3];
      await loadList();
      const hit = (listCache[src] || []).find((r) => (r.DeveloperName || r.Name) === m[3] && (isManagedNs(r.NamespacePrefix) ? r.NamespacePrefix : '') === (m[2] || ''));
      if (!hit) { toast(`${m[3]} not found in this org${m[2] ? ' (managed package code can\'t be opened)' : ''}`, 'info'); return; }
      await openItem(hit.Id);
      if (m[4]) gotoLine(+m[4]);
    },
  };
}
