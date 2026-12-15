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
