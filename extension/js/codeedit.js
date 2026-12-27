import { buildPackageXml } from './zip.js';
import { deployFiles } from './automation.js';
// Code Editor engine: syntax highlighting (Apex, JS, HTML, CSS, XML) and saving code to the
// org with the Tooling API. No DOM access here, so it can be tested in Node.

const H = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const APEX_KW = 'abstract|after|and|as|asc|before|break|bulk|by|catch|class|continue|default|delete|desc|do|else|enum|extends|false|final|finally|for|from|global|if|implements|in|insert|instanceof|interface|last|like|limit|merge|new|not|null|nulls|of|on|or|order|override|private|protected|public|return|select|static|super|switch|testmethod|this|throw|transient|trigger|true|try|undelete|update|upsert|virtual|void|webservice|when|where|while|with|without|sharing|inherited|get|set|group|having|offset|typeof|database|system';
const APEX_TYPES = 'Blob|Boolean|Date|Datetime|Decimal|Double|Id|Integer|List|Long|Map|Object|Set|String|Time|SObject|Exception';
const JS_KW = 'async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|export|extends|false|finally|for|from|function|get|if|import|in|instanceof|let|new|null|of|return|set|static|super|switch|this|throw|true|try|typeof|undefined|var|void|while|with|yield';

function lexer(rules) {
  const re = new RegExp(rules.map(([, r]) => `(${r.source})`).join('|'), 'g' + (rules.ci ? 'i' : ''));
  return (text) => {
    let out = '';
    let last = 0;
    String(text).replace(re, (m, ...g) => {
      const off = g[g.length - 2];
      out += H(text.slice(last, off));
      const i = g.findIndex((x, k) => k < rules.length && x !== undefined);
      out += rules[i][0] ? `<span class="tk-${rules[i][0]}">${H(m)}</span>` : H(m);
      last = off + m.length;
      return m;
    });
    return out + H(text.slice(last));
  };
}

const apexRules = [
  ['cm', /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/], ['st', /'(?:\\.|[^'\\\n])*'?/], ['an', /@\w+/],
  ['sq', /\[\s*(?:SELECT|FIND)\b[^\]]*\]/], ['nu', /\b\d+(?:\.\d+)?[lLdD]?\b/],
  ['kw', new RegExp(`\\b(?:${APEX_KW})\\b`)], ['ty', new RegExp(`\\b(?:${APEX_TYPES})\\b`)],
];
apexRules.ci = true;
const jsRules = [
  ['cm', /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/], ['st', /`(?:\\.|[^`\\])*`?|'(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?/], ['an', /@\w+/],
  ['nu', /\b\d+(?:\.\d+)?\b/], ['kw', new RegExp(`\\b(?:${JS_KW})\\b`)],
];
const htmlRules = [
  ['cm', /<!--[\s\S]*?(?:-->|$)/], ['tg', /<\/?[\w:-]+|\/?>/], ['st', /"[^"]*"?|'[^']*'?/], ['ex', /\{[^{}\n]*\}/], ['at', /\b[\w:-]+(?==)/],
];
const cssRules = [
  ['cm', /\/\*[\s\S]*?(?:\*\/|$)/], ['st', /"[^"]*"?|'[^']*'?/], ['at', /[\w-]+(?=\s*:)/], ['nu', /#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|s|ms)?\b/], ['tg', /[.#]?[\w-]+(?=[^{}\n]*\{)/],
];
const LEX = { apex: lexer(apexRules), js: lexer(jsRules), html: lexer(htmlRules), xml: lexer(htmlRules), css: lexer(cssRules) };

export function highlight(lang, text) {
  const f = LEX[lang];
  return f ? f(String(text ?? '')) : H(text ?? '');
}

export function langOf(path) {
  const p = String(path || '').toLowerCase();
  if (/\.(cls|trigger|apex)$/.test(p)) return 'apex';
  if (/\.(js|ts)$/.test(p)) return 'js';
  if (/\.(html|page|component|cmp|app|evt|intf|design)$/.test(p)) return 'html';
  if (/\.css$/.test(p)) return 'css';
  if (/\.(xml|svg)$/.test(p)) return 'xml';
  return 'text';
}

/** Kinds of code we can open, how to list them and how to save them. */
export const KINDS = {
  ApexClass: { label: 'Apex Class', ext: 'cls', member: 'ApexClassMember', field: 'Body', apex: true },
  ApexTrigger: { label: 'Apex Trigger', ext: 'trigger', member: 'ApexTriggerMember', field: 'Body', apex: true },
  ApexPage: { label: 'Visualforce Page', ext: 'page', member: 'ApexPageMember', field: 'Markup' },
  ApexComponent: { label: 'Visualforce Component', ext: 'component', member: 'ApexComponentMember', field: 'Markup' },
  LightningComponentResource: { label: 'LWC file', field: 'Source', patch: true },
  AuraDefinition: { label: 'Aura file', field: 'Source', patch: true },
};

/** True when the org won't accept direct Apex saves (real production, not Developer Edition). */
export function apexSaveBlocked(org) {
  return !!(org && org.IsSandbox === false && !/developer/i.test(org.OrganizationType || ''));
}

/** componentFailures -> [{line, col, problem, name}] */
export function parseFailures(details) {
  const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
  return arr(details && details.componentFailures).map((f) => ({ line: +f.lineNumber || 0, col: +f.columnNumber || 0, problem: f.problem || f.problemType || 'Error', name: f.fullName || f.fileName || '' }));
}

/** Pulls "line 12" / "[12,5]" style positions out of a PATCH error message (LWC/Aura). */
export function parsePatchError(msg) {
  const m = String(msg).match(/\[(\d+),\s*(\d+)\]/) || String(msg).match(/line[: ]+(\d+)(?:[^\d]+(\d+))?/i);
  return [{ line: m ? +m[1] : 0, col: m && m[2] ? +m[2] : 0, problem: String(msg).replace(/^\w+:\s*/, ''), name: '' }];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Saves (or only compiles, checkOnly) an Apex class / trigger / VF page / VF component with a
 * MetadataContainer. conn needs tooling(path, {method, body}). Returns {ok, state, errors}.
 */
export async function saveWithContainer(conn, { kind, id, body }, { checkOnly = false, onStatus = () => {}, pollMs = 1000, maxPolls = 120 } = {}) {
  const k = KINDS[kind];
  if (!k || !k.member) throw new Error(`Can't save ${kind} this way.`);
  onStatus('Preparing');
  const c = await conn.tooling('/sobjects/MetadataContainer', { method: 'POST', body: { Name: `SFDK${Date.now()}`.slice(0, 32) } });
  const cid = c.id;
  try {
    await conn.tooling(`/sobjects/${k.member}`, { method: 'POST', body: { MetadataContainerId: cid, ContentEntityId: id, Body: body } });
    onStatus(checkOnly ? 'Compiling' : 'Saving');
    const req = await conn.tooling('/sobjects/ContainerAsyncRequest', { method: 'POST', body: { MetadataContainerId: cid, IsCheckOnly: !!checkOnly } });
    let st;
    for (let i = 0; i < maxPolls; i++) {
      await sleep(pollMs);
      st = await conn.tooling(`/sobjects/ContainerAsyncRequest/${req.id}`);
      if (!['Queued', 'Invalidated'].includes(st.State)) break;
      onStatus(`${checkOnly ? 'Compiling' : 'Saving'} (${st.State})`);
    }
    const errors = parseFailures(st && st.DeployDetails);
    if (st && st.State !== 'Completed' && !errors.length) errors.push({ line: 0, col: 0, problem: st.ErrorMsg || `Save ended with state ${st && st.State}`, name: '' });
    return { ok: st && st.State === 'Completed', state: st && st.State, errors };
  } finally {
    conn.tooling(`/sobjects/MetadataContainer/${cid}`, { method: 'DELETE' }).catch(() => {});
  }
}

/** Saves an LWC / Aura file directly. */
export async function savePatch(conn, { kind, id, body }) {
  try {
    await conn.tooling(`/sobjects/${kind}/${id}`, { method: 'PATCH', body: { Source: body } });
    return { ok: true, errors: [] };
  } catch (e) { return { ok: false, errors: parsePatchError(e.message) }; }
}

/**
 * Deploy files for a whole LWC bundle: every resource from the org, with the edited text swapped in. Pure.
 * The whole bundle goes, because a bundle deploy replaces the bundle (a missing file would be deleted).
 * resources: [{FilePath:'lwc/x/x.js', Source}]  overrides: Map FilePath -> text
 */
export function lwcBundleFiles(resources, overrides, apiVersion) {
  const name = (String(resources[0]?.FilePath || '').match(/^lwc\/([^/]+)\//) || [])[1];
  if (!name) throw new Error('Could not tell the component name from its files');
  const files = resources.map((r) => ({ name: r.FilePath, data: overrides.has(r.FilePath) ? overrides.get(r.FilePath) : (r.Source || '') }));
  return [...files, { name: 'package.xml', data: buildPackageXml({ LightningComponentBundle: [name] }, apiVersion) }];
}

/**
 * Save an LWC the way VS Code does: a Metadata API deploy of the bundle.
 * The Tooling API PATCH of one file gives wrong compile errors on some orgs (e.g. "No such relation 'Profile' on entity 'User'"
 * for a valid @salesforce/schema/User.Profile.Name import) even though the same code deploys fine.
 */
export async function saveLwcBundle(conn, bundleId, overrides, { checkOnly = false, onStatus } = {}) {
  const r = await conn.query(`SELECT Id, FilePath, Source FROM LightningComponentResource WHERE LightningComponentBundleId = '${bundleId}'`, { tooling: true });
  const res = await deployFiles(conn, lwcBundleFiles(r.records || [], overrides, conn.apiVersion), { checkOnly, onStatus, name: 'lwc.zip' });
  if (/^Succeeded/.test(res.status)) return { ok: true, errors: [] };
  const errors = [...res.failures.values()].map((p) => { const m = /line:?\s*(\d+)(?:,\s*col(?:umn)?:?\s*(\d+))?/i.exec(p) || []; return { line: Number(m[1]) || 0, col: Number(m[2]) || 0, problem: p }; });
  return { ok: false, errors: errors.length ? errors : [{ line: 0, col: 0, problem: `Deploy ${res.status}` }] };
}

export const TEMPLATES = {
  blank: (n) => `public with sharing class ${n} {\n\n}\n`,
  test: (n) => `@IsTest\nprivate class ${n} {\n    @IsTest\n    static void itWorks() {\n        Test.startTest();\n        // call your code here\n        Test.stopTest();\n        Assert.isTrue(true, 'replace with a real assertion');\n    }\n}\n`,
  batch: (n) => `public with sharing class ${n} implements Database.Batchable<SObject> {\n    public Database.QueryLocator start(Database.BatchableContext bc) {\n        return Database.getQueryLocator([SELECT Id FROM Account]);\n    }\n    public void execute(Database.BatchableContext bc, List<SObject> scope) {\n    }\n    public void finish(Database.BatchableContext bc) {\n    }\n}\n`,
  queueable: (n) => `public with sharing class ${n} implements Queueable {\n    public void execute(QueueableContext ctx) {\n    }\n}\n`,
  schedulable: (n) => `public with sharing class ${n} implements Schedulable {\n    public void execute(SchedulableContext ctx) {\n    }\n}\n`,
  invocable: (n) => `public with sharing class ${n} {\n    public class Request {\n        @InvocableVariable(required=true) public Id recordId;\n    }\n    @InvocableMethod(label='${n}' description='Called from Flow')\n    public static void run(List<Request> requests) {\n    }\n}\n`,
  aura: (n) => `public with sharing class ${n} {\n    @AuraEnabled(cacheable=true)\n    public static List<Account> getAccounts() {\n        return [SELECT Id, Name FROM Account WITH USER_MODE LIMIT 50];\n    }\n}\n`,
};

/** Indentation helpers for the editor (pure, on text + selection). */
export function indentLines(text, start, end, unindent = false, unit = '    ') {
  const ls = text.lastIndexOf('\n', start - 1) + 1;
  const le = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const block = text.slice(ls, le);
  const lines = block.split('\n');
  const changed = lines.map((l) => (unindent ? l.replace(new RegExp(`^( {1,${unit.length}}|\\t)`), '') : unit + l));
  const out = changed.join('\n');
  const firstDelta = changed[0].length - lines[0].length;
  return { text: text.slice(0, ls) + out + text.slice(le), start: Math.max(ls, start + firstDelta), end: le + (out.length - block.length) };
}

export function toggleComment(text, start, end, lang) {
  const tok = lang === 'html' || lang === 'xml' ? null : '//';
  if (!tok) return { text, start, end };
  const ls = text.lastIndexOf('\n', start - 1) + 1;
  const le = text.indexOf('\n', Math.max(start, end - 1));
  const stop = le === -1 ? text.length : le;
  const lines = text.slice(ls, stop).split('\n');
  const all = lines.every((l) => /^\s*\/\//.test(l) || !l.trim());
  const out = lines.map((l) => (all ? l.replace(/^(\s*)\/\/ ?/, '$1') : l.trim() ? l.replace(/^(\s*)/, '$1// ') : l)).join('\n');
  return { text: text.slice(0, ls) + out + text.slice(stop), start: ls, end: ls + out.length };
}

/** Text to insert for Enter: keep indentation, add one level after { ( [ */
export function newlineIndent(text, pos, unit = '    ') {
  const ls = text.lastIndexOf('\n', pos - 1) + 1;
  const cur = text.slice(ls, pos);
  const ind = (cur.match(/^\s*/) || [''])[0];
  return '\n' + ind + (/[{([]\s*$/.test(cur) ? unit : '');
}

/**
 * Quick LWC JavaScript checks (suggestions, not errors). Pure. -> [{line, msg}]
 * html: the component's template, so names used only there are not reported as unused.
 */
export function lintLwc(js, html = '') {
  const src = String(js || ''); const out = [];
  const lineOf = (i) => src.slice(0, i).split('\n').length;
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
  // Unused imports
  for (const m of code.matchAll(/^\s*import\s+([\s\S]*?)\s+from\s+['"][^'"]+['"]/gm)) {
    const names = [];
    const def = m[1].match(/^\s*([A-Za-z_$][\w$]*)/); if (def && !m[1].trim().startsWith('{')) names.push(def[1]);
    const br = m[1].match(/\{([^}]*)\}/); if (br) br[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach((n) => names.push(n));
    const rest = code.slice(0, m.index) + code.slice(m.index + m[0].length);
    for (const n of names) if (!new RegExp(`\\b${n.replace(/\$/g, '\\$')}\\b`).test(rest) && !new RegExp(`\\b${n}\\b`).test(html)) out.push({ line: lineOf(m.index), msg: `“${n}” is imported but not used.` });
  }
  if (!/export\s+default\s+class\s+\w+\s+extends\s+\w+/.test(code)) out.push({ line: 1, msg: 'No “export default class … extends LightningElement”: the component will not load.' });
  // Writing to an @api property from inside the component
  const apis = [...code.matchAll(/@api\s+(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  const setters = new Set([...code.matchAll(/@api\s+set\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  for (const n of new Set(apis)) {
    if (setters.has(n)) continue;
    for (const m of code.matchAll(new RegExp(`this\\.${n}\\s*=(?!=)`, 'g'))) out.push({ line: lineOf(m.index), msg: `@api “${n}” is set inside the component; the parent owns it. Copy it to a private property instead.` });
  }
  for (const m of code.matchAll(/\bconsole\.(log|debug)\s*\(/g)) out.push({ line: lineOf(m.index), msg: 'console.log left in: remove it before production.' });
  for (const m of code.matchAll(/\bdebugger\b/g)) out.push({ line: lineOf(m.index), msg: '“debugger” statement left in.' });
  for (const m of code.matchAll(/\b(document|window)\.(querySelector|getElementById)\s*\(/g)) out.push({ line: lineOf(m.index), msg: `${m[1]}.${m[2]} cannot reach inside components (Lightning Locker / LWS): use this.template.querySelector.` });
  return out.sort((a, b) => a.line - b.line);
}

/** Outline of a file: classes, methods, properties and (LWC) @api / handlers, with their line numbers. */
export function outline(text, lang) {
  const out = [];
  const lines = String(text).split('\n');
  let inBlock = false;
  lines.forEach((raw, i) => {
    let l = raw;
    if (inBlock) { const e = l.indexOf('*/'); if (e < 0) return; l = l.slice(e + 2); inBlock = false; }
    l = l.replace(/\/\*.*?\*\//g, '');
    const s = l.indexOf('/*'); if (s >= 0) { inBlock = true; l = l.slice(0, s); }
    l = l.replace(/\/\/.*$/, '');
    if (!l.trim()) return;
    if (lang === 'apex') {
      let m = l.match(/\b(class|interface|enum)\s+(\w+)/i);
      if (m && !/\bnew\b/i.test(l)) { out.push({ kind: m[1].toLowerCase(), name: m[2], line: i + 1 }); return; }
      m = l.match(/^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|global|static|override|virtual|abstract|webservice|testmethod|final|with|without|inherited|sharing)\s+)+[\w<>,.[\]\s]+?\s+(\w+)\s*\([^;]*$/i);
      if (m && !/^\s*(if|for|while|return|new|else)\b/i.test(l)) { out.push({ kind: 'method', name: m[1], line: i + 1 }); return; }
      // Private by default: "void helper() {" or "Map<Id, X> build(" with no modifier.
      m = l.match(/^\s*(?:@\w+(?:\([^)]*\))?\s*)*([\w<>,.[\]]+(?:\s*<[^>]*>)?)\s+(\w+)\s*\([^;]*(?:\)\s*\{?)?\s*$/);
      if (m && !/^(if|for|while|return|new|else|switch|catch|when|throw|try)$/i.test(m[1]) && !/[=;]/.test(l)) { out.push({ kind: 'method', name: m[2], line: i + 1 }); return; }
      m = l.match(/^\s*(?:trigger)\s+(\w+)\s+on\s+(\w+)/i);
      if (m) out.push({ kind: 'trigger', name: `${m[1]} on ${m[2]}`, line: i + 1 });
    } else if (lang === 'js') {
      let m = l.match(/^\s*@(api|track|wire)\b[^;]*?\b(\w+)\s*[;=(]/);
      if (m) { out.push({ kind: `@${m[1]}`, name: m[2], line: i + 1 }); return; }
      m = l.match(/^\s*(?:async\s+)?(?:get\s+|set\s+)?(\w+)\s*\([^)]*\)\s*\{\s*$/);
      if (m && !/^(if|for|while|switch|catch|function)$/.test(m[1])) out.push({ kind: 'method', name: m[1], line: i + 1 });
      m = l.match(/^\s*export\s+default\s+class\s+(\w+)/);
      if (m) out.push({ kind: 'class', name: m[1], line: i + 1 });
    }
  });
  return out;
}

/** Re-indents Apex / JS by brace depth (4 spaces), trims line ends and keeps at most one empty line in a row.
 *  Strings, comments and the inside of block comments are left as they are. */
export function formatCode(text, unit = '    ') {
  let depth = 0; let inBlock = false; let blank = 0;
  const out = [];
  for (const raw of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const t = line.trim();
    if (!t) { if (++blank <= 1 && out.length) out.push(''); continue; }
    blank = 0;
    if (inBlock) { out.push(raw.replace(/\s+$/, '')); if (t.includes('*/')) inBlock = false; continue; }
    // Count braces outside strings and comments.
    const code = t.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""').replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
    const opens = (code.match(/[{(]/g) || []).length; const closes = (code.match(/[})]/g) || []).length;
    const lead = (code.match(/^[})\]]+/) || [''])[0].length;
    const d = Math.max(0, depth - lead);
    out.push(unit.repeat(d) + t);
    depth = Math.max(0, depth + opens - closes);
    if (/\/\*/.test(code) && !/\*\//.test(code)) inBlock = true;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n') + '\n';
}

/** The identifier under position pos. */
export function wordAt(text, pos) {
  const s = String(text);
  let a = pos; let b = pos;
  while (a > 0 && /\w/.test(s[a - 1])) a--;
  while (b < s.length && /\w/.test(s[b])) b++;
  return s.slice(a, b);
}

/** Open Resource match score: higher is better, -1 is no match. Letters in order, start and word starts weigh more. */
export function fuzzyScore(q, name) {
  const a = String(q).toLowerCase(); const b = String(name).toLowerCase();
  if (!a) return 0;
  if (b === a) return 1000;
  if (b.startsWith(a)) return 800 - b.length;
  const at = b.indexOf(a); if (at >= 0) return 600 - at - b.length;
  let j = 0; let score = 0;
  for (let i = 0; i < b.length && j < a.length; i++) if (b[i] === a[j]) { score += (i === 0 || /[_A-Z]/.test(name[i])) ? 10 : 1; j++; }
  return j === a.length ? score : -1;
}

export const NEW_TEMPLATES = {
  trigger: (n, obj) => `trigger ${n} on ${obj} (before insert, before update, after insert, after update) {\n    // Keep logic in a handler class, e.g. ${obj}TriggerHandler.run(Trigger.operationType, Trigger.new, Trigger.oldMap);\n}\n`,
  page: (n) => `<apex:page>\n    <h1>${n}</h1>\n</apex:page>\n`,
  component: () => `<apex:component>\n    <!-- attributes and markup -->\n</apex:component>\n`,
  lwcHtml: () => `<template>\n    <lightning-card title="Hello">\n        <div class="slds-p-around_medium">Hello from LWC</div>\n    </lightning-card>\n</template>\n`,
  lwcJs: (n) => `import { LightningElement, api } from 'lwc';\n\nexport default class ${n.charAt(0).toUpperCase() + n.slice(1)} extends LightningElement {\n    @api recordId;\n}\n`,
  lwcMeta: (v) => `<?xml version="1.0" encoding="UTF-8"?>\n<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>${v}</apiVersion>\n    <isExposed>true</isExposed>\n    <targets>\n        <target>lightning__RecordPage</target>\n        <target>lightning__AppPage</target>\n        <target>lightning__HomePage</target>\n    </targets>\n</LightningComponentBundle>\n`,
  auraCmp: () => `<aura:component implements="flexipage:availableForAllPageTypes" access="global">\n    <div class="slds-p-around_medium">Hello from Aura</div>\n</aura:component>\n`,
};

/** From an anonymous Apex debug log: the lines of the anonymous block that ran (not those inside methods it
 *  called), and counts of SOQL, DML and the run time. Needs the Apex_code level at FINER or more. */
export function runFacts(log) {
  const lines = new Set(); let depth = 0; let soql = 0; let dml = 0; let first = null; let last = null;
  for (const l of String(log || '').split('\n')) {
    const p = l.split('|');
    const t = (l.match(/^\d\d:\d\d:\d\d\.\d+ \((\d+)\)/) || [])[1];
    if (t) { first ??= +t; last = +t; }
    const ev = p[1];
    if (/^(METHOD_ENTRY|CONSTRUCTOR_ENTRY|SYSTEM_METHOD_ENTRY|CODE_UNIT_STARTED)$/.test(ev) && !/execute_anonymous_apex/.test(l)) depth++;
    else if (/^(METHOD_EXIT|CONSTRUCTOR_EXIT|SYSTEM_METHOD_EXIT|CODE_UNIT_FINISHED)$/.test(ev) && !/execute_anonymous_apex/.test(l)) depth = Math.max(0, depth - 1);
    else if (ev === 'STATEMENT_EXECUTE' && depth === 0) { const n = +(p[2] || '').replace(/\D/g, ''); if (n) lines.add(n); }
    if (ev === 'SOQL_EXECUTE_BEGIN') soql++;
    if (ev === 'DML_BEGIN') dml++;
  }
  return { lines, soql, dml, ms: first != null ? Math.round((last - first) / 1e6) : null };
}
