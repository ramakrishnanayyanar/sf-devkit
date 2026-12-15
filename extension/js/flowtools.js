// Flow Visualizer helpers: debug-log replay, reference tracer, dependencies, focus/collapse, docs, order of execution.
import { KINDS, layoutFlow, nodeSub, valueText } from './flowviz.js';

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

/** Flow interviews in a debug log: [{id, flow, steps:[{name, type, error}], values:[{name, value}], rules:[{name, result}]}] */
export function flowRuns(logText) {
  const runs = new Map();
  let last = null;
  const get = (id) => runs.get(id) || last;
  for (const raw of String(logText || '').split(/\r?\n/)) {
    const m = raw.match(/\|(FLOW_[A-Z_]+)\|(.*)$/);
    if (!m) continue;
    const [, ev, rest] = m;
    const p = rest.split('|');
    if (ev === 'FLOW_START_INTERVIEW_BEGIN') {
      last = { id: p[0], flow: p[p.length - 1], steps: [], values: [], rules: [] };
      if (!runs.has(p[0])) runs.set(p[0], last); else last = runs.get(p[0]);
    } else if (ev === 'FLOW_ELEMENT_BEGIN') {
      const r = get(p[0]); if (r) r.steps.push({ name: p[2], type: p[1], error: '' });
    } else if (ev === 'FLOW_ELEMENT_ERROR') {
      // FLOW_ELEMENT_ERROR|message|ElementType|ElementName (the message can contain "|")
      const r = last; const name = p[p.length - 1];
      if (r) { const s = [...r.steps].reverse().find((x) => x.name === name); const msg = p.slice(0, -2).join('|'); if (s) s.error = msg; else r.steps.push({ name, type: p[p.length - 2], error: msg }); }
    } else if (ev === 'FLOW_VALUE_ASSIGNMENT') {
      const r = get(p[0]); if (r) r.values.push({ name: p[1], value: p.slice(2).join('|') });
    } else if (ev === 'FLOW_RULE_DETAIL') {
      const r = get(p[0]); if (r) r.rules.push({ name: p[1], result: p[2] });
    }
  }
  return [...runs.values()];
}

/** Which graph nodes and edges a run passed through: {visited: Map(id -> step numbers), errors: Map(id -> msg), edges: Set(edgeKey)} */
export function runPath(graph, run) {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const visited = new Map(); const errors = new Map(); const edges = new Set();
  let prev = '__start'; let n = 0;
  const truthy = new Set(run.rules.filter((r) => String(r.result).toLowerCase() === 'true').map((r) => r.name));
  for (const s of run.steps) {
    if (!ids.has(s.name)) continue;
    visited.set(s.name, [...(visited.get(s.name) || []), ++n]);
    if (s.error) errors.set(s.name, s.error);
    const cand = graph.edges.filter((e) => e.from === prev && e.to === s.name);
    if (cand.length) edges.add(cand.find((e) => e.kind === (s.error ? 'fault' : 'next')) || cand[0]);
    prev = s.name;
  }
  return { visited, errors, edges, outcomes: [...truthy] };
}

// keys whose value is a reference that gets written
const SET_KEYS = new Set(['assignToReference', 'outputReference', 'assignRecordIdToReference']);

/** Every reference-looking name in a flow (variables, formulas, $Record fields, object fields), sorted. */
export function refNames(md) {
  const out = new Set();
  for (const k of ['variables', 'formulas', 'constants', 'textTemplates', 'choices']) for (const v of arr(md && md[k])) if (v.name) out.add(v.name);
  const walk = (o, key) => {
    if (o == null) return;
    if (typeof o === 'string') {
      if (key === 'field') out.add(o);
      else if (/^(elementReference|leftValueReference|assignToReference|inputReference|outputReference|collectionReference)$/.test(key) || o.startsWith('$Record')) out.add(o);
      for (const r of o.matchAll(/\{!([^}]+)\}/g)) out.add(r[1]);
      return;
    }
    if (typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) for (const x of arr(v)) walk(x, k);
  };
  walk(md, '');
  return [...out].filter((s) => s && s.length < 120).sort((a, b) => a.localeCompare(b));
}

/** Where a name is written or read: Map(nodeId -> {set: bool, read: bool, how: [text]}). Field names match "X.Field" too. */
export function traceRef(graph, name) {
  const want = String(name || '').trim();
  const res = new Map();
  if (!want) return res;
  const lw = want.toLowerCase();
  const hit = (s) => { const l = String(s).toLowerCase(); return l === lw || l.startsWith(lw + '.') || l.endsWith('.' + lw) || l.includes(`{!${lw}}`) || l.includes(`{!${lw}.`); };
  for (const n of graph.nodes) {
    if (!n.el) continue;
    const r = { set: false, read: false, how: [] };
    const writes = KINDS[n.kind] && KINDS[n.kind].dml && /Update|Create/.test(KINDS[n.kind].label || '');
    const walk = (o, key, parent) => {
      if (o == null) return;
      if (typeof o === 'string') {
        if (!hit(o)) return;
        const isSet = SET_KEYS.has(key) || (key === 'field' && parent === 'inputAssignments' && writes);
        if (isSet) r.set = true; else r.read = true;
        r.how.push(`${isSet ? 'sets' : 'reads'} (${parent ? parent + '.' : ''}${key})`);
        return;
      }
      if (typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) for (const x of arr(v)) walk(x, k, key);
    };
    for (const [k, v] of Object.entries(n.el)) if (!/^location|^name$|^label$|^description$/.test(k)) for (const x of arr(v)) walk(x, k, '');
    if (r.set || r.read) res.set(n.id, { ...r, how: [...new Set(r.how)] });
  }
  return res;
}

/** What a flow uses: [{type, name, element}] — subflows, Apex/invocable actions, objects, fields. */
export function flowUses(graph) {
  const out = []; const seen = new Set();
  const add = (type, name, element) => { const k = `${type}|${name}|${element}`; if (name && !seen.has(k)) { seen.add(k); out.push({ type, name, element }); } };
  for (const n of graph.nodes) {
    const e = n.el || {};
    if (n.kind === 'subflows') add('Subflow', e.flowName, n.label);
    if (n.kind === 'actionCalls') add(e.actionType === 'apex' ? 'Apex class' : `Action (${e.actionType || '?'})`, e.actionName, n.label);
    if (n.kind === 'start' && e.object) add('Object (trigger)', e.object, 'Start');
    if (e.object && n.kind !== 'start') add('Object', e.object, n.label);
    for (const f of [...arr(e.filters), ...arr(e.inputAssignments), ...arr(e.outputAssignments)]) if (f.field) add('Field', e.object ? `${e.object}.${f.field}` : f.field, n.label);
    for (const q of arr(e.queriedFields)) add('Field', e.object ? `${e.object}.${q}` : q, n.label);
    if (n.kind === 'screens') for (const f of arr(e.fields)) if (f.extensionName) add('Screen component', f.extensionName, n.label);
  }
  return out;
}

/** Ids of everything upstream and downstream of id (the paths through it). */
export function focusIds(graph, id) {
  const fwd = new Map(); const bwd = new Map();
  for (const e of graph.edges) { (fwd.get(e.from) || fwd.set(e.from, []).get(e.from)).push(e.to); (bwd.get(e.to) || bwd.set(e.to, []).get(e.to)).push(e.from); }
  const walk = (m) => { const seen = new Set([id]); const q = [id]; while (q.length) for (const x of m.get(q.pop()) || []) if (!seen.has(x)) { seen.add(x); q.push(x); } return seen; };
  return new Set([...walk(fwd), ...walk(bwd)]);
}

/** Ids still reachable from Start once the paths out of `id` are cut (id stays, its branch is hidden). */
export function collapseIds(graph, collapsed) {
  const cut = new Set(collapsed);
  const fwd = new Map();
  for (const e of graph.edges) if (!cut.has(e.from)) (fwd.get(e.from) || fwd.set(e.from, []).get(e.from)).push(e.to);
  const seen = new Set(['__start']); const q = ['__start'];
  while (q.length) for (const x of fwd.get(q.pop()) || []) if (!seen.has(x)) { seen.add(x); q.push(x); }
  for (const n of graph.nodes) if (n.unreachable) seen.add(n.id); // keep unconnected elements visible
  return seen;
}

/** A laid-out copy of the graph with only `keep` nodes. */
export function subGraph(graph, keep) {
  const nodes = graph.nodes.filter((n) => keep.has(n.id)).map((n) => ({ ...n }));
  const edges = graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to)).map((e) => ({ ...e }));
  const g = { ...graph, nodes, edges };
  g.size = layoutFlow(g);
  return g;
}

/** Plain-English line for an element, for the generated document. */
export function describeNode(n) {
  const e = n.el || {};
  const logic = (l) => (l && l !== 'and' ? ` ${l} ` : ' AND ');
  const conds = (cs, l) => arr(cs).map((c) => `${c.leftValueReference || c.field} ${c.operator} ${valueText(c.rightValue || c.value)}`).join(logic(l));
  const filt = arr(e.filters).length ? ` where ${conds(e.filters, e.filterLogic)}` : '';
  switch (n.kind) {
    case 'start': return 'Flow starts here.';
    case 'recordLookups': return `Gets ${e.getFirstRecordOnly ? 'the first' : 'all'} ${e.object || ''} record${e.getFirstRecordOnly ? '' : 's'}${filt}.`;
    case 'recordUpdates': return `Updates ${e.object || e.inputReference || 'records'}${filt}${arr(e.inputAssignments).length ? `: sets ${arr(e.inputAssignments).map((a) => `${a.field} = ${valueText(a.value)}`).join(', ')}` : ''}.`;
    case 'recordCreates': return `Creates ${e.object || e.inputReference || 'a record'}${arr(e.inputAssignments).length ? ` with ${arr(e.inputAssignments).map((a) => `${a.field} = ${valueText(a.value)}`).join(', ')}` : ''}.`;
    case 'recordDeletes': return `Deletes ${e.object || e.inputReference || 'records'}${filt}.`;
    case 'decisions': return `Decides: ${arr(e.rules).map((r) => `"${r.label || r.name}" when ${conds(r.conditions, r.conditionLogic)}`).join('; ')}; otherwise "${e.defaultConnectorLabel || 'Default'}".`;
    case 'assignments': return `Sets ${arr(e.assignmentItems).map((a) => `${a.assignToReference} ${a.operator === 'Assign' ? '=' : a.operator} ${valueText(a.value)}`).join(', ')}.`;
    case 'loops': return `Loops through ${e.collectionReference || 'a collection'}.`;
    case 'subflows': return `Runs the subflow ${e.flowName || ''}.`;
    case 'actionCalls': return `Runs the ${e.actionType || ''} action ${e.actionName || ''}.`;
    case 'screens': return `Shows a screen with ${arr(e.fields).length} component(s).`;
    case 'ends': return 'The path ends.';
    default: return nodeSub(n) + '.';
  }
}

/** Elements in reading order (Start first, then breadth-first along connectors), unreachable ones last. */
export function readingOrder(graph) {
  const out = new Map(); for (const e of graph.edges) (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e.to);
  const seen = new Set(['__start']); const order = ['__start']; const q = ['__start'];
  while (q.length) for (const x of out.get(q.shift()) || []) if (!seen.has(x)) { seen.add(x); order.push(x); q.push(x); }
  for (const n of graph.nodes) if (!seen.has(n.id)) order.push(n.id);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return order.map((id) => byId.get(id)).filter((n) => n && n.kind !== 'ends');
}

// Order of execution for a record save (Salesforce docs, simplified to what the org's metadata shows).
const STEPS = [
  [1, 'System validation (required fields, field formats)'],
  [2, 'Before-save record-triggered flows (fast field updates)'],
  [3, 'Before triggers (Apex)'],
  [4, 'Custom validation rules'],
  [5, 'Duplicate rules, then the record is saved (not committed)'],
  [6, 'After triggers (Apex)'],
  [7, 'Assignment, auto-response and workflow rules; escalation rules'],
  [8, 'After-save record-triggered flows (actions and related records)'],
  [9, 'Roll-up summaries, sharing, then commit; async paths run after commit'],
  [10, 'When a record is deleted: before-delete flows run first'],
];
/** Automation items (from loadAutomation, plus flow triggerOrder) placed into save-order steps. */
export function executionOrder(items, flowInfo = new Map()) {
  const rows = [];
  for (const [step, what] of STEPS) {
    let its = [];
    if (step === 2 || step === 8) {
      const want = step === 2 ? 'RecordBeforeSave' : 'RecordAfterSave';
      its = items.filter((i) => i.kind === 'flow' && i.triggerType === want).map((i) => ({ ...i, ...(flowInfo.get(i.name) || {}) }))
        .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name));
    }
    if (step === 3) its = items.filter((i) => i.kind === 'trigger' && i.before);
    if (step === 4) its = items.filter((i) => i.kind === 'vr');
    if (step === 6) its = items.filter((i) => i.kind === 'trigger' && i.after);
    if (step === 10) its = items.filter((i) => i.kind === 'flow' && i.triggerType === 'RecordBeforeDelete');
    rows.push({ step, what, items: its });
  }
  return rows;
}
