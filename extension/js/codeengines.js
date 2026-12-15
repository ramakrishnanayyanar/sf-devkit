// Code Analyzer engines besides PMD-style Apex rules, modelled on Salesforce Code Analyzer v5:
// CPD (copy-paste), Regex, ESLint-LWC, RetireJS and the Flow scanner. Pure functions on source text.
import { stripApex, loopMap } from './apexlint.js';

export const ENGINES = {
  pmd: { label: 'PMD (Apex rules)', what: 'Apex classes and triggers' },
  cpd: { label: 'CPD (copy-paste)', what: 'Duplicate blocks across Apex files' },
  regex: { label: 'Regex', what: 'Trailing spaces, TODOs, old API versions, biased terms' },
  eslint: { label: 'ESLint (LWC)', what: 'Lightning Web Component JavaScript' },
  retire: { label: 'RetireJS', what: 'Old JavaScript libraries in static resources' },
  flow: { label: 'Flow Scanner', what: 'Active flows' },
};

export const ENGINE_RULES = {
  CPD_DUPLICATE: { engine: 'cpd', cat: 'Design', sev: 'Low', title: 'Duplicated code block', fix: 'Move the shared lines into one method or class and call it from both places.' },
  TRAILING_WHITESPACE: { engine: 'regex', cat: 'CodeStyle', sev: 'Info', title: 'Lines end with spaces (NoTrailingWhitespace)', fix: 'Trim trailing spaces; most editors can do it on save.' },
  TODO_COMMENT: { engine: 'regex', cat: 'BestPractices', sev: 'Info', title: 'TODO / FIXME left in code', fix: 'Finish the work or track it in a ticket, then remove the comment.' },
  OLD_API_VERSION: { engine: 'regex', cat: 'BestPractices', sev: 'Low', title: 'Old Salesforce API version (AvoidOldSalesforceApiVersions)', fix: 'Raise the API version in the -meta.xml to a recent one and re-test.' },
  BIASED_TERMS: { engine: 'regex', cat: 'CodeStyle', sev: 'Info', title: 'Terms with implicit bias (AvoidTermsWithImplicitBias)', fix: 'Use allowlist / blocklist / primary / replica instead.' },
  HEAP_IN_LOOP: { engine: 'regex', cat: 'Performance', sev: 'Low', title: 'Limits.getHeapSize() in a loop (AvoidGetHeapSizeInLoop)', fix: 'Check heap once, outside the loop.' },
  JS_CONSOLE: { engine: 'eslint', cat: 'BestPractices', sev: 'Low', title: 'console call left in code (no-console)', fix: 'Remove console.log before release.' },
  JS_DEBUGGER: { engine: 'eslint', cat: 'ErrorProne', sev: 'Medium', title: 'debugger statement (no-debugger)', fix: 'Remove the debugger statement.' },
  JS_EVAL: { engine: 'eslint', cat: 'Security', sev: 'High', title: 'eval or new Function (no-eval)', fix: 'Never run strings as code; parse data with JSON.parse.' },
  JS_INNER_HTML: { engine: 'eslint', cat: 'Security', sev: 'High', title: 'innerHTML / outerHTML assignment (@lwc/lwc/no-inner-html)', fix: 'Render through the template, or use textContent.' },
  JS_DOCUMENT_QUERY: { engine: 'eslint', cat: 'BestPractices', sev: 'Medium', title: 'document.querySelector in a component (@lwc/lwc/no-document-query)', fix: 'Use this.template.querySelector so you stay inside your component.' },
  JS_ASYNC_OP: { engine: 'eslint', cat: 'BestPractices', sev: 'Low', title: 'setTimeout / setInterval (@lwc/lwc/no-async-operation)', fix: 'Avoid timers; if needed, add an eslint-disable note explaining why.' },
  JS_EQEQ: { engine: 'eslint', cat: 'ErrorProne', sev: 'Low', title: '== or != instead of === / !== (eqeqeq)', fix: 'Use strict equality so values are not converted.' },
  JS_VAR: { engine: 'eslint', cat: 'CodeStyle', sev: 'Info', title: 'var declaration (no-var)', fix: 'Use const or let.' },
  JS_API_REASSIGN: { engine: 'eslint', cat: 'ErrorProne', sev: 'Medium', title: 'Assigns to an @api property (@lwc/lwc/no-api-reassignments)', fix: 'Copy the value into a private field and change that.' },
  VULNERABLE_LIBRARY: { engine: 'retire', cat: 'Security', sev: 'High', title: 'JavaScript library with known vulnerabilities (LibraryWithKnownHighSeverityVulnerability)', fix: 'Upgrade the static resource to a fixed version of the library.' },
  OUTDATED_LIBRARY: { engine: 'retire', cat: 'Security', sev: 'Medium', title: 'End-of-life JavaScript library', fix: 'Replace it with a supported library; it gets no security fixes.' },
};

const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;
const mk = (rule, file, line, snippet, extra = {}) => ({ rule, ...ENGINE_RULES[rule], file, line, snippet: String(snippet || '').trim().slice(0, 160), ...extra });

/** CPD: blocks of >= minLines normalised lines that appear in two places. files: [{name, body, id}] */
export function findDuplicates(files, minLines = 12) {
  const norm = files.map((f) => {
    const code = stripApex(f.body || '').code.split('\n');
    const rows = [];
    code.forEach((l, i) => { const t = l.replace(/\s+/g, ' ').trim(); if (t && !/^[{}();]*$/.test(t)) rows.push({ t, line: i + 1 }); });
    return { f, rows };
  });
  const seen = new Map();
  for (const n of norm) for (let i = 0; i + minLines <= n.rows.length; i++) {
    const key = n.rows.slice(i, i + minLines).map((r) => r.t).join('\n');
    if (key.length < minLines * 12) continue; // skip blocks of tiny lines (getters, closing braces)
    (seen.get(key) || seen.set(key, []).get(key)).push({ n, i });
  }
  const out = []; const covered = new Set();
  for (const [, occ] of seen) {
    if (occ.length < 2) continue;
    const [a, b] = occ;
    const ka = `${a.n.f.name}:${a.i}`;
    if (covered.has(ka)) continue;
    let len = minLines; // grow the block while the next lines still match
    while (a.i + len < a.n.rows.length && b.i + len < b.n.rows.length && a.n.rows[a.i + len].t === b.n.rows[b.i + len].t && !(a.n === b.n && a.i + len >= b.i)) len++;
    for (let k = 0; k < len; k++) for (const o of occ) covered.add(`${o.n.f.name}:${o.i + k}`);
    const where = occ.slice(1, 4).map((o) => `${o.n.f.name}:${o.n.rows[o.i].line}`).join(', ');
    out.push(mk('CPD_DUPLICATE', a.n.f.name, a.n.rows[a.i].line, `${len} lines also in ${where}${occ.length > 4 ? ` (+${occ.length - 4} more)` : ''}`, { id: a.n.f.id }));
  }
  return out;
}

/** Regex engine over one Apex file. apiVersion: number from the record (e.g. 58). */
export function regexRules(name, src, apiVersion) {
  const out = [];
  const lines = (src || '').split('\n');
  const trailing = lines.map((l, i) => (/[ \t]+\r?$/.test(l) ? i + 1 : 0)).filter(Boolean);
  if (trailing.length) out.push(mk('TRAILING_WHITESPACE', name, trailing[0], `${trailing.length} line(s) end with spaces`));
  const todo = lines.findIndex((l) => /\/\/\s*(TODO|FIXME)\b|\/\*\s*(TODO|FIXME)\b/i.test(l));
  if (todo >= 0) out.push(mk('TODO_COMMENT', name, todo + 1, lines[todo]));
  if (apiVersion && Number(apiVersion) < 50) out.push(mk('OLD_API_VERSION', name, null, `API version ${apiVersion}`));
  const { code } = stripApex(src || '');
  const bias = code.search(/\b(white_?list|black_?list|master|slave)\w*/i);
  if (bias >= 0) out.push(mk('BIASED_TERMS', name, lineAt(code, bias), lines[lineAt(code, bias) - 1]));
  const depth = loopMap(code);
  for (const m of code.matchAll(/\bLimits\s*\.\s*getHeapSize\s*\(/gi)) if (depth[m.index] > 0) { out.push(mk('HEAP_IN_LOOP', name, lineAt(code, m.index), lines[lineAt(code, m.index) - 1])); break; }
  return out;
}

/** Blanks JS comments, strings and template text (keeps newlines and length). */
export function stripJs(src) {
  const o = src.split('');
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') o[i++] = ' '; continue; }
    if (c === '/' && n === '*') { o[i] = o[i + 1] = ' '; i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] !== '\n') o[i] = ' '; i++; } o[i] = o[i + 1] = ' '; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { const q = c; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') o[i++] = ' '; if (src[i] !== '\n') o[i] = ' '; i++; } }
  }
  return o.join('');
}

/** ESLint-style checks for one LWC JavaScript file. */
export function lintLwc(name, src) {
  const out = [];
  const code = stripJs(src || '');
  const lines = (src || '').split('\n');
  const hit = (rule, re, once = true) => {
    for (const m of code.matchAll(re)) { const l = lineAt(code, m.index); out.push(mk(rule, name, l, lines[l - 1])); if (once) break; }
  };
  hit('JS_CONSOLE', /\bconsole\s*\.\s*(log|debug|info|warn|error|table)\s*\(/g);
  hit('JS_DEBUGGER', /\bdebugger\s*;/g);
  hit('JS_EVAL', /\beval\s*\(|\bnew\s+Function\s*\(/g, false);
  hit('JS_INNER_HTML', /\.\s*(innerHTML|outerHTML)\s*=(?!=)/g, false);
  hit('JS_DOCUMENT_QUERY', /\bdocument\s*\.\s*(querySelector|querySelectorAll|getElementById|getElementsBy\w+)\s*\(/g);
  hit('JS_ASYNC_OP', /\b(setTimeout|setInterval)\s*\(/g);
  hit('JS_EQEQ', /[^=!<>]([!=]=)(?!=)/g);
  hit('JS_VAR', /(^|[;{}\s])var\s+\w/gm);
  const apis = [...code.matchAll(/@api\s+(?:get\s+|set\s+)?(\w+)/g)].map((m) => m[1]);
  for (const a of new Set(apis)) {
    const m = code.match(new RegExp(`\\bthis\\s*\\.\\s*${a}\\s*=(?!=)`));
    if (m) { const l = lineAt(code, m.index); out.push(mk('JS_API_REASSIGN', name, l, lines[l - 1])); }
  }
  return out;
}

// [name, how to find the version, first fixed version, end-of-life?]
const LIBS = [
  ['jQuery', /jQuery (?:JavaScript Library )?v?(\d+\.\d+\.\d+)|jquery[-.](\d+\.\d+\.\d+)/i, '3.5.0'],
  ['jQuery UI', /jQuery UI - v(\d+\.\d+\.\d+)/i, '1.13.2'],
  ['Lodash', /lodash[^\n]{0,40}?(\d+\.\d+\.\d+)|VERSION\s*=\s*'(4\.\d+\.\d+)'/i, '4.17.21'],
  ['Underscore', /Underscore\.js (\d+\.\d+\.\d+)/i, '1.12.1'],
  ['Moment', /version\s*:\s*(2\.\d+\.\d+)[\s\S]{0,200}momentjs|moment\.js[\s\S]{0,80}?(2\.\d+\.\d+)/i, '2.29.4'],
  ['Bootstrap', /Bootstrap v(\d+\.\d+\.\d+)/i, (v) => (v.startsWith('3.') ? '3.4.1' : v.startsWith('4.') ? '4.3.1' : '0')],
  ['Handlebars', /handlebars v(\d+\.\d+\.\d+)/i, '4.7.7'],
  ['DOMPurify', /DOMPurify (\d+\.\d+\.\d+)/i, '2.4.2'],
  ['AngularJS', /AngularJS v(1\.\d+\.\d+)/i, null, true],
];
const vlt = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };

/** RetireJS-style check of one JavaScript static resource. */
export function retireCheck(name, src) {
  const out = [];
  const head = String(src || '').slice(0, 4000) + '\n' + name;
  for (const [lib, re, fixed, eol] of LIBS) {
    const m = head.match(re);
    if (!m) continue;
    const v = m.slice(1).find(Boolean);
    if (!v) continue;
    if (eol) { out.push(mk('OUTDATED_LIBRARY', name, null, `${lib} ${v} is end of life`)); continue; }
    const f = typeof fixed === 'function' ? fixed(v) : fixed;
    if (vlt(v, f)) out.push(mk('VULNERABLE_LIBRARY', name, null, `${lib} ${v} (fixed in ${f})`));
  }
  return out;
}

const FLOW_SEV = { high: 'High', medium: 'Medium', warning: 'Low', low: 'Info' };
/** Flow Scanner: turns lintFlow() findings into analyzer issues. */
export function flowIssues(flowName, issues) {
  return issues.map((i) => ({ rule: `FLOW_${i.rule}`, engine: 'flow', cat: /dml|query|loop/i.test(i.rule) ? 'Performance' : /id|security|sharing|system/i.test(i.rule) ? 'Security' : 'BestPractices',
    sev: FLOW_SEV[i.severity] || 'Low', title: i.message, fix: i.fix, file: flowName, line: null, snippet: i.node || '' }));
}
