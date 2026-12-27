// Autocomplete for SOQL, Apex and LWC JavaScript.
// The context and ranking functions are pure (tested in Node); attachSuggest() adds the popup to a textarea.

const SOQL_KW = ['SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'LIKE', 'IN', 'NOT IN', 'INCLUDES', 'EXCLUDES', 'ORDER BY', 'ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST',
  'GROUP BY', 'HAVING', 'LIMIT', 'OFFSET', 'WITH USER_MODE', 'WITH SECURITY_ENFORCED', 'FOR UPDATE', 'TYPEOF', 'NULL', 'TRUE', 'FALSE',
  'TODAY', 'YESTERDAY', 'TOMORROW', 'THIS_WEEK', 'LAST_WEEK', 'THIS_MONTH', 'LAST_MONTH', 'THIS_YEAR', 'LAST_YEAR', 'LAST_N_DAYS:', 'NEXT_N_DAYS:', 'THIS_QUARTER'];
const SOQL_FN = ['COUNT()', 'COUNT_DISTINCT()', 'SUM()', 'AVG()', 'MIN()', 'MAX()', 'FIELDS(ALL)', 'FIELDS(STANDARD)', 'FIELDS(CUSTOM)', 'toLabel()', 'FORMAT()', 'convertCurrency()', 'CALENDAR_YEAR()', 'DAY_ONLY()'];

const APEX_KW = ['public', 'private', 'protected', 'global', 'static', 'final', 'abstract', 'virtual', 'override', 'with sharing', 'without sharing', 'inherited sharing',
  'class', 'interface', 'enum', 'extends', 'implements', 'new', 'return', 'if', 'else', 'for', 'while', 'do', 'try', 'catch', 'finally', 'throw', 'break', 'continue',
  'null', 'true', 'false', 'this', 'super', 'void', 'insert', 'update', 'upsert', 'delete', 'undelete', 'merge', 'trigger', 'instanceof', 'transient', 'testMethod'];
const APEX_TYPES = ['String', 'Integer', 'Long', 'Decimal', 'Double', 'Boolean', 'Date', 'Datetime', 'Time', 'Id', 'Blob', 'Object', 'SObject', 'List<>', 'Set<>', 'Map<, >',
  'Exception', 'DmlException', 'QueryException', 'HttpRequest', 'HttpResponse', 'Http', 'Savepoint', 'AggregateResult'];
const APEX_ANNOTATIONS = ['AuraEnabled', 'AuraEnabled(cacheable=true)', 'IsTest', 'IsTest(SeeAllData=false)', 'TestSetup', 'TestVisible', 'InvocableMethod(label=\'\' description=\'\')',
  'InvocableVariable', 'Future', 'Future(callout=true)', 'ReadOnly', 'RemoteAction', 'SuppressWarnings(\'PMD\')', 'Deprecated', 'NamespaceAccessible', 'JsonAccess',
  'RestResource(urlMapping=\'/x/*\')', 'HttpGet', 'HttpPost', 'HttpPut', 'HttpPatch', 'HttpDelete'];

/** Static members of common Apex system classes (name: detail). */
export const APEX_STATIC = {
  System: ['debug()', 'assert()', 'assertEquals()', 'assertNotEquals()', 'now()', 'today()', 'currentTimeMillis()', 'enqueueJob()', 'schedule()', 'scheduleBatch()', 'runAs()', 'abortJob()', 'isBatch()', 'isFuture()', 'isQueueable()', 'isScheduled()', 'Label', 'Url', 'Request'],
  Database: ['query()', 'queryWithBinds()', 'insert()', 'update()', 'upsert()', 'delete()', 'undelete()', 'executeBatch()', 'getQueryLocator()', 'countQuery()', 'setSavepoint()', 'rollback()', 'convertLead()', 'emptyRecycleBin()', 'getAsyncDeleteResult()'],
  Test: ['startTest()', 'stopTest()', 'isRunningTest()', 'setMock()', 'loadData()', 'getStandardPricebookId()', 'setFixedSearchResults()', 'createStub()', 'enqueueBatchJobs()'],
  Assert: ['areEqual()', 'areNotEqual()', 'isTrue()', 'isFalse()', 'isNull()', 'isNotNull()', 'isInstanceOfType()', 'fail()'],
  Limits: ['getQueries()', 'getLimitQueries()', 'getQueryRows()', 'getLimitQueryRows()', 'getDmlStatements()', 'getLimitDmlStatements()', 'getDmlRows()', 'getLimitDmlRows()', 'getCpuTime()', 'getLimitCpuTime()', 'getHeapSize()', 'getLimitHeapSize()', 'getCallouts()', 'getLimitCallouts()', 'getFutureCalls()', 'getQueueableJobs()'],
  UserInfo: ['getUserId()', 'getName()', 'getUserName()', 'getUserEmail()', 'getProfileId()', 'getUserRoleId()', 'getOrganizationId()', 'getOrganizationName()', 'getLocale()', 'getTimeZone()', 'getUiThemeDisplayed()', 'isMultiCurrencyOrganization()'],
  Schema: ['getGlobalDescribe()', 'describeSObjects()', 'describeTabs()', 'SObjectType', 'DescribeFieldResult', 'DescribeSObjectResult'],
  JSON: ['serialize()', 'serializePretty()', 'deserialize()', 'deserializeStrict()', 'deserializeUntyped()', 'createGenerator()', 'createParser()'],
  Math: ['abs()', 'max()', 'min()', 'round()', 'roundToLong()', 'floor()', 'ceil()', 'mod()', 'random()', 'sqrt()', 'pow()'],
  Date: ['today()', 'newInstance()', 'valueOf()', 'parse()', 'isLeapYear()', 'daysInMonth()'],
  Datetime: ['now()', 'newInstance()', 'newInstanceGmt()', 'valueOf()', 'valueOfGmt()', 'parse()'],
  String: ['isBlank()', 'isNotBlank()', 'isEmpty()', 'isNotEmpty()', 'valueOf()', 'join()', 'format()', 'escapeSingleQuotes()', 'fromCharArray()'],
  Trigger: ['new', 'old', 'newMap', 'oldMap', 'isInsert', 'isUpdate', 'isDelete', 'isUndelete', 'isBefore', 'isAfter', 'size', 'operationType'],
  Messaging: ['sendEmail()', 'SingleEmailMessage', 'reserveSingleEmailCapacity()'],
  EventBus: ['publish()'],
  Crypto: ['generateAesKey()', 'getRandomInteger()', 'getRandomLong()', 'generateDigest()', 'generateMac()', 'encryptWithManagedIV()', 'decryptWithManagedIV()'],
  URL: ['getOrgDomainUrl()', 'getCurrentRequestUrl()'],
  ApexPages: ['currentPage()', 'addMessage()', 'hasMessages()'],
};
/** Instance members by type. */
export const APEX_INSTANCE = {
  String: ['length()', 'substring()', 'contains()', 'containsIgnoreCase()', 'startsWith()', 'endsWith()', 'equals()', 'equalsIgnoreCase()', 'indexOf()', 'replace()', 'replaceAll()', 'split()',
    'toLowerCase()', 'toUpperCase()', 'trim()', 'isNumeric()', 'left()', 'right()', 'abbreviate()', 'capitalize()', 'escapeHtml4()', 'normalizeSpace()', 'remove()', 'reverse()', 'countMatches()'],
  List: ['add()', 'addAll()', 'get()', 'set()', 'size()', 'isEmpty()', 'clear()', 'contains()', 'indexOf()', 'remove()', 'sort()', 'clone()', 'deepClone()', 'iterator()'],
  Set: ['add()', 'addAll()', 'contains()', 'containsAll()', 'remove()', 'removeAll()', 'retainAll()', 'size()', 'isEmpty()', 'clear()'],
  Map: ['put()', 'putAll()', 'get()', 'containsKey()', 'keySet()', 'values()', 'remove()', 'size()', 'isEmpty()', 'clear()'],
  Date: ['addDays()', 'addMonths()', 'addYears()', 'daysBetween()', 'monthsBetween()', 'day()', 'month()', 'year()', 'format()', 'toStartOfMonth()', 'toStartOfWeek()'],
  Datetime: ['addDays()', 'addHours()', 'addMinutes()', 'date()', 'format()', 'formatGmt()', 'getTime()', 'hour()', 'minute()'],
  SObject: ['put()', 'get()', 'getSObject()', 'getSObjects()', 'clone()', 'addError()', 'getSObjectType()', 'isSet()', 'getPopulatedFieldsAsMap()'],
  HttpRequest: ['setEndpoint()', 'setMethod()', 'setHeader()', 'setBody()', 'setTimeout()', 'getBody()'],
  HttpResponse: ['getStatusCode()', 'getStatus()', 'getBody()', 'getHeader()'],
};
const APEX_SNIPPETS = [
  { label: 'for (… : [SELECT …])', insert: 'for (Account a : [SELECT Id, Name FROM Account LIMIT 200]) {\n    $0\n}', detail: 'SOQL for loop' },
  { label: 'try / catch', insert: 'try {\n    $0\n} catch (Exception e) {\n    System.debug(LoggingLevel.ERROR, e.getMessage());\n}', detail: 'snippet' },
  { label: 'System.debug', insert: 'System.debug($0);', detail: 'snippet' },
  { label: 'if', insert: 'if ($0) {\n    \n}', detail: 'snippet' },
];
const JS_ITEMS = ['import { LightningElement, api, wire, track } from \'lwc\';', 'import { ShowToastEvent } from \'lightning/platformShowToastEvent\';', 'import { NavigationMixin } from \'lightning/navigation\';',
  'import { getRecord, getFieldValue } from \'lightning/uiRecordApi\';', '@api', '@wire()', '@track', 'connectedCallback() {\n    $0\n}', 'renderedCallback() {\n    $0\n}', 'disconnectedCallback() {\n    $0\n}',
  'this.dispatchEvent(new CustomEvent(\'$0\'));', 'this.dispatchEvent(new ShowToastEvent({ title: \'$0\', message: \'\', variant: \'success\' }));', 'this.template.querySelector(\'$0\')',
  'async', 'await', 'const', 'let', 'return', 'export default class', 'extends LightningElement', 'console.log($0);'];

// ---------------------------------------------------------------- context

const lastIndex = (s, re) => { let m; let i = -1; const r = new RegExp(re.source, 'gi'); while ((m = r.exec(s))) i = m.index; return i; };

/**
 * What to suggest at `pos` in a SOQL query.
 * -> {kind:'object'|'field'|'value'|'none', prefix, start, object?, path?, field?, child?, outer?}
 */
export function soqlContext(text, pos) {
  const before = text.slice(0, pos);
  // innermost open "(SELECT" subquery
  let depth = 0;
  let sub = -1;
  for (let i = before.length - 1; i >= 0; i--) {
    const c = before[i];
    if (c === ')') depth++;
    else if (c === '(') {
      if (depth === 0) { if (/^\(\s*select\b/i.test(text.slice(i))) { sub = i; break; } } else depth--;
    }
  }
  const scopeStart = sub >= 0 ? sub + 1 : 0;
  let scopeEnd = text.length;
  if (sub >= 0) { let d = 0; for (let i = sub; i < text.length; i++) { if (text[i] === '(') d++; else if (text[i] === ')') { d--; if (!d) { scopeEnd = i; break; } } } }
  const scope = text.slice(scopeStart, scopeEnd);
  const outerText = sub >= 0 ? text.slice(0, sub) + text.slice(scopeEnd + 1) : '';
  const local = before.slice(scopeStart);
  const fromMatch = scope.replace(/\([^()]*\)/g, '()').match(/\bfrom\s+(\w+)/i);
  const object = fromMatch ? fromMatch[1] : '';
  const outerObject = sub >= 0 ? ((outerText.match(/\bfrom\s+(\w+)/i) || [])[1] || '') : '';

  // picklist value: Field = 'Ab|   Field IN ('a', 'b|
  const v = local.match(/([\w.]+)\s*(?:=|!=|<>|\bin\s*\(|\bnot\s+in\s*\(|\bincludes\s*\(|\bexcludes\s*\()(?:\s*'[^']*'\s*,)*\s*'([^']*)$/i);
  if (v) return { kind: 'value', prefix: v[2], start: pos - v[2].length, object, field: v[1], child: sub >= 0, outer: outerObject };

  const m = local.match(/([\w.]*)$/);
  const token = m[1];
  const start = pos - token.length;
  const head = local.slice(0, local.length - token.length);
  const clause = ['select', 'from', 'where', 'order by', 'group by', 'having', 'limit', 'offset', 'with']
    .map((k) => [k, lastIndex(head, new RegExp(`\\b${k.replace(' ', '\\s+')}\\b`))]).sort((a, b) => b[1] - a[1])[0];
  if (clause[1] < 0 && !head.trim()) return { kind: 'keyword', prefix: token, start, object };
  if (clause[0] === 'from' && /\bfrom\s*$/i.test(head)) return { kind: 'object', prefix: token, start, child: sub >= 0, outer: outerObject };
  if (clause[0] === 'limit' || clause[0] === 'offset') return { kind: 'none', prefix: token, start };
  const parts = token.split('.');
  const prefix = parts.pop();
  return { kind: 'field', prefix, start: pos - prefix.length, object, path: parts, clause: clause[0], child: sub >= 0, outer: outerObject };
}

/** Variables declared in Apex source before pos: {name: Type} */
export function apexVariables(text) {
  const out = {};
  const re = /\b([A-Z]\w*(?:\s*<[^;{}()=]*?>)?(?:\[\])?)\s+([a-zA-Z_]\w*)\s*(?=[=;,):])/g;
  let m;
  const skip = /^(return|new|else|throw|class|public|private|global|static|final|insert|update|delete|upsert)$/i;
  while ((m = re.exec(text))) {
    if (skip.test(m[1]) || skip.test(m[2])) continue;
    out[m[2]] = m[1].replace(/\s+/g, '');
  }
  // for (Account a : ...)
  for (const f of text.matchAll(/for\s*\(\s*([A-Z]\w*(?:<[^>]*>)?)\s+(\w+)\s*:/g)) out[f[2]] = f[1];
  return out;
}

/** What to suggest at pos in Apex source. */
export function apexContext(text, pos) {
  const before = text.slice(0, pos);
  // inside an unclosed [ ... ] inline SOQL?
  const open = before.lastIndexOf('[');
  if (open >= 0 && before.indexOf(']', open) < 0 && /^\[\s*(select|find)\b/i.test(text.slice(open))) {
    const close = text.indexOf(']', open);
    const q = text.slice(open + 1, close < 0 ? text.length : close);
    const c = soqlContext(q, pos - open - 1);
    return { ...c, start: c.start + open + 1, soql: true };
  }
  const line = before.slice(before.lastIndexOf('\n') + 1);
  if (/\/\//.test(line.replace(/'[^']*'/g, ''))) return { kind: 'none', prefix: '', start: pos };
  const quotes = (line.match(/'/g) || []).length;
  if (quotes % 2) return { kind: 'none', prefix: '', start: pos };
  const ann = line.match(/@(\w*)$/);
  if (ann) return { kind: 'annotation', prefix: ann[1], start: pos - ann[1].length };
  const m = before.match(/([\w.]*)$/);
  const token = m[1];
  const parts = token.split('.');
  const prefix = parts.pop();
  const start = pos - prefix.length;
  if (!parts.length) return { kind: 'apex', prefix, start, vars: apexVariables(before) };
  return { kind: 'member', prefix, start, path: parts, vars: apexVariables(before) };
}

// ---------------------------------------------------------------- ranking

export function rank(items, prefix, max = 60) {
  const p = String(prefix || '').toLowerCase();
  const scored = [];
  for (const it of items) {
    const l = it.label.toLowerCase();
    let s;
    if (!p) s = 1;
    else if (l.startsWith(p)) s = 100 - Math.min(l.length, 60) / 100;
    else if (l.replace(/_/g, '').startsWith(p)) s = 80;
    else if (l.includes(p)) s = 50;
    else if (it.detail && String(it.detail).toLowerCase().includes(p)) s = 20;
    else continue;
    scored.push([s + (it.boost || 0), it]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].label.localeCompare(b[1].label)).slice(0, max).map((x) => x[1]);
}

// ---------------------------------------------------------------- suggestions

/**
 * data: { objects(): Promise<[{name,label}]>, fields(object): Promise<[{name,label,type,relationshipName,referenceTo,picklistValues}]>,
 *         children(object): Promise<[{relationshipName, childSObject}]> }
 */
export async function soqlItems(ctx, data) {
  const fieldItems = (fs) => fs.flatMap((f) => {
    const out = [{ label: f.name, detail: `${f.label} · ${f.type}`, kind: 'field' }];
    if (f.relationshipName && (f.referenceTo || []).length) out.push({ label: `${f.relationshipName}.`, detail: `→ ${f.referenceTo[0]}`, kind: 'rel', keepOpen: true });
    return out;
  });
  async function objectOf(c) {
    if (c.child && c.object && c.outer) {
      const ch = (await data.children(c.outer)).find((r) => (r.relationshipName || '').toLowerCase() === c.object.toLowerCase());
      if (ch) return ch.childSObject;
    }
    return c.object;
  }
  if (ctx.kind === 'object') {
    if (ctx.child && ctx.outer) return (await data.children(ctx.outer)).filter((r) => r.relationshipName).map((r) => ({ label: r.relationshipName, detail: `child ${r.childSObject}`, kind: 'object' }));
    return (await data.objects()).map((o) => ({ label: o.name, detail: o.label, kind: 'object' }));
  }
  if (ctx.kind === 'keyword') return SOQL_KW.map((k) => ({ label: k, kind: 'kw' }));
  if (ctx.kind === 'value') {
    let obj = await objectOf(ctx);
    const path = ctx.field.split('.');
    const name = path.pop();
    for (const rel of path) { const f = (await data.fields(obj)).find((x) => (x.relationshipName || '').toLowerCase() === rel.toLowerCase()); if (!f) return []; obj = f.referenceTo[0]; }
    const f = (await data.fields(obj)).find((x) => x.name.toLowerCase() === name.toLowerCase());
    return f ? (f.picklistValues || []).filter((p) => p.active !== false).map((p) => ({ label: p.value, detail: p.label !== p.value ? p.label : 'picklist', kind: 'value' })) : [];
  }
  if (ctx.kind === 'field') {
    let obj = await objectOf(ctx);
    if (!obj) return SOQL_KW.map((k) => ({ label: k, kind: 'kw' }));
    for (const rel of ctx.path || []) {
      const f = (await data.fields(obj)).find((x) => (x.relationshipName || '').toLowerCase() === rel.toLowerCase());
      if (!f || !(f.referenceTo || []).length) return [];
      obj = f.referenceTo[0];
    }
    const items = fieldItems(await data.fields(obj));
    if (!(ctx.path || []).length) {
      items.push(...SOQL_KW.map((k) => ({ label: k, kind: 'kw', boost: -5 })));
      if (ctx.clause === 'select') items.push(...SOQL_FN.map((k) => ({ label: k, kind: 'fn', boost: -3 })));
      if (ctx.clause === 'select' && !ctx.child) items.push({ label: '(SELECT Id FROM )', insert: '(SELECT Id FROM $0)', detail: 'child subquery', kind: 'snippet', boost: -4 });
    }
    return items;
  }
  return [];
}

export async function apexItems(ctx, data) {
  if (ctx.soql) return soqlItems(ctx, data);
  if (ctx.kind === 'annotation') return APEX_ANNOTATIONS.map((a) => ({ label: a, kind: 'kw' }));
  if (ctx.kind === 'apex') {
    const vars = Object.entries(ctx.vars || {}).map(([n, t]) => ({ label: n, detail: t, kind: 'var', boost: 10 }));
    const objs = ctx.prefix.length >= 2 ? (await data.objects().catch(() => [])).map((o) => ({ label: o.name, detail: o.label, kind: 'object', boost: -2 })) : [];
    const mine = ctx.prefix.length >= 2 && data.classes ? (await data.classes().catch(() => [])).map((c) => ({ label: c, detail: 'your class', kind: 'type', boost: 1 })) : [];
    return [...vars, ...mine, ...APEX_KW.map((k) => ({ label: k, kind: 'kw' })), ...APEX_TYPES.map((t) => ({ label: t.replace(/<.*>/, ''), insert: t.includes('<') ? t.replace('<>', '<$0>').replace('<, >', '<$0, >') : t, detail: 'type', kind: 'type' })),
      ...Object.keys(APEX_STATIC).map((c) => ({ label: c, detail: 'class', kind: 'type', boost: 2 })), ...APEX_SNIPPETS.map((s) => ({ ...s, kind: 'snippet', boost: -1 })), ...objs];
  }
  if (ctx.kind === 'member') {
    const head = ctx.path[0];
    const cls = Object.keys(APEX_STATIC).find((c) => c.toLowerCase() === head.toLowerCase());
    if (ctx.path.length === 1 && cls) return APEX_STATIC[cls].map((m) => ({ label: m.replace('()', ''), insert: m.replace('()', '($0)'), detail: `${cls}${m.endsWith('()') ? ' method' : ''}`, kind: m.endsWith('()') ? 'fn' : 'field' }));
    let type = (ctx.vars || {})[head];
    // One of the org's classes: its static members (ClassName.) ; a variable of that class: its instance members.
    if (data.classes && ctx.path.length === 1) {
      const own = (await data.classes().catch(() => [])).find((c) => c.toLowerCase() === (type || head).toLowerCase());
      if (own) return (await data.methods(own)).filter((x) => (type ? !x.static : x.static)).map((x) => ({ label: x.name, insert: x.kind === 'fn' ? `${x.name}($0)` : x.name, detail: `${own} · ${x.type}`, kind: x.kind }));
    }
    if (!type) return [];
    const generic = type.match(/^(List|Set|Map)\b/i) || (type.endsWith('[]') ? ['List', 'List'] : null);
    if (generic) return APEX_INSTANCE[generic[1][0].toUpperCase() + generic[1].slice(1).toLowerCase()].map((m) => ({ label: m.replace('()', ''), insert: m.replace('()', '($0)'), detail: type, kind: 'fn' }));
    const inst = Object.keys(APEX_INSTANCE).find((t) => t.toLowerCase() === type.toLowerCase());
    if (inst && inst !== 'SObject') return APEX_INSTANCE[inst].map((m) => ({ label: m.replace('()', ''), insert: m.replace('()', '($0)'), detail: inst, kind: 'fn' }));
    // sObject variable: walk relationship path
    let obj = type;
    try {
      for (const rel of ctx.path.slice(1)) {
        const f = (await data.fields(obj)).find((x) => (x.relationshipName || '').toLowerCase() === rel.toLowerCase());
        if (!f) return [];
        obj = f.referenceTo[0];
      }
      const fs = await data.fields(obj);
      return [...fs.flatMap((f) => [{ label: f.name, detail: `${f.label} · ${f.type}`, kind: 'field' }, ...(f.relationshipName && (f.referenceTo || []).length ? [{ label: `${f.relationshipName}.`, detail: `→ ${f.referenceTo[0]}`, kind: 'rel', keepOpen: true }] : [])]),
        ...APEX_INSTANCE.SObject.map((m) => ({ label: m.replace('()', ''), insert: m.replace('()', '($0)'), detail: 'SObject', kind: 'fn', boost: -5 }))];
    } catch (e) { return []; }
  }
  return [];
}

/** Public / global members of an Apex class body: [{name, static, kind, type}]. */
export function apexMembers(body) {
  const out = []; const seen = new Set();
  for (const m of String(body).matchAll(/^\s*(?:@\w+(?:\([^)]*\))?\s*)*((?:public|global)\s+(?:(?:static|virtual|override|abstract|final|with sharing|without sharing)\s+)*)([\w<>,.[\]\s]+?)\s+(\w+)\s*(\(|=|;|\{)/gim)) {
    const name = m[3]; if (seen.has(name) || /^(class|interface|enum)$/i.test(m[2].trim())) continue;
    seen.add(name); out.push({ name, static: /\bstatic\b/i.test(m[1]), kind: m[4] === '(' ? 'fn' : 'field', type: m[2].trim() });
  }
  return out;
}

export function jsItems() {
  return JS_ITEMS.map((s) => ({ label: s.replace(/\$0/g, '').split('\n')[0], insert: s, kind: s.startsWith('import') ? 'snippet' : 'kw' }));
}

/** Text to insert and where the caret goes ($0 marks the caret). */
export function applyInsert(item) {
  const raw = item.insert || item.label;
  const i = raw.indexOf('$0');
  return i < 0 ? { text: raw, caret: raw.length } : { text: raw.replace('$0', ''), caret: i };
}

// ---------------------------------------------------------------- data from an org

/** Cached describe data for suggestions. */
export function orgData(conn, tooling = false) {
  if (!conn) return null;
  const key = tooling ? '_suggestTooling' : '_suggestData';
  if (conn[key]) return conn[key];
  const fieldsCache = new Map();
  const describe = (name) => {
    const k = String(name).toLowerCase();
    if (!fieldsCache.has(k)) fieldsCache.set(k, conn.describe(name, tooling).catch((e) => { fieldsCache.delete(k); throw e; }));
    return fieldsCache.get(k);
  };
  let objs = null; let classes = null; const methodCache = new Map();
  conn[key] = {
    objects: () => (objs = objs || conn.describeGlobal(tooling).then((g) => (g.sobjects || []).filter((o) => o.queryable !== false).map((o) => ({ name: o.name, label: o.label }))).catch((e) => { objs = null; throw e; })),
    fields: (o) => describe(o).then((d) => d.fields || []).catch(() => []),
    children: (o) => describe(o).then((d) => d.childRelationships || []).catch(() => []),
    // The org's own Apex classes, and the methods of one (from its body): for ClassName. suggestions.
    classes: () => (classes = classes || conn.query('SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name', { max: 5000 }).then((r) => (r.records || []).map((x) => x.Name)).catch(() => { classes = null; return []; })),
    methods: (cls) => {
      const k = String(cls).toLowerCase();
      if (!methodCache.has(k)) methodCache.set(k, conn.query(`SELECT Body FROM ApexClass WHERE Name = '${String(cls).replace(/\W/g, '')}' AND NamespacePrefix = null`).then((r) => apexMembers((r.records[0] || {}).Body || '')).catch(() => []));
      return methodCache.get(k);
    },
  };
  return conn[key];
}

// ---------------------------------------------------------------- UI

const KIND_ICON = { gl: '$', field: '▪', rel: '↳', object: '▦', kw: '⌘', fn: 'ƒ', type: 'T', var: 'v', snippet: '✂', value: '“' };

function caretXY(ta, pos) {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'whiteSpace', 'tabSize', 'wordWrap', 'boxSizing']) div.style[p] = cs[p];
  div.style.position = 'absolute'; div.style.visibility = 'hidden'; div.style.top = '0'; div.style.left = '-9999px';
  div.style.width = `${ta.clientWidth}px`;
  if (ta.tagName === 'INPUT' || cs.whiteSpace === 'pre' || ta.getAttribute('wrap') === 'off') div.style.whiteSpace = 'pre';
  else div.style.whiteSpace = 'pre-wrap';
  div.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = '​';
  div.appendChild(span);
  document.body.appendChild(div);
  const r = ta.getBoundingClientRect();
  const x = r.left + span.offsetLeft - ta.scrollLeft;
  const y = r.top + span.offsetTop - ta.scrollTop;
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  div.remove();
  return { x, y, lh };
}

/**
 * Adds autocomplete to a textarea.
 * opts: { lang: () => 'soql'|'apex'|'js'|..., conn: () => SFConnection, tooling?: () => boolean, enabled?: () => boolean }
 */
export function attachSuggest(ta, opts) {
  const box = document.createElement('div');
  box.className = 'sg-box';
  box.hidden = true;
  document.body.appendChild(box);
  let items = [];
  let sel = 0;
  let ctx = null;
  let seq = 0;
  const close = () => { box.hidden = true; items = []; };

  async function update(force) {
    const lang = opts.lang ? opts.lang() : '';
    if (opts.enabled && !opts.enabled()) return close();
    if (ta.selectionStart !== ta.selectionEnd) return close();
    // opts.before(): hidden text in front of the field, e.g. "SELECT Id FROM Account WHERE " for a WHERE box
    const pre = opts.before ? String(opts.before() || '') : '';
    const pos = pre.length + ta.selectionStart;
    const text = pre + ta.value;
    const my = ++seq;
    let c;
    let list = [];
    try {
      const data = orgData(opts.conn && opts.conn(), !!(opts.tooling && opts.tooling()));
      const safe = data || { objects: async () => [], fields: async () => [], children: async () => [] };
      if (opts.provider) { const r = await opts.provider(text, pos); c = { prefix: r.prefix, start: r.start, kind: 'custom', open: !!r.open }; list = r.items || []; }
      else if (lang === 'soql') { c = soqlContext(text, pos); list = await soqlItems(c, safe); }
      else if (lang === 'apex') { c = apexContext(text, pos); list = await apexItems(c, safe); }
      else if (lang === 'js') { const m = text.slice(0, pos).match(/[@\w]*$/); c = { prefix: m[0], start: pos - m[0].length, kind: 'js' }; list = jsItems(); }
      else return close();
    } catch (e) { return close(); }
    if (my !== seq) return;
    if (c.kind === 'none' || (!force && !c.prefix && !['object', 'value', 'member', 'annotation'].includes(c.kind) && !(c.kind === 'field' && (c.path || []).length))) return close();
    items = c.kind === 'custom' ? list : rank(list, c.prefix, 50);
    if (c.kind === 'custom' && !force && !c.prefix && !c.open) return close();
    if (!items.length || (items.length === 1 && items[0].label === c.prefix)) return close();
    ctx = { ...c, start: c.start - pre.length }; sel = 0;
    if (ctx.start < 0) return close();
    render();
    const { x, y, lh } = caretXY(ta, ctx.start);
    const h = Math.min(items.length, 9) * 24 + 4;
    const below = y + lh + h < innerHeight;
    box.style.left = `${Math.max(4, Math.min(x, innerWidth - 380))}px`;
    box.style.top = `${below ? y + lh + 2 : Math.max(4, y - h - 2)}px`;
    box.hidden = false;
  }
  function render() {
    box.innerHTML = items.map((it, i) => `<div class="sg-it ${i === sel ? 'on' : ''}" data-i="${i}"><span class="sg-k sg-${it.kind}">${KIND_ICON[it.kind] || '·'}</span><span class="sg-l">${escH(it.label)}</span>${it.detail ? `<span class="sg-d">${escH(it.detail)}</span>` : ''}</div>`).join('');
    const on = box.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function accept(i) {
    const it = items[i];
    if (!it || !ctx) return;
    const { text, caret } = applyInsert(it);
    const end = ta.selectionStart;
    // replace the whole word under the caret, not just the part before it
    const after = ta.value.slice(end).match(/^[\w]*/)[0];
    ta.setRangeText(text, ctx.start, end + (it.kind === 'value' ? 0 : after.length), 'end');
    const p = ctx.start + caret;
    ta.selectionStart = ta.selectionEnd = p;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    close();
    if (it.keepOpen || /\.$/.test(text) || /\bfrom\s*$/i.test(text)) setTimeout(() => update(true), 0);
    ta.focus();
  }

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'Space') { e.preventDefault(); e.stopImmediatePropagation(); update(true); return; }
    if (box.hidden) return;
    if (e.key === 'ArrowDown') { sel = (sel + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp') { sel = (sel - 1 + items.length) % items.length; render(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { accept(sel); }
    else if (e.key === 'Escape') { close(); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  let t = 0;
  const onInput = (e) => {
    if (e && e.isTrusted === false && e.inputType === undefined) return; // our own dispatched input
    clearTimeout(t);
    t = setTimeout(() => update(false), 60);
  };
  const onBlur = () => setTimeout(() => { if (document.activeElement !== ta) close(); }, 150);
  const onDown = (e) => { const it = e.target.closest('.sg-it'); if (it) { e.preventDefault(); accept(+it.dataset.i); } };
  ta.addEventListener('keydown', onKey, true);
  ta.addEventListener('input', onInput);
  ta.addEventListener('blur', onBlur);
  ta.addEventListener('scroll', close);
  ta.addEventListener('click', close);
  box.addEventListener('mousedown', onDown);
  return { close, update, detach() { close(); box.remove(); ta.removeEventListener('keydown', onKey, true); ta.removeEventListener('input', onInput); ta.removeEventListener('blur', onBlur); ta.removeEventListener('scroll', close); ta.removeEventListener('click', close); } };
}
const escH = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
