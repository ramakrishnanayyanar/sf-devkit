// ▶ Flow Debug, like Flow Builder's Debug: run a flow with input values (or as if a record was created / updated),
// in anonymous Apex inside a savepoint that is rolled back by default. The Workflow debug log returned with the
// call shows the path; outputs come back as base64 JSON in pieces (Salesforce cuts long debug lines).

/** How the flow can be run from Apex. Pure. */
export function runMode(md) {
  const s = (md && md.start) || {};
  const pt = (md && md.processType) || '';
  if (/^(RecordBeforeSave|RecordAfterSave|RecordBeforeDelete)$/.test(s.triggerType || '') || (s.object && s.recordTriggerType)) return 'record';
  if (pt === 'Flow') return 'screen';
  if (s.triggerType === 'Scheduled' || s.triggerType === 'PlatformEvent') return 'unsupported';
  return 'auto';
}

/** Input / output variables of the flow. Pure. */
export function flowVars(md) {
  const vars = (md && md.variables) || [];
  const v = (x) => ({ name: x.name, type: x.dataType || 'String', many: !!x.isCollection, object: x.objectType || '', description: x.description || '' });
  return { inputs: vars.filter((x) => x.isInput).map(v), outputs: vars.filter((x) => x.isOutput).map(v) };
}

const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const NAME = /^[A-Za-z]\w*$/;
export const apexStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;

/** One typed value as Apex code; throws a clear message for a bad value. Pure. */
export function apexValue(type, text) {
  const t = String(text ?? '').trim();
  switch (type) {
    case 'Boolean': return /^(true|yes|1)$/i.test(t) ? 'true' : 'false';
    case 'Integer': if (!/^-?\d+$/.test(t)) throw new Error(`"${t}" is not a whole number`); return `Integer.valueOf('${t}')`;
    case 'Number': case 'Currency': if (!/^-?\d+(\.\d+)?$/.test(t)) throw new Error(`"${t}" is not a number`); return `Decimal.valueOf('${t}')`;
    case 'Date': if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new Error(`"${t}" is not a date (YYYY-MM-DD)`); return `Date.valueOf('${t}')`;
    case 'DateTime': {
      const m = t.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?/);
      if (!m) throw new Error(`"${t}" is not a date and time`);
      return `Datetime.valueOf('${m[1]} ${m[2]}${m[3] || ':00'}')`;
    }
    default: return apexStr(t);
  }
}
const LIST_TYPE = { Boolean: 'Boolean', Number: 'Decimal', Currency: 'Decimal', Date: 'Date', DateTime: 'Datetime' };

/** Apex that builds the value of one input variable. fields: the object's field names, for record inputs. Pure. */
export function inputApex(v, text, fields) {
  const t = String(text ?? '').trim();
  if (v.type === 'SObject') {
    if (!NAME.test(v.object)) throw new Error(`${v.name}: unknown object`);
    const ids = t.split(/[\s,;]+/).filter(Boolean);
    ids.forEach((i) => { if (!ID.test(i)) throw new Error(`${v.name}: "${i}" is not a record Id`); });
    const q = `SELECT ${(fields && fields.length ? fields : ['Id']).join(', ')} FROM ${v.object} WHERE Id IN ('${ids.join("','")}')`;
    return v.many ? `Database.query(${apexStr(q)})` : `Database.query(${apexStr(q)})[0]`;
  }
  if (v.many) {
    const items = t.split(/\s*[,\n]\s*/).filter((x) => x !== '');
    return `new List<${LIST_TYPE[v.type] || 'String'}>{ ${items.map((x) => apexValue(v.type, x)).join(', ')} }`;
  }
  return apexValue(v.type, t);
}

export const piecesApex = (tag, expr) => `{ String b = EncodingUtil.base64Encode(Blob.valueOf(${expr})); Integer n = 0;
  for (Integer i = 0; i < b.length(); i += 2000) { System.debug(LoggingLevel.ERROR, '${tag}:' + n + ':' + b.substring(i, Math.min(i + 2000, b.length()))); n++; }
  System.debug(LoggingLevel.ERROR, '${tag}_END:' + n); }`;

/**
 * The whole anonymous Apex for one debug run. Pure.
 * opts: { mode: 'auto'|'record', flow, inputs: [{v, text, fields}], outputs: [names], rollback,
 *         record: { object, id, fields, as: 'update'|'create', changes: [{field, type, text}] } }
 */
export function debugApex(o) {
  if (!NAME.test(o.flow)) throw new Error('Bad flow API name');
  const lines = ['Savepoint sp = Database.setSavepoint();', 'Map<String, Object> fdOut = new Map<String, Object>();', 'String err = null;', 'try {'];
  if (o.mode === 'record') {
    const r = o.record;
    if (!NAME.test(r.object) || !ID.test(r.id || '')) throw new Error('Pick a record to run the flow on');
    lines.push(`  SObject rec = Database.query(${apexStr(`SELECT ${(r.fields && r.fields.length ? r.fields : ['Id']).join(', ')} FROM ${r.object} WHERE Id = '${r.id}'`)})[0];`);
    if (r.as === 'create') lines.push('  rec = rec.clone(false, true, false, false);');
    for (const c of r.changes || []) {
      if (!NAME.test(c.field)) throw new Error(`Bad field name "${c.field}"`);
      lines.push(`  rec.put('${c.field}', ${c.text === '' || /^null$/i.test(c.text) ? 'null' : apexValue(c.type, c.text)});`);
    }
    lines.push(r.as === 'create' ? '  insert rec;' : '  update rec;', "  fdOut.put('Record Id', rec.Id);");
  } else {
    lines.push('  Map<String, Object> inputs = new Map<String, Object>();');
    for (const x of o.inputs || []) {
      if (String(x.text ?? '').trim() === '') continue;
      if (!NAME.test(x.v.name)) throw new Error(`Bad variable name "${x.v.name}"`);
      lines.push(`  inputs.put('${x.v.name}', ${inputApex(x.v, x.text, x.fields)});`);
    }
    lines.push(`  Flow.Interview iv = Flow.Interview.createInterview('${o.flow}', inputs);`, '  iv.start();');
    for (const n of o.outputs || []) { if (NAME.test(n)) lines.push(`  fdOut.put('${n}', iv.getVariableValue('${n}'));`); }
  }
  lines.push('} catch (Exception e) { err = e.getTypeName() + \': \' + e.getMessage(); }');
  if (o.rollback !== false) lines.push('Database.rollback(sp);');
  lines.push(`if (err != null) ${piecesApex('FDBG_ERR', 'err')}`, `${piecesApex('FDBG_OUT', 'JSON.serialize(fdOut)')}`);
  return lines.join('\n');
}

const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
/** A tagged value from the debug output (only real USER_DEBUG lines, not the source echo), or null. Pure. */
export function readPieces(log, tag) {
  const lines = String(log || '').split(/\r?\n/).filter((l) => /\|USER_DEBUG\|/.test(l));
  const end = lines.map((l) => new RegExp(`${tag}_END:(\\d+)`).exec(l)).find(Boolean);
  if (!end) return null;
  const parts = new Map(lines.map((l) => new RegExp(`${tag}:(\\d+):([A-Za-z0-9+/=]*)`).exec(l)).filter(Boolean).map((m) => [Number(m[1]), m[2]]));
  const n = Number(end[1]);
  if (parts.size !== n) return null;
  return unb64(Array.from({ length: n }, (_, i) => parts.get(i)).join(''));
}

/** Governor limits used, from the profiling lines of the log: [{name, used, max}]. Pure. */
export function limitsFromLog(log) {
  const want = /^(Number of SOQL queries|Number of query rows|Number of DML statements|Number of DML rows|Maximum CPU time|Maximum heap size)$/;
  const best = new Map();
  for (const m of String(log || '').matchAll(/^\s*(Number of [^:]+|Maximum [^:]+):\s*(\d+)\s+out of\s+(\d+)/gm)) {
    if (!want.test(m[1])) continue;
    const used = Number(m[2]);
    if (!best.has(m[1]) || used > best.get(m[1]).used) best.set(m[1], { name: m[1], used, max: Number(m[3]) });
  }
  return [...best.values()];
}

// ---------- Flow types as Flow Builder names them ----------
const KIND = {
  screen: { icon: '🖥', label: 'Screen Flow', cls: 'k-screen' },
  before: { icon: '⚡', label: 'Record-Triggered · Before save', cls: 'k-record' },
  after: { icon: '⚡', label: 'Record-Triggered · After save', cls: 'k-record' },
  delete: { icon: '⚡', label: 'Record-Triggered · Before delete', cls: 'k-record' },
  scheduled: { icon: '⏰', label: 'Schedule-Triggered', cls: 'k-sched' },
  event: { icon: '📣', label: 'Platform Event-Triggered', cls: 'k-event' },
  auto: { icon: '🔁', label: 'Autolaunched (No Trigger)', cls: 'k-auto' },
  orch: { icon: '🎼', label: 'Orchestration', cls: 'k-orch' },
  legacy: { icon: '🏚', label: 'Process Builder (retiring)', cls: 'k-legacy' },
  other: { icon: '🌊', label: '', cls: 'k-auto' },
};
/** A FlowDefinitionView row -> {key, icon, label, group, cls}. group is for the filter chips. Pure. */
export function flowKind(f) {
  const pt = f.ProcessType || ''; const tt = f.TriggerType || '';
  const key = pt === 'Flow' ? 'screen'
    : tt === 'RecordBeforeSave' ? 'before' : tt === 'RecordAfterSave' ? 'after' : tt === 'RecordBeforeDelete' ? 'delete'
      : tt === 'Scheduled' ? 'scheduled' : tt === 'PlatformEvent' ? 'event'
        : /Orchestrat/.test(pt) ? 'orch' : /^(Workflow|CustomEvent|InvocableProcess)$/.test(pt) ? 'legacy'
          : pt === 'AutoLaunchedFlow' ? 'auto' : 'other';
  const k = KIND[key];
  const group = ['before', 'after', 'delete'].includes(key) ? 'Record-Triggered' : key === 'other' ? pt || 'Other' : k.label.replace(/ \(.*\)$/, '');
  return { key, icon: k.icon, label: k.label || pt || 'Flow', group, cls: k.cls };
}

/**
 * The Lightning flow runtime URL for a screen flow, with input variables as URL parameters (what Salesforce supports:
 * text, number, currency, true/false, date, picklist and record Id inputs; not lists or records). Pure.
 */
export function screenUrl(base, apiName, ns, values) {
  const qs = new URLSearchParams(Object.entries(values || {}).filter(([, v]) => String(v ?? '').trim() !== '').map(([k, v]) => [k, String(v).trim()])).toString();
  return `${base}/flow/${ns ? `${encodeURIComponent(ns)}/` : ''}${encodeURIComponent(apiName)}${qs ? `?${qs}` : ''}`;
}

/** Differences between a test's expected outputs and a run's: [{name, want, got}]. 'Record Id' changes every run, so it is skipped. Pure. */
export function outputDiffs(want, got) {
  const s = (v) => (v == null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return [...new Set([...Object.keys(want || {}), ...Object.keys(got || {})])].filter((k) => k !== 'Record Id' && s((want || {})[k]) !== s((got || {})[k]))
    .map((k) => ({ name: k, want: s((want || {})[k]), got: s((got || {})[k]) }));
}
