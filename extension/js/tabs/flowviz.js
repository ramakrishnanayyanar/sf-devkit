import { diffHtml } from '../diff.js';
import { $, esc, fmtDate, spinner, errorBox, empty, table, download, stamp, toast, copyText, toCSV, debounce, load, save, modal } from '../util.js';
import { flowRuns, runPath, refNames, traceRef, flowUses, focusIds, collapseIds, subGraph, describeNode, readingOrder, executionOrder } from '../flowtools.js';
import { loadAutomation } from '../automation.js';
import { findSessions, SFConnection } from '../sf.js';
import { buildReportHtml } from '../access-core.js';
import { downloadXlsx } from '../xlsx.js';
import { askClaude, SF_SYSTEM } from '../ai.js';
import { runMode, flowVars, debugApex, readPieces, limitsFromLog, flowKind, screenUrl, outputDiffs } from '../flowdebug.js';
import { confirmWrite } from '../guard.js';
import { flowApexTest } from '../more.js';
import { buildFlowGraph, renderFlowSvg, lintFlow, diffFlows, diffEdges, diffMeta, edgeKey, flowXml, toMermaid, KINDS, nodeSub, valueText, changeSummary } from '../flowviz.js';

const RICH_FIELDS = 'Description, TriggerObjectOrEventLabel, RecordTriggerType';
const LIST_FIELDS = 'Id, DurableId, ApiName, Label, ProcessType, TriggerType, IsActive, ActiveVersionId, LatestVersionId, LastModifiedDate, LastModifiedBy, NamespacePrefix';
const SEV = { high: '🔴 High', medium: '🟠 Medium', warning: '🟡 Warning', low: '🔵 Low' };
const TOOLS = { debug: '▶ Debug (run with inputs)', trace: '🔍 Trace a field / variable', replay: '🐞 Replay a debug log', uses: '🔗 Where used', versions: '🕒 Version timeline', doc: '📄 Document', org: '🌐 Compare with another org' };
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); })); }
const printHtml = (html) => { const fr = Object.assign(document.createElement('iframe'), { srcdoc: html }); fr.style.cssText = 'position:fixed;width:0;height:0;border:0'; fr.onload = () => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 60000); }; document.body.append(fr); };

export function mount(root, ctx) {
  const { conn } = ctx;
  const isManagedNs = (ns) => (conn.isManaged ? conn.isManaged(ns) : !!ns);
  let flows = [];
  let cur = null; // {def, versions, versionId, graph, issues}
  let zoom = 1;
  let selected = '';
  let viewMode = null; // {type:'focus', id} | {type:'collapse', ids:Set}
  let overlay = {}; // {hl, tags, edgeMarks} from the trace / replay tools
  let shownG = null; // the graph drawn now (whole flow, focused or collapsed)
  let tool = '';

  root.innerHTML = `
    <div class="pane-head"><h2>🌊 Flow Visualizer</h2><p class="sub">See any flow as a diagram without opening Flow Builder: every element, outcome, loop and fault path. Checks it for problems (queries and DML inside loops, missing fault paths, hard-coded Ids, no entry conditions…), debugs it with your inputs like Flow Builder (rolled back, path drawn on the diagram), compares versions or orgs, replays a debug log on the diagram, traces fields, documents the flow, and exports SVG, Mermaid and CSV.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="list">📋 Load flows</button>
      <input class="input" data-el="q" placeholder="Filter flows…">
      <select class="input" data-el="sort" title="Sort"><option value="name">Sort: Name</option><option value="mod">Sort: Recently changed</option><option value="type">Sort: Type</option></select>
      <label class="chk"><input type="checkbox" data-el="active"> Active only</label>
      <label class="chk"><input type="checkbox" data-el="nomanaged" checked> Hide managed</label>
      <span class="grow"></span><span class="muted" data-el="count"></span></div>
    <div class="toolbar"><button class="btn sm" data-a="health" title="Check every flow in the list above for problems">🩺 Health of all flows</button>
      <span class="muted mini">or</span><input class="input sm" data-el="obj" placeholder="Object API name, e.g. Account" style="width:220px"><button class="btn sm" data-a="order" title="Flows, triggers and validation rules on this object in the order Salesforce runs them">🧭 Order of execution</button></div>
    <div data-el="sum"></div><div class="fv-chips" data-el="chips"></div>
    <div data-el="list" class="fv-list">${empty('Click Load flows.')}</div>
    <div data-el="extra"></div>
    <div data-el="view"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function loadList() {
    el('list').innerHTML = spinner('Reading flows…');
    try {
      let r;
      // Newest fields first; older API versions lack some, so fall back step by step.
      for (const q of [`SELECT ${LIST_FIELDS}, ${RICH_FIELDS} FROM FlowDefinitionView ORDER BY Label`, `SELECT ${LIST_FIELDS} FROM FlowDefinitionView ORDER BY Label`, 'SELECT Id, DurableId, ApiName, Label, ProcessType, IsActive, ActiveVersionId, LatestVersionId, LastModifiedDate FROM FlowDefinitionView ORDER BY Label']) {
        try { r = await conn.query(q); break; } catch (e) { if (q.startsWith('SELECT Id, DurableId, ApiName, Label, ProcessType, IsActive')) throw e; }
      }
      flows = (r.records || []).map((f) => ({ ...f, kind: flowKind(f) }));
      drawSummary(); drawList();
    } catch (e) { el('list').innerHTML = errorBox(e); }
  }
  function shown() {
    const q = el('q').value.trim().toLowerCase();
    const t = typeFilter;
    const sort = el('sort').value;
    return flows.filter((f) => (!q || `${f.Label} ${f.ApiName} ${f.TriggerObjectOrEventLabel || ''} ${f.kind.label}`.toLowerCase().includes(q)) && (!t || f.kind.group === t)
      && (!el('active').checked || f.IsActive) && (!el('nomanaged').checked || !isManagedNs(f.NamespacePrefix)))
      .sort(sort === 'mod' ? (a, b) => String(b.LastModifiedDate).localeCompare(String(a.LastModifiedDate)) : sort === 'type' ? (a, b) => a.kind.label.localeCompare(b.kind.label) || a.Label.localeCompare(b.Label) : () => 0);
  }
  let typeFilter = '';
  // Counts at the top, and one chip per flow type to filter by (with the managed / active filters applied).
  function drawSummary() {
    const base = flows.filter((f) => (!el('active').checked || f.IsActive) && (!el('nomanaged').checked || !isManagedNs(f.NamespacePrefix)));
    const week = Date.now() - 7 * 864e5;
    const legacy = base.filter((f) => f.kind.key === 'legacy' && f.IsActive).length;
    const inactive = base.filter((f) => !f.IsActive).length;
    el('sum').innerHTML = `<div class="cards small">
      <div class="card"><div class="v">${base.length}</div><div class="l">flows</div></div>
      <div class="card ok"><div class="v">${base.length - inactive}</div><div class="l">active</div></div>
      <div class="card"><div class="v">${inactive}</div><div class="l">inactive${inactive ? ' · clean up in 🧽 Flow Cleanup' : ''}</div></div>
      <div class="card"><div class="v">${base.filter((f) => Date.parse(f.LastModifiedDate) > week).length}</div><div class="l">changed in the last 7 days</div></div>
      ${legacy ? `<div class="card warn" title="Process Builder and Workflow Rules are retired: move them to flows (Setup → Migrate to Flow)"><div class="v">${legacy}</div><div class="l">active Process Builders to migrate</div></div>` : ''}</div>`;
    const groups = new Map();
    for (const f of base) { const g = groups.get(f.kind.group) || { icon: f.kind.icon, n: 0, cls: f.kind.cls }; g.n++; groups.set(f.kind.group, g); }
    el('chips').innerHTML = `<button class="fv-chip ${typeFilter ? '' : 'on'}" data-ftype="">All <b>${base.length}</b></button>`
      + [...groups].sort((a, b) => b[1].n - a[1].n).map(([g, x]) => `<button class="fv-chip ${x.cls} ${typeFilter === g ? 'on' : ''}" data-ftype="${esc(g)}">${x.icon} ${esc(g)} <b>${x.n}</b></button>`).join('');
  }
  const ago = (d) => { const s = (Date.now() - Date.parse(d)) / 1000; return !d ? '' : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : s < 86400 * 60 ? `${Math.round(s / 86400)} days ago` : fmtDate(d); };
  const triggerText = (f) => (f.TriggerObjectOrEventLabel ? `${f.TriggerObjectOrEventLabel}${f.RecordTriggerType ? ` · ${({ Create: 'created', Update: 'updated', CreateAndUpdate: 'created or updated', Delete: 'deleted' })[f.RecordTriggerType] || f.RecordTriggerType}` : ''}` : '');
  function drawList() {
    const list = shown();
    el('count').textContent = `${list.length} of ${flows.length} flows`;
    el('list').innerHTML = list.length ? list.slice(0, 1000).map((f) => `<div class="fv-row ${f.IsActive ? '' : 'off'}">
        <span class="fv-ico ${f.kind.cls}" title="${esc(f.kind.label)}">${f.kind.icon}</span>
        <div class="fv-main"><a href="#" data-open="${esc(f.ApiName)}" class="fv-name">${esc(f.Label)}</a> <span class="muted mini">${esc(f.ApiName)}</span>
          <div class="fv-sub"><span class="fv-type ${f.kind.cls}">${esc(f.kind.label)}</span>${triggerText(f) ? `<span>🎯 ${esc(triggerText(f))}</span>` : ''}${f.NamespacePrefix ? `<span class="muted">📦 ${esc(f.NamespacePrefix)}</span>` : ''}${f.Description ? `<span class="muted fv-desc" title="${esc(f.Description)}">${esc(f.Description)}</span>` : ''}</div></div>
        <span class="fv-status ${f.IsActive ? 'on' : ''}">${f.IsActive ? '● Active' : '○ Inactive'}</span>
        <span class="fv-when" title="${esc(fmtDate(f.LastModifiedDate))}">${esc(ago(f.LastModifiedDate))}${f.LastModifiedBy ? `<br><span class="muted mini">${esc(f.LastModifiedBy)}</span>` : ''}</span>
        <span class="fv-acts"><button class="btn sm" data-open="${esc(f.ApiName)}">Open</button>${['auto', 'before', 'after', 'delete', 'screen'].includes(f.kind.key) && f.IsActive ? `<button class="btn sm" data-dbg="${esc(f.ApiName)}" title="Run it with inputs, rolled back">▶ Debug</button>` : ''}<a class="btn sm ghost" target="_blank" rel="noopener" title="Open in Flow Builder" href="${esc(conn.lightningUrl)}/builder_platform_interaction/flowBuilder.app?flowId=${esc(f.ActiveVersionId || f.LatestVersionId || '')}">↗</a></span>
      </div>`).join('') : empty('No flows match.');
  }
  async function openFlow(apiName, versionId) {
    const def = flows.find((f) => f.ApiName === apiName);
    if (!def) return;
    el('view').innerHTML = spinner(`Reading ${def.Label}…`);
    try {
      let versions = cur && cur.def.ApiName === apiName ? cur.versions : null;
      if (!versions) {
        versions = (await conn.query(`SELECT Id, VersionNumber, Status, LastModifiedDate FROM Flow WHERE DefinitionId = '${def.DurableId}' ORDER BY VersionNumber DESC`, { tooling: true })).records || [];
      }
      const vid = versionId || def.ActiveVersionId || def.LatestVersionId || (versions[0] && versions[0].Id);
      const graph = await fetchGraph(vid);
      cur = { def, versions, versionId: vid, graph, issues: lintFlow(graph) };
      selected = ''; zoom = 1; viewMode = null; overlay = {}; tool = '';
      drawView();
      el('view').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { el('view').innerHTML = errorBox(e); }
  }
  async function fetchGraph(id) {
    const r = await conn.query(`SELECT Id, VersionNumber, Status, Metadata FROM Flow WHERE Id = '${id}'`, { tooling: true });
    const rec = (r.records || [])[0];
    if (!rec || !rec.Metadata) throw new Error('Could not read this flow version (Metadata was empty).');
    const g = buildFlowGraph(rec.Metadata);
    g.version = rec;
    g.md = rec.Metadata;
    return g;
  }

  function drawView() {
    const { def, versions, graph, issues } = cur;
    const m = graph.meta;
    const perNode = {};
    for (const i of issues) perNode[i.node] = (perNode[i.node] || 0) + 1;
    const vopt = versions.map((v) => `<option value="${v.Id}" ${v.Id === cur.versionId ? 'selected' : ''}>v${v.VersionNumber} · ${esc(v.Status)}${v.Id === def.ActiveVersionId ? ' (active)' : ''}</option>`).join('');
    const counts = Object.entries(m.count).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${(KINDS[k] || {}).label || k} ${n}`).join(' · ');
    el('view').innerHTML = `
      <div class="card" style="margin-top:14px">
        <div class="toolbar"><span class="fv-ico ${(def.kind || flowKind(def)).cls}">${(def.kind || flowKind(def)).icon}</span><b style="font-size:15px">${esc(def.Label)}</b><span class="fv-type ${(def.kind || flowKind(def)).cls}">${esc((def.kind || flowKind(def)).label)}</span><span class="muted">${esc(def.ApiName)}</span><span class="grow"></span>
          <label>Version <select class="input" data-el="ver">${vopt}</select></label>
          <a class="btn sm" target="_blank" rel="noopener" href="${esc(conn.lightningUrl)}/builder_platform_interaction/flowBuilder.app?flowId=${esc(cur.versionId)}">↗ Open in Flow Builder</a></div>
        <div class="cards small">
          <div class="card"><div class="v sm">${esc((def.kind || flowKind(def)).label)}</div><div class="l">Type · ${esc(m.processType || '')}</div></div>
          <div class="card"><div class="v sm">${esc(m.object ? `${m.object} · ${m.recordTriggerType}` : m.triggerType || '—')}</div><div class="l">Trigger</div></div>
          <div class="card"><div class="v sm">${esc(m.status || '—')}</div><div class="l">Status</div></div>
          <div class="card"><div class="v sm">${esc(m.apiVersion || '—')}</div><div class="l">API version</div></div>
          <div class="card"><div class="v">${m.elements}</div><div class="l">Elements</div></div>
          <div class="card ${issues.some((i) => i.severity === 'high') ? 'warn' : ''}"><div class="v">${issues.length}</div><div class="l">Issues</div></div>
        </div>
        ${m.entry ? `<div class="note">Entry conditions: <code>${esc(m.entry)}</code></div>` : ''}
        ${m.description ? `<div class="muted">${esc(m.description)}</div>` : ''}
        <div class="muted mini">${esc(counts)}</div>
        <div class="toolbar"><button class="btn sm" data-z="-">−</button><button class="btn sm" data-z="fit">Fit</button><button class="btn sm" data-z="+">＋</button><span class="muted mini" data-el="zl"></span>
          <button class="btn sm" data-a="focus" title="Show only the paths that go through the selected element">🎯 Focus</button><button class="btn sm" data-a="collapse" title="Hide everything after the selected element (click again to open it)">⊟ Collapse</button><button class="btn sm" data-a="showall">Show all</button><span class="muted mini" data-el="vm"></span>
          <span class="grow"></span><button class="btn sm" data-a="svg">⬇ SVG</button><button class="btn sm" data-a="mermaid">📋 Copy Mermaid</button><button class="btn sm" data-a="csv">⬇ Elements CSV</button>
          ${versions.length > 1 ? '<button class="btn sm" data-a="cmplatest" title="Latest version against the one before it">⇆ Latest vs previous</button>' : ''}
          <label>Compare with <select class="input" data-el="cmp"><option value="">—</option>${versions.filter((v) => v.Id !== cur.versionId).map((v) => `<option value="${v.Id}">v${v.VersionNumber} · ${esc(v.Status)}</option>`).join('')}</select></label></div>
        <div class="fv-wrap"><div class="erd-wrap" data-el="dia"></div><div class="fv-mini" data-el="mini" title="Click to jump"></div></div>
        <div class="muted mini">Click an element for details. <span style="color:#ba0517">Red dashed</span> = fault path, <span style="color:#7526e3">purple dashed</span> = back to the loop, dashed box = not connected, orange dot = issues.</div>
        <div data-el="node"></div>
        <div class="dc-tabs" style="margin-top:12px">${Object.entries(TOOLS).map(([k, t]) => `<button class="dc-tab" data-tool="${k}">${t}</button>`).join('')}</div>
        <div data-el="tool"></div>
        <div data-el="cmpres"></div>
        <h3>Issues</h3>
        <div data-el="issues">${issues.length ? table([
    { key: 'severity', label: 'Severity', render: (i) => SEV[i.severity] },
    { key: 'rule', label: 'Rule', render: (i) => `<code>${esc(i.rule)}</code>` },
    { key: 'message', label: 'Problem', render: (i) => `<a href="#" data-go="${esc(i.node)}">${esc(i.message)}</a>` },
    { key: 'fix', label: 'How to fix' },
  ], issues) : '<div class="empty">✅ No issues found.</div>'}</div>
      </div>`;
    drawDiagram(perNode);
    el('dia').addEventListener('scroll', moveVp);
  }
  function viewGraph() {
    const g = cur.graph;
    if (!viewMode) return g;
    if (viewMode.type === 'focus') return subGraph(g, focusIds(g, viewMode.id));
    return subGraph(g, collapseIds(g, [...viewMode.ids]));
  }
  function drawDiagram(perNode) {
    if (!perNode) { perNode = {}; for (const i of cur.issues) perNode[i.node] = (perNode[i.node] || 0) + 1; }
    const g = shownG = viewGraph();
    const tags = { ...(overlay.tags || {}) };
    if (viewMode && viewMode.type === 'collapse') for (const id of viewMode.ids) tags[id] = { text: `⊞ ${cur.graph.nodes.length - collapseIds(cur.graph, [id]).size} hidden`, cls: 'col' };
    const hl = { ...(overlay.hl || {}) };
    if (viewMode && viewMode.type === 'collapse') for (const id of viewMode.ids) hl[id] = hl[id] || 'col';
    const opts = { issuesById: perNode, selected, hl, tags, edgeMarks: overlay.edgeMarks || {} };
    el('dia').innerHTML = renderFlowSvg(g, g.size, opts);
    const s = $('svg', el('dia'));
    s.setAttribute('width', Math.round(g.size.width * zoom));
    s.setAttribute('height', Math.round(g.size.height * zoom));
    el('zl').textContent = `${Math.round(zoom * 100)}%`;
    el('vm').textContent = viewMode ? (viewMode.type === 'focus' ? `Showing ${g.nodes.length} of ${cur.graph.nodes.length} elements` : `${viewMode.ids.size} collapsed`) : '';
    // minimap: only when the diagram does not fit
    const mini = el('mini'); const dia = el('dia');
    const big = g.size.width * zoom > dia.clientWidth + 4 || g.size.height * zoom > dia.clientHeight + 4;
    mini.hidden = !big;
    if (!big) return;
    const sc = Math.min(170 / g.size.width, 220 / g.size.height);
    mini.innerHTML = renderFlowSvg(g, g.size, { hl, edgeMarks: opts.edgeMarks }).replace(/width="[\d.]+" height="[\d.]+"/, `width="${Math.round(g.size.width * sc)}" height="${Math.round(g.size.height * sc)}"`) + '<div class="fv-vp"></div>';
    mini.sc = sc;
    moveVp();
  }
  function moveVp() {
    const mini = el('mini'); const dia = el('dia'); const vp = mini && $('.fv-vp', mini);
    if (!vp) return;
    const k = mini.sc / zoom;
    Object.assign(vp.style, { left: `${dia.scrollLeft * k}px`, top: `${dia.scrollTop * k}px`, width: `${Math.min(dia.clientWidth * k, 170)}px`, height: `${dia.clientHeight * k}px` });
  }
  function showNode(id) {
    selected = id;
    drawDiagram();
    const n = cur.graph.nodes.find((x) => x.id === id);
    if (!n) return;
    const e = n.el || {};
    const outs = cur.graph.edges.filter((x) => x.from === id).map((x) => `${x.label ? x.label + ' → ' : '→ '}${(cur.graph.nodes.find((y) => y.id === x.to) || {}).label || x.to}`);
    const ins = cur.graph.edges.filter((x) => x.to === id).map((x) => (cur.graph.nodes.find((y) => y.id === x.from) || {}).label || x.from);
    const rows = [['Type', (KINDS[n.kind] || {}).label || n.kind], ['API name', id === '__start' ? '(start)' : id], ['Details', n.kind === 'start' ? cur.graph.meta.processType : nodeSub(n)],
      ['Comes from', ins.join(', ') || '—'], ['Goes to', outs.join(' · ') || '— (end)']];
    if (e.description) rows.push(['Description', e.description]);
    const filters = (e.filters || []).map((f) => `${f.field} ${f.operator} ${valueText(f.value)}`);
    if (filters.length) rows.push(['Filters', filters.join(` ${e.filterLogic && e.filterLogic !== 'and' ? e.filterLogic : 'AND'} `)]);
    if (n.kind === 'decisions') for (const r of e.rules || []) rows.push([`Outcome: ${r.label || r.name}`, (r.conditions || []).map((c) => `${c.leftValueReference} ${c.operator} ${valueText(c.rightValue)}`).join(` ${r.conditionLogic && r.conditionLogic !== 'and' ? r.conditionLogic : 'AND'} `)]);
    if (n.kind === 'assignments') for (const a of e.assignmentItems || []) rows.push(['Set', `${a.assignToReference} ${a.operator} ${valueText(a.value)}`]);
    const iss = cur.issues.filter((i) => i.node === id);
    el('node').innerHTML = `<div class="card"><b>${esc((KINDS[n.kind] || {}).icon || '')} ${esc(n.label)}</b>
      <table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      ${iss.map((i) => `<div class="note">${SEV[i.severity]} ${esc(i.message)}. ${esc(i.fix)}</div>`).join('')}
      <details><summary>Raw metadata</summary><pre class="log">${esc(JSON.stringify(e, null, 2))}</pre></details></div>`;
  }

  // ⇆ Visual compare: both versions drawn side by side, changes coloured (green new, red gone, orange edited).
  let cmp = null;
  async function compare(otherId) {
    if (!otherId) { cmp = null; el('cmpres').innerHTML = ''; return; }
    el('cmpres').innerHTML = spinner('Reading the other version…');
    try {
      const other = await fetchGraph(otherId);
      const [oldG, newG] = other.version.VersionNumber < cur.graph.version.VersionNumber ? [other, cur.graph] : [cur.graph, other];
      setCompare(oldG, newG, `v${oldG.version.VersionNumber}`, `v${newG.version.VersionNumber}`);
      el('cmpres').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { el('cmpres').innerHTML = errorBox(e); }
  }
  function setCompare(oldG, newG, la, lb) {
    cmp = { oldG, newG, la, lb, d: diffFlows(oldG, newG), de: diffEdges(oldG, newG), dm: diffMeta(oldG.meta, newG.meta), view: 'side', zoom: 0.8 };
    drawCompare();
    el('cmpres').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function drawCompare() {
    const { oldG, newG, d, de, dm, la, lb } = cmp;
    const n = (c) => d.filter((x) => x.change === c).length;
    const icon = { added: '🟢 Added', removed: '🔴 Removed', changed: '🟠 Changed' };
    const rows = [...dm.map((m) => ({ change: 'changed', label: 'Flow settings', id: '', kind: '', key: m.key, before: m.before, after: m.after })),
      ...d.flatMap((x) => (x.changes || [{ key: x.change === 'added' ? 'new element' : 'element removed', before: x.change === 'added' ? '—' : x.label, after: x.change === 'added' ? x.label : '—' }]).map((c) => ({ ...x, ...c }))),
      ...de.added.map((e) => ({ change: 'added', label: 'Connector', id: e.from, kind: '', key: e.label || 'next', before: '—', after: `${e.from} → ${e.to}` })),
      ...de.removed.map((e) => ({ change: 'removed', label: 'Connector', id: e.from, kind: '', key: e.label || 'next', before: `${e.from} → ${e.to}`, after: '—' }))];
    const head = `<h3>⇆ Changes from ${esc(la)} to ${esc(lb)}</h3>
      <div class="cards small"><div class="card ok"><div class="v">${n('added')}</div><div class="l">🟢 New elements</div></div><div class="card bad"><div class="v">${n('removed')}</div><div class="l">🔴 Removed</div></div>
        <div class="card warn"><div class="v">${n('changed')}</div><div class="l">🟠 Edited</div></div><div class="card"><div class="v">+${de.added.length} / −${de.removed.length}</div><div class="l">Connectors</div></div>
        <div class="card"><div class="v">${dm.length}</div><div class="l">Flow settings</div></div></div>
      <div class="ok-box">📝 <b>In short:</b> ${esc(changeSummary(d, de, dm))} <button class="btn sm ghost" data-copysum title="Copy for a release note or a pull request">📋</button></div>
      <div class="toolbar"><button class="btn sm${cmp.view === 'side' ? ' primary' : ''}" data-cv="side">🖼 Side by side</button><button class="btn sm${cmp.view === 'list' ? ' primary' : ''}" data-cv="list">📋 Changes list (${rows.length})</button><button class="btn sm${cmp.view === 'xml' ? ' primary' : ''}" data-cv="xml">🧾 XML diff</button>
        <span class="grow"></span><span class="mini"><span class="fv-key add">NEW</span> added <span class="fv-key del">GONE</span> removed <span class="fv-key chg">EDIT</span> edited · thick green / dashed red lines = new / removed connectors</span></div>`;
    if (cmp.view === 'xml') {
      const xa = flowXml(oldG.md), xb = flowXml(newG.md);
      el('cmpres').innerHTML = `${head}<div class="toolbar"><span class="muted mini">Both versions as Flow XML (.flow-meta.xml), line by line. Element positions are left out.</span><span class="grow"></span><button class="btn sm" data-xmldl="old">⬇ ${esc(la)}.xml</button><button class="btn sm" data-xmldl="new">⬇ ${esc(lb)}.xml</button></div>
        ${xa === xb ? '<div class="ok-box">✔ The XML is the same (only element positions differ).</div>' : diffHtml(xa, xb, la, lb)}`;
      return;
    }
    if (!rows.length) { el('cmpres').innerHTML = head + '<div class="empty">No changes between these versions (only element positions).</div>'; return; }
    if (cmp.view === 'list') {
      el('cmpres').innerHTML = head + table([
        { key: 'change', label: 'Change', render: (x) => icon[x.change] },
        { key: 'label', label: 'Element', render: (x) => `${esc(x.label)}${x.id ? ` <span class="muted mini">${esc(x.id)}</span>` : ''}${x.kind ? `<div class="muted mini">${esc((KINDS[x.kind] || {}).label || x.kind)}</div>` : ''}` },
        { key: 'key', label: 'What', render: (x) => `<code>${esc(x.key)}</code>` },
        { key: 'before', label: `Before (${la})`, render: (x) => `<span class="fv-before">${esc(x.before)}</span>` },
        { key: 'after', label: `After (${lb})`, render: (x) => `<span class="fv-after">${esc(x.after)}</span>` },
      ], rows, { maxRows: 1000 });
      return;
    }
    const mo = {}, mn = {};
    for (const x of d) { if (x.change === 'removed') mo[x.id] = 'removed'; else { mn[x.id] = x.change; if (x.change === 'changed') mo[x.id] = 'changed'; } }
    const pane = (g, marks, em, side) => {
      const svg = renderFlowSvg(g, g.size, { marks, edgeMarks: em }).replace(/width="[\d.]+" height="[\d.]+"/, `width="${Math.round(g.size.width * cmp.zoom)}" height="${Math.round(g.size.height * cmp.zoom)}"`);
      return `<div><div class="fv-h">${side === 'old' ? `Before · ${esc(la)}` : `After · ${esc(lb)}`}${g.version.Status ? ` <span class="muted mini">${esc(g.version.Status)}</span>` : ''}</div><div class="erd-wrap fv-pane" data-pane="${side}">${svg}</div></div>`;
    };
    el('cmpres').innerHTML = head + `<div class="toolbar"><button class="btn sm" data-cz="-">−</button><button class="btn sm" data-cz="+">＋</button><span class="muted mini">${Math.round(cmp.zoom * 100)}% · scrolling one side scrolls the other · click an element to see what changed</span></div>
      <div class="fv-side">${pane(oldG, mo, Object.fromEntries(de.removed.map((e) => [edgeKey(e), 'removed'])), 'old')}${pane(newG, mn, Object.fromEntries(de.added.map((e) => [edgeKey(e), 'added'])), 'new')}</div>
      <div data-el="cmpnode"></div>`;
    const panes = [...el('cmpres').querySelectorAll('[data-pane]')];
    let from = null; // the pane the user is scrolling; the other only follows
    panes.forEach((p, i) => p.addEventListener('scroll', () => {
      if (from && from !== p) return;
      from = p; const o = panes[1 - i];
      o.scrollTop = p.scrollTop; o.scrollLeft = p.scrollLeft;
      clearTimeout(p.t); p.t = setTimeout(() => { from = null; }, 120);
    }));
  }
  function showCmpNode(id) {
    const x = cmp.d.find((c) => c.id === id);
    const g = cmp.newG.nodes.find((nd) => nd.id === id) || cmp.oldG.nodes.find((nd) => nd.id === id);
    const box = el('cmpres').querySelector('[data-el="cmpnode"]');
    if (!g || !box) return;
    const head = `<b>${esc((KINDS[g.kind] || {}).icon || '')} ${esc(g.label)}</b> <span class="muted mini">${esc(id)}</span>`;
    box.innerHTML = `<div class="card">${head} ${x ? { added: '🟢 new in this version', removed: '🔴 removed in this version', changed: '🟠 edited' }[x.change] : '· unchanged'}
      ${x && x.changes ? table([{ key: 'key', label: 'Property', render: (c) => `<code>${esc(c.key)}</code>` }, { key: 'before', label: 'Before', render: (c) => `<span class="fv-before">${esc(c.before)}</span>` }, { key: 'after', label: 'After', render: (c) => `<span class="fv-after">${esc(c.after)}</span>` }], x.changes) : ''}</div>`;
  }

  // ---------- tools under the diagram ----------
  const nodeLabel = (id) => (cur.graph.nodes.find((n) => n.id === id) || {}).label || id;
  const goBtn = (id) => `<a href="#" data-go="${esc(id)}">${esc(nodeLabel(id))}</a> <span class="muted mini">${esc(id)}</span>`;
  function setOverlay(o) { overlay = o || {}; drawDiagram(); }
  function openTool(t) {
    tool = tool === t ? '' : t;
    root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
    const box = el('tool');
    if (!tool) { box.innerHTML = ''; setOverlay(null); return; }
    if (!['trace', 'replay', 'debug'].includes(tool)) setOverlay(null);
    ({ debug: toolDebug, trace: toolTrace, replay: toolReplay, uses: toolUses, versions: toolVersions, doc: toolDoc, org: toolOrg })[tool](box);
  }

  // 🔍 where a field or variable is set and read
  function toolTrace(box) {
    const names = refNames(cur.graph.md);
    box.innerHTML = `<div class="toolbar"><input class="input" list="fv-refs" data-el="tq" placeholder="Field or variable, e.g. Status__c, $Record.OwnerId, varCount" style="min-width:340px">
      <datalist id="fv-refs">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist><button class="btn sm" data-a="traceclear">Clear</button>
      <span class="mini"><span class="fv-key add">SETS</span> writes it <span class="fv-key" style="background:#0b5cab">READS</span> uses it <span class="fv-key chg">BOTH</span></span></div><div data-el="tres"></div>`;
    const run = () => {
      const q = el('tq').value.trim();
      if (!q) { el('tres').innerHTML = ''; setOverlay(null); return; }
      const t = traceRef(cur.graph, q);
      const hl = {}; const tags = {};
      for (const n of cur.graph.nodes) hl[n.id] = 'dim';
      for (const [id, r] of t) { const c = r.set && r.read ? 'both' : r.set ? 'set' : 'read'; hl[id] = c; tags[id] = { text: { both: 'BOTH', set: 'SETS', read: 'READS' }[c], cls: c }; }
      setOverlay({ hl, tags });
      el('tres').innerHTML = t.size ? table([{ key: 'id', label: 'Element', render: (r) => goBtn(r.id) }, { key: 'set', label: 'Sets it', render: (r) => (r.set ? '✔' : '') }, { key: 'read', label: 'Reads it', render: (r) => (r.read ? '✔' : '') }, { key: 'how', label: 'Where in the element', render: (r) => `<small>${esc(r.how.join(', '))}</small>` }],
        [...t].map(([id, r]) => ({ id, ...r }))) : `<div class="empty">"${esc(q)}" is not used in this version.</div>`;
    };
    el('tq').addEventListener('input', debounce(run, 250));
  }

  // 🐞 replay: which path a real run took, from a debug log
  function toolReplay(box) {
    box.innerHTML = `<p class="muted mini">Turn on a debug log (Workflow = FINER) for the user, run the flow, then pick the log here or paste it. The path the run took is drawn in blue, the failing element in red.</p>
      <div class="toolbar"><select class="input" data-el="rlog"><option value="">Recent debug logs…</option></select><button class="btn sm" data-a="rlogs">↻ Load logs</button><span class="muted mini">or paste below</span></div>
      <textarea class="input" data-el="rtext" rows="4" placeholder="Paste a debug log…" style="width:100%;font-family:monospace;font-size:11px"></textarea>
      <div class="toolbar"><button class="btn primary sm" data-a="replay">▶ Show the path</button><select class="input" data-el="rrun" hidden></select><button class="btn sm" data-a="replayclear">Clear</button></div><div data-el="rres"></div>`;
    loadLogs();
  }
  async function loadLogs() {
    try {
      const r = await conn.query('SELECT Id, LogUser.Name, Operation, StartTime, LogLength FROM ApexLog ORDER BY StartTime DESC LIMIT 30', { tooling: true });
      el('rlog').innerHTML = `<option value="">Recent debug logs (${r.records.length})…</option>` + r.records.map((l) => `<option value="${l.Id}">${esc(fmtDate(l.StartTime))} · ${esc(l.LogUser ? l.LogUser.Name : '')} · ${esc(l.Operation)} · ${Math.round(l.LogLength / 1024)} KB</option>`).join('');
    } catch (e) { toast(e.message, 'bad'); }
  }
  let runs = [];
  function replay() {
    runs = flowRuns(el('rtext').value);
    const mine = runs.filter((r) => [cur.def.Label, cur.def.ApiName].includes(r.flow));
    const sel = el('rrun');
    if (!runs.length) { el('rres').innerHTML = '<div class="note">No flow steps found in this log. Set the Workflow log level to FINER or FINEST and run the flow again.</div>'; setOverlay(null); sel.hidden = true; return; }
    sel.hidden = false;
    sel.innerHTML = runs.map((r, i) => `<option value="${i}" ${r === (mine[0] || runs[0]) ? 'selected' : ''}>${esc(r.flow)} · ${r.steps.length} steps${r.steps.some((x) => x.error) ? ' · ❌ error' : ''}</option>`).join('');
    showRun(runs.indexOf(mine[0] || runs[0]));
  }
  function showRun(i, box = el('rres')) {
    const r = runs[i];
    const p = runPath(cur.graph, r);
    const hl = {}; const tags = {}; const em = {};
    for (const n of cur.graph.nodes) hl[n.id] = 'dim';
    hl.__start = 'run';
    for (const [id, nums] of p.visited) { hl[id] = p.errors.has(id) ? 'err' : 'run'; tags[id] = { text: `${p.errors.has(id) ? '❌ ' : ''}#${nums.join(',#')}`, cls: p.errors.has(id) ? 'err' : 'run' }; }
    for (const e of p.edges) em[edgeKey(e)] = 'run';
    setOverlay({ hl, tags, edgeMarks: em });
    const other = ![cur.def.Label, cur.def.ApiName].includes(r.flow);
    box.innerHTML = `${other ? `<div class="note">This run is of "${esc(r.flow)}", not the flow on screen. Only matching element names are drawn.</div>` : ''}
      ${!p.visited.size ? '<div class="note">None of the logged elements are in this version. Is the log from another version?</div>' : ''}
      <div class="cards small"><div class="card"><div class="v">${r.steps.length}</div><div class="l">Steps run</div></div><div class="card ${p.errors.size ? 'bad' : 'ok'}"><div class="v">${p.errors.size}</div><div class="l">Errors</div></div><div class="card"><div class="v">${p.outcomes.length}</div><div class="l">Outcomes taken</div></div></div>
      ${table([{ key: 'n', label: '#' }, { key: 'name', label: 'Element', render: (x) => goBtn(x.name) }, { key: 'type', label: 'Type' }, { key: 'error', label: 'Error', render: (x) => (x.error ? `<span class="bad">${esc(x.error)}</span>` : '') }], r.steps.map((x, k) => ({ ...x, n: k + 1 })))}
      ${r.rules.length ? `<h4>Decision outcomes</h4>${table([{ key: 'name', label: 'Outcome' }, { key: 'result', label: 'Result', render: (x) => (String(x.result) === 'true' ? '✅ true' : '⬜ false') }], r.rules)}` : ''}
      ${r.values.length ? `<h4>Values set during the run</h4>${table([{ key: 'name', label: 'Variable / field' }, { key: 'value', label: 'Value', render: (x) => `<code>${esc(x.value)}</code>` }], r.values, { maxRows: 300 })}` : ''}`;
  }

  // ▶ Debug, like Flow Builder: inputs (or a record created / updated), rolled back by default, then the path on the diagram.
  const typeIn = { Boolean: 'checkbox', Number: 'number', Currency: 'number', Date: 'date', DateTime: 'datetime-local' };
  let dbg = null;
  async function toolDebug(box) {
    const md = cur.graph.md; const mode = runMode(md); const { inputs, outputs } = flowVars(md);
    const s = md.start || {};
    const activeId = cur.def.ActiveVersionId;
    const verNote = activeId && cur.versionId !== activeId ? '<div class="warn-box">You are looking at an inactive version. Debug runs the <b>active</b> version (Salesforce runs only that one from Apex).</div>'
      : !activeId ? '<div class="warn-box">This flow has no active version. Activate it first: Salesforce runs only active flows from Apex.</div>' : '';
    if (mode === 'screen') { screenDebug(box, inputs, verNote); return; }
    if (mode === 'unsupported') { box.innerHTML = `<div class="note">${esc(s.triggerType)} flows start on their own schedule or event, so they cannot be started from here. Debug the logic in an autolaunched subflow, or use Replay a debug log after it runs.</div>`; return; }
    const saved = await load(`flowDbg:${conn.orgId}:${cur.def.ApiName}`, null);
    dbg = { mode, inputs, outputs, object: s.object, fields: {} };
    box.innerHTML = `${verNote}
      <div class="fd-head"><b>${mode === 'record' ? `Run as if a <code>${esc(s.object)}</code> record was saved` : 'Set input variables'}</b>
        <span class="muted mini">${mode === 'record' ? `Trigger: ${esc(({ Create: 'created', Update: 'updated', CreateAndUpdate: 'created or updated', Delete: 'deleted' })[s.recordTriggerType] || s.recordTriggerType || '')} · ${esc(s.triggerType === 'RecordBeforeSave' ? 'before save' : 'after save')}` : `${inputs.length} input(s) · ${outputs.length} output(s)`}</span></div>
      ${mode === 'record' ? `
        <div class="fd-grid">
          <label>Record <span class="fd-rec"><input class="input" data-el="fdRec" list="fd-recs" placeholder="Search ${esc(s.object)} or paste an Id" autocomplete="off"><datalist id="fd-recs"></datalist></span></label>
          <label>Run as <select class="input" data-el="fdAs"><option value="update">Updated (save the record)</option><option value="create">Created (a copy of it)</option></select></label>
        </div>
        <label class="fd-block"><span>Field changes before saving <span class="muted mini">one per line, <code>Field = value</code>: makes ISCHANGED and entry conditions true</span></span>
          <textarea class="input code" rows="3" data-el="fdChanges" placeholder="Status = Closed&#10;Amount = 5000"></textarea></label>`
    : inputs.length ? `<div class="fd-grid">${inputs.map((v, i) => `<label title="${esc(v.description)}"><span><b>${esc(v.name)}</b> <span class="muted mini">${esc(v.type === 'SObject' ? v.object : v.type)}${v.many ? ' · list' : ''}</span></span>
        ${v.type === 'Boolean' && !v.many ? `<select class="input" data-fdin="${i}"><option value="">(not set)</option><option>true</option><option>false</option></select>`
          : v.type === 'SObject' ? `<input class="input" data-fdin="${i}" list="fd-r${i}" placeholder="${v.many ? 'Record Ids, comma separated' : `Search ${esc(v.object)} or paste an Id`}" autocomplete="off"><datalist id="fd-r${i}"></datalist>`
            : v.many ? `<input class="input" data-fdin="${i}" placeholder="Values, comma separated">`
              : `<input class="input" data-fdin="${i}" type="${typeIn[v.type] || 'text'}" ${typeIn[v.type] === 'number' ? 'step="any"' : ''}>`}</label>`).join('')}</div>`
      : '<div class="muted">This flow has no input variables. Mark a variable "Available for input" in Flow Builder to set it here.</div>'}
      <div class="toolbar"><label class="chk"><input type="checkbox" data-el="fdRoll" checked> ↩ Roll back changes (nothing is saved, like Flow Builder)</label><span class="grow"></span>
        ${saved ? '<button class="btn sm ghost" data-a="fdload" title="Fill in the values from your last run">↺ Last values</button>' : ''}
        <button class="btn primary" data-a="fdrun">▶ Run</button></div>
      <div data-el="fdOut"></div>
      <div class="fd-tests"><div class="toolbar"><b>🧪 Test cases</b><span class="muted mini">Save a run with its outputs; after you change the flow, run them all again (rolled back) to see what broke.</span><span class="grow"></span>
        <button class="btn sm" data-a="fdsave" title="Saves the inputs and outputs of the last run">💾 Save last run as a test</button><button class="btn sm primary" data-a="fdtests">▶ Run all tests</button><button class="btn sm" data-a="fdapex" title="Turn these test cases into an Apex test class, for coverage and for deploys">🧪 Make Apex test class</button></div><div data-el="fdT"></div></div>`;
    drawTests();
    // Record pickers: latest records, filtered as you type.
    const pick = async (inp, list, obj) => {
      try {
        if (!dbg.fields[obj]) { const d = await conn.describe(obj); dbg.fields[obj] = d; }
        const nf = (dbg.fields[obj].fields.find((f) => f.nameField) || { name: 'Id' }).name;
        const q = inp.value.trim(); const lit = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const r = await conn.query(`SELECT Id${nf !== 'Id' ? `, ${nf}` : ''} FROM ${obj}${q && nf !== 'Id' && !/^[a-zA-Z0-9]{15,18}$/.test(q) ? ` WHERE ${nf} LIKE '%${lit}%'` : ''} ORDER BY LastModifiedDate DESC LIMIT 20`);
        list.innerHTML = r.records.map((x) => `<option value="${esc(x.Id)}">${esc(x[nf] || x.Id)}</option>`).join('');
      } catch { /* the Id can still be typed */ }
    };
    const hook = (inp, list, obj) => { if (!inp) return; pick(inp, list, obj); inp.addEventListener('input', debounce(() => pick(inp, list, obj), 300)); };
    if (mode === 'record') hook(el('fdRec'), $('#fd-recs', box), s.object);
    inputs.forEach((v, i) => { if (v.type === 'SObject') hook(box.querySelector(`[data-fdin="${i}"]`), $(`#fd-r${i}`, box), v.object); });
  }
  // Screen flows: you click through the real screens in a new tab; debug logs (flow steps) are on for you, and the
  // path is drawn here live as each screen is submitted. Real run: no rollback.
  let watch = null;
  const URL_TYPES = new Set(['String', 'Number', 'Currency', 'Boolean', 'Date', 'Picklist', 'Multipicklist']);
  async function screenDebug(box, inputs, verNote) {
    const ok = inputs.filter((v) => URL_TYPES.has(v.type) && !v.many);
    const skip = inputs.filter((v) => !ok.includes(v));
    const saved = await load(`flowDbg:${conn.orgId}:${cur.def.ApiName}`, null) || {};
    box.innerHTML = `${verNote}
      <div class="fd-head"><b>🖥 Debug a screen flow</b><span class="muted mini">You click through the real screens in a new tab; every step shows up here on the diagram as you go.</span></div>
      ${ok.length ? `<div class="fd-grid">${ok.map((v) => `<label title="${esc(v.description)}"><span><b>${esc(v.name)}</b> <span class="muted mini">${esc(v.type)}</span></span>
        ${v.type === 'Boolean' ? `<select class="input" data-sin="${esc(v.name)}"><option value="">(not set)</option><option ${saved[v.name] === 'true' ? 'selected' : ''}>true</option><option ${saved[v.name] === 'false' ? 'selected' : ''}>false</option></select>`
          : `<input class="input" data-sin="${esc(v.name)}" type="${v.type === 'Date' ? 'date' : v.type === 'Number' || v.type === 'Currency' ? 'number' : 'text'}" step="any" value="${esc(saved[v.name] || '')}" placeholder="${/Id$/i.test(v.name) ? 'Record Id' : ''}">`}</label>`).join('')}</div>` : '<div class="muted">No input variables to set.</div>'}
      ${skip.length ? `<div class="note">Salesforce can't pass ${skip.map((v) => `<code>${esc(v.name)}</code>`).join(', ')} in the flow URL (lists and records). Pass a record Id in a text variable and use Get Records instead, or debug these in Flow Builder.</div>` : ''}
      <div class="warn-box">⚠️ This is a real run: whatever the flow saves is saved${conn.isProduction ? ' in PRODUCTION' : ''} (screen flows can't be rolled back from here). Debug logs are turned on for you for 30 minutes.</div>
      <div class="toolbar"><span class="grow"></span><button class="btn sm" data-a="scrstop" hidden>⏹ Stop watching</button><button class="btn primary" data-a="scrrun">▶ Run in a new tab</button></div>
      <div data-el="fdScr"></div><div data-el="fdPath"></div>`;
  }
  async function screenRun() {
    const vals = Object.fromEntries([...el('tool').querySelectorAll('[data-sin]')].map((x) => [x.dataset.sin, x.value]));
    if (!(await confirmWrite(conn, `Run ${cur.def.Label} for real? Anything it saves is saved${conn.isProduction ? ' in PRODUCTION' : ''}.`))) return;
    save(`flowDbg:${conn.orgId}:${cur.def.ApiName}`, vals);
    const st = el('fdScr');
    st.innerHTML = spinner('Turning on debug logs…');
    try { await conn.ensureTraceFlag(30, undefined, { flow: true }); } catch (e) { st.innerHTML = errorBox(e) + '<div class="note">Without debug logs the path cannot be shown, but the flow still runs.</div>'; }
    const since = new Date(Date.now() - 15000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    window.open(screenUrl(conn.lightningUrl, cur.def.ApiName, cur.def.NamespacePrefix, vals), '_blank', 'noopener');
    stopWatch();
    const flowName = cur.def.ApiName; const bodies = new Map(); const t0 = Date.now();
    watch = { timer: null };
    const tick = async () => {
      // Stop when the tool, the flow or the tab changed, or after 15 minutes.
      if (!watch || !el('fdScr') || !cur || cur.def.ApiName !== flowName || Date.now() - t0 > 15 * 60000) { stopWatch(); return; }
      try {
        const logs = (await conn.query(`SELECT Id, StartTime, Operation FROM ApexLog WHERE LogUserId = '${conn.user.Id}' AND StartTime >= ${since} ORDER BY StartTime ASC LIMIT 100`, { tooling: true })).records;
        for (const l of logs) if (!bodies.has(l.Id)) bodies.set(l.Id, await conn.logBody(l.Id).catch(() => ''));
        runs = flowRuns(logs.map((l) => bodies.get(l.Id)).join('\n'));
        const mine = runs.filter((x) => [cur.def.Label, cur.def.ApiName].includes(x.flow));
        const steps = mine.reduce((a, r) => a + r.steps.length, 0);
        const err = mine.some((r) => r.steps.some((x) => x.error));
        el('fdScr').innerHTML = `<div class="${err ? 'error-box' : 'ok-box'}">${err ? '❌' : '👀'} Watching… ${logs.length} request(s) logged · <b>${steps}</b> step(s) of this flow so far${err ? ' · an element failed (red on the diagram)' : ''}. Click through the flow in the other tab; this updates every few seconds.</div>`;
        if (mine.length) showRun(runs.indexOf(mine[mine.length - 1]), el('fdPath'));
      } catch (e) { el('fdScr').innerHTML = errorBox(e); }
    };
    watch.timer = setInterval(tick, 4000);
    el('tool').querySelector('[data-a="scrstop"]').hidden = false;
    st.innerHTML = '<div class="ok-box">👀 The flow opened in a new tab. Click through its screens there; the path appears here as you go.</div>';
  }
  function stopWatch() {
    if (watch) clearInterval(watch.timer);
    watch = null;
    const b = el('tool') && el('tool').querySelector('[data-a="scrstop"]'); if (b) b.hidden = true;
  }

  const fieldNames = async (obj) => {
    if (!dbg.fields[obj]) dbg.fields[obj] = await conn.describe(obj);
    // shortcut: every queryable field, so the flow sees what it would see on save; long objects can make a big query
    return dbg.fields[obj].fields.filter((f) => !/^(address|location|base64)$/.test(f.type)).map((f) => f.name);
  };
  let lastRun = null;
  const testsKey = () => `flowTests:${conn.orgId}:${cur.def.ApiName}`;
  async function drawTests(results) {
    const box = el('fdT'); if (!box) return;
    const tests = await load(testsKey(), []);
    box.innerHTML = !tests.length ? '<div class="muted mini">No tests yet. Run the flow, check the result, then 💾 save it.</div>'
      : table([{ key: 'name', label: 'Test' }, { key: 'in', label: 'Inputs', render: (t) => `<code class="mini">${esc(Object.entries(t.vals).filter(([, v]) => String(v).trim()).map(([k, v]) => `${k}=${String(v).slice(0, 30)}`).join(', '))}</code>` },
        { key: 'r', label: 'Result', render: (t) => { const r = results && results[t.i]; return !r ? '<span class="muted">not run</span>' : r.pass ? '✅ Pass' : `❌ ${esc(r.why)}`; } },
        { key: 'x', label: '', render: (t) => `<button class="btn sm ghost" data-tdel="${t.i}" title="Delete this test">🗑</button>` }], tests.map((t, i) => ({ ...t, i })), { rowAttrs: (t) => (results && results[t.i] && !results[t.i].pass ? 'class="row-bad"' : '') });
  }
  async function saveTest() {
    if (!lastRun) { toast('Run the flow first', 'info'); return; }
    const name = prompt('Name this test', `Test ${(await load(testsKey(), [])).length + 1}`); if (!name) return;
    const tests = await load(testsKey(), []);
    tests.push({ name, vals: lastRun.vals, expect: lastRun.outVals, wantErr: !!lastRun.err });
    await save(testsKey(), tests); drawTests(); toast('Test saved', 'ok');
  }
  async function runTests() {
    const tests = await load(testsKey(), []);
    if (!tests.length) { toast('Save a test first', 'info'); return; }
    const results = [];
    for (const [i, t] of tests.entries()) {
      el('fdT').innerHTML = spinner(`Test ${i + 1} of ${tests.length}: ${t.name}`);
      applyVals(t.vals);
      const r = await fdRun({ quiet: true });
      const diffs = outputDiffs(t.expect, r.outVals || {});
      const okErr = !!r.err === !!t.wantErr;
      results.push({ pass: okErr && !diffs.length, why: !okErr ? (r.err ? `failed: ${r.err}` : 'expected an error, it passed') : diffs.map((d) => `${d.name}: want ${d.want}, got ${d.got}`).join(' · ') });
    }
    await drawTests(results);
    const bad = results.filter((r) => !r.pass).length;
    el('fdT').insertAdjacentHTML('afterbegin', `<div class="${bad ? 'error-box' : 'ok-box'}">${bad ? `❌ ${bad} of ${results.length} test(s) failed` : `✅ All ${results.length} test(s) passed`} (rolled back, nothing saved).</div>`);
  }
  function applyVals(v) {
    if (dbg.mode === 'record') { el('fdRec').value = v.rec || ''; el('fdAs').value = v.as || 'update'; el('fdChanges').value = v.changes || ''; }
    else dbg.inputs.forEach((x, i) => { box2(i).value = v[x.name] != null ? v[x.name] : ''; });
  }
  function fdValues() {
    if (dbg.mode === 'record') return { rec: el('fdRec').value.trim(), as: el('fdAs').value, changes: el('fdChanges').value };
    return Object.fromEntries(dbg.inputs.map((v, i) => [v.name, box2(i).value]));
  }
  const box2 = (i) => el('tool').querySelector(`[data-fdin="${i}"]`);
  async function fdLoad() {
    const v = await load(`flowDbg:${conn.orgId}:${cur.def.ApiName}`, null); if (!v) return;
    applyVals(v);
  }
  // quiet: for test cases; always rolled back, nothing drawn, returns {err, outVals, steps}.
  async function fdRun({ quiet = false } = {}) {
    const out = quiet ? document.createElement('div') : el('fdOut');
    const roll = quiet ? true : el('fdRoll').checked;
    const fail = (e) => { out.innerHTML = errorBox(e); return { err: e.message || String(e) }; };
    const vals = fdValues();
    let code;
    try {
      if (dbg.mode === 'record') {
        if (!vals.rec) { if (!quiet) toast(`Pick a ${dbg.object} record`, 'info'); return { err: 'No record picked' }; }
        const d = dbg.fields[dbg.object] || (dbg.fields[dbg.object] = await conn.describe(dbg.object));
        const changes = vals.changes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
          const m = l.match(/^(\w+)\s*=\s*(.*)$/); if (!m) throw new Error(`"${l}": write it as Field = value`);
          const f = d.fields.find((x) => x.name.toLowerCase() === m[1].toLowerCase()); if (!f) throw new Error(`${dbg.object} has no field "${m[1]}"`);
          const type = { boolean: 'Boolean', double: 'Number', currency: 'Number', percent: 'Number', int: 'Integer', date: 'Date', datetime: 'DateTime' }[f.type] || 'String';
          return { field: f.name, type, text: m[2].trim() };
        });
        code = debugApex({ mode: 'record', flow: cur.def.ApiName, rollback: roll, record: { object: dbg.object, id: vals.rec, as: vals.as, fields: await fieldNames(dbg.object), changes } });
      } else {
        const inputs = [];
        for (const [i, v] of dbg.inputs.entries()) {
          let text = box2(i).value;
          if (v.type === 'DateTime' && text) text = text.replace('T', ' ');
          inputs.push({ v, text, fields: v.type === 'SObject' && text.trim() ? await fieldNames(v.object) : null });
        }
        code = debugApex({ mode: 'auto', flow: cur.def.ApiName, rollback: roll, inputs, outputs: dbg.outputs.map((o) => o.name) });
      }
    } catch (e) { return fail(e); }
    if (!roll && !(await confirmWrite(conn, `Run ${cur.def.Label} WITHOUT rolling back? Every record it creates, changes or deletes is saved${conn.isProduction ? ' in PRODUCTION' : ''}.`))) return;
    if (!quiet) save(`flowDbg:${conn.orgId}:${cur.def.ApiName}`, vals);
    out.innerHTML = spinner('Running the flow…');
    const t0 = Date.now();
    let r;
    try { r = await conn.executeAnonymousWithLog(code, [['Workflow', 'FINER'], ['Apex_code', 'ERROR'], ['Apex_profiling', 'INFO'], ['Validation', 'INFO']]); } catch (e) { return fail(e); }
    const ms = Date.now() - t0;
    if (!r.compiled) return fail(new Error(`Salesforce could not start the run: ${r.compileProblem}`));
    const err = readPieces(r.debugLog, 'FDBG_ERR') || (!r.success ? r.exceptionMessage : '');
    let outVals = {};
    try { outVals = JSON.parse(readPieces(r.debugLog, 'FDBG_OUT') || '{}'); } catch { /* shown as empty */ }
    const lim = limitsFromLog(r.debugLog);
    runs = flowRuns(r.debugLog);
    const mine = runs.filter((x) => [cur.def.Label, cur.def.ApiName].includes(x.flow));
    const others = [...new Set(runs.filter((x) => !mine.includes(x)).map((x) => x.flow))];
    if (quiet) return { err, outVals, steps: mine[0] ? mine[0].steps.length : 0, ms };
    lastRun = { vals, outVals, err };
    const show = (v) => (v == null ? '<span class="muted">null</span>' : `<code>${esc(typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v))}</code>`);
    out.innerHTML = `
      <div class="cards small">
        <div class="card ${err ? 'bad' : 'ok'}"><div class="v">${err ? '❌ Failed' : '✅ Done'}</div><div class="l">${(ms / 1000).toFixed(1)} s · ${roll ? '↩ rolled back' : '💾 saved'}</div></div>
        ${mine[0] ? `<div class="card"><div class="v">${mine[0].steps.length}</div><div class="l">elements run</div></div>` : ''}
        ${lim.map((l) => `<div class="card ${l.used / l.max > 0.8 ? 'bad' : l.used / l.max > 0.5 ? 'warn' : ''}"><div class="v">${l.used.toLocaleString()}</div><div class="l">${esc(l.name.replace(/^Number of |^Maximum /, ''))} of ${l.max.toLocaleString()}</div></div>`).join('')}
      </div>
      ${err ? `<div class="error-box"><span class="emsg">⚠️ ${esc(err)}</span></div>` : ''}
      ${!mine.length ? `<div class="note">${dbg.mode === 'record' ? `The save did not start this flow: its entry conditions were not met, or it starts on a different change. Try field changes that meet the entry conditions${others.length ? `. Flows that did run: ${others.map(esc).join(', ')}` : ''}.` : 'No flow steps came back in the log.'}</div>` : ''}
      ${Object.keys(outVals).length ? `<h4>${dbg.mode === 'record' ? 'Result' : 'Output variables'}</h4>${table([{ key: 'k', label: 'Variable' }, { key: 'v', label: 'Value', render: (x) => show(x.v) }], Object.entries(outVals).map(([k, v]) => ({ k, v })))}` : ''}
      ${others.length && mine.length ? `<div class="note">Also ran in the same save: ${others.map(esc).join(', ')}</div>` : ''}
      <div data-el="fdPath"></div>
      <details><summary class="mini">Debug log (${Math.round((r.debugLog || '').length / 1024)} KB)</summary><div class="toolbar"><button class="btn sm" data-a="fdlog">⬇ Download log</button></div></details>`;
    dbg.lastLog = r.debugLog;
    if (mine.length) { showRun(runs.indexOf(mine[0]), el('fdPath')); el('dia')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }

  // 🔗 what this flow uses and who uses it
  async function toolUses(box) {
    const uses = flowUses(cur.graph);
    box.innerHTML = `<h4>This flow uses <button class="btn sm" data-a="usescsv">⬇ CSV</button></h4>${uses.length ? table([{ key: 'type', label: 'Type' }, { key: 'name', label: 'Name', render: (u) => `<code>${esc(u.name)}</code>` }, { key: 'element', label: 'In element' }], uses, { maxRows: 1000 }) : '<div class="empty">Nothing outside the flow.</div>'}
      <h4>Used by</h4><div data-el="usedby">${spinner('Looking up dependencies…')}</div>`;
    box.uses = uses;
    try {
      const r = await conn.query(`SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType FROM MetadataComponentDependency WHERE RefMetadataComponentId = '${cur.def.DurableId}'`, { tooling: true });
      el('usedby').innerHTML = r.records.length ? table([{ key: 'MetadataComponentType', label: 'Type' }, { key: 'MetadataComponentName', label: 'Name' }], r.records) : '<div class="empty">Nothing in this org refers to this flow (as a subflow, on a page, in Apex…).</div>';
    } catch (e) { el('usedby').innerHTML = `<div class="note">Dependency lookup is not available in this org: ${esc(e.message)}</div>`; }
  }

  // 🕒 all versions: who, when, and how much changed each time
  async function toolVersions(box) {
    box.innerHTML = spinner('Reading versions…');
    try {
      const vs = (await conn.query(`SELECT Id, VersionNumber, Status, Description, LastModifiedDate, LastModifiedById FROM Flow WHERE DefinitionId = '${cur.def.DurableId}' ORDER BY VersionNumber DESC`, { tooling: true })).records;
      const uids = [...new Set(vs.map((v) => v.LastModifiedById).filter(Boolean))];
      const users = uids.length ? new Map((await conn.query(`SELECT Id, Name FROM User WHERE Id IN ('${uids.join("','")}')`)).records.map((u) => [u.Id, u.Name])) : new Map();
      // shortcut: change counts for the newest 15 versions only (one Metadata read each); older rows show "—".
      const graphs = new Map();
      box.innerHTML = spinner(`Comparing the newest ${Math.min(15, vs.length)} versions…`);
      await pool(vs.slice(0, 16), 3, async (v) => { graphs.set(v.Id, await fetchGraph(v.Id).catch(() => null)); });
      const rows = vs.map((v, i) => {
        const prev = vs[i + 1]; const a = prev && graphs.get(prev.Id); const b = graphs.get(v.Id);
        let changes = '—';
        if (a && b) { const d = diffFlows(a, b); const de = diffEdges(a, b); const c = (k) => d.filter((x) => x.change === k).length; changes = `🟢 ${c('added')} · 🔴 ${c('removed')} · 🟠 ${c('changed')} · ⇆ ${de.added.length + de.removed.length}`; } else if (!prev) changes = 'first version';
        return { ...v, by: users.get(v.LastModifiedById) || '', changes, prevId: prev && prev.Id };
      });
      box.innerHTML = `<p class="muted mini">🟢 new · 🔴 removed · 🟠 edited elements · ⇆ connectors changed, compared with the version before.</p>` + table([
        { key: 'VersionNumber', label: 'Version', render: (v) => `<b>v${v.VersionNumber}</b>${v.Id === cur.def.ActiveVersionId ? ' <span class="badge ok">Active</span>' : ''}` },
        { key: 'Status', label: 'Status' }, { key: 'LastModifiedDate', label: 'Saved', render: (v) => esc(fmtDate(v.LastModifiedDate)) }, { key: 'by', label: 'By' },
        { key: 'changes', label: 'Changes' }, { key: 'Description', label: 'Description', render: (v) => `<small>${esc(v.Description || '')}</small>` },
        { key: 'x', label: '', render: (v) => `${v.prevId ? `<button class="btn sm" data-vcmp="${v.Id}|${v.prevId}">⇆ vs previous</button>` : ''} <button class="btn sm ghost" data-vopen="${v.Id}">Open</button>` },
      ], rows);
    } catch (e) { box.innerHTML = errorBox(e); }
  }

  // 📄 a readable document of the flow
  function docSections(aiText) {
    const g = cur.graph; const m = g.meta;
    const out = new Map(); for (const e of g.edges) (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e);
    const els = readingOrder(g).map((n, i) => ({ step: i + 1, label: n.kind === 'start' ? 'Start' : n.label, name: n.kind === 'start' ? '' : n.id, type: (KINDS[n.kind] || {}).label || n.kind, what: describeNode(n),
      next: (out.get(n.id) || []).map((e) => `${e.label ? e.label + ' → ' : '→ '}${nodeLabel(e.to)}`).join('; ') || 'end' }));
    const vars = [...(g.md.variables || []), ...(g.md.formulas || [])].map((v) => ({ name: v.name, type: v.dataType || 'Formula', input: v.isInput ? 'yes' : '', output: v.isOutput ? 'yes' : '', note: v.expression || v.description || '' }));
    return [
      { heading: 'Overview', intro: aiText || m.description || '', columns: [{ key: 'k', label: 'Setting' }, { key: 'v', label: 'Value' }], rows: [['API name', cur.def.ApiName], ['Version', `v${g.version.VersionNumber} (${g.version.Status})`], ['Type', m.processType], ['Trigger', m.object ? `${m.object} · ${m.recordTriggerType} · ${m.triggerType}` : m.triggerType || '—'], ['Entry conditions', m.entry || '—'], ['API version', m.apiVersion], ['Elements', m.elements]].map(([k, v]) => ({ k, v })) },
      { heading: 'Steps', columns: [{ key: 'step', label: '#' }, { key: 'label', label: 'Element' }, { key: 'type', label: 'Type' }, { key: 'what', label: 'What it does' }, { key: 'next', label: 'Then' }], rows: els },
      { heading: 'Variables and formulas', columns: [{ key: 'name', label: 'Name' }, { key: 'type', label: 'Type' }, { key: 'input', label: 'Input' }, { key: 'output', label: 'Output' }, { key: 'note', label: 'Notes' }], rows: vars },
      { heading: 'Uses', columns: [{ key: 'type', label: 'Type' }, { key: 'name', label: 'Name' }, { key: 'element', label: 'In element' }], rows: flowUses(g) },
      { heading: 'Issues', columns: [{ key: 'severity', label: 'Severity' }, { key: 'message', label: 'Problem' }, { key: 'fix', label: 'How to fix' }], rows: cur.issues },
    ];
  }
  let aiSummary = '';
  const docHtml = () => buildReportHtml({ title: `Flow: ${cur.def.Label}`, org: conn.org ? conn.org.Name : conn.host, when: new Date().toLocaleString(), by: conn.user && conn.user.Name, sections: docSections(aiSummary) });
  function docMarkdown() {
    const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    return [`# ${cur.def.Label}`, '', ...docSections(aiSummary).flatMap((sec) => [`## ${sec.heading}`, '', ...(sec.intro ? [sec.intro, ''] : []), `| ${sec.columns.map((c) => c.label).join(' | ')} |`, `| ${sec.columns.map(() => '---').join(' | ')} |`, ...sec.rows.map((r) => `| ${sec.columns.map((c) => cell(r[c.key])).join(' | ')} |`), '']), '```mermaid', toMermaid(cur.graph), '```'].join('\n');
  }
  function toolDoc(box) {
    const st = docSections(aiSummary)[1];
    box.innerHTML = `<div class="toolbar"><button class="btn sm" data-a="dochtml">🌐 HTML</button><button class="btn sm" data-a="docpdf">🖨 PDF</button><button class="btn sm" data-a="docmd">📋 Copy Markdown</button><button class="btn sm ai-btn" data-a="docai" title="Sends the step list (no record data) to the AI you set up in AI settings">✨ AI summary</button></div>
      ${aiSummary ? `<div class="note">${esc(aiSummary)}</div>` : ''}${table(st.columns, st.rows, { maxRows: 1000 })}`;
  }
  async function docAi(btn) {
    btn.disabled = true; btn.textContent = '✨ Writing…';
    const steps = docSections('')[1].rows.map((r) => `${r.step}. ${r.label} (${r.type}): ${r.what} Then: ${r.next}`).join('\n');
    try { aiSummary = (await askClaude(SF_SYSTEM, `Summarise this Salesforce flow for an admin in 4-6 plain sentences: what starts it, what it does, and what can go wrong. No markdown.\n\nFlow: ${cur.def.Label} (${cur.graph.meta.processType}, ${cur.graph.meta.object || ''} ${cur.graph.meta.recordTriggerType || ''})\nEntry: ${cur.graph.meta.entry || 'none'}\n${steps}`, { maxTokens: 800 })).trim(); } catch (e) { toast(e.message, 'bad'); }
    toolDoc(el('tool'));
  }

  // 🌐 same flow in another org you are logged in to
  async function toolOrg(box) {
    box.innerHTML = spinner('Looking for other logged-in orgs…');
    const ss = (await findSessions().catch(() => [])).filter((x) => x.orgId !== conn.orgId);
    box.innerHTML = ss.length ? `<div class="toolbar"><select class="input" data-el="oorg">${ss.map((x, i) => `<option value="${i}">${esc(x.host)}</option>`).join('')}</select><button class="btn primary sm" data-a="orgcmp">⇆ Compare ${esc(cur.def.ApiName)}</button><span class="muted mini">Uses the active version there (or the latest if none is active).</span></div>`
      : '<div class="note">Log in to the other org (a sandbox or production) in another browser tab, then open this tool again.</div>';
    box.sessions = ss;
  }
  async function orgCompare() {
    const s = el('tool').sessions[+el('oorg').value];
    el('cmpres').innerHTML = spinner(`Reading ${cur.def.ApiName} in ${s.host}…`);
    try {
      const other = new SFConnection(s); await other.init();
      const d = (await other.query(`SELECT ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE ApiName = '${cur.def.ApiName.replace(/'/g, "\\'")}'`)).records[0];
      if (!d) throw new Error(`${cur.def.ApiName} does not exist in ${s.host}.`);
      const r = (await other.query(`SELECT Id, VersionNumber, Status, Metadata FROM Flow WHERE Id = '${d.ActiveVersionId || d.LatestVersionId}'`, { tooling: true })).records[0];
      const g = buildFlowGraph(r.Metadata); g.version = r; g.md = r.Metadata;
      const host = s.host.split('.')[0];
      setCompare(g, cur.graph, `${host} v${r.VersionNumber}`, `this org v${cur.graph.version.VersionNumber}`);
    } catch (e) { el('cmpres').innerHTML = errorBox(e); }
  }

  // ---------- list-level: health of all flows, order of execution ----------
  let health = [];
  const hcols = [{ key: 'flow', label: 'Flow' }, { key: 'severity', label: 'Severity' }, { key: 'rule', label: 'Rule' }, { key: 'element', label: 'Element' }, { key: 'message', label: 'Problem' }, { key: 'fix', label: 'How to fix' }];
  async function scanHealth() {
    if (!flows.length) await loadList();
    const todo = shown().filter((f) => f.ActiveVersionId || f.LatestVersionId);
    // shortcut: at most 300 flows per scan (one Metadata read each); filter the list to scan the rest.
    const list = todo.slice(0, 300);
    health = []; let done = 0; let failed = 0;
    await pool(list, 4, async (f) => {
      el('extra').innerHTML = spinner(`Checking ${++done} of ${list.length} flows…`);
      try {
        const g = await fetchGraph(f.ActiveVersionId || f.LatestVersionId);
        for (const i of lintFlow(g)) health.push({ api: f.ApiName, flow: f.Label, severity: i.severity, rule: i.rule, element: i.node === '__start' ? 'Start' : i.node, message: i.message, fix: i.fix });
      } catch { failed++; }
    });
    const rank = { high: 0, medium: 1, warning: 2, low: 3 };
    health.sort((a, b) => rank[a.severity] - rank[b.severity] || a.flow.localeCompare(b.flow));
    const by = new Map(); for (const h of health) by.set(h.rule, (by.get(h.rule) || 0) + 1);
    const nFlows = new Set(health.map((h) => h.api)).size;
    el('extra').innerHTML = `<div class="card" style="margin-top:12px"><h3>🩺 Flow health <span class="muted mini">${list.length} flows checked${todo.length > list.length ? ` (first 300 of ${todo.length}; filter the list to check the rest)` : ''}${failed ? ` · ${failed} could not be read` : ''}</span></h3>
      <div class="cards small"><div class="card"><div class="v">${list.length}</div><div class="l">Flows</div></div><div class="card ${nFlows ? 'warn' : 'ok'}"><div class="v">${nFlows}</div><div class="l">With issues</div></div>
        <div class="card bad"><div class="v">${health.filter((h) => h.severity === 'high').length}</div><div class="l">High</div></div><div class="card warn"><div class="v">${by.get('NO_FAULT_PATH') || 0}</div><div class="l">Missing fault paths</div></div></div>
      <div class="toolbar"><span class="muted mini">${[...by].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${esc(r)} ${n}`).join(' · ')}</span><span class="grow"></span><button class="btn sm" data-a="hxlsx">⬇ Excel</button><button class="btn sm" data-a="hcsv">⬇ CSV</button></div>
      ${health.length ? table([{ key: 'flow', label: 'Flow', render: (h) => `<a href="#" data-open="${esc(h.api)}">${esc(h.flow)}</a>` }, { key: 'severity', label: 'Severity', render: (h) => SEV[h.severity] }, { key: 'rule', label: 'Rule', render: (h) => `<code>${esc(h.rule)}</code>` }, { key: 'element', label: 'Element' }, { key: 'message', label: 'Problem' }, { key: 'fix', label: 'How to fix', render: (h) => `<small>${esc(h.fix)}</small>` }], health, { maxRows: 3000 }) : '<div class="ok-box">✔ No issues found.</div>'}</div>`;
  }
  async function showOrder() {
    const obj = el('obj').value.trim();
    if (!obj) { toast('Type an object API name first, e.g. Account', 'info'); return; }
    el('extra').innerHTML = spinner(`Reading automation on ${obj}…`);
    try {
      const items = await loadAutomation(conn, [obj]);
      const fl = items.filter((i) => i.kind === 'flow');
      const info = new Map();
      if (fl.length) {
        const defs = (await conn.query(`SELECT ApiName, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE ApiName IN ('${fl.map((f) => f.name).join("','")}')`)).records;
        await pool(defs, 4, async (d) => {
          const r = (await conn.query(`SELECT Metadata FROM Flow WHERE Id = '${d.ActiveVersionId || d.LatestVersionId}'`, { tooling: true }).catch(() => ({ records: [] }))).records[0];
          const md = (r && r.Metadata) || {}; const st = md.start || {};
          info.set(d.ApiName, { order: md.triggerOrder ?? undefined, events: st.recordTriggerType || '', entry: buildFlowGraph(md).meta.entry });
        });
      }
      const steps = executionOrder(items, info);
      const label = { vr: 'Validation rule', flow: 'Flow', trigger: 'Apex trigger' };
      el('extra').innerHTML = `<div class="card" style="margin-top:12px"><h3>🧭 Order of execution · ${esc(obj)}</h3><p class="muted mini">What runs when a ${esc(obj)} record is saved, in Salesforce's order. Flows in the same step run by their Trigger Order, then by name. Workflow rules, processes and managed-package logic that the API does not show are not listed.</p>
        ${steps.map((st) => `<div class="fv-step"><div><b>${st.step}.</b> ${esc(st.what)}</div>${st.items.length ? `<ul>${st.items.map((i) => `<li class="${i.active ? '' : 'muted'}">${esc(label[i.kind])}: ${i.kind === 'flow' ? `<a href="#" data-open="${esc(i.name)}">${esc(i.name)}</a>` : `<b>${esc(i.name)}</b>`}${i.order != null ? ` <span class="badge muted">order ${esc(i.order)}</span>` : ''}${i.events ? ` <span class="mini muted">${esc(i.events)}</span>` : ''}${i.active ? '' : ' <span class="badge muted">inactive</span>'}${i.entry ? `<div class="mini muted">when ${esc(i.entry)}</div>` : ''}</li>`).join('')}</ul>` : ''}</div>`).join('')}</div>`;
    } catch (e) { el('extra').innerHTML = errorBox(e); }
  }

  root.addEventListener('input', (e) => { if (e.target === el('q') && flows.length) drawList(); });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="sort"],[data-el="active"],[data-el="nomanaged"]') && flows.length) { drawSummary(); drawList(); }
    if (e.target.matches('[data-el="ver"]')) openFlow(cur.def.ApiName, e.target.value);
    if (e.target.matches('[data-el="cmp"]')) compare(e.target.value);
    if (e.target.matches('[data-el="rrun"]')) showRun(+e.target.value);
    if (e.target.matches('[data-el="rlog"]') && e.target.value) {
      el('rtext').value = 'Loading…';
      conn.logBody(e.target.value).then((b) => { el('rtext').value = b; replay(); }).catch((er) => { el('rtext').value = ''; toast(er.message, 'bad'); });
    }
  });
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-copysum]') && cmp) { copyText(`${cur.def.Label}: ${changeSummary(cmp.d, cmp.de, cmp.dm)}`); toast('Copied', 'ok'); return; }
    const td = e.target.closest('[data-tdel]');
    if (td) { (async () => { const t = await load(testsKey(), []); t.splice(+td.dataset.tdel, 1); await save(testsKey(), t); drawTests(); })(); return; }
    const ft = e.target.closest('[data-ftype]');
    if (ft) { typeFilter = ft.dataset.ftype; drawSummary(); drawList(); return; }
    const dg = e.target.closest('[data-dbg]');
    if (dg) { e.preventDefault(); openFlow(dg.dataset.dbg).then(() => { if (cur && cur.def.ApiName === dg.dataset.dbg) { openTool('debug'); el('tool').scrollIntoView({ behavior: 'smooth', block: 'start' }); } }); return; }
    const o = e.target.closest('[data-open]');
    if (o) { e.preventDefault(); cur = null; (flows.length ? Promise.resolve() : loadList()).then(() => openFlow(o.dataset.open)); return; }
    const tb = e.target.closest('[data-tool]');
    if (tb && cur) { openTool(tb.dataset.tool); return; }
    const vc = e.target.closest('[data-vcmp]');
    if (vc) { const [a, b] = vc.dataset.vcmp.split('|'); (async () => { if (cur.versionId !== a) await openFlow(cur.def.ApiName, a); el('cmp').value = b; compare(b); })(); return; }
    const vo = e.target.closest('[data-vopen]');
    if (vo) { openFlow(cur.def.ApiName, vo.dataset.vopen); return; }
    const mm = e.target.closest('[data-el="mini"]');
    if (mm && shownG) { const r = mm.getBoundingClientRect(); const k = zoom / mm.sc; const d = el('dia'); d.scrollTo({ left: (e.clientX - r.left) * k - d.clientWidth / 2, top: (e.clientY - r.top) * k - d.clientHeight / 2 }); return; }
    const cv = e.target.closest('[data-cv]');
    if (cv && cmp) { cmp.view = cv.dataset.cv; drawCompare(); return; }
    const xd = e.target.closest('[data-xmldl]');
    if (xd && cmp) { const g = xd.dataset.xmldl === 'old' ? cmp.oldG : cmp.newG; download(`${g.version.Id}_v${g.version.VersionNumber}.flow-meta.xml`, flowXml(g.md), 'application/xml'); return; }
    const cz = e.target.closest('[data-cz]');
    if (cz && cmp) { cmp.zoom = Math.max(0.3, Math.min(1.5, cmp.zoom + (cz.dataset.cz === '+' ? 0.15 : -0.15))); drawCompare(); return; }
    const nd = e.target.closest('[data-node]');
    if (nd && nd.closest('[data-pane]')) { showCmpNode(nd.dataset.node); return; }
    if (nd) { showNode(nd.dataset.node); return; }
    const go = e.target.closest('[data-go]');
    if (go) {
      e.preventDefault(); showNode(go.dataset.go);
      const n = (shownG || cur.graph).nodes.find((x) => x.id === go.dataset.go);
      if (n) { el('dia').scrollTo({ left: n.x * zoom - 200, top: n.y * zoom - 120, behavior: 'smooth' }); el('dia').scrollIntoView({ block: 'nearest' }); }
      return;
    }
    const z = e.target.closest('[data-z]');
    if (z && cur) {
      if (z.dataset.z === '+') zoom = Math.min(2, zoom + 0.15);
      else if (z.dataset.z === '-') zoom = Math.max(0.25, zoom - 0.15);
      else zoom = Math.max(0.25, Math.min(1, (el('dia').clientWidth - 10) / shownG.size.width));
      drawDiagram(); return;
    }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'list') loadList();
    if (act === 'health') { scanHealth(); return; }
    if (act === 'order') { showOrder(); return; }
    if (act === 'hcsv') download(`flow_health_${stamp()}.csv`, toCSV(hcols, health));
    if (act === 'hxlsx') downloadXlsx(`flow_health_${stamp()}.xlsx`, hcols, health, 'Flow health');
    if (!cur) return;
    if (act === 'focus' || act === 'collapse') {
      if (!selected || selected === '__start') { toast('Click an element in the diagram first', 'info'); return; }
      if (act === 'focus') viewMode = { type: 'focus', id: selected };
      else { const ids = viewMode && viewMode.type === 'collapse' ? viewMode.ids : new Set(); if (ids.has(selected)) ids.delete(selected); else ids.add(selected); viewMode = ids.size ? { type: 'collapse', ids } : null; }
      drawDiagram(); return;
    }
    if (act === 'showall') { viewMode = null; drawDiagram(); return; }
    if (act === 'traceclear') { el('tq').value = ''; el('tres').innerHTML = ''; setOverlay(null); return; }
    if (act === 'rlogs') { loadLogs(); return; }
    if (act === 'fdrun') { fdRun(); return; }
    if (act === 'fdsave') { saveTest(); return; }
    if (act === 'fdapex') { (async () => {
      const tests = await load(testsKey(), []);
      if (!tests.length) { toast('Save a test first', 'info'); return; }
      if (runMode(cur.graph.md) !== 'auto') toast('Record-triggered flows run on DML: the class starts the flow directly; for triggers, insert or update records in the test instead.', 'info');
      const code = flowApexTest(cur.def.ApiName, tests, flowVars(cur.graph.md));
      const cls = code.match(/class (\w+)/)[1];
      const body = modal(`🧪 ${cls}`, `<p class="muted mini">One test method per saved test case. Inputs go in, outputs are checked with System.assertEquals; cases that should fail check that the flow throws. Review it, then create it.</p><pre class="log" style="max-height:55vh;overflow:auto">${esc(code)}</pre>
        <div class="toolbar"><span class="grow"></span><button class="btn" data-n="copy">📋 Copy</button><button class="btn" data-n="dl">⬇ ${esc(cls)}.cls</button><button class="btn primary" data-n="mk" ${conn.isProduction ? 'disabled title="Make it in a sandbox and deploy it"' : ''}>＋ Create the class in this org</button></div>`);
      body.querySelector('[data-n="copy"]').onclick = () => copyText(code);
      body.querySelector('[data-n="dl"]').onclick = () => download(`${cls}.cls`, code, 'text/plain');
      body.querySelector('[data-n="mk"]').onclick = async () => {
        try { await conn.tooling('/sobjects/ApexClass', { method: 'POST', body: { Name: cls, Body: code } }); body.closest('.modal').remove(); toast(`Created ${cls}`, 'ok'); ctx.go('codeedit', { arg: `apex:${cls}` }); } catch (e) { toast(e.message, 'bad'); }
      };
    })().catch((e) => toast(e.message, 'bad')); return; }
    if (act === 'fdtests') { runTests(); return; }
    if (act === 'scrrun') { screenRun(); return; }
    if (act === 'scrstop') { stopWatch(); el('fdScr').insertAdjacentHTML('beforeend', '<div class="note">Stopped watching.</div>'); return; }
    if (act === 'fdload') { fdLoad(); return; }
    if (act === 'fdlog') { download(`${cur.def.ApiName}_debug_${stamp()}.log`, dbg.lastLog || '', 'text/plain'); return; }
    if (act === 'replay') { replay(); return; }
    if (act === 'replayclear') { el('rtext').value = ''; el('rres').innerHTML = ''; el('rrun').hidden = true; setOverlay(null); return; }
    if (act === 'usescsv') { download(`${cur.def.ApiName}_uses_${stamp()}.csv`, toCSV(['type', 'name', 'element'], el('tool').uses)); return; }
    if (act === 'dochtml') { download(`${cur.def.ApiName}_doc.html`, docHtml(), 'text/html;charset=utf-8'); return; }
    if (act === 'docpdf') { printHtml(docHtml()); return; }
    if (act === 'docmd') { copyText(docMarkdown()); toast('Markdown copied (with a Mermaid diagram)', 'ok'); return; }
    if (act === 'docai') { docAi(a); return; }
    if (act === 'orgcmp') { orgCompare(); return; }
    if (act === 'cmplatest') {
      const [latest, prev] = cur.versions;
      (async () => {
        if (cur.versionId !== latest.Id) await openFlow(cur.def.ApiName, latest.Id);
        el('cmp').value = prev.Id;
        compare(prev.Id);
      })();
    }
    if (act === 'svg') download(`${cur.def.ApiName}_v${cur.graph.version.VersionNumber}.svg`, renderFlowSvg(cur.graph, cur.graph.size, {}), 'image/svg+xml');
    if (act === 'mermaid') { copyText(toMermaid(cur.graph)); toast('Mermaid diagram copied. Paste it into a README, Confluence or Notion', 'ok'); }
    if (act === 'csv') {
      const rows = cur.graph.nodes.filter((n) => n.kind !== 'start').map((n) => ({
        ApiName: n.id, Label: n.label, Type: (KINDS[n.kind] || {}).label || n.kind, Details: nodeSub(n), Description: (n.el && n.el.description) || '',
        GoesTo: cur.graph.edges.filter((x) => x.from === n.id).map((x) => (x.label ? x.label + ':' : '') + x.to).join(' | '),
        Issues: cur.issues.filter((i) => i.node === n.id).map((i) => i.rule).join(' '),
      }));
      download(`${cur.def.ApiName}_elements_${stamp()}.csv`, toCSV(Object.keys(rows[0] || { ApiName: '' }), rows));
    }
  });
  // From Debug Logs: open the flow and replay the log on it. {log, flow: label or API name}
  return {
    async receive({ log, flow } = {}) {
      if (!log || !flow) return;
      if (!flows.length) await loadList();
      const def = flows.find((f) => f.Label === flow || f.ApiName === flow);
      if (!def) { toast(`Flow "${flow}" was not found in the list`, 'bad'); return; }
      cur = null;
      await openFlow(def.ApiName);
      if (!cur) return;
      openTool('replay');
      el('rtext').value = log;
      replay();
      el('tool').scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  };
}
