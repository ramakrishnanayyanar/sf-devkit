// Debug Log Analyzer: parses an Apex debug log into a call tree, SOQL/DML lists, limits,
// debug lines and errors. Pure functions (tested in Node); the UI is in renderAnalysis().

const LINE_RE = /^(\d{1,2}:\d{2}:\d{2}\.\d+)\s+\((\d+)\)\|([A-Z_]+)\|?(.*)$/;
const OPEN = { CODE_UNIT_STARTED: 'unit', METHOD_ENTRY: 'method', CONSTRUCTOR_ENTRY: 'method', SOQL_EXECUTE_BEGIN: 'soql', SOSL_EXECUTE_BEGIN: 'soql', DML_BEGIN: 'dml',
  FLOW_START_INTERVIEW_BEGIN: 'flow', CALLOUT_REQUEST: 'callout', VALIDATION_RULE: 'rule', WF_RULE_EVAL_BEGIN: 'workflow', SYSTEM_METHOD_ENTRY: 'system' };
const CLOSE = { CODE_UNIT_FINISHED: 'unit', METHOD_EXIT: 'method', CONSTRUCTOR_EXIT: 'method', SOQL_EXECUTE_END: 'soql', SOSL_EXECUTE_END: 'soql', DML_END: 'dml',
  FLOW_START_INTERVIEW_END: 'flow', CALLOUT_RESPONSE: 'callout', VALIDATION_PASS: 'rule', VALIDATION_FAIL: 'rule', WF_RULE_EVAL_END: 'workflow', SYSTEM_METHOD_EXIT: 'system' };

const lineNo = (s) => { const m = String(s).match(/^\[(\d+)\]/); return m ? +m[1] : 0; };
const afterLine = (s) => String(s).replace(/^\[\d+\]\|?/, '');

/** Parses a log body. */
export function parseLog(body) {
  const lines = String(body || '').split(/\r?\n/);
  const root = { type: 'root', name: 'Log', start: 0, end: 0, children: [], depth: -1 };
  const stack = [root];
  const soql = []; const dml = []; const debug = []; const errors = []; const callouts = [];
  const limits = {}; let limitNs = null;
  let first = null; let last = 0; let count = 0; let lastEvent = '';
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    // cumulative limit block: "  Number of SOQL queries: 2 out of 100"
    const lm = raw.match(/^\s+(Number of [^:]+|Maximum [^:]+):\s*(\d+)\s+out of\s+(\d+)/);
    if (lm) { if (limitNs) { (limits[limitNs] = limits[limitNs] || {})[lm[1].trim()] = { used: +lm[2], max: +lm[3] }; } continue; }
    const m = raw.match(LINE_RE);
    if (!m) { if (debug.length && raw && lastEvent === 'USER_DEBUG') debug[debug.length - 1].message += '\n' + raw; continue; }
    lastEvent = m[3];
    count++;
    const ns = +m[2]; const ev = m[3]; const rest = m[4] || '';
    if (first === null) first = ns;
    last = ns;
    const t = ns - first;
    if (ev === 'LIMIT_USAGE_FOR_NS') { limitNs = rest.split('|')[0] || '(default)'; continue; }
    if (ev === 'CUMULATIVE_LIMIT_USAGE_END') { limitNs = null; continue; }
    if (OPEN[ev]) {
      const parent = stack[stack.length - 1];
      const node = { type: OPEN[ev], name: nameOf(ev, rest), line: lineNo(rest), start: t, end: null, children: [], depth: stack.length - 1, ev };
      if (ev === 'SOQL_EXECUTE_BEGIN') { node.query = rest.split('|').pop(); soql.push(node); }
      if (ev === 'DML_BEGIN') { const p = Object.fromEntries(rest.split('|').slice(1).map((x) => x.split(':')).filter((x) => x.length > 1).map(([k, ...v]) => [k, v.join(':')])); node.op = p.Op || ''; node.object = p.Type || ''; node.rows = +p.Rows || 0; dml.push(node); }
      if (ev === 'CALLOUT_REQUEST') { node.endpoint = (rest.match(/Endpoint=([^,\]]+)/) || [])[1] || ''; node.method = (rest.match(/Method=(\w+)/) || [])[1] || ''; callouts.push(node); }
      parent.children.push(node);
      if (ev !== 'VALIDATION_RULE') stack.push(node);
      else node.end = t;
      continue;
    }
    if (CLOSE[ev]) {
      const type = CLOSE[ev];
      // close the nearest open node of that type (logs can be truncated or unbalanced)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].type === type) {
          const node = stack[k];
          node.end = t;
          if (ev === 'SOQL_EXECUTE_END') node.rows = +((rest.match(/Rows:(\d+)/) || [])[1] || 0);
          if (ev === 'VALIDATION_FAIL') node.failed = true;
          if (ev === 'CALLOUT_RESPONSE') node.status = (rest.match(/StatusCode=(\d+)/) || [])[1] || '';
          stack.length = k;
          break;
        }
      }
      continue;
    }
    if (ev === 'USER_DEBUG') {
      const parts = afterLine(rest).split('|');
      debug.push({ t, line: lineNo(rest), level: parts[0], message: parts.slice(1).join('|') });
    } else if (ev === 'EXCEPTION_THROWN' || ev === 'FATAL_ERROR') {
      errors.push({ t, line: lineNo(rest), kind: ev === 'FATAL_ERROR' ? 'Fatal error' : 'Exception', message: afterLine(rest) });
    } else if (ev === 'FLOW_ELEMENT_ERROR') {
      errors.push({ t, line: 0, kind: 'Flow error', message: rest });
    }
  }
  const total = first === null ? 0 : last - first;
  for (const n of stack) if (n.end === null) n.end = total; // unfinished at end of log
  root.end = total;
  finish(root);
  return { root, soql, dml, debug, errors, callouts, limits, totalNs: total, events: count, lines: lines.length, truncated: stack.length > 1 };
}

function nameOf(ev, rest) {
  const parts = rest.split('|');
  if (ev === 'CODE_UNIT_STARTED') return parts[parts.length - 1] || 'Code unit';
  if (ev === 'METHOD_ENTRY' || ev === 'CONSTRUCTOR_ENTRY' || ev === 'SYSTEM_METHOD_ENTRY') return parts[parts.length - 1] || 'method';
  if (ev === 'SOQL_EXECUTE_BEGIN') return 'SOQL';
  if (ev === 'SOSL_EXECUTE_BEGIN') return 'SOSL';
  if (ev === 'DML_BEGIN') return `DML ${(rest.match(/Op:(\w+)/) || [])[1] || ''} ${(rest.match(/Type:(\w+)/) || [])[1] || ''}`.trim();
  if (ev === 'FLOW_START_INTERVIEW_BEGIN') return `Flow: ${parts[parts.length - 1]}`;
  if (ev === 'CALLOUT_REQUEST') return 'Callout';
  if (ev === 'VALIDATION_RULE') return `Validation: ${parts[parts.length - 1]}`;
  if (ev === 'WF_RULE_EVAL_BEGIN') return 'Workflow';
  return ev;
}

function finish(node) {
  node.dur = Math.max(0, (node.end ?? node.start) - node.start);
  let childDur = 0;
  for (const c of node.children) { finish(c); childDur += c.dur; }
  node.self = Math.max(0, node.dur - childDur);
}

export const ms = (ns) => ns / 1e6;
export function fmtMs(ns) {
  const v = ms(ns);
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : v >= 10 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`;
}

/** Methods aggregated by name: [{name, calls, total, self, line}] sorted by total. */
export function methodStats(parsed) {
  const map = new Map();
  (function walk(n) {
    if (n.type === 'method' || n.type === 'unit' || n.type === 'flow') {
      const k = n.name;
      const s = map.get(k) || { name: k, type: n.type, calls: 0, total: 0, self: 0, line: n.line };
      s.calls++; s.total += n.dur; s.self += n.self;
      map.set(k, s);
    }
    n.children.forEach(walk);
  })(parsed.root);
  return [...map.values()].sort((a, b) => b.total - a.total);
}

/** SOQL grouped by normalised query text; repeated ones hint at queries inside loops. */
export function soqlGroups(parsed) {
  const map = new Map();
  for (const q of parsed.soql) {
    const key = q.query.replace(/\s+/g, ' ').replace(/:\w+/g, ':x').replace(/'[^']*'/g, "'…'").trim();
    const g = map.get(key) || { query: key, count: 0, rows: 0, time: 0, lines: new Set() };
    g.count++; g.rows += q.rows || 0; g.time += q.dur; if (q.line) g.lines.add(q.line);
    map.set(key, g);
  }
  return [...map.values()].map((g) => ({ ...g, lines: [...g.lines].sort((a, b) => a - b) })).sort((a, b) => b.count - a.count || b.time - a.time);
}

/** Plain-language findings. */
export function findings(parsed) {
  const out = [];
  for (const [ns, l] of Object.entries(parsed.limits)) {
    for (const [name, v] of Object.entries(l)) {
      if (v.max && v.used / v.max >= 0.8) out.push({ severity: v.used >= v.max ? 'high' : 'medium', text: `${name}: ${v.used} of ${v.max} (${Math.round((v.used / v.max) * 100)}%)${ns !== '(default)' ? ` in ${ns}` : ''}` });
    }
  }
  for (const g of soqlGroups(parsed)) if (g.count >= 5) out.push({ severity: g.count >= 20 ? 'high' : 'medium', text: `The same query ran ${g.count} times${g.lines.length ? ` (line ${g.lines.join(', ')})` : ''}, probably inside a loop: ${g.query.slice(0, 90)}` });
  const dmlByLine = {};
  for (const d of parsed.dml) { const k = `${d.line}|${d.op}|${d.object}`; dmlByLine[k] = (dmlByLine[k] || 0) + 1; }
  for (const [k, n] of Object.entries(dmlByLine)) if (n >= 5) { const [line, op, obj] = k.split('|'); out.push({ severity: 'high', text: `${op} ${obj} ran ${n} times from line ${line}, probably inside a loop. Collect the records in a list and do one ${op}.` }); }
  // DEV-3: a query line that runs many times even when its text differs (dynamic SOQL in a loop)
  const reported = new Set(soqlGroups(parsed).filter((g) => g.count >= 5).flatMap((g) => g.lines));
  const byLine = {};
  for (const q of parsed.soql) if (q.line) byLine[q.line] = (byLine[q.line] || 0) + 1;
  for (const [line, n] of Object.entries(byLine)) if (n >= 5 && !reported.has(+line)) out.push({ severity: n >= 20 ? 'high' : 'medium', text: `The query at line ${line} ran ${n} times, probably inside a loop. Query once before the loop and use a Map.` });
  // the exact same query with the same values: the result could be reused
  const exact = {};
  for (const q of parsed.soql) { const k = q.query.replace(/\s+/g, ' ').trim(); if (/:\s*\w/.test(k.replace(/'[^']*'/g, ''))) continue; exact[k] = (exact[k] || 0) + 1; }
  for (const [q, n] of Object.entries(exact)) if (n >= 3) out.push({ severity: 'medium', text: `The same query with the same values ran ${n} times. Run it once and reuse the result: ${q.slice(0, 90)}` });
  // big result sets
  for (const q of parsed.soql) if ((q.rows || 0) >= 10000) out.push({ severity: q.rows >= 40000 ? 'high' : 'medium', text: `A query${q.line ? ` at line ${q.line}` : ''} returned ${q.rows.toLocaleString()} rows (limit 50,000 per transaction). Add a filter or use Batch Apex.` });
  // callouts repeated to one endpoint
  const ep = {};
  for (const c of parsed.callouts) { const k = `${c.method} ${String(c.endpoint).replace(/[?#].*$/, '')}`; ep[k] = (ep[k] || 0) + 1; }
  for (const [k, n] of Object.entries(ep)) if (n >= 5) out.push({ severity: n >= 50 ? 'high' : 'medium', text: `${n} callouts to ${k.slice(0, 90)} (limit 100 per transaction). Batch them into fewer requests if the API allows.` });
  // the same trigger firing again and again in one transaction (recursion)
  const units = {};
  (function walk(n) { if (n.type === 'unit' && /trigger/i.test(n.name)) units[n.name] = (units[n.name] || 0) + 1; n.children.forEach(walk); })(parsed.root);
  for (const [name, n] of Object.entries(units)) if (n >= 3) out.push({ severity: n >= 5 ? 'high' : 'medium', text: `${name.slice(0, 90)} ran ${n} times in this transaction. Check for trigger recursion (a static flag or a handler that skips records already processed).` });
  for (const e of parsed.errors) out.push({ severity: 'high', text: `${e.kind}${e.line ? ` at line ${e.line}` : ''}: ${e.message.slice(0, 160)}` });
  const slow = methodStats(parsed).filter((m) => m.type === 'method' && m.self > 1e9);
  for (const s of slow.slice(0, 3)) out.push({ severity: 'medium', text: `${s.name} spent ${fmtMs(s.self)} in its own code (${s.calls} call${s.calls > 1 ? 's' : ''}).` });
  if (parsed.truncated) out.push({ severity: 'low', text: 'The log looks cut off (it may have hit the 20 MB log size limit). Some numbers may be incomplete.' });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

const TYPE_LABEL = { unit: 'Code units', method: 'Methods (own code)', soql: 'SOQL', dml: 'DML', flow: 'Flows', callout: 'Callouts', rule: 'Validation rules', workflow: 'Workflow rules', system: 'System methods' };

/** Where the time went: own (self) time per node type. The parts add up to the total run time. */
export function timeBreakdown(parsed) {
  const by = {};
  (function walk(n) {
    if (n !== parsed.root) by[n.type] = (by[n.type] || 0) + n.self;
    n.children.forEach(walk);
  })(parsed.root);
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  return Object.entries(by)
    .map(([type, ns]) => ({ type, label: TYPE_LABEL[type] || type, ns, share: total ? ns / total : 0 }))
    .sort((a, b) => b.ns - a.ns);
}

/** Flattened bars for the timeline: [{depth, start, dur, name, type}] (only nodes >= minNs). */
export function timelineBars(parsed, minNs = 0, maxDepth = 14) {
  const out = [];
  (function walk(n) {
    if (n !== parsed.root && n.dur >= minNs && n.depth <= maxDepth) out.push({ depth: n.depth, start: n.start, dur: n.dur, name: n.name, type: n.type, line: n.line });
    n.children.forEach(walk);
  })(parsed.root);
  return out;
}

// ---------------------------------------------------------------- UI

const COLORS = { unit: '#0b5cab', method: '#7526e3', soql: '#d6336c', dml: '#dd7a01', flow: '#2e844a', callout: '#0097a7', rule: '#706e6b', workflow: '#706e6b', system: '#8c8c8c' };
const escH = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function timelineSvg(parsed, width = 1100) {
  const total = parsed.totalNs || 1;
  const bars = timelineBars(parsed, total / 2000);
  const rowH = 18;
  const depth = Math.max(0, ...bars.map((b) => b.depth)) + 1;
  const h = depth * rowH + 24;
  const x = (ns) => (ns / total) * (width - 10) + 5;
  const ticks = Array.from({ length: 6 }, (_, i) => (total / 5) * i);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" font-family="-apple-system,Segoe UI,Roboto,sans-serif" font-size="10.5">
    ${ticks.map((tk) => `<line x1="${x(tk)}" y1="0" x2="${x(tk)}" y2="${h}" stroke="#8884" stroke-dasharray="2 3"/><text x="${x(tk) + 2}" y="${h - 4}" fill="#888">${fmtMs(tk)}</text>`).join('')}
    ${bars.map((b) => { const w = Math.max(1.5, x(b.start + b.dur) - x(b.start)); return `<g><title>${escH(b.name)}${b.line ? ` (line ${b.line})` : ''} · ${fmtMs(b.dur)}</title><rect x="${x(b.start).toFixed(1)}" y="${b.depth * rowH}" width="${w.toFixed(1)}" height="${rowH - 3}" rx="2" fill="${COLORS[b.type] || '#888'}" opacity="0.85"/>${w > 60 ? `<text x="${(x(b.start) + 4).toFixed(1)}" y="${b.depth * rowH + 11}" fill="#fff">${escH(b.name.length > w / 6 ? b.name.slice(0, Math.floor(w / 6) - 1) + '…' : b.name)}</text>` : ''}</g>`; }).join('')}
  </svg>`;
}

/** Renders the analysis into el. */
/**
 * The log as a story: what ran, in order, in plain words, with time and rows. Code units, flows, validation rules,
 * SOQL, DML and callouts (methods are skipped unless slow), nested up to 3 levels. Pure.
 */
export function logStory(parsed, { slowNs = 5e6, max = 300 } = {}) {
  const out = [];
  const say = (n) => {
    if (n.type === 'unit') return `▶ ${n.name}`;
    if (n.type === 'flow') return `🌊 Flow ${n.name}`;
    if (n.type === 'rule') return `${n.failed ? '⛔' : '✔'} Validation rule ${n.name}${n.failed ? ' failed' : ''}`;
    if (n.type === 'soql') return `🔍 SOQL ${String(n.query || '').slice(0, 140)} → ${n.rows ?? 0} row(s)`;
    if (n.type === 'dml') return `💾 ${n.op || 'DML'} ${n.object || ''} (${n.rows || 0} row(s))`;
    if (n.type === 'callout') return `🌐 Callout ${n.method || ''} ${n.endpoint || ''}${n.status ? ` → ${n.status}` : ''}`;
    if (n.type === 'workflow') return `⚙️ Workflow ${n.name}`;
    if (n.type === 'method') return `🐢 Slow method ${n.name}`;
    return '';
  };
  const walk = (n, level) => {
    for (const c of n.children) {
      if (out.length >= max) return;
      const keep = c.type !== 'system' && (c.type !== 'method' || c.dur >= slowNs);
      if (keep) { const text = say(c); if (text) out.push({ level, text, ms: c.dur / 1e6, line: c.line || '', start: c.start / 1e6 }); }
      walk(c, keep ? Math.min(level + 1, 3) : level);
    }
  };
  walk(parsed.root, 0);
  return out;
}

export function renderAnalysis(el, body) {
  const p = parseLog(body);
  const lim = p.limits['(default)'] || Object.values(p.limits)[0] || {};
  const pick = (k) => lim[Object.keys(lim).find((n) => n.toLowerCase().includes(k))];
  const card = (label, v, warn) => `<div class="card ${warn ? 'warn' : ''}"><div class="v sm">${v}</div><div class="l">${label}</div></div>`;
  const used = (k) => { const v = pick(k); return v ? `${v.used} / ${v.max}` : '—'; };
  const hot = (k) => { const v = pick(k); return v && v.max && v.used / v.max >= 0.8; };
  const f = findings(p);
  const stats = methodStats(p).slice(0, 25);
  const groups = soqlGroups(p);
  const where = timeBreakdown(p);
  const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  el.innerHTML = `
    <div class="cards small">
      ${card('Total time', fmtMs(p.totalNs))}
      ${card('SOQL queries', used('soql queries'), hot('soql queries'))}
      ${card('Query rows', used('query rows'), hot('query rows'))}
      ${card('DML statements', used('dml statements'), hot('dml statements'))}
      ${card('CPU time (ms)', used('cpu time'), hot('cpu time'))}
      ${card('Heap (bytes)', used('heap size'), hot('heap size'))}
      ${card('Errors', p.errors.length, p.errors.length > 0)}
    </div>
    <details open><summary><b>📖 Story</b> <span class="muted mini">what ran, in order</span></summary><div class="log-story">${logStory(p).map((x) => `<div class="ls-${x.level}"><span class="ls-t">${x.start.toFixed(0)} ms</span> ${escH(x.text)} <span class="muted mini">${x.ms >= 1 ? `${x.ms.toFixed(0)} ms` : ''}${x.line ? ` · line ${x.line}` : ''}</span></div>`).join('') || '<div class="muted">Nothing to tell: set Apex Code to FINE or higher.</div>'}</div></details>
    <h3>Where the time went</h3>
    <div class="table-wrap"><table class="grid"><thead><tr><th>Type</th><th>Own time</th><th>Share</th></tr></thead><tbody>
      ${where.map((w) => tr([escH(w.label), fmtMs(w.ns), `${(w.share * 100).toFixed(1)}%`])).join('') || tr(['—', '', ''])}</tbody></table></div>
    <h3>Findings</h3>
    ${f.length ? `<div>${f.map((x) => `<div class="note">${{ high: '🔴', medium: '🟠', low: '🔵' }[x.severity]} ${escH(x.text)}</div>`).join('')}</div>` : '<div class="empty">✅ Nothing stands out in this log.</div>'}
    <h3>Timeline <span class="muted mini">hover a bar for details · <span style="color:${COLORS.unit}">■</span> code unit <span style="color:${COLORS.method}">■</span> method <span style="color:${COLORS.soql}">■</span> SOQL <span style="color:${COLORS.dml}">■</span> DML <span style="color:${COLORS.flow}">■</span> flow <span style="color:${COLORS.callout}">■</span> callout</span></h3>
    <div class="erd-wrap" style="max-height:340px">${timelineSvg(p)}</div>
    <details open><summary><b>Slowest methods</b> (${stats.length})</summary>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Method</th><th>Calls</th><th>Total</th><th>Own code</th><th>Line</th></tr></thead><tbody>
      ${stats.map((s) => tr([escH(s.name), s.calls, fmtMs(s.total), fmtMs(s.self), s.line || ''])).join('') || tr(['—', '', '', '', ''])}</tbody></table></div></details>
    <details ${groups.some((g) => g.count >= 5) ? 'open' : ''}><summary><b>SOQL</b> (${p.soql.length} queries, ${groups.length} different)</summary>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Times</th><th>Query</th><th>Rows</th><th>Time</th><th>Lines</th></tr></thead><tbody>
      ${groups.map((g) => tr([g.count >= 5 ? `<b style="color:var(--bad)">${g.count}</b>` : g.count, `<code>${escH(g.query)}</code>`, g.rows, fmtMs(g.time), g.lines.join(', ')])).join('') || tr(['—', '', '', '', ''])}</tbody></table></div></details>
    <details><summary><b>DML</b> (${p.dml.length})</summary>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Operation</th><th>Object</th><th>Rows</th><th>Time</th><th>Line</th></tr></thead><tbody>
      ${p.dml.map((d) => tr([escH(d.op), escH(d.object), d.rows, fmtMs(d.dur), d.line || ''])).join('') || tr(['—', '', '', '', ''])}</tbody></table></div></details>
    ${p.callouts.length ? `<details><summary><b>Callouts</b> (${p.callouts.length})</summary><div class="table-wrap"><table class="grid"><thead><tr><th>Method</th><th>Endpoint</th><th>Status</th><th>Time</th></tr></thead><tbody>${p.callouts.map((c) => tr([escH(c.method), `<code>${escH(c.endpoint)}</code>`, escH(c.status), fmtMs(c.dur)])).join('')}</tbody></table></div></details>` : ''}
    <details ${p.debug.length && p.debug.length <= 50 ? 'open' : ''}><summary><b>System.debug</b> (${p.debug.length})</summary>
      <div class="table-wrap"><table class="grid"><thead><tr><th>At</th><th>Line</th><th>Level</th><th>Message</th></tr></thead><tbody>
      ${p.debug.slice(0, 2000).map((d) => tr([fmtMs(d.t), d.line || '', escH(d.level), `<pre class="mini" style="margin:0;white-space:pre-wrap">${escH(d.message)}</pre>`])).join('') || tr(['—', '', '', ''])}</tbody></table></div></details>
    ${p.errors.length ? `<details open><summary><b style="color:var(--bad)">Errors</b> (${p.errors.length})</summary>${p.errors.map((e) => `<div class="note">❌ ${escH(e.kind)}${e.line ? ` · line ${e.line}` : ''} · ${fmtMs(e.t)}<br><code>${escH(e.message)}</code></div>`).join('')}</details>` : ''}
    <div class="muted mini">${p.events.toLocaleString()} events in ${p.lines.toLocaleString()} lines.</div>`;
  return p;
}
