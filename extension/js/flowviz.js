// Flow Visualizer engine: turns Flow metadata (Tooling API "Metadata" field) into a graph,
// lays it out top-to-bottom, renders SVG / Mermaid, checks it for common problems and
// compares two versions. Pure functions; no DOM needed.

export const KINDS = {
  start: { key: 'start', label: 'Start', icon: '▶', color: '#2e844a' },
  decisions: { label: 'Decision', icon: '◆', color: '#dd7a01' },
  assignments: { label: 'Assignment', icon: '=', color: '#c5711a' },
  recordLookups: { label: 'Get Records', icon: '🔍', color: '#d6336c', dml: 'query' },
  recordCreates: { label: 'Create Records', icon: '＋', color: '#d6336c', dml: 'dml' },
  recordUpdates: { label: 'Update Records', icon: '✎', color: '#d6336c', dml: 'dml' },
  recordDeletes: { label: 'Delete Records', icon: '🗑', color: '#d6336c', dml: 'dml' },
  recordRollbacks: { label: 'Roll Back', icon: '↺', color: '#d6336c' },
  screens: { label: 'Screen', icon: '▢', color: '#0b5cab' },
  actionCalls: { label: 'Action', icon: '⚡', color: '#032d60', action: true },
  apexPluginCalls: { label: 'Apex Plugin', icon: '⚡', color: '#032d60', action: true },
  subflows: { label: 'Subflow', icon: '⇲', color: '#3a49da', action: true },
  loops: { label: 'Loop', icon: '⟳', color: '#7526e3' },
  waits: { label: 'Wait', icon: '⏸', color: '#706e6b' },
  collectionProcessors: { label: 'Collection', icon: '≡', color: '#c5711a' },
  transforms: { label: 'Transform', icon: '⇄', color: '#c5711a' },
  customErrors: { label: 'Custom Error', icon: '⚠', color: '#ba0517' },
  orchestratedStages: { label: 'Stage', icon: '▤', color: '#0176d3' },
  steps: { label: 'Step', icon: '▸', color: '#0176d3' },
  // Not a metadata type: Flow Builder's end markers (END_ELEMENT_n) that connectors point to.
  ends: { label: 'End', icon: '⏹', color: '#706e6b', virtual: true },
};

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const tgt = (c) => (c && c.targetReference) || null;

/** Metadata -> {meta, nodes:[{id,kind,label,el}], edges:[{from,to,label,kind}]} */
export function parseFlow(md) {
  const m = md || {};
  const nodes = [];
  const edges = [];
  const add = (from, to, label = '', kind = 'next') => { if (from && to) edges.push({ from, to, label, kind }); };
  const st = m.start || {};
  nodes.push({ id: '__start', kind: 'start', label: startLabel(m), el: st });
  add('__start', tgt(st.connector) || m.startElementReference, '');
  for (const p of arr(st.scheduledPaths)) add('__start', tgt(p.connector), p.label || p.name || 'Scheduled path', 'path');
  for (const kind of Object.keys(KINDS)) {
    if (kind === 'start' || KINDS[kind].virtual) continue;
    for (const el of arr(m[kind])) {
      if (!el || !el.name) continue;
      nodes.push({ id: el.name, kind, label: el.label || el.name, el });
      const id = el.name;
      add(id, tgt(el.connector));
      // A fault path that just ends (no target, or END_ELEMENT) gets its own End node so it does not hide under the main path's End.
      if (el.faultConnector) { const t = tgt(el.faultConnector); add(id, t && !/^END_ELEMENT(_\d+)?$/i.test(t) ? t : `${id}.faultEnd`, 'Fault', 'fault'); }
      if (kind === 'decisions') {
        for (const r of arr(el.rules)) add(id, tgt(r.connector), r.label || r.name, 'rule');
        add(id, tgt(el.defaultConnector), el.defaultConnectorLabel || 'Default', 'default');
      }
      if (kind === 'loops') {
        add(id, tgt(el.nextValueConnector), 'For each', 'loop');
        add(id, tgt(el.noMoreValuesConnector), 'After last', 'after');
      }
      if (kind === 'waits') {
        for (const w of arr(el.waitEvents)) add(id, tgt(w.connector), w.label || w.name, 'rule');
        add(id, tgt(el.defaultConnector), el.defaultConnectorLabel || 'Default', 'default');
      }
      if (kind === 'screens') for (const r of arr(el.rules)) add(id, tgt(r.connector), r.label || r.name, 'rule');
    }
  }
  const ids = new Set(nodes.map((n) => n.id));
  // Connectors to END_ELEMENT_n end the path; draw an End node instead of calling them broken.
  for (const e of edges) {
    if (!ids.has(e.to) && /^END_ELEMENT(_\d+)?$|\.faultEnd$/i.test(e.to)) { nodes.push({ id: e.to, kind: 'ends', label: 'End', el: null }); ids.add(e.to); }
  }
  const good = edges.filter((e) => ids.has(e.to));
  return { meta: flowMeta(m, nodes), nodes, edges: good, broken: edges.filter((e) => !ids.has(e.to)) };
}

function startLabel(m) {
  const s = m.start || {};
  if (s.object) return `${s.object} · ${({ Create: 'created', Update: 'updated', CreateAndUpdate: 'created or updated', Delete: 'deleted' })[s.recordTriggerType] || s.triggerType || 'record'}`;
  if (s.triggerType === 'Scheduled' || (s.schedule && s.schedule.frequency)) return `Scheduled · ${(s.schedule && s.schedule.frequency) || ''}`.trim();
  if (s.triggerType === 'PlatformEvent') return 'Platform event';
  return 'Start';
}

function flowMeta(m, nodes) {
  const s = m.start || {};
  const count = {};
  for (const n of nodes) if (n.kind !== 'start') count[n.kind] = (count[n.kind] || 0) + 1;
  return {
    label: m.label || '', processType: m.processType || '', status: m.status || '', apiVersion: m.apiVersion || '',
    description: m.description || '', object: s.object || '', recordTriggerType: s.recordTriggerType || '', triggerType: s.triggerType || '',
    entry: arr(s.filters).map((f) => `${f.field} ${f.operator} ${valueText(f.value)}`).join(` ${s.filterLogic && s.filterLogic !== 'and' ? s.filterLogic : 'AND'} `) || (s.filterFormula ? 'Formula: ' + s.filterFormula : ''),
    elements: nodes.length - 1, count,
  };
}

export function valueText(v) {
  if (!v) return '';
  for (const k of ['stringValue', 'numberValue', 'booleanValue', 'dateValue', 'dateTimeValue', 'elementReference', 'formulaExpression']) if (v[k] != null) return k === 'elementReference' ? `{!${v[k]}}` : String(v[k]);
  return '';
}

/** Longest-path layering with back edges (loops) removed. Adds x,y,w,h to nodes. */
export function layoutFlow(graph, { W = 190, H = 50, GX = 36, GY = 64 } = {}) {
  const { nodes, edges } = graph;
  const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) out.get(e.from).push(e);
  // DFS to find back edges
  const state = new Map();
  const back = new Set();
  const order = [];
  const visit = (id) => {
    state.set(id, 1);
    for (const e of out.get(id)) {
      const s = state.get(e.to);
      if (s === 1) back.add(e);
      else if (!s) visit(e.to);
    }
    state.set(id, 2);
    order.push(id);
  };
  visit('__start');
  const unreachable = nodes.filter((n) => !state.has(n.id)).map((n) => n.id);
  for (const id of unreachable) if (!state.has(id)) visit(id);
  for (const e of edges) e.back = back.has(e);
  // longest path rank in reverse post-order
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  for (const id of [...order].reverse()) for (const e of out.get(id)) if (!e.back) rank.set(e.to, Math.max(rank.get(e.to), rank.get(id) + 1));
  const reach = new Set(nodes.map((n) => n.id).filter((id) => !unreachable.includes(id)));
  const maxR = Math.max(0, ...[...reach].map((id) => rank.get(id)));
  for (const id of unreachable) rank.set(id, rank.get(id) + maxR + 2);
  // rows, ordered by parents' average position
  const rows = [];
  for (const n of nodes) (rows[rank.get(n.id)] = rows[rank.get(n.id)] || []).push(n);
  const xPos = new Map();
  const parents = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) if (!e.back) parents.get(e.to).push(e.from);
  let width = 0;
  rows.forEach((row) => {
    if (!row) return;
    row.sort((a, b) => avg(a) - avg(b));
    row.forEach((n, i) => xPos.set(n.id, i));
    width = Math.max(width, row.length);
  });
  function avg(n) { const p = parents.get(n.id).filter((x) => xPos.has(x)); return p.length ? p.reduce((s, x) => s + xPos.get(x), 0) / p.length : 1e6 + nodes.indexOf(n); }
  const totalW = width * (W + GX);
  rows.forEach((row, r) => {
    if (!row) return;
    const rowW = row.length * (W + GX) - GX;
    const x0 = (totalW - rowW) / 2 + 20;
    row.forEach((n, i) => { n.x = x0 + i * (W + GX); n.y = 20 + r * (H + GY); n.w = W; n.h = H; n.unreachable = unreachable.includes(n.id) && n.id !== '__start'; });
  });
  return { width: totalW + 40 + 60, height: rows.length * (H + GY) + 20, unreachable: unreachable.filter((id) => id !== '__start') };
}

const x2 = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cut = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

/** SVG for a laid-out graph. issuesById: {id: count} to mark nodes. */
export function renderFlowSvg(graph, size, { issuesById = {}, selected = '', marks = {}, edgeMarks = {}, hl = {}, tags = {} } = {}) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const edgeSvg = graph.edges.map((e, i) => {
    const a = byId.get(e.from); const b = byId.get(e.to);
    const em = edgeMarks[edgeKey(e)];
    const cls = `fe ${e.kind}${e.back ? ' back' : ''}${em ? ` em-${em}` : ''}`;
    let d; let lx; let ly;
    if (e.back) {
      const sx = a.x + a.w; const sy = a.y + a.h / 2; const tx = b.x + b.w; const ty = b.y + b.h / 2;
      const off = 30 + (i % 4) * 10;
      d = `M${sx} ${sy} C${sx + off} ${sy}, ${tx + off} ${ty}, ${tx} ${ty}`;
      lx = Math.max(sx, tx) + off - 4; ly = (sy + ty) / 2;
    } else {
      const sx = a.x + a.w / 2; const sy = a.y + a.h; const tx = b.x + b.w / 2; const ty = b.y;
      const my = (sy + ty) / 2;
      d = `M${sx} ${sy} C${sx} ${my}, ${tx} ${my}, ${tx} ${ty}`;
      lx = (sx + tx) / 2; ly = sy + 16;
    }
    const lab = e.label ? `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="fl ${e.kind}" text-anchor="middle">${x2(cut(e.label, 26))}</text>` : '';
    return `<path d="${d}" class="${cls}" marker-end="url(#fa${e.kind === 'fault' ? 'f' : ''})"/>${lab}`;
  }).join('');
  const nodeSvg = graph.nodes.map((n) => {
    const k = KINDS[n.kind] || KINDS.assignments;
    const issues = issuesById[n.id] || 0;
    const sub = n.kind === 'start' ? (graph.meta.processType || '') : nodeSub(n);
    const mk = marks[n.id];
    // tags: {id: {text, cls}} for trace/replay labels; diff marks get NEW/GONE/EDIT
    const tg = tags[n.id] || (mk ? { text: { added: 'NEW', removed: 'GONE', changed: 'EDIT' }[mk], cls: mk } : null);
    const tw = tg ? Math.max(44, String(tg.text).length * 6.5 + 14) : 0;
    const tag = tg ? `<rect x="${n.w - tw}" y="-9" width="${tw}" height="16" rx="8" class="mt mt-${tg.cls}"/><text x="${n.w - tw / 2}" y="3" class="mtt" text-anchor="middle">${x2(cut(tg.text, 28))}</text>` : '';
    return `<g class="fn${n.id === selected ? ' sel' : ''}${n.unreachable ? ' unr' : ''}${mk ? ` mk-${mk}` : ''}${hl[n.id] ? ` hl-${hl[n.id]}` : ''}" data-node="${x2(n.id)}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)})">
      <rect width="${n.w}" height="${n.h}" rx="${n.kind === 'start' ? 24 : 8}" class="fb"/><rect width="6" height="${n.h}" rx="3" fill="${k.color}"/>
      <text x="16" y="20" class="fi" fill="${k.color}">${x2(k.icon)}</text><text x="34" y="20" class="ft">${x2(cut(n.label, 22))}</text>
      <text x="16" y="38" class="fs">${x2(cut(sub, 30))}</text>${tag}${issues ? `<circle cx="${n.w - 8}" cy="8" r="8" class="fwarn"/><text x="${n.w - 8}" y="12" class="fwn" text-anchor="middle">${issues}</text>` : ''}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}" font-family="-apple-system,Segoe UI,Roboto,sans-serif">
  <style>.fb{fill:#fff;stroke:#c9c9c9}.fn.sel .fb{stroke:#0b5cab;stroke-width:2.5}.fn.unr .fb{stroke-dasharray:4 3;fill:#fafafa}.fn{cursor:pointer}
  .ft{font-size:12px;font-weight:600;fill:#181818}.fs{font-size:10.5px;fill:#706e6b}.fi{font-size:13px;font-weight:700}
  .fe{fill:none;stroke:#8c8c8c;stroke-width:1.4}.fe.fault{stroke:#ba0517;stroke-dasharray:5 3}.fe.back{stroke:#7526e3;stroke-dasharray:3 3}.fe.loop{stroke:#7526e3}
  .fl{font-size:10px;fill:#444;paint-order:stroke;stroke:#f4f6f9;stroke-width:4px}.fl.fault{fill:#ba0517}.fl.loop,.fl.after{fill:#7526e3}
  .fwarn{fill:#dd7a01}.fwn{font-size:10px;fill:#fff;font-weight:700}
  .mk-added .fb{stroke:#2e844a;stroke-width:3;fill:#ebf7e6}.mk-removed .fb{stroke:#ba0517;stroke-width:3;fill:#fdecea;stroke-dasharray:6 3}.mk-changed .fb{stroke:#dd7a01;stroke-width:3;fill:#fef4e6}
  .mt-added{fill:#2e844a}.mt-removed{fill:#ba0517}.mt-changed{fill:#dd7a01}.mtt{font-size:9.5px;font-weight:700;fill:#fff}
  .fe.em-added{stroke:#2e844a;stroke-width:2.6}.fe.fault.em-added{stroke:#ba0517;stroke-width:2.6}.fe.em-removed{stroke:#ba0517;stroke-width:2.6;stroke-dasharray:6 3}
  .hl-run .fb{stroke:#0b5cab;stroke-width:3;fill:#e8f1fc}.hl-err .fb{stroke:#ba0517;stroke-width:3;fill:#fdecea}.hl-set .fb{stroke:#2e844a;stroke-width:3;fill:#ebf7e6}.hl-read .fb{stroke:#0b5cab;stroke-width:2.5;fill:#eef4ff}.hl-both .fb{stroke:#dd7a01;stroke-width:3;fill:#fef4e6}.hl-dim{opacity:.35}.hl-col .fb{stroke:#7526e3;stroke-width:2.5;stroke-dasharray:5 3}
  .mt-run,.mt-read{fill:#0b5cab}.mt-err{fill:#ba0517}.mt-set{fill:#2e844a}.mt-both{fill:#dd7a01}.mt-col{fill:#7526e3}.fe.em-run{stroke:#0b5cab;stroke-width:3}.fe.fault.em-run{stroke:#ba0517;stroke-width:3}</style>
  <defs><marker id="fa" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#8c8c8c"/></marker>
  <marker id="faf" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#ba0517"/></marker></defs>
  ${edgeSvg}${nodeSvg}</svg>`;
}

export function nodeSub(n) {
  const e = n.el || {};
  const k = KINDS[n.kind] || {};
  if (k.dml) return `${k.label}${e.object ? ' · ' + e.object : ''}`;
  if (n.kind === 'actionCalls') return `${e.actionType || 'Action'}${e.actionName ? ' · ' + e.actionName : ''}`;
  if (n.kind === 'subflows') return `Subflow · ${e.flowName || ''}`;
  if (n.kind === 'loops') return `Loop · ${e.collectionReference || ''}`;
  return k.label || n.kind;
}

/** Mermaid flowchart text (for docs / README / Confluence). */
export function toMermaid(graph) {
  const idMap = new Map(graph.nodes.map((n, i) => [n.id, `n${i}`]));
  const q = (s) => String(s).replace(/"/g, "'");
  const lines = ['flowchart TD'];
  for (const n of graph.nodes) {
    const t = q(`${(KINDS[n.kind] || {}).label || ''}: ${n.label}`);
    const id = idMap.get(n.id);
    lines.push(n.kind === 'decisions' ? `  ${id}{"${t}"}` : n.kind === 'start' ? `  ${id}(["${q(n.label)}"])` : `  ${id}["${t}"]`);
  }
  for (const e of graph.edges) lines.push(`  ${idMap.get(e.from)} ${e.kind === 'fault' ? '-.->' : '-->'}${e.label ? `|"${q(e.label)}"|` : ''} ${idMap.get(e.to)}`);
  return lines.join('\n');
}

const ID_VALUE = /^(0|a)[0-9A-Za-z]{14}([0-9A-Za-z]{3})?$/;

/** Checks: [{rule, severity, node, message, fix}] */
export function lintFlow(graph) {
  const issues = [];
  const out = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) out.get(e.from).push(e);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const push = (rule, severity, node, message, fix) => issues.push({ rule, severity, node, message, fix });

  // elements inside loops
  for (const loop of graph.nodes.filter((n) => n.kind === 'loops')) {
    const first = out.get(loop.id).find((e) => e.kind === 'loop');
    if (!first) continue;
    const body = new Set();
    const stack = [first.to];
    while (stack.length) {
      const id = stack.pop();
      if (id === loop.id || body.has(id)) continue;
      body.add(id);
      for (const e of out.get(id) || []) stack.push(e.to);
    }
    for (const id of body) {
      const n = byId.get(id);
      const k = KINDS[n.kind] || {};
      if (k.dml === 'query') push('SOQL_IN_LOOP', 'high', id, `"${n.label}" (Get Records) runs once per item of loop "${loop.label}"`, 'Get the records once before the loop and filter in memory, or use a collection filter.');
      if (k.dml === 'dml') push('DML_IN_LOOP', 'high', id, `"${n.label}" (${k.label}) runs once per item of loop "${loop.label}"`, 'Add records to a collection variable inside the loop and create/update them once after the loop.');
      if (k.action) push('ACTION_IN_LOOP', 'medium', id, `"${n.label}" (${k.label}) is called once per item of loop "${loop.label}"`, 'Check the action is bulk-safe, or call it once after the loop with a collection.');
    }
  }
  // missing fault paths
  for (const n of graph.nodes) {
    const k = KINDS[n.kind] || {};
    // Subflows are left out: an error in a subflow is handled by its own fault paths.
    if ((k.dml || (k.action && n.kind !== 'subflows')) && !(n.el && n.el.faultConnector)) push('NO_FAULT_PATH', 'medium', n.id, `"${n.label}" has no fault path`, 'Add a Fault connector to log the error or show a friendly message.');
    if (n.kind === 'recordLookups' && n.el && !arr(n.el.queriedFields).length && n.el.storeOutputAutomatically && !n.el.outputReference) push('GET_ALL_FIELDS', 'low', n.id, `"${n.label}" stores all fields automatically`, 'Choose only the fields you need; it is faster and safer.');
    if (n.kind === 'recordLookups' && n.el && !arr(n.el.filters).length && !n.el.getFirstRecordOnly) push('UNFILTERED_QUERY', 'warning', n.id, `"${n.label}" gets all records with no filter`, 'Fine when you really need every record; otherwise add filter conditions so it does not hit the 50,000 row limit.');
  }
  // decision outcomes that lead nowhere, or test nothing
  for (const n of graph.nodes) {
    if (n.kind !== 'decisions' || !n.el) continue;
    for (const r of arr(n.el.rules)) {
      if (!r.connector) push('OUTCOME_GOES_NOWHERE', 'warning', n.id, `Outcome "${r.label || r.name}" of "${n.label}" is not connected, so the flow ends there`, 'Connect it to the next step, or remove the outcome if it is not needed.');
      if (!arr(r.conditions).length) push('OUTCOME_NO_CONDITIONS', 'medium', n.id, `Outcome "${r.label || r.name}" of "${n.label}" has no conditions`, 'Add the conditions it should test; an outcome without conditions is never chosen as you expect.');
    }
  }
  // hard-coded Ids anywhere in the element
  for (const n of graph.nodes) {
    const found = new Set();
    (function walk(v) {
      if (v == null) return;
      if (typeof v === 'string') { if (ID_VALUE.test(v) && /\d{2}/.test(v)) found.add(v); return; }
      if (typeof v === 'object') Object.values(v).forEach(walk);
    })(n.el);
    for (const v of found) push('HARDCODED_ID', 'high', n.id, `"${n.label}" uses the hard-coded Id ${v}`, 'Look the record up by name / DeveloperName, or store it in Custom Metadata or a Custom Label.');
  }
  for (const id of graph.unreachableIds || []) push('UNCONNECTED', 'low', id, `"${byId.get(id).label}" is not connected to the flow`, 'Connect it or delete it.');
  for (const e of graph.broken || []) push('BROKEN_CONNECTOR', 'high', e.from, `A connector from "${(byId.get(e.from) || {}).label || e.from}" points to "${e.to}", which does not exist`, 'Open the flow and reconnect it.');
  const m = graph.meta;
  if (m.object && /Update/.test(m.recordTriggerType) && !m.entry) push('NO_ENTRY_CRITERIA', 'medium', '__start', `Runs on every ${m.recordTriggerType === 'Update' ? 'update' : 'create and update'} of ${m.object}, with no entry conditions`, 'Add entry conditions (for example "only when a field changes") so it doesn\'t run on every save.');
  if (m.apiVersion && +m.apiVersion < 58) push('OLD_API_VERSION', 'low', '__start', `Flow API version ${m.apiVersion} is old`, 'Save the flow with a recent API version to get current runtime behaviour.');
  if (!m.description) push('NO_DESCRIPTION', 'low', '__start', 'The flow has no description', 'Describe what it does and why; it helps the next admin.');
  const rank = { high: 0, medium: 1, warning: 2, low: 3 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export const edgeKey = (e) => `${e.from}>${e.to}>${e.label || ''}`;
// Human wording for the parts admins change most: outcomes, conditions, filters, assignments, connectors.
const cond = (c) => `${c.leftValueReference || c.field || c.assignToReference || c.name} ${c.operator || '='} ${valueText(c.rightValue || c.value)}`;
function readable(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'targetReference' in v) return `→ ${v.targetReference}`;
  const list = arr(v);
  if (list.length && list.every((x) => x && typeof x === 'object')) {
    if (list.every((x) => x.conditions)) return list.map((r) => `${r.label || r.name}: ${arr(r.conditions).map(cond).join(` ${r.conditionLogic && r.conditionLogic !== 'and' ? r.conditionLogic : 'AND'} `)}${r.connector ? ` → ${r.connector.targetReference}` : ''}`).join(' | ');
    if (list.every((x) => x.field || x.assignToReference || (x.name && 'value' in x))) return list.map(cond).join(' · ');
  }
  return null;
}
const short = (v) => { const t = v == null ? '—' : readable(v) ?? (typeof v === 'object' ? JSON.stringify(v) : String(v)); return t.length > 200 ? t.slice(0, 199) + '…' : t; };

/** Connectors only in a (removed) or only in b (added). */
export function diffEdges(a, b) {
  // "goes to End" and "no connector" both just end the path, so a plain connector to End is not a change.
  const real = (g) => { const end = new Set(g.nodes.filter((n) => n.kind === 'ends').map((n) => n.id)); return g.edges.filter((e) => e.kind === 'fault' || !end.has(e.to)); };
  const ea = real(a), eb = real(b);
  const ka = new Set(ea.map(edgeKey)), kb = new Set(eb.map(edgeKey));
  return { added: eb.filter((e) => !ka.has(edgeKey(e))), removed: ea.filter((e) => !kb.has(edgeKey(e))) };
}

/** Flow-level settings that differ: [{key, before, after}] */
export function diffMeta(a, b) {
  const keys = ['label', 'processType', 'status', 'apiVersion', 'description', 'object', 'recordTriggerType', 'triggerType', 'entry'];
  return keys.filter((k) => (a[k] || '') !== (b[k] || '')).map((k) => ({ key: k, before: a[k] || '—', after: b[k] || '—' }));
}

/** Compares two parsed versions: [{change:'added'|'removed'|'changed', id, kind, label, details, changes:[{key,before,after}]}] */
export function diffFlows(a, b) {
  const strip = (el) => { const c = JSON.parse(JSON.stringify(el || {})); delete c.locationX; delete c.locationY; return c; };
  const ma = new Map(a.nodes.map((n) => [n.id, n]));
  const mb = new Map(b.nodes.map((n) => [n.id, n]));
  const out = [];
  for (const [id, n] of mb) {
    if (n.kind === 'ends') continue; // End markers are implicit; the connector change shows on the edge
    if (!ma.has(id)) { out.push({ change: 'added', id, kind: n.kind, label: n.label, details: '' }); continue; }
    const x = strip(ma.get(id).el); const y = strip(n.el);
    if (JSON.stringify(x) !== JSON.stringify(y)) {
      const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]));
      out.push({ change: 'changed', id, kind: n.kind, label: n.label, details: keys.join(', '), changes: keys.map((k) => ({ key: k, before: short(x[k]), after: short(y[k]) })) });
    }
  }
  for (const [id, n] of ma) if (!mb.has(id) && n.kind !== 'ends') out.push({ change: 'removed', id, kind: n.kind, label: n.label, details: '' });
  return out;
}

/** Flow metadata (Tooling API JSON) as Flow XML, like a retrieved .flow-meta.xml. Element positions are left out (moving a box is not a change). */
export function flowXml(md) {
  const x = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<Flow xmlns="http://soap.sforce.com/2006/04/metadata">'];
  const walk = (obj, pad) => {
    for (const k of Object.keys(obj).sort()) {
      if (k === 'locationX' || k === 'locationY') continue;
      for (const v of arr(obj[k])) {
        if (v == null || (Array.isArray(v) && !v.length)) continue;
        if (typeof v === 'object') { out.push(`${pad}<${k}>`); walk(v, `${pad}    `); out.push(`${pad}</${k}>`); } else out.push(`${pad}<${k}>${x(v)}</${k}>`);
      }
    }
  };
  walk(md || {}, '    ');
  out.push('</Flow>');
  return out.join('\n');
}

/** parse + layout in one go; returns the graph with size and unreachable ids. */
export function buildFlowGraph(md) {
  const g = parseFlow(md);
  const size = layoutFlow(g);
  g.size = size;
  g.unreachableIds = size.unreachable;
  return g;
}

// Plain words for what changed inside an element.
const KEY_WORDS = { rules: 'conditions', filters: 'filters', filterLogic: 'filter logic', connector: 'next step', faultConnector: 'fault path', defaultConnector: 'default path',
  inputAssignments: 'inputs', outputAssignments: 'outputs', assignmentItems: 'values set', label: 'label', object: 'object', queriedFields: 'fields read',
  actionName: 'action', formula: 'formula', expression: 'formula', fields: 'screen fields', conditions: 'conditions', description: 'description', sortField: 'sort', limit: 'record limit' };
/** "What changed" in a few sentences, for the version compare. Pure. */
export function changeSummary(d, de, dm) {
  const names = (list) => list.slice(0, 6).map((x) => `"${x.label || x.id}"`).join(', ') + (list.length > 6 ? ` and ${list.length - 6} more` : '');
  const out = [];
  const add = d.filter((x) => x.change === 'added'); const rem = d.filter((x) => x.change === 'removed'); const chg = d.filter((x) => x.change === 'changed');
  if (add.length) out.push(`Added ${names(add)}.`);
  if (rem.length) out.push(`Removed ${names(rem)}.`);
  if (chg.length) out.push(`Edited ${chg.slice(0, 6).map((x) => `"${x.label || x.id}" (${[...new Set((x.changes || []).map((c) => KEY_WORDS[c.key] || c.key))].slice(0, 3).join(', ')})`).join(', ')}${chg.length > 6 ? ` and ${chg.length - 6} more` : ''}.`);
  if (de.added.length || de.removed.length) out.push(`Rewired ${de.added.length + de.removed.length} connector(s).`);
  if (dm.length) out.push(`Flow settings changed: ${dm.map((m) => m.key).slice(0, 5).join(', ')}.`);
  return out.join(' ') || 'No changes (only element positions).';
}
