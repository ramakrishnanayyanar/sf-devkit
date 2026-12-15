import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, debounce, modal, toast, copyText, mdLite, load, save } from '../util.js';
import { askClaude, SF_SYSTEM } from '../ai.js';
import { diffHtml } from '../diff.js';
import { openArgFor } from '../errors.js';
import { analyzeApex, analyzeTriggers, fileScore, sevRank, RULES, CATEGORIES } from '../apexlint.js';
import { ENGINES, ENGINE_RULES, findDuplicates, regexRules, lintLwc, retireCheck, flowIssues } from '../codeengines.js';
import { buildFlowGraph, lintFlow } from '../flowviz.js';

const ALL_RULES = { ...Object.fromEntries(Object.entries(RULES).map(([k, r]) => [k, { engine: 'pmd', ...r }])), ...ENGINE_RULES };
// Runs fn over items, n at a time.
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }
import { buildReportHtml } from '../access-core.js';
import { downloadXlsx } from '../xlsx.js';

// What can be picked and scanned. list() returns [{id, name, sub}] for the picker; ids are what scan() reads.
const KIND = {
  class: { label: 'Apex classes', one: 'Class', icon: '📄' },
  trigger: { label: 'Apex triggers', one: 'Trigger', icon: '⚡' },
  lwc: { label: 'Lightning Web Components', one: 'LWC', icon: '🧩' },
  flow: { label: 'Flows', one: 'Flow', icon: '🌊' },
  resource: { label: 'JS static resources', one: 'Static resource', icon: '📦' },
};
const APEX_ENGINES = ['pmd', 'cpd', 'regex'];

export function mount(root, ctx) {
  const { conn } = ctx;
  const bodies = new Map(); // id -> { name, kind, body } from the last scan
  let issues = [];
  let files = [];
  const lists = {}; // kind -> [{id, name, sub}] once loaded
  const picked = Object.fromEntries(Object.keys(KIND).map((k) => [k, new Map()])); // kind -> Map(id -> name)
  let curKind = 'class';
  root.innerHTML = `
    <div class="pane-head"><h2>🧪 Apex Code Analyzer</h2><p class="sub">Checks Apex classes, triggers, Lightning Web Components, flows and JavaScript static resources the way Salesforce Code Analyzer does: PMD-style Apex rules, CPD copy-paste detection, Regex rules, ESLint for LWC, RetireJS and a Flow scanner. Pick what to scan, or scan everything. Nothing is changed in the org.</p></div>
    <details class="note"><summary><b>What it checks</b> (${Object.keys(ALL_RULES).length} rules + flow rules)</summary>
      ${table([{ key: 'engine', label: 'Engine', render: (r) => esc(ENGINES[r.engine].label) }, { key: 'cat', label: 'Category' }, { key: 'sev', label: 'Severity' }, { key: 'title', label: 'Rule' }, { key: 'fix', label: 'How to fix' }], Object.values(ALL_RULES))}
      <p class="mini muted">Engines by type: classes and triggers → PMD, CPD, Regex · LWC → ESLint · flows → Flow Scanner · static resources → RetireJS. Salesforce Graph Engine needs a Java server and is not included.</p>
    </details>
    <div class="pk3 ca-pick">
      <div class="pkc"><div class="pkh">1 · What to scan</div>
        <label class="mini">Scope <select class="input sm" data-el="scope"><option value="mine">My code (no managed packages)</option><option value="all">Everything I can see</option></select></label>
        <div data-el="kinds"></div>
        <div class="pkf mini"><b>Apex rule sets</b>${APEX_ENGINES.map((k) => `<label class="chk" title="${esc(ENGINES[k].what)}"><input type="checkbox" data-eng="${k}" checked> ${esc(ENGINES[k].label)}</label>`).join('')}</div>
      </div>
      <div class="pkc"><div class="pkh" data-el="lh"></div>
        <input class="input sm" data-el="pq" placeholder="Search by name…">
        <div class="pkf"><button class="btn sm ghost" data-a="tick">Tick shown</button><button class="btn sm ghost" data-a="untick">Untick shown</button><span class="muted mini" data-el="ln"></span></div>
        <div data-el="items"></div>
      </div>
      <div class="pkc"><div class="pkh">3 · Selected <span class="pkb" data-el="nsel">0</span></div>
        <div data-el="sel"></div>
        <div class="pkf"><button class="btn primary" data-a="scan">▶ Scan selected</button><button class="btn" data-a="scanall" title="Every class, trigger, LWC, active flow and JS static resource in scope">⚡ Scan everything</button><button class="btn sm ghost" data-a="clear">Clear</button></div>
      </div>
    </div>
    <div data-el="out">${empty('Pick classes, triggers, components or flows and click ▶ Scan selected, or ⚡ Scan everything.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const mine = () => el('scope').value === 'mine';
  const nsWhere = (field = 'NamespacePrefix') => (mine() ? (conn.namespace ? `(${field} = null OR ${field} = '${conn.namespace.replace(/[^\w]/g, '')}')` : `${field} = null`) : '');
  const wh = (...p) => { const x = p.filter(Boolean); return x.length ? ` WHERE ${x.join(' AND ')}` : ''; };

  load('caEngines', null).then((v) => { if (v) root.querySelectorAll('[data-eng]').forEach((c) => { c.checked = v.includes(c.dataset.eng); }); });
  const on = (k) => root.querySelector(`[data-eng="${k}"]`).checked;
  const progress = (t) => { el('out').innerHTML = spinner(t); };
  const addFile = (id, name, kind, list) => files.push({ id, name, kind, issues: list.length, high: list.filter((i) => i.sev === 'High').length, score: fileScore(list) });

  // ---------- picker ----------
  const LISTS = {
    class: () => conn.query(`SELECT Id, Name FROM ApexClass${wh(nsWhere())} ORDER BY Name`, { max: 20000 }).then((r) => r.records.map((x) => ({ id: x.Id, name: x.Name }))),
    trigger: () => conn.query(`SELECT Id, Name, TableEnumOrId FROM ApexTrigger${wh(nsWhere())} ORDER BY Name`, { max: 5000 }).then((r) => r.records.map((x) => ({ id: x.Id, name: x.Name, sub: x.TableEnumOrId }))),
    lwc: () => conn.query(`SELECT Id, DeveloperName, NamespacePrefix FROM LightningComponentBundle${wh(nsWhere())} ORDER BY DeveloperName`, { tooling: true, max: 5000 }).then((r) => r.records.map((x) => ({ id: x.Id, name: x.DeveloperName }))),
    flow: () => conn.query(`SELECT ApiName, Label, IsActive, ActiveVersionId, LatestVersionId, ProcessType FROM FlowDefinitionView${wh(nsWhere())} ORDER BY Label`).then((r) => r.records.map((x) => ({ id: x.ActiveVersionId || x.LatestVersionId, name: x.Label || x.ApiName, sub: `${x.IsActive ? 'Active' : 'Inactive'} · ${x.ProcessType || ''}`, active: x.IsActive })).filter((x) => x.id)),
    resource: () => conn.query(`SELECT Id, Name, BodyLength FROM StaticResource${wh(nsWhere(), "ContentType LIKE '%javascript%'")} ORDER BY Name`, { max: 2000 }).then((r) => r.records.map((x) => ({ id: x.Id, name: x.Name, sub: `${Math.round(x.BodyLength / 1024)} KB` }))),
  };
  const nPicked = () => Object.values(picked).reduce((a, m) => a + m.size, 0);
  function drawKinds() {
    el('kinds').innerHTML = Object.entries(KIND).map(([k, d]) => `<button class="pkrow${k === curKind ? ' on' : ''}" data-k="${k}"><span>${d.icon} ${d.label}${lists[k] ? ` <span class="muted mini">${lists[k].length}</span>` : ''}</span>${picked[k].size ? `<span class="pkb">${picked[k].size}</span>` : ''}</button>`).join('');
  }
  async function drawItems() {
    drawKinds();
    el('lh').textContent = `2 · ${KIND[curKind].label}`;
    if (!lists[curKind]) {
      el('items').innerHTML = spinner('Loading…');
      try { lists[curKind] = await LISTS[curKind](); } catch (e) { el('items').innerHTML = errorBox(e); return; }
      drawKinds();
    }
    const q = el('pq').value.trim().toLowerCase();
    const shown = lists[curKind].filter((x) => !q || `${x.name} ${x.sub || ''}`.toLowerCase().includes(q));
    el('ln').textContent = `${shown.length} of ${lists[curKind].length}`;
    el('items').innerHTML = shown.slice(0, 500).map((x) => `<label class="pkm"><input type="checkbox" data-pick="${esc(x.id)}" ${picked[curKind].has(x.id) ? 'checked' : ''}><span>${esc(x.name)}${x.sub ? `<small class="muted">${esc(x.sub)}</small>` : ''}</span></label>`).join('')
      + (shown.length > 500 ? `<p class="muted mini">Showing 500. Search to narrow the list.</p>` : '') || empty('Nothing here.');
    el('items').shown = shown;
  }
  function drawSel() {
    const n = nPicked();
    el('nsel').textContent = n;
    el('sel').innerHTML = n ? Object.entries(picked).filter(([, m]) => m.size).map(([k, m]) => `<div class="pksel"><b class="mini">${KIND[k].icon} ${KIND[k].label} (${m.size})</b>${[...m].map(([id, name]) => `<div class="pkm2"><span>${esc(name)}</span><button class="link" data-unpick="${k}|${esc(id)}" title="Remove">✕</button></div>`).join('')}</div>`).join('')
      : '<p class="muted mini">Nothing picked yet. Tick items in the middle column, or use ⚡ Scan everything.</p>';
    root.querySelector('[data-a="scan"]').disabled = !n;
    root.querySelector('[data-a="scan"]').textContent = n ? `▶ Scan ${n} selected` : '▶ Scan selected';
  }
  drawItems(); drawSel();

  // ---------- scan ----------
  // Query by Ids in chunks of 200, or everything in scope when ids is null.
  async function byIds(base, ids, opts = {}, field = 'Id', extra = '') {
    if (!ids) return (await conn.query(`${base}${wh(nsWhere(opts.ns || 'NamespacePrefix'), extra)}`, opts)).records;
    const out = [];
    for (let i = 0; i < ids.length; i += 200) out.push(...(await conn.query(`${base}${wh(`${field} IN ('${ids.slice(i, i + 200).join("','")}')`, extra)}`, opts)).records);
    return out;
  }

  async function scan(everything) {
    save('caEngines', APEX_ENGINES.filter(on));
    const want = (k) => (everything ? null : [...picked[k].keys()]);
    const has = (k) => everything || picked[k].size > 0;
    issues = []; files = []; bodies.clear();
    try {
      if (has('class') || has('trigger')) {
        progress('Downloading Apex source…');
        const [classes, triggers] = await Promise.all([
          has('class') ? byIds('SELECT Id, Name, Body, ApiVersion FROM ApexClass', want('class'), { max: 20000 }) : [],
          has('trigger') ? byIds('SELECT Id, Name, Body, TableEnumOrId, ApiVersion FROM ApexTrigger', want('trigger'), { max: 5000 }) : [],
        ]);
        progress(`Analysing ${classes.length + triggers.length} Apex files…`);
        await new Promise((r) => setTimeout(r, 10));
        for (const [recs, kind] of [[classes, 'class'], [triggers, 'trigger']]) for (const c of recs) {
          if (!c.Body || c.Body === '(hidden)') continue;
          bodies.set(c.Id, { name: c.Name, kind, body: c.Body });
          const list = [...(on('pmd') ? analyzeApex(c.Name, kind, c.Body) : []), ...(on('regex') ? regexRules(c.Name, c.Body, c.ApiVersion) : [])].map((i) => ({ ...i, id: c.Id, kind: KIND[kind].one }));
          issues.push(...list);
          addFile(c.Id, c.Name, KIND[kind].one, list);
        }
        if (on('pmd')) issues.push(...analyzeTriggers(triggers).map((i) => ({ ...i, engine: 'pmd', kind: 'Trigger' })));
        if (on('cpd') && bodies.size > 1) issues.push(...findDuplicates([...bodies].map(([id, b]) => ({ id, name: b.name, body: b.body, kind: KIND[b.kind].one }))).map((i) => ({ ...i, kind: KIND[bodies.get(i.id)?.kind]?.one || 'Apex' })));
      }
      if (has('lwc')) {
        progress('ESLint: reading Lightning Web Components…');
        const recs = await byIds('SELECT Id, FilePath, Source, LightningComponentBundleId FROM LightningComponentResource', want('lwc'), { tooling: true, max: 10000, ns: 'LightningComponentBundle.NamespacePrefix' }, 'LightningComponentBundleId', "Format = 'js'");
        for (const f of recs.filter((x) => !/__tests__|\.test\.js$/.test(x.FilePath))) {
          const list = lintLwc(f.FilePath, f.Source).map((i) => ({ ...i, id: f.LightningComponentBundleId, kind: 'LWC' }));
          issues.push(...list);
          addFile(f.LightningComponentBundleId, f.FilePath, 'LWC', list);
        }
      }
      if (has('resource')) {
        progress('RetireJS: checking JavaScript static resources…');
        const recs = everything ? await byIds('SELECT Id, Name, BodyLength FROM StaticResource', null, { max: 2000 }, 'Id', "ContentType LIKE '%javascript%'") : [...picked.resource].map(([Id, Name]) => ({ Id, Name, BodyLength: 0 }));
        await pool(recs.filter((x) => x.BodyLength < 5e6), 4, async (sr) => {
          const body = await conn.rest(`/sobjects/StaticResource/${sr.Id}/Body`, { text: true }).catch(() => '');
          const list = retireCheck(sr.Name, body).map((i) => ({ ...i, id: sr.Id, kind: 'Static resource' }));
          issues.push(...list);
          addFile(sr.Id, sr.Name, 'Static resource', list);
        });
      }
      if (has('flow')) {
        let todo = everything ? (lists.flow || await LISTS.flow()).filter((f) => f.active) : [...picked.flow].map(([id, name]) => ({ id, name }));
        // shortcut: at most 300 flows per scan; each needs its own Metadata query.
        const skipped = todo.length - 300;
        todo = todo.slice(0, 300);
        let done = 0;
        await pool(todo, 4, async (f) => {
          progress(`Flow Scanner: ${++done} of ${todo.length} flows…`);
          const rec = (await conn.query(`SELECT Id, Metadata FROM Flow WHERE Id = '${f.id}'`, { tooling: true }).catch(() => ({ records: [] }))).records[0];
          if (!rec?.Metadata) return;
          const list = flowIssues(f.name, lintFlow(buildFlowGraph(rec.Metadata))).map((i) => ({ ...i, id: f.id, kind: 'Flow' }));
          issues.push(...list);
          addFile(f.id, f.name, 'Flow', list);
        });
        if (skipped > 0) issues.push({ rule: 'ENGINE_NOTE', engine: 'flow', cat: '', sev: 'Info', title: `Only 300 flows are scanned at a time; ${skipped} more were skipped. Pick them to scan them.`, file: '', kind: 'Flow', snippet: '' });
      }
      issues.sort((a, b) => sevRank(a.sev) - sevRank(b.sev) || a.file.localeCompare(b.file) || (a.line || 0) - (b.line || 0));
      files.sort((a, b) => a.score - b.score || b.issues - a.issues);
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  function draw() {
    const count = (s) => issues.filter((i) => i.sev === s).length;
    const avg = files.length ? Math.round(files.reduce((n, f) => n + f.score, 0) / files.length) : 100;
    const g = new Map();
    for (const i of issues) { const r = g.get(i.rule) || g.set(i.rule, { k: i.rule, engine: i.engine, cat: i.cat, sev: i.sev, title: i.title, fix: i.fix, n: 0 }).get(i.rule); r.n++; }
    const byRule = [...g.values()].sort((a, b) => sevRank(a.sev) - sevRank(b.sev) || b.n - a.n);
    const engs = [...new Set(issues.map((i) => i.engine))];
    const kinds = [...new Set(issues.map((i) => i.kind).filter(Boolean))];
    el('out').innerHTML = `
      <div class="cards small">
        <div class="card"><div class="v">${files.length}</div><div class="l">Files scanned</div></div>
        <div class="card ${avg >= 85 ? 'ok' : avg >= 60 ? 'warn' : 'bad'}"><div class="v">${avg}</div><div class="l">Average health (0–100)</div></div>
        <div class="card bad"><div class="v">${count('High')}</div><div class="l">High</div></div>
        <div class="card warn"><div class="v">${count('Medium')}</div><div class="l">Medium</div></div>
        <div class="card"><div class="v">${count('Low')}</div><div class="l">Low</div></div>
      </div>
      ${byRule.length ? `<h4>By rule</h4>${table([{ key: 'engine', label: 'Engine', render: (r) => esc(ENGINES[r.engine]?.label || r.engine) }, { key: 'cat', label: 'Category' }, { key: 'sev', label: 'Severity', render: (r) => `<span class="badge ${r.sev === 'High' ? 'bad' : r.sev === 'Medium' ? 'warn' : 'muted'}">${esc(r.sev)}</span>` }, { key: 'title', label: 'Rule' }, { key: 'n', label: 'Found' }, { key: 'fix', label: 'How to fix', render: (r) => `<small>${esc(r.fix)}</small>` }], byRule)}` : '<div class="ok-box">✔ No issues found.</div>'}
      <h4>Issues <select data-el="ftype"><option value="">All types</option>${kinds.map((k) => `<option>${esc(k)}</option>`).join('')}</select> <select data-el="fsev"><option value="">All severities</option><option>High</option><option>Medium</option><option>Low</option><option>Info</option></select>
        <select data-el="feng"><option value="">All engines</option>${engs.map((k) => `<option value="${k}">${esc(ENGINES[k]?.label || k)}</option>`).join('')}</select>
        <select data-el="fcat"><option value="">All categories</option>${CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select>
        <input class="input sm" data-el="fq" placeholder="Filter by file or rule…"> </h4>
      <div class="toolbar"><span class="muted mini">Export</span><button class="btn sm" data-x="xlsx">⬇ Excel</button><button class="btn sm" data-x="csv">⬇ CSV</button><button class="btn sm" data-x="html">🌐 HTML report</button><button class="btn sm" data-x="pdf">🖨 PDF</button></div>
      <div data-el="it"></div>
      <h4>Files (worst first)</h4>
      ${table([{ key: 'name', label: 'File', render: (r) => (r.id ? `<a href="${esc(fileUrl(r.kind, r.id))}" target="_blank" rel="noopener">${esc(r.name)}</a>` : esc(r.name)) }, { key: 'kind', label: 'Type' }, { key: 'score', label: 'Health', render: (r) => `<span class="badge ${r.score >= 85 ? 'ok' : r.score >= 60 ? 'warn' : 'bad'}">${r.score}</span>` }, { key: 'high', label: 'High' }, { key: 'issues', label: 'All issues' }, { key: 'doc', label: '', render: (r) => (r.issues && bodies.has(r.id) ? `<button class="btn sm ai-btn" data-doc="${esc(r.id)}" title="Ask AI to fix this file's issues. Shows a diff; nothing is saved.">🩺 Code Doctor</button>` : '') }], files, { maxRows: 500 })}
      <div class="note">Static checks give a fast first pass; they can miss issues or flag code that is fine on purpose. Treat results as a review list.</div>`;
    const drawIssues = () => {
      const ty = el('ftype').value, s = el('fsev').value, en = el('feng').value, ct = el('fcat').value;
      const q = el('fq').value.toLowerCase();
      el('it').innerHTML = table([
        { key: 'sev', label: 'Severity', render: (r) => `<span class="badge ${r.sev === 'High' ? 'bad' : r.sev === 'Medium' ? 'warn' : 'muted'}">${esc(r.sev)}</span>` },
        { key: 'kind', label: 'Type', render: (r) => `<span class="badge muted">${esc(r.kind || '')}</span>` },
        { key: 'file', label: 'Name', render: (r) => `${r.id ? `<a href="${esc(fileUrl(r.kind, r.id))}" target="_blank" rel="noopener">${esc(r.file)}</a>` : esc(r.file)}${editArg(r) ? ` <button class="link" data-edit="${esc(editArg(r))}" title="Open in the Code Editor at this line">✏️</button>` : ''}` },
        { key: 'line', label: 'Line / element', render: (r) => (r.line ? `<b>${r.line}</b>` : r.kind === 'Flow' && r.snippet ? `<code>${esc(r.snippet)}</code>` : '') },
        { key: 'engine', label: 'Engine', render: (r) => `<small>${esc(ENGINES[r.engine]?.label || r.engine || '')}</small>` },
        { key: 'cat', label: 'Category', render: (r) => `<small>${esc(r.cat || '')}</small>` },
        { key: 'title', label: 'Issue' },
        { key: 'snippet', label: 'Code', render: (r) => `<code class="snip">${esc(r.snippet)}</code>` },
      ], issues.filter((i) => (!ty || i.kind === ty) && (!s || i.sev === s) && (!en || i.engine === en) && (!ct || i.cat === ct) && (!q || `${i.file} ${i.title}`.toLowerCase().includes(q))), { maxRows: 2000 });
    };
    el('ftype').addEventListener('change', drawIssues);
    el('fsev').addEventListener('change', drawIssues);
    el('feng').addEventListener('change', drawIssues);
    el('fcat').addEventListener('change', drawIssues);
    el('fq').addEventListener('input', debounce(drawIssues, 200));
    drawIssues();
  }

  // Code Editor argument: apex:Name:line, trigger:Name:line, lwc:bundle
  const editArg = (r) => (r.kind === 'Class' ? `apex:${r.file}${r.line ? ':' + r.line : ''}` : r.kind === 'Trigger' ? `trigger:${r.file}${r.line ? ':' + r.line : ''}` : r.kind === 'LWC' ? `lwc:${String(r.file).split('/')[1] || ''}` : '');
  const fileUrl = (kind, id) => (kind === 'Flow' ? `${conn.lightningUrl}/builder_platform_interaction/flowBuilder.app?flowId=${id}` : `${conn.baseUrl}/${id}`);
  const cols = [{ key: 'sev', label: 'Severity' }, { key: 'kind', label: 'Type' }, { key: 'file', label: 'Name' }, { key: 'line', label: 'Line' }, { key: 'engine', label: 'Engine' }, { key: 'cat', label: 'Category' }, { key: 'title', label: 'Issue' }, { key: 'fix', label: 'How to fix' }, { key: 'snippet', label: 'Code' }];
  // AI-2 Code Doctor: sends one file and its analyzer findings to the AI, shows the suggested fix as a diff.
  // Never saves anything: the user copies the code or opens the file in the Code Editor.
  async function doctor(id, btn) {
    const f = bodies.get(id);
    if (!f) return;
    if (f.body.length > 60000) { toast('This file is too large for Code Doctor (over 60,000 characters).', 'bad'); return; }
    const list = issues.filter((i) => i.id === id);
    const prompt = `Fix the issues below in this Apex ${f.kind}. Keep its behaviour and public method signatures the same. `
      + `First give a short bullet list of what you changed and why, then the COMPLETE corrected ${f.kind} in one apex code block.\n\n`
      + `File: ${f.name}\nIssues found by the static analyzer:\n${list.map((i) => `- [${i.sev}] ${i.title}${i.line ? ` (line ${i.line})` : ''}: ${i.snippet}`).join('\n')}\n\n`
      + `Source:\n\`\`\`apex\n${f.body}\n\`\`\``;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ Working…';
    let answer;
    try { answer = await askClaude(SF_SYSTEM, prompt, { maxTokens: 16000 }); } catch (e) { toast(e.message, 'bad'); btn.disabled = false; btn.textContent = label; return; }
    btn.disabled = false; btn.textContent = label;
    const blocks = [...answer.matchAll(/```(?:apex|java)?[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]).sort((a, b) => b.length - a.length);
    const fixed = blocks[0] || '';
    const notes = answer.replace(/```[\s\S]*?```/g, '').trim();
    const open = openArgFor(f.kind === 'class' ? 'ApexClass' : 'ApexTrigger', f.name);
    const body = modal(`🩺 Code Doctor: ${f.name}`, `
      <div class="note">AI suggestions can be wrong. Review every change and run your tests. Nothing has been saved to the org.</div>
      ${notes ? `<div class="ai-answer">${mdLite(notes)}</div>` : ''}
      ${fixed ? `<h4>Suggested change</h4><div style="max-height:50vh;overflow:auto">${diffHtml(f.body, fixed, 'Current', 'Suggested')}</div>` : '<div class="error-box">The answer had no code block. The full answer is shown above.</div>'}
      <div class="toolbar"><span class="grow"></span>${fixed ? '<button class="btn" data-d="copy">📋 Copy suggested code</button>' : ''}${open ? '<button class="btn primary" data-d="open">✏️ Open in Code Editor</button>' : ''}</div>`);
    body.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-d]');
      if (!b) return;
      if (b.dataset.d === 'copy') copyText(fixed);
      if (b.dataset.d === 'open') { body.closest('.modal').remove(); ctx.go('codeedit', { arg: open }); }
    });
  }

  root.addEventListener('click', (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) { ctx.go('codeedit', { arg: ed.dataset.edit }); return; }
    const d = e.target.closest('[data-doc]');
    if (d) { doctor(d.dataset.doc, d); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'scan') scan(false);
    if (act === 'scanall') scan(true);
    if (act === 'tick' || act === 'untick') { for (const x of el('items').shown || []) { if (act === 'tick') picked[curKind].set(x.id, x.name); else picked[curKind].delete(x.id); } drawItems(); drawSel(); }
    if (act === 'clear') { Object.values(picked).forEach((m) => m.clear()); drawItems(); drawSel(); }
  });
  root.addEventListener('click', (e) => {
    const k = e.target.closest('[data-k]');
    if (k) { curKind = k.dataset.k; el('pq').value = ''; drawItems(); return; }
    const u = e.target.closest('[data-unpick]');
    if (u) { const [kk, id] = u.dataset.unpick.split('|'); picked[kk].delete(id); drawItems(); drawSel(); return; }
    const x = e.target.closest('[data-x]');
    if (x) exportAs(x.dataset.x);
  });
  root.addEventListener('change', (e) => {
    const pk = e.target.dataset.pick;
    if (pk) { const it = lists[curKind].find((i) => i.id === pk); e.target.checked ? picked[curKind].set(pk, it.name) : picked[curKind].delete(pk); drawKinds(); drawSel(); return; }
    if (e.target === el('scope')) { Object.keys(lists).forEach((kk) => delete lists[kk]); Object.values(picked).forEach((m) => m.clear()); drawItems(); drawSel(); }
  });
  el('pq').addEventListener('input', debounce(drawItems, 200));

  function reportHtml(rows) {
    const sev = (n) => issues.filter((i) => i.sev === n).length;
    return buildReportHtml({
      title: 'Code analysis report', org: conn.org ? conn.org.Name : conn.host, when: new Date().toLocaleString(), by: conn.user && conn.user.Name,
      sections: [
        { heading: `Summary: ${files.length} files · ${sev('High')} high · ${sev('Medium')} medium · ${sev('Low')} low · ${sev('Info')} info`, columns: [{ key: 'kind', label: 'Type' }, { key: 'name', label: 'Name' }, { key: 'score', label: 'Health' }, { key: 'high', label: 'High' }, { key: 'issues', label: 'Issues' }], rows: files.filter((f) => f.issues) },
        { heading: 'Issues', columns: cols, rows },
      ],
    });
  }
  function exportAs(fmt) {
    if (!issues.length) { toast('Run a scan first', 'info'); return; }
    const name = `code_analysis_${stamp()}`;
    // Flows have no line numbers; the element name stands in.
    const rows = issues.map((i) => ({ ...i, engine: ENGINES[i.engine]?.label || i.engine, line: i.line || (i.kind === 'Flow' && i.snippet ? `Element: ${i.snippet}` : '') }));
    if (fmt === 'csv') download(`${name}.csv`, toCSV(cols, rows));
    if (fmt === 'xlsx') downloadXlsx(`${name}.xlsx`, cols, rows, 'Issues');
    if (fmt === 'html') download(`${name}.html`, reportHtml(rows), 'text/html;charset=utf-8');
    if (fmt === 'pdf') {
      // The browser's print dialog saves the report as PDF ("Save as PDF").
      const fr = Object.assign(document.createElement('iframe'), { srcdoc: reportHtml(rows) });
      fr.style.cssText = 'position:fixed;width:0;height:0;border:0';
      fr.onload = () => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 60000); };
      document.body.append(fr);
    }
  }
  return {};
}
