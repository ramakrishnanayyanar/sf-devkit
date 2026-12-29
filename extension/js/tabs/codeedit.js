import { $, esc, fmtDate, spinner, errorBox, empty, download, toast, load, save, modal } from '../util.js';
import { diffHtml } from '../diff.js';
import { attachSuggest } from '../suggest.js';
import { lineCoverage, startRun, waitForRun, fetchResults, summarize, testMethods } from '../testrun.js';
import { lintLwc } from '../codeedit.js';
import { highlight, langOf, KINDS, apexSaveBlocked, saveWithContainer, savePatch, saveLwcBundle, TEMPLATES, indentLines, toggleComment, newlineIndent, outline, formatCode, wordAt, fuzzyScore, NEW_TEMPLATES, runFacts } from '../codeedit.js';
import { deployFiles } from '../automation.js';
import { aiFixButton } from '../ai.js';
import { testSkeleton } from '../testskel.js';
import { analyzeApex, sevRank } from '../apexlint.js';
import { findSessions, SFConnection } from '../sf.js';
import { htmlProvider, jsProvider, auraProvider, vfProvider, cssProvider } from '../codeintel.js';
import { orgData, rank } from '../suggest.js';
import { buildPackageXml } from '../zip.js';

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
      <div class="ced-side" data-el="side">
        <select class="input" data-el="src">${Object.entries(SOURCES).map(([k, s]) => `<option value="${k}">${s.label}</option>`).join('')}</select>
        <input class="input" data-el="q" placeholder="Filter…">
        <label class="chk mini"><input type="checkbox" data-el="nomanaged" checked> Hide managed</label>
        <button class="btn sm" data-a="open" title="Find any class, trigger, page or component by name (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+Shift+O, like the Developer Console)">🔎 Open resource…</button>
        <button class="btn sm" data-a="new">＋ New…</button>
        <button class="btn sm ghost" data-a="keys" title="Keyboard shortcuts, and where each Developer Console feature is in SF DevKit">⌨ Shortcuts</button>
        <div data-el="list" class="ced-list">${spinner('Loading…')}</div>
      </div>
      <div class="ced-main">
        <div style="display:flex;align-items:flex-end"><button class="btn sm ghost ced-sidebtn" data-a="side" title="Hide or show the file list, for more room to code">⇤</button><div class="ced-tabs" data-el="tabs" style="flex:1"></div></div>
        <div class="toolbar ced-bar" data-el="bar" hidden>
          <button class="btn primary sm" data-a="save">💾 Save <span style="opacity:.8;color:inherit;font-size:11px">${navigator.platform.includes('Mac') ? '⌘S' : 'Ctrl+S'}</span></button>
          <button class="btn sm" data-a="check">✔ Compile check</button>
          <button class="btn sm" data-a="review" title="Code review like Salesforce Code Analyzer (PMD rules): SOQL/DML in loops, hardcoded Ids, sharing, empty catch…">🔍 Review</button>
          <button class="btn sm" data-a="diff">± Changes</button>
          <button class="btn sm" data-a="revert">↺ Revert</button>
          <button class="btn sm" data-a="hist">🕘 History</button>
          <button class="btn sm" data-a="orgcmp" title="Side-by-side with the same file in another org you are logged in to">⇄ Other org</button>
          <button class="btn sm" data-a="usages" title="Every class, trigger, flow, LWC, Aura and page that uses this file (Where Is This Used?)">🔗 Find usages</button>
          <button class="btn sm" data-a="test" hidden>🧪 Run tests</button>
          <button class="btn sm" data-a="skel" hidden title="A test class for this class: one test per public method, ready for your asserts">🧪 Make test class</button>
          <select class="input sm" data-el="tm" hidden title="Run the whole test class, or one test method"></select>
          <button class="btn sm" data-a="cov" hidden title="Show which lines the tests run">🟩 Coverage</button>
          <button class="btn sm" data-a="lwcprev" hidden title="LWC: open it in 🧩 LWC Preview with its @api inputs. Visualforce: open the page in a new tab">👁 Preview</button>
          <button class="btn sm" data-a="outline" title="Classes, methods and properties of this file">☰ Outline</button>
          <button class="btn sm" data-a="fmt" title="Re-indent the file (Shift+Alt+F)">✨ Format</button>
          <button class="btn sm" data-a="runsel" title="Run the selected Apex as anonymous Apex, or the selected SOQL in SOQL Query (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+E)">▶ Run selection</button>
          <button class="btn sm" data-a="dl">⬇</button>
          <input class="input sm" data-el="find" placeholder="Find" style="width:120px"><input class="input sm" data-el="repl" placeholder="Replace" style="width:110px">
          <button class="btn sm" data-a="next">Next</button><button class="btn sm" data-a="replall">Replace all</button>
          <span class="grow"></span><span class="muted mini" data-el="pos"></span></div>
        <div data-el="outline" class="card" hidden style="max-height:180px;overflow:auto;margin-bottom:6px"></div>
        <div data-el="editor"><div class="empty">Pick a file on the left. Tip: ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+Shift+O opens any file by name, ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+click a class name goes to it, ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+E runs the selection, ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+S saves. ⌨ Shortcuts lists them all.</div></div>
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
        if (/^(0Rb|0Ab)/.test(id)) ctx.remember?.({ icon: src === 'LWC' ? '🧩' : '⚡', label: bundleName || id, hint: src, tab: 'codeedit', payload: { arg: `id:${id}` } });
      } else {
        const k = KINDS[src];
        const r = await conn.query(`SELECT Id, Name, ${k.field}, LastModifiedDate, LastModifiedBy.Name FROM ${src} WHERE Id = '${id}'`);
        const x = r.records[0];
        files.push(fileObj(src, x.Id, `${x.Name}.${k.ext}`, `${x.Name}.${k.ext}`, x[k.field] || '', x.LastModifiedDate));
        activate(files.length - 1);
        if (/^(01p|01q|066|099)/.test(x.Id)) ctx.remember?.({ icon: src === 'ApexTrigger' ? '⚡' : '📄', label: x.Name, hint: KINDS[src]?.label || src, tab: 'codeedit', payload: { arg: `id:${x.Id}` } });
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
    $('[data-a="test"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="test"]', root).textContent = /@istest/i.test(f.text) ? '🧪 Run tests' : '🧪 Run its tests';
    $('[data-a="skel"]', root).hidden = f.kind !== 'ApexClass' || /@istest/i.test(f.text);
    { const tm = el('tm'); const ms = KINDS[f.kind].apex && /@istest/i.test(f.text) ? testMethods(f.text) : [];
      tm.hidden = !ms.length; tm.innerHTML = `<option value="">All ${ms.length} test methods</option>${ms.map((m) => `<option>${esc(m)}</option>`).join('')}`; }
    $('[data-a="check"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="review"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="lwcprev"]', root).hidden = !['LightningComponentResource', 'ApexPage'].includes(f.kind);
    $('[data-a="fmt"]', root).hidden = !['apex', 'js'].includes(f.lang);
    $('[data-a="runsel"]', root).hidden = f.lang !== 'apex'; // only Apex (and its inline SOQL) can run
    $('[data-a="cov"]', root).hidden = !KINDS[f.kind].apex;
    $('[data-a="cov"]', root).textContent = f.cov ? `🟩 ${f.cov.pct ?? 0}% covered` : '🟩 Coverage';
    el('editor').innerHTML = `<div class="ced"><pre class="ced-gut" aria-hidden="true"></pre><div class="ced-area"><pre class="ced-hl" aria-hidden="true"><code></code></pre><textarea class="ced-ta" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea></div></div>`;
    const ta = $('.ced-ta', el('editor'));
    ta.value = f.text;
    if (sg) sg.detach();
    sg = attachSuggest(ta, f.lang === 'apex' ? { lang: () => 'apex', conn: () => conn } : { provider: (text, pos) => intel(f, text, pos) });
    paint();
    drawMsgs();
    drawOutline();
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
      if (f.ran && f.ranText === f.text && f.ran.has(ln)) return `<span class="ran" title="Ran in the last ▶ Run selection">${ln}</span>`;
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
    raf = requestAnimationFrame(() => { paint(); drawTabs(); if (!el('outline').hidden) drawOutline(); });
  }
  function drawTabs() {
    el('tabs').innerHTML = files.map((f, i) => `<span class="ced-tab ${i === active ? 'on' : ''}" data-tab="${i}" title="${esc(f.path)}">${esc(f.name)}${f.text !== f.original ? ' <b>●</b>' : ''}<span class="x" data-close="${i}">✕</span></span>`).join('');
  }
  let lintT = 0;
  const lintSoon = () => { clearTimeout(lintT); lintT = setTimeout(drawMsgs, 600); };
  function drawMsgs() {
    const f = files[active];
    // LWC JS: quick checks as you work (warnings only; Salesforce still decides on save).
    const lint = f && f.kind === 'LightningComponentResource' && /\.js$/.test(f.path)
      ? lintLwc(f.text, (files.find((x) => x.bundle === f.bundle && /\.html$/.test(x.path)) || {}).text || '') : [];
    const lintHtml = lint.length ? `<div class="card"><b>💡 ${lint.length} suggestion(s)</b>${lint.map((w) => `<div><a href="#" data-line="${w.line}">Line ${w.line}</a> ${esc(w.msg)}</div>`).join('')}</div>` : '';
    el('msgs').innerHTML = lintHtml + (f && f.errors.length ? `<div class="card warn"><b>⚠️ ${f.errors.length} problem(s)</b>${f.errors.map((e) => `<div><a href="#" data-line="${e.line}">${e.line ? `Line ${e.line}${e.col ? ':' + e.col : ''}` : '—'}</a> ${esc(e.problem)}</div>`).join('')}<div class="toolbar">${aiFixButton({ type: f.kind, name: f.name.replace(/\.\w+$/, ''), line: f.errors[0].line || '', message: f.errors.map((e) => `Line ${e.line}: ${e.problem}`).join('\n') })}</div></div>` : '');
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
      // LWC: deploy the bundle like VS Code (every open file of the bundle goes with its edits). Aura still saves per file.
      const mates = f.kind === 'LightningComponentResource' ? files.filter((x) => x.bundle === f.bundle) : [];
      const res = mates.length ? await saveLwcBundle(conn, f.bundle, new Map(mates.map((x) => [x.path, x.text])), { checkOnly, onStatus: (s) => { btn.textContent = `⏳ ${s}…`; } })
        : k.patch ? await savePatch(conn, { kind: f.kind, id: f.id, body: f.text })
        : await saveWithContainer(conn, { kind: f.kind, id: f.id, body: f.text }, { checkOnly, onStatus: (s) => { btn.textContent = `⏳ ${s}…`; } });
      f.errors = res.errors;
      if (res.ok) {
        if (!checkOnly) {
          for (const x of mates) { x.original = x.text; x.errors = []; }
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

  // A test class runs itself. Any other class or trigger runs the tests that covered it before plus tests named after it,
  // then the gutter shows the new coverage (green / red line numbers).
  async function runTests() {
    const f = files[active];
    const btn = $('[data-a="test"]', root);
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ Finding tests…';
    try {
      let ids = [];
      const method = /@istest/i.test(f.text) ? el('tm').value : '';
      if (/@istest/i.test(f.text)) ids = [f.id];
      else {
        const base = f.name.replace(/\.\w+$/, '');
        const [cov, named] = await Promise.all([
          conn.query(`SELECT ApexTestClassId FROM ApexCodeCoverage WHERE ApexClassOrTriggerId = '${f.id}'`, { tooling: true }).catch(() => ({ records: [] })),
          conn.query(`SELECT Id FROM ApexClass WHERE Name IN ('${base}Test', '${base}_Test', '${base}Tests', 'Test${base}', '${base}TriggerTest')`),
        ]);
        ids = [...new Set([...cov.records.map((x) => x.ApexTestClassId), ...named.records.map((x) => x.Id)])];
      }
      if (!ids.length) { el('msgs').innerHTML = `<div class="card warn">🧪 No test covers ${esc(f.name)} yet, and none is named after it (e.g. ${esc(f.name.replace(/\.\w+$/, ''))}Test). Write one with the Apex Test Factory (Test Data tool).</div>`; return; }
      const job = await startRun(conn, ids, method ? [method] : null);
      await waitForRun(conn, job, { onProgress: ({ done, total }) => { btn.textContent = `⏳ ${done}/${total || ids.length} test classes…`; } });
      const res = await fetchResults(conn, job);
      const sum = summarize(res);
      const fails = res.filter((x) => x.outcome !== 'Pass');
      let covNote = '';
      if (!/@istest/i.test(f.text)) {
        const c = await lineCoverage(conn, f.id).catch(() => null);
        if (c) { f.cov = c; f.covText = f.text; paint(); covNote = ` · <b>${c.pct ?? 0}% covered</b> (${c.uncovered.size} red line numbers)`; $('[data-a="cov"]', root).textContent = `🟩 ${c.pct ?? 0}% covered`; }
      }
      el('msgs').innerHTML = `<div class="card ${fails.length ? 'warn' : ''}"><b>🧪 ${sum.total} test(s) in ${ids.length} class(es), ${sum.failed} failed</b>${covNote}
        ${fails.map((x) => `<div>❌ <b>${esc(x.cls)}.${esc(x.method)}</b>: ${esc(x.message)}<pre class="log">${esc(x.stack)}</pre>${aiFixButton({ type: 'ApexClass', name: x.cls, message: `${x.cls}.${x.method}: ${x.message}\n${x.stack || ''}` })}</div>`).join('') || '<div>✅ All passed.</div>'}
        ${f.text !== f.original ? '<div class="muted mini">Tests ran against the saved version in the org, not your unsaved edits.</div>' : ''}</div>`;
    } catch (e) { el('msgs').innerHTML = errorBox(e); }
    finally { btn.disabled = false; btn.textContent = label; }
  }




  // Suggestions for LWC (html, js, css), Aura and Visualforce; Apex and SOQL use the engine in suggest.js.
  const none = { prefix: '', start: 0, items: [] };
  let classNames = null; const auraCache = new Map(); let customTags = null;
  // Rank by what is typed; open the list right after '<', '{', '.', or a quote of an import path.
  const intel = async (f, text, pos) => {
    const r = await intelRaw(f, text, pos);
    if (!r.items.length) return r;
    return { ...r, items: rank(r.items, r.prefix, 50), open: /[<{.]$|\/$/.test(text.slice(0, r.start)) };
  };
  const intelRaw = async (f, text, pos) => {
    const data = orgData(conn) || { objects: async () => [], fields: async () => [] };
    const mate = (re) => (files.find((x) => x.bundle && x.bundle === f.bundle && re.test(x.path)) || {}).text || '';
    if (f.kind === 'LightningComponentResource' && f.lang === 'html') {
      if (!customTags) customTags = (listCache.LWC || (await conn.query(SOURCES.LWC.q, { tooling: true }).catch(() => ({ records: [] }))).records || []).map((r) => `c-${(r.DeveloperName).replace(/([A-Z])/g, (m) => `-${m.toLowerCase()}`)}`);
      return htmlProvider(text, pos, { js: mate(/\.js$/), customs: customTags }) || none;
    }
    if (f.lang === 'js') {
      return (await jsProvider(text, pos, {
        classes: async () => (classNames ||= ((await conn.query('SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name', { max: 5000 }).catch(() => ({ records: [] }))).records || []).map((r) => r.Name)),
        auraMethods: async (cls) => {
          if (!auraCache.has(cls)) {
            const b = ((await conn.query(`SELECT Body FROM ApexClass WHERE Name = '${cls.replace(/\W/g, '')}'`).catch(() => ({ records: [] }))).records[0] || {}).Body || '';
            auraCache.set(cls, [...b.matchAll(/@AuraEnabled[^\n]*\n?\s*(?:public|global)\s+static\s+[\w<>,.\s]+?\s+(\w+)\s*\(/gi)].map((m) => m[1]));
          }
          return auraCache.get(cls);
        },
        objects: data.objects, fields: data.fields,
      })) || none;
    }
    if (f.kind === 'AuraDefinition' && f.lang === 'html') return auraProvider(text, pos, { controller: mate(/Controller\.js$/) }) || none;
    if (f.kind === 'ApexPage' || f.kind === 'ApexComponent') return vfProvider(text, pos) || none;
    if (f.lang === 'css') return cssProvider(text, pos) || none;
    return none;
  };


  // ⇄ The same file in another logged-in org, side by side; you can copy theirs into the editor.
  const others = new Map();
  async function otherOrgFile(oc, f) {
    if (f.kind === 'LightningComponentResource') {
      const r = await oc.query(`SELECT Source FROM LightningComponentResource WHERE FilePath = '${f.path.replace(/'/g, '')}'`, { tooling: true });
      return r.records[0]?.Source;
    }
    if (f.kind === 'AuraDefinition') {
      const [bundle, file] = f.path.split('/');
      const def = Object.entries({ COMPONENT: '.cmp', CONTROLLER: 'Controller.js', HELPER: 'Helper.js', RENDERER: 'Renderer.js', STYLE: '.css', DOCUMENTATION: '.auradoc', DESIGN: '.design', SVG: '.svg', APPLICATION: '.app', EVENT: '.evt' }).find(([, ext]) => file === bundle + ext)?.[0];
      const r = await oc.query(`SELECT Source FROM AuraDefinition WHERE AuraDefinitionBundle.DeveloperName = '${bundle.replace(/\W/g, '')}' AND DefType = '${def || 'COMPONENT'}'`, { tooling: true });
      return r.records[0]?.Source;
    }
    const k = KINDS[f.kind]; const name = f.name.replace(/\.\w+$/, '').replace(/\W/g, '');
    const r = await oc.query(`SELECT ${k.field} FROM ${f.kind} WHERE Name = '${name}' AND NamespacePrefix = null`);
    return r.records[0]?.[k.field];
  }
  async function compareOrg() {
    const f = files[active]; if (!f) return;
    const ss = (await findSessions().catch(() => [])).filter((x) => x.orgId !== conn.orgId);
    if (!ss.length) { toast('Log in to another org in this browser first (a second tab), then try again', 'info'); return; }
    const body = modal(`⇄ ${f.name} in another org`, `<div class="toolbar"><select class="input" data-n="o">${ss.map((x) => `<option value="${esc(x.orgId)}">${esc(x.host.replace(/\.my\.salesforce\.com$/, ''))}</option>`).join('')}</select><button class="btn primary" data-n="go">Compare</button></div><div data-n="res"></div>`);
    const res = $('[data-n="res"]', body);
    const run = async () => {
      const sess = ss.find((x) => x.orgId === $('[data-n="o"]', body).value);
      res.innerHTML = spinner('Reading it from the other org…');
      try {
        let oc = others.get(sess.orgId); if (!oc) { oc = new SFConnection(sess); await oc.init(); others.set(sess.orgId, oc); }
        const theirs = await otherOrgFile(oc, f);
        if (theirs == null) { res.innerHTML = empty(`${f.name} is not in that org.`); return; }
        res.innerHTML = theirs === f.text ? '<div class="ok-box">✅ Same in both orgs.</div>'
          : `<div style="max-height:60vh;overflow:auto">${diffHtml(theirs, f.text, sess.host.replace(/\..*/, ''), 'This editor')}</div><div class="toolbar"><span class="grow"></span><button class="btn sm" data-n="take">⬅ Put theirs in the editor (not saved)</button></div>`;
        const take = $('[data-n="take"]', body);
        if (take) take.onclick = () => { body.closest('.modal').remove(); setText(theirs, 0); toast('The other org\'s version is in the editor; Save to apply it here', 'info'); };
      } catch (e) { res.innerHTML = errorBox(e); }
    };
    $('[data-n="go"]', body).onclick = run;
    if (ss.length === 1) run();
  }


  // 🔍 Review: the Apex Code Analyzer rules on the editor's text, shown under the editor (worst first).
  function review(quiet = false) {
    const f = files[active]; if (!f || !KINDS[f.kind].apex) return 0;
    const issues = analyzeApex(f.name.replace(/\.\w+$/, ''), f.kind === 'ApexTrigger' ? 'trigger' : 'class', f.text).sort((a, b) => sevRank(a.sev) - sevRank(b.sev) || (a.line || 0) - (b.line || 0));
    const box = issues.length ? `<div class="card ${issues.some((x) => x.sev === "Critical" || x.sev === "High") ? 'warn' : ''}"><b>🔍 ${issues.length} review note(s)</b>${issues.slice(0, 40).map((x) => `<div>${x.line ? `<a href="#" data-line="${x.line}">Line ${x.line}</a>` : '—'} <span class="badge">${esc(x.sev || '')}</span> <b>${esc(x.title || x.rule)}</b> <span class="muted mini">${esc(x.fix || x.why || '')}</span></div>`).join('')}</div>` : (quiet ? '' : '<div class="ok-box">🔍 No review notes.</div>');
    el('msgs').insertAdjacentHTML('beforeend', box);
    return issues.length;
  }

  // ---------- outline, go to definition, format, run selection ----------
  function drawOutline() {
    const box = el('outline'); const f = files[active];
    if (box.hidden || !f) return;
    const items = outline(f.text, f.lang);
    box.innerHTML = items.length ? items.map((x) => `<div><a href="#" data-line="${x.line}"><span class="muted mini">${esc(x.kind)}</span> ${esc(x.name)}</a> <span class="muted mini">${x.line}</span></div>`).join('') : '<span class="muted">Nothing to outline in this file.</span>';
  }
  // Ctrl/⌘+click or F12 on a name: a method of this file, else an Apex class of the org.
  async function goToDefinition() {
    const t = ta(); const f = files[active]; if (!t || !f) return;
    const w = wordAt(t.value, t.selectionStart);
    if (!w || !/^[A-Za-z_]\w*$/.test(w)) return;
    const here = outline(f.text, f.lang).find((x) => x.name === w && x.line !== t.value.slice(0, t.selectionStart).split('\n').length);
    if (here) { goLine(here.line); return; }
    try {
      if (!listCache.ApexClass) listCache.ApexClass = (await conn.query(SOURCES.ApexClass.q)).records || [];
      const hit = listCache.ApexClass.find((r) => r.Name.toLowerCase() === w.toLowerCase());
      if (!hit) { toast(`${w} is not a method here or an Apex class in this org`, 'info'); return; }
      el('src').value = 'ApexClass'; await loadList(); await openItem(hit.Id);
    } catch (e) { toast(e.message, 'bad'); }
  }
  function formatFile() {
    const f = files[active]; if (!f) return;
    if (!['apex', 'js'].includes(f.lang)) { toast('Format works on Apex and JavaScript files', 'info'); return; }
    const t = formatCode(f.text);
    if (t === f.text) { toast('Already formatted', 'info'); return; }
    setText(t, 0); toast('Formatted (↺ Revert or History to undo)', 'ok');
  }
  async function runSelection() {
    const t = ta(); const f = files[active]; if (!t || !f) return;
    const sel = t.value.slice(t.selectionStart, t.selectionEnd).trim();
    if (!sel) { toast('Select the code or SOQL to run first', 'info'); return; }
    const soql = sel.replace(/^\[|\]\s*;?$/g, '').trim();
    if (/^select\s/i.test(soql)) { ctx.go('soql', { query: soql.replace(/:\w+/g, (m) => m), autorun: !/:\w/.test(soql) }); return; }
    if (!(await (await import('../guard.js')).confirmWrite(conn, 'Run the selected code as anonymous Apex? It runs as you, and DML changes real data.'))) return;
    el('msgs').innerHTML = spinner('Running the selection…');
    try {
      const r = await conn.executeAnonymousWithLog(sel, [['Apex_code', 'FINER'], ['Db', 'INFO'], ['System', 'INFO']]);
      // Blue line numbers: the selected lines that ran.
      const base = t.value.slice(0, t.selectionStart).split('\n').length - 1 + (t.value.slice(t.selectionStart).match(/^\s*/)[0].split('\n').length - 1);
      const facts = runFacts(r.debugLog);
      f.ran = new Set([...facts.lines].map((n) => n + base)); f.ranText = f.text; paint();
      const debug = (r.debugLog || '').split('\n').filter((l) => l.includes('|USER_DEBUG|')).map((l) => l.split('|').slice(4).join('|'));
      el('msgs').innerHTML = !r.compiled
        ? `<div class="card warn">❌ Compile error${r.line > 0 ? ` at line ${esc(r.line)} of the selection` : ''}: ${esc(r.compileProblem)}</div>`
        : `<div class="card ${r.success ? '' : 'warn'}"><b>${r.success ? '✅ Ran with no errors' : `❌ ${esc(r.exceptionMessage)}`}</b> <span class="muted mini">${facts.lines.size} line(s) ran (blue numbers) · ${facts.soql} SOQL · ${facts.dml} DML${facts.ms != null ? ` · ${facts.ms} ms` : ''}</span>${r.success ? '' : aiFixButton({ type: 'Anonymous Apex', message: `${r.exceptionMessage}\n${r.exceptionStackTrace || ''}\n\nCode:\n${sel.slice(0, 20000)}` })}${debug.length ? `<pre class="log">${esc(debug.join('\n'))}</pre>` : '<div class="muted mini">No System.debug output.</div>'}<div class="toolbar"><button class="btn sm ghost" data-a="fulllog">📜 Full log</button></div></div>`;
      el('msgs').lastLog = r.debugLog || '';
    } catch (e) { el('msgs').innerHTML = errorBox(e); }
  }
  function gotoPrompt() {
    const n = parseInt(prompt('Go to line:') || '', 10);
    if (n > 0) goLine(n);
  }

  // ---------- open resource (Ctrl/⌘+Shift+O) ----------
  async function openResource() {
    const body = modal('🔎 Open resource', `<input class="input" data-n="q" placeholder="Type a name: class, trigger, LWC, Aura, Visualforce…" autocomplete="off"><div data-n="list" style="max-height:55vh;overflow:auto;margin-top:8px">${spinner('Loading everything…')}</div>`, { wide: false });
    const q = $('[data-n="q"]', body); const list = $('[data-n="list"]', body);
    q.focus();
    await Promise.all(Object.keys(SOURCES).map(async (k) => { if (!listCache[k]) listCache[k] = (await conn.query(SOURCES[k].q, { tooling: !!SOURCES[k].tooling }).catch(() => ({ records: [] }))).records || []; }));
    const all = Object.entries(listCache).filter(([k]) => SOURCES[k]).flatMap(([k, rows]) => rows.filter((r) => !isManagedNs(r.NamespacePrefix)).map((r) => ({ src: k, id: r.Id, name: r.Name || r.DeveloperName, hint: SOURCES[k].label.replace(/s$/, '') + (r.TableEnumOrId ? ` · ${r.TableEnumOrId}` : '') })));
    let hits = []; let sel = 0;
    const draw = () => {
      const v = q.value.trim();
      hits = (v ? all.map((x) => ({ ...x, s: fuzzyScore(v, x.name) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s) : all.slice().sort((a, b) => a.name.localeCompare(b.name))).slice(0, 60);
      sel = Math.min(sel, Math.max(0, hits.length - 1));
      list.innerHTML = hits.length ? hits.map((x, i) => `<a href="#" class="ced-item${i === sel ? ' on' : ''}" data-or="${i}" style="display:flex;justify-content:space-between${i === sel ? ';background:var(--accent-soft,rgba(234,117,42,.12))' : ''}"><span>${esc(x.name)}</span><span class="muted mini">${esc(x.hint)}</span></a>`).join('') : empty('Nothing matches.');
    };
    const pick = async (x) => { if (!x) return; body.closest('.modal')?.remove(); el('src').value = x.src; el('q').value = ''; await loadList(); await openItem(x.id); };
    q.addEventListener('input', () => { sel = 0; draw(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, hits.length - 1); draw(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
      if (e.key === 'Enter') { e.preventDefault(); pick(hits[sel]); }
    });
    list.addEventListener('click', (e) => { const a = e.target.closest('[data-or]'); if (a) { e.preventDefault(); pick(hits[+a.dataset.or]); } });
    draw();
  }

  // ---------- new… ----------
  const NEW_KINDS = { class: 'Apex class', trigger: 'Apex trigger', page: 'Visualforce page', component: 'Visualforce component', lwc: 'Lightning Web Component', aura: 'Aura component' };
  function newFile() {
    const body = modal('＋ New', `<div class="form-grid">
      <label>What <select class="input" data-n="kind">${Object.entries(NEW_KINDS).filter(([k]) => !(blocked && (k === 'class' || k === 'trigger'))).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>Name <input class="input" data-n="name" placeholder="MyService"></label>
      <label data-n="tplbox">Template <select class="input" data-n="tpl">${Object.keys(TEMPLATES).map((t) => `<option>${t}</option>`).join('')}</select></label>
      <label data-n="objbox" hidden>Object <input class="input" data-n="obj" list="ceObjs" placeholder="Account"><datalist id="ceObjs"></datalist></label></div>
      <p class="muted mini" data-n="hint"></p>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-n="go">Create</button></div>`, { wide: false });
    const g = (n) => $(`[data-n="${n}"]`, body);
    const hints = { class: '', trigger: 'Creates the trigger with all events; keep the logic in a handler class.', page: '', component: '', lwc: 'Name starts with a small letter, e.g. accountCard. Exposed on record, app and home pages.', aura: '' };
    const onKind = () => {
      const k = g('kind').value;
      g('tplbox').hidden = k !== 'class'; g('objbox').hidden = k !== 'trigger'; g('hint').textContent = hints[k];
      g('name').placeholder = { class: 'MyService', trigger: 'AccountTrigger', page: 'MyPage', component: 'MyComponent', lwc: 'accountCard', aura: 'MyAuraCmp' }[k];
      if (k === 'trigger' && !g('ceObjs' === 'x' ? 'x' : 'obj').dataset.loaded) { g('obj').dataset.loaded = '1'; conn.describeGlobal().then((d) => { $('#ceObjs', body).innerHTML = d.sobjects.filter((o) => o.triggerable).map((o) => `<option value="${esc(o.name)}">`).join(''); }).catch(() => {}); }
    };
    g('kind').onchange = onKind; onKind();
    g('go').onclick = async () => {
      const k = g('kind').value; const name = g('name').value.trim(); const btn = g('go');
      const okName = k === 'lwc' ? /^[a-z][A-Za-z0-9_]{0,39}$/ : /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
      if (!okName.test(name) || /__/.test(name) || /_$/.test(name)) { toast(k === 'lwc' ? 'LWC name: start with a small letter; letters, numbers and single underscores' : 'Use letters, numbers and single underscores; start with a letter', 'bad'); return; }
      const v = conn.apiVersion;
      try {
        btn.disabled = true;
        if (k === 'class') {
          const r = await conn.tooling('/sobjects/ApexClass', { method: 'POST', body: { Name: name, Body: TEMPLATES[g('tpl').value](name) } });
          body.closest('.modal').remove(); toast(`Created ${name}`, 'ok'); delete listCache.ApexClass; el('src').value = 'ApexClass'; await loadList(); await openItem(r.id); return;
        }
        const obj = g('obj').value.trim();
        if (k === 'trigger' && !/^\w+$/.test(obj)) { toast('Pick the object for the trigger', 'bad'); btn.disabled = false; return; }
        const meta = (t, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<${t} xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>${v}</apiVersion>${extra}\n</${t}>\n`;
        const spec = {
          trigger: { type: 'ApexTrigger', src: 'ApexTrigger', files: [[`triggers/${name}.trigger`, NEW_TEMPLATES.trigger(name, obj)], [`triggers/${name}.trigger-meta.xml`, meta('ApexTrigger', '\n    <status>Active</status>')]] },
          page: { type: 'ApexPage', src: 'ApexPage', files: [[`pages/${name}.page`, NEW_TEMPLATES.page(name)], [`pages/${name}.page-meta.xml`, meta('ApexPage', `\n    <label>${name}</label>`)]] },
          component: { type: 'ApexComponent', src: 'ApexComponent', files: [[`components/${name}.component`, NEW_TEMPLATES.component(name)], [`components/${name}.component-meta.xml`, meta('ApexComponent', `\n    <label>${name}</label>`)]] },
          lwc: { type: 'LightningComponentBundle', src: 'LWC', files: [[`lwc/${name}/${name}.html`, NEW_TEMPLATES.lwcHtml(name)], [`lwc/${name}/${name}.js`, NEW_TEMPLATES.lwcJs(name)], [`lwc/${name}/${name}.js-meta.xml`, NEW_TEMPLATES.lwcMeta(v)]] },
          aura: { type: 'AuraDefinitionBundle', src: 'Aura', files: [[`aura/${name}/${name}.cmp`, NEW_TEMPLATES.auraCmp(name)], [`aura/${name}/${name}.cmp-meta.xml`, meta('AuraDefinitionBundle', `\n    <description>${name}</description>`)]] },
        }[k];
        const res = await deployFiles(conn, [...spec.files.map(([n, d]) => ({ name: n, data: d })), { name: 'package.xml', data: buildPackageXml({ [spec.type]: [name] }, v) }], { name: `new-${name}.zip`, onStatus: (st) => { btn.textContent = `⏳ ${st}…`; } });
        if (!/^Succeeded/.test(res.status)) throw new Error([...res.failures.values()][0] || `Deploy ${res.status}`);
        body.closest('.modal').remove(); toast(`Created ${name}`, 'ok');
        delete listCache[spec.src]; el('src').value = spec.src; el('q').value = ''; await loadList();
        const hit = (listCache[spec.src] || []).find((r) => (r.Name || r.DeveloperName) === name);
        if (hit) await openItem(hit.Id);
      } catch (err) { toast(err.message, 'bad'); btn.disabled = false; btn.textContent = 'Create'; }
    };
  }

  // ---------- shortcuts and Developer Console guide ----------
  function showKeys() {
    const m = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
    const keys = [[`${m}+S`, 'Save'], [`${m}+Shift+O`, 'Open resource (any class, trigger, page, component)'], [`${m}+click or F12`, 'Go to the method, or the Apex class, under the cursor'], [`${m}+E`, 'Run the selection (anonymous Apex, or SOQL)'], ['Shift+Alt+F', 'Format the file'], [`${m}+G`, 'Go to line'], [`${m}+/`, 'Comment / uncomment'], ['Tab / Shift+Tab', 'Indent / unindent'], [`${m}+Space`, 'Code suggestions']];
    const dc = [['File › Open / Open Resource', '🔎 Open resource here'], ['File › New', '＋ New here (class, trigger, VF page / component, LWC, Aura)'], ['Debug › Execute Anonymous', '⚡ Execute Anonymous (menu), or ▶ Run selection here'], ['Query Editor', '🔍 SOQL Query'], ['Logs tab, Log Inspector', '📜 Debug Logs (with 📖 log story and Analyze)'], ['Test › New Run, Tests tab', '🧪 Run tests here, or 🧪 Test Runner'], ['Code coverage', '🟩 Coverage here'], ['Problems tab', 'Problems under the editor, red line numbers'], ['Checkpoints / heap dumps', 'Not yet: use System.debug and Debug Logs']];
    modal('⌨ Shortcuts and Developer Console', `<h4>Keys in the Code Editor</h4>${keys.map(([k, d]) => `<div><kbd>${esc(k)}</kbd> ${esc(d)}</div>`).join('')}
      <h4 style="margin-top:12px">Coming from the Developer Console?</h4><table class="grid"><thead><tr><th>Developer Console</th><th>In SF DevKit</th></tr></thead><tbody>${dc.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</tbody></table>`, { wide: false });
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
    if (e.target.classList.contains('ced-ta')) { files[active].text = e.target.value; changed(); if (files[active].kind === 'LightningComponentResource') lintSoon(); return; }
    if (e.target === el('q')) drawList();
  });
  root.addEventListener('scroll', (e) => { if (e.target.classList && e.target.classList.contains('ced-ta')) sync(); }, true);
  root.addEventListener('keyup', (e) => { if (e.target.classList.contains('ced-ta')) sync(); });
  root.addEventListener('click', (e) => { if (e.target.classList.contains('ced-ta')) { sync(); if (e.metaKey || e.ctrlKey) goToDefinition(); } });
  root.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's' && files[active]) { e.preventDefault(); doSave(false); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openResource(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'e' && files[active]) { e.preventDefault(); runSelection(); return; }
    if (e.shiftKey && e.altKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF') && files[active]) { e.preventDefault(); formatFile(); return; }
    if (mod && e.key.toLowerCase() === 'g' && files[active]) { e.preventDefault(); gotoPrompt(); return; }
    if (e.key === 'F12' && e.target.classList.contains('ced-ta')) { e.preventDefault(); goToDefinition(); return; }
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
    if (act === 'side') { const sh = $('.ced-shell', root); sh.classList.toggle('side-off'); a.textContent = sh.classList.contains('side-off') ? '☰' : '⇤'; a.title = sh.classList.contains('side-off') ? 'Show the file list' : 'Hide the file list, for more room to code'; save('codeSideOff', sh.classList.contains('side-off')).catch(() => {}); return; }
    if (act === 'new') newFile();
    if (act === 'open') openResource();
    if (act === 'keys') showKeys();
    if (!f) return;
    if (act === 'outline') { el('outline').hidden = !el('outline').hidden; drawOutline(); }
    if (act === 'fmt') formatFile();
    if (act === 'lwcprev' && f.kind === 'ApexPage') {
      // Visualforce: open /apex/<Page> in a new tab; a page on a standard controller can take a record Id.
      if (f.text !== f.original) toast('The preview shows the saved version: save your changes first to see them', 'info');
      const needsId = /standardController\s*=/i.test(f.text);
      const rid = needsId ? (prompt('This page uses a standard controller. Record Id to open it with (optional):') || '').trim() : '';
      if (rid && !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(rid)) { toast('That is not a record Id', 'bad'); return; }
      window.open(`${conn.baseUrl}/apex/${encodeURIComponent(f.name.replace(/\.page$/, ''))}${rid ? `?id=${rid}` : ''}`, '_blank', 'noopener');
      return;
    }
    if (act === 'lwcprev') { if (files.some((x) => x.bundle === f.bundle && x.text !== x.original)) toast('The preview shows the saved version: save your changes first to see them', 'info'); ctx.go('lwcpreview', { bundleId: f.bundle }); }
    if (act === 'runsel') runSelection();
    if (act === 'fulllog') modal('Debug log', `<pre class="log" style="max-height:65vh;overflow:auto">${esc(el('msgs').lastLog || '')}</pre>`);
    if (act === 'save') doSave(false);
    if (act === 'check') doSave(true).then(() => review(true));
    if (act === 'review') { drawMsgs(); review(); }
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
    if (act === 'orgcmp') compareOrg();
    if (act === 'skel') {
      const cls = f.name.replace(/\.\w+$/, '');
      const body = modal(`🧪 Test class for ${cls}`, `<label>Name <input class="input" data-k="n" value="${esc(cls.slice(0, 36))}Test"></label><textarea class="code" rows="18" data-k="t">${esc(testSkeleton(f.text, `${cls.slice(0, 36)}Test`))}</textarea>
        <p class="muted mini">One test per public method, with sample arguments. Fill in the test data and the asserts before you rely on it.</p>
        <div class="toolbar"><button class="btn" data-k="copy">📋 Copy</button><span class="grow"></span><button class="btn primary" data-k="make">＋ Create in this org</button></div>`);
      const k = (n) => body.querySelector(`[data-k="${n}"]`);
      k('n').oninput = () => { k('t').value = k('t').value.replace(/private class \w+/, `private class ${k('n').value.trim()}`); };
      k('copy').onclick = () => navigator.clipboard.writeText(k('t').value).then(() => toast('Copied', 'ok'));
      k('make').onclick = async () => {
        const name = k('n').value.trim();
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) { toast('Use letters, numbers and _ (40 at most)', 'bad'); return; }
        try { k('make').disabled = true; const r = await conn.tooling('/sobjects/ApexClass', { method: 'POST', body: { Name: name, Body: k('t').value } }); body.closest('.modal').remove(); toast(`Created ${name}`, 'ok'); delete listCache.ApexClass; await openItem(r.id); }
        catch (err) { k('make').disabled = false; toast(err.message, 'bad'); }
      };
    }
    if (act === 'usages') {
      const kind = { ApexClass: 'class', ApexTrigger: 'trigger', ApexPage: 'page', ApexComponent: 'vfcomp' }[f.kind] || (f.kind === 'LightningComponentResource' ? 'lwc' : f.kind === 'AuraDefinition' ? 'aura' : '');
      const segs = String(f.path || '').split('/');
      const name = f.bundle ? segs[segs.length - 2] || segs[0] : f.name.replace(/\.\w+$/, ''); // a bundle file's folder is the component name
      ctx.go('whereused', { kind, name, dir: 'used' });
    }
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
  load('codeSideOff', false).then((off) => { if (off) $('[data-a="side"]', root).click(); }).catch(() => {});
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
