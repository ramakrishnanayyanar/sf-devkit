// Apex Code Analyzer: fast static checks for common Apex problems.
// Works on source text only; nothing leaves the browser.

export const RULES = {
  SOQL_IN_LOOP: { cat: 'Performance', sev: 'High', title: 'SOQL inside a loop', fix: 'Query once before the loop and use a Map/Set, or a SOQL for-loop.' },
  DML_IN_LOOP: { cat: 'Performance', sev: 'High', title: 'DML inside a loop', fix: 'Collect records in a List and run one DML statement after the loop.' },
  HARDCODED_ID: { cat: 'ErrorProne', sev: 'High', title: 'Hard-coded record Id', fix: 'Query the record (by name / developer name) or use Custom Metadata / Custom Settings.' },
  NO_SHARING_KEYWORD: { cat: 'Security', sev: 'Medium', title: 'Class has no sharing keyword', fix: 'Declare "with sharing" (or "inherited sharing"); use "without sharing" only on purpose.' },
  WITHOUT_SHARING: { cat: 'Security', sev: 'Info', title: 'Class runs without sharing', fix: 'Make sure this is intended and documented (security review will ask).' },
  SEE_ALL_DATA: { cat: 'BestPractices', sev: 'Medium', title: 'Test uses SeeAllData=true', fix: 'Create test data in the test (or a @TestSetup method) instead.' },
  TEST_NO_ASSERT: { cat: 'BestPractices', sev: 'Medium', title: 'Test class has no assertions', fix: 'Add Assert.areEqual / System.assertEquals checks so tests prove behaviour, not just coverage.' },
  EMPTY_CATCH: { cat: 'ErrorProne', sev: 'Medium', title: 'Empty catch block', fix: 'Log or rethrow the exception; silent failures hide bugs.' },
  SOQL_NO_FLS: { cat: 'Security', sev: 'Low', title: 'SOQL without USER_MODE / SECURITY_ENFORCED', fix: 'Add WITH USER_MODE (or check CRUD/FLS) for user-facing queries.' },
  DEBUG_STATEMENTS: { cat: 'Performance', sev: 'Low', title: 'Many System.debug statements', fix: 'Remove debug noise before release; it costs CPU and log space.' },
  HARDCODED_URL: { cat: 'ErrorProne', sev: 'Low', title: 'Hard-coded Salesforce URL', fix: 'Use URL.getOrgDomainUrl() or a Named Credential.' },
  TRIGGER_LOGIC: { cat: 'BestPractices', sev: 'Low', title: 'Logic directly in trigger', fix: 'Move logic to a handler class; keep one trigger per object.' },
  MULTI_TRIGGERS: { cat: 'BestPractices', sev: 'Medium', title: 'More than one trigger on the object', fix: 'Merge into one trigger per object so the order of execution is predictable.' },
  // Rules modelled on Salesforce Code Analyzer's PMD Apex rule set (names in pmd: comments).
  SOQL_INJECTION: { cat: 'Security', sev: 'High', title: 'Possible SOQL injection (ApexSOQLInjection)', fix: 'Use bind variables (:var) or Database.queryWithBinds; escape text with String.escapeSingleQuotes.' },
  INSECURE_ENDPOINT: { cat: 'Security', sev: 'High', title: 'HTTP endpoint without TLS (ApexInsecureEndpoint)', fix: 'Call https:// endpoints, ideally through a Named Credential.' },
  NAMED_CREDENTIAL: { cat: 'Security', sev: 'Medium', title: 'Authorization header built in code (ApexSuggestUsingNamedCred)', fix: 'Store the secret in a Named Credential and call callout:Name/path.' },
  BAD_CRYPTO: { cat: 'Security', sev: 'High', title: 'Hard-coded crypto key or IV (ApexBadCrypto)', fix: 'Generate keys with Crypto.generateAesKey and keep them in protected custom metadata or settings.' },
  OPEN_REDIRECT: { cat: 'Security', sev: 'Medium', title: 'Redirect to a URL from a variable (ApexOpenRedirect)', fix: 'Only redirect to known, relative URLs; validate the target first.' },
  XSS_URL_PARAM: { cat: 'Security', sev: 'Medium', title: 'URL parameter used without escaping (ApexXSSFromURLParam)', fix: 'Escape page parameters (escapeHtml4 / String.escapeSingleQuotes) before using or showing them.' },
  DANGEROUS_METHOD: { cat: 'Security', sev: 'High', title: 'Dangerous method or secret in debug (ApexDangerousMethods)', fix: 'Do not disable CRUD checks or log passwords, tokens or keys.' },
  CSRF_DML: { cat: 'Security', sev: 'Medium', title: 'DML in a constructor (ApexCSRF)', fix: 'Run DML from an action method the user triggers, not when the page loads.' },
  LIMITS_IN_LOOP: { cat: 'Performance', sev: 'High', title: 'Email, callout or event publish in a loop (OperationWithLimitsInLoop)', fix: 'Collect messages or events in a list and send or publish once after the loop.' },
  DESCRIBE_IN_LOOP: { cat: 'Performance', sev: 'Medium', title: 'Schema describe in a loop (OperationWithHighCostInLoop)', fix: 'Describe once before the loop and reuse the result.' },
  EAGER_DESCRIBE: { cat: 'Performance', sev: 'Low', title: 'Eager getDescribe() (EagerlyLoadedDescribeSObjectResult)', fix: 'Use getDescribe(SObjectDescribeOptions.DEFERRED) when you do not need every field.' },
  UNBOUNDED_QUERY: { cat: 'Performance', sev: 'Medium', title: 'Query without WHERE or LIMIT (AvoidNonRestrictiveQueries)', fix: 'Add a WHERE filter or a LIMIT so the query does not read the whole table.' },
  TEST_NO_RUNAS: { cat: 'BestPractices', sev: 'Low', title: 'Test class never uses System.runAs (ApexUnitTestClassShouldHaveRunAs)', fix: 'Run tests as a user with the target profile or permission sets.' },
  ASSERT_NO_MESSAGE: { cat: 'BestPractices', sev: 'Low', title: 'Assertion without a message (ApexAssertionsShouldIncludeMessage)', fix: 'Add a message argument so failures explain what was expected.' },
  GLOBAL_MODIFIER: { cat: 'BestPractices', sev: 'Low', title: 'Global class (AvoidGlobalModifier)', fix: 'Use public unless the class must be visible outside a managed package.' },
  TESTMETHOD_KEYWORD: { cat: 'BestPractices', sev: 'Low', title: 'Old testMethod keyword (ApexUnitTestMethodShouldHaveIsTestAnnotation)', fix: 'Replace testMethod with the @IsTest annotation.' },
  DEBUG_NO_LEVEL: { cat: 'BestPractices', sev: 'Info', title: 'System.debug without a logging level (DebugsShouldUseLoggingLevel)', fix: 'Pass a LoggingLevel, e.g. System.debug(LoggingLevel.DEBUG, msg).' },
  CLASS_TOO_LONG: { cat: 'Design', sev: 'Medium', title: 'Class is very long (ExcessiveClassLength)', fix: 'Split it into smaller classes with one job each.' },
  METHOD_TOO_LONG: { cat: 'Design', sev: 'Low', title: 'Method is very long (NcssMethodCount)', fix: 'Extract parts of the method into smaller, named methods.' },
  TOO_MANY_PARAMS: { cat: 'Design', sev: 'Low', title: 'Too many parameters (ExcessiveParameterList)', fix: 'Group related parameters into a class or a Map.' },
  COMPLEX_METHOD: { cat: 'Design', sev: 'Medium', title: 'Method is complex (CyclomaticComplexity)', fix: 'Reduce branches: return early, use helper methods or a Map lookup.' },
  DEEP_NESTING: { cat: 'Design', sev: 'Low', title: 'Deeply nested if statements (AvoidDeeplyNestedIfStmts)', fix: 'Flatten with early returns or move inner parts into methods.' },
  TOO_MANY_FIELDS: { cat: 'Design', sev: 'Low', title: 'Too many fields (TooManyFields)', fix: 'Group related fields into separate classes.' },
  EMPTY_BLOCK: { cat: 'ErrorProne', sev: 'Medium', title: 'Empty if / while / try / finally block (EmptyStatementBlock)', fix: 'Remove the block or add the missing logic.' },
  TRIGGER_MAP_INDEX: { cat: 'ErrorProne', sev: 'High', title: 'Trigger uses only the first record (AvoidDirectAccessTriggerMap)', fix: 'Loop over Trigger.new so bulk loads of 200 records are handled.' },
  EQUALS_NO_HASHCODE: { cat: 'ErrorProne', sev: 'Medium', title: 'equals() without hashCode() (OverrideBothEqualsAndHashcode)', fix: 'Override both, or neither, so Sets and Maps work.' },
  CLASS_NAMING: { cat: 'CodeStyle', sev: 'Info', title: 'Class name is not PascalCase (ClassNamingConventions)', fix: 'Start class names with a capital letter, e.g. AccountService.' },
  METHOD_NAMING: { cat: 'CodeStyle', sev: 'Info', title: 'Method name is not camelCase (MethodNamingConventions)', fix: 'Start method names with a lower-case letter, e.g. getAccounts.' },
  IF_NO_BRACES: { cat: 'CodeStyle', sev: 'Info', title: 'if / for / while without braces (IfStmtsMustUseBraces)', fix: 'Always use { } so added lines do not change the logic by accident.' },
  NO_APEXDOC: { cat: 'Documentation', sev: 'Info', title: 'Public method or class without ApexDoc (ApexDoc)', fix: 'Add a /** ... */ comment saying what it does, its parameters and return value.' },
};
export const CATEGORIES = ['Security', 'Performance', 'BestPractices', 'Design', 'ErrorProne', 'CodeStyle', 'Documentation'];

const SEV_ORDER = { High: 0, Medium: 1, Low: 2, Info: 3 };
export const sevRank = (s) => SEV_ORDER[s] ?? 9;

/**
 * Blanks out comments and string contents (keeping newlines and length) so later
 * regexes don't match inside them. Returns { code, strings: [{start, value}] }.
 */
export function stripApex(src) {
  const out = src.split('');
  const strings = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i++; }
    } else if (c === '/' && n === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] !== '\n') out[i] = ' '; i++; }
      if (i < src.length) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
    } else if (c === "'") {
      const start = i;
      i++;
      let val = '';
      while (i < src.length && src[i] !== "'" && src[i] !== '\n') {
        if (src[i] === '\\') { val += src[i] + (src[i + 1] || ''); out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
        val += src[i]; out[i] = ' '; i++;
      }
      strings.push({ start, value: val });
      i++;
    } else i++;
  }
  return { code: out.join(''), strings };
}

const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;

/** Marks every character that sits inside a for / while / do loop body. Returns Uint8Array depth map. */
export function loopMap(code) {
  const depth = new Uint8Array(code.length);
  const stack = []; // booleans: brace opened a loop body?
  let pendingLoop = false; // next '{' (or statement) belongs to a loop
  let singleStmt = 0; // depth bonus for brace-less loop bodies, until ';'
  let loops = 0;
  const re = /\b(for|while|do)\b/y;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    re.lastIndex = i;
    const m = (i === 0 || /\W/.test(code[i - 1])) ? re.exec(code) : null;
    if (m) {
      // Skip the loop header "( ... )" so a SOQL in "for (X x : [SELECT ...])" is not counted as inside.
      let j = i + m[0].length;
      while (j < code.length && /\s/.test(code[j])) j++;
      if (code[j] === '(') {
        let p = 0;
        for (; j < code.length; j++) {
          if (code[j] === '(') p++;
          else if (code[j] === ')') { p--; if (p === 0) break; }
          depth[j] = loops + singleStmt;
        }
        for (let k = i; k <= j && k < code.length; k++) depth[k] = loops + singleStmt;
        i = j;
      } else {
        for (let k = i; k < j; k++) depth[k] = loops + singleStmt;
        i = j - 1;
      }
      // "while" that closes a do { } while(...) has no body after it.
      let k = i + 1;
      while (k < code.length && /\s/.test(code[k])) k++;
      if (m[1] === 'while' && code[k] === ';') { pendingLoop = false; continue; }
      pendingLoop = true;
      continue;
    }
    if (ch === '{') {
      stack.push(pendingLoop);
      if (pendingLoop) loops++;
      pendingLoop = false;
    } else if (ch === '}') {
      if (stack.pop()) loops--;
    } else if (pendingLoop && !/\s/.test(ch)) {
      // loop body without braces: until the next ';'
      singleStmt++;
      pendingLoop = false;
    } else if (ch === ';' && singleStmt) {
      depth[i] = loops + singleStmt;
      singleStmt--;
      continue;
    }
    depth[i] = loops + singleStmt;
  }
  return depth;
}

const ID_RE = /^[a-zA-Z0-9]{3}[0-9][a-zA-Z0-9]{11}(?:[a-zA-Z0-9]{3})?$/;
const looksLikeId = (s) => ID_RE.test(s) && /[0-9]/.test(s) && /[A-Za-z]/.test(s) && !/^[a-z]+$/i.test(s.slice(0, 3)) || (ID_RE.test(s) && /^(001|003|005|006|00Q|500|00G|00e|0PS|012|00D|01p|a0[0-9A-Za-z])/.test(s));

/**
 * Analyses one Apex file. kind: 'class' | 'trigger'.
 * Returns [{ rule, sev, title, fix, line, snippet }]
 */
export function analyzeApex(name, kind, src) {
  const issues = [];
  const { code, strings } = stripApex(src || '');
  const lines = (src || '').split('\n');
  const add = (rule, idx, extra) => {
    const line = idx == null ? null : lineAt(code, idx);
    issues.push({ rule, engine: 'pmd', ...RULES[rule], line, snippet: line ? (lines[line - 1] || '').trim().slice(0, 160) : (extra || '') });
  };
  add.issues = issues;
  const depth = loopMap(code);
  const inLoop = (idx) => depth[idx] > 0;

  // SOQL / DML in loops
  for (const m of code.matchAll(/\[\s*SELECT\b|\bDatabase\s*\.\s*(query|countQuery|queryWithBinds)\s*\(/gi)) if (inLoop(m.index)) add('SOQL_IN_LOOP', m.index);
  for (const m of code.matchAll(/(^|[;{}\s])(insert|update|upsert|delete|undelete|merge)\s+(?=[\w(\[])/gim)) {
    const idx = m.index + m[1].length;
    if (inLoop(idx)) add('DML_IN_LOOP', idx);
  }
  for (const m of code.matchAll(/\bDatabase\s*\.\s*(insert|update|upsert|delete|undelete|merge)\s*\(/gi)) if (inLoop(m.index)) add('DML_IN_LOOP', m.index);

  // Literals
  for (const s of strings) {
    if (looksLikeId(s.value)) add('HARDCODED_ID', s.start);
    if (/https?:\/\/[^'"]*\.(my\.)?salesforce\.com|\.force\.com/i.test(s.value)) add('HARDCODED_URL', s.start);
  }

  const isTest = /@isTest/i.test(code);
  if (kind === 'class') {
    const decl = code.match(/\b((?:public|global|private)\s+)?((?:with|without|inherited)\s+sharing\s+)?((?:virtual|abstract)\s+)?class\s+\w+/i);
    const isInterfaceOrEnum = !decl && /\b(interface|enum)\s+\w+/i.test(code);
    if (decl && !isTest) {
      if (!decl[2]) add('NO_SHARING_KEYWORD', decl.index);
      else if (/without/i.test(decl[2])) add('WITHOUT_SHARING', decl.index);
    }
    if (isTest) {
      const sad = code.match(/@isTest\s*\(\s*SeeAllData\s*=\s*true\s*\)/i);
      if (sad) add('SEE_ALL_DATA', sad.index);
      if (/\btestMethod\b|@isTest\s+(static\s+)?void|@isTest\s*\n\s*(static|public|private)/i.test(code) && !/\b(System\s*\.\s*assert\w*|Assert\s*\.\s*\w+)\s*\(/i.test(code)) add('TEST_NO_ASSERT', null, 'No Assert / System.assert calls found');
    }
    void isInterfaceOrEnum;
  }

  for (const m of code.matchAll(/\bcatch\s*\([^)]*\)\s*\{\s*\}/gi)) add('EMPTY_CATCH', m.index);

  if (!isTest) {
    const soqls = [...code.matchAll(/\[\s*SELECT\b[\s\S]*?\]/gi)];
    const noFls = soqls.filter((m) => !/\bWITH\s+(USER_MODE|SECURITY_ENFORCED|SYSTEM_MODE)\b/i.test(m[0]));
    if (noFls.length) add('SOQL_NO_FLS', noFls[0].index);
    if (noFls.length > 1) issues[issues.length - 1].snippet += `  (+${noFls.length - 1} more)`;
  }

  const debugs = [...code.matchAll(/\bSystem\s*\.\s*debug\s*\(/gi)];
  if (debugs.length >= 5) add('DEBUG_STATEMENTS', debugs[0].index), issues[issues.length - 1].snippet = `${debugs.length} System.debug calls`;

  if (kind === 'trigger') {
    const body = code.slice(code.indexOf('{') + 1);
    const logicLines = body.split('\n').filter((l) => l.trim() && l.trim() !== '}').length;
    if (logicLines > 25 || /\[\s*SELECT\b/i.test(body) || /(^|[;{}\s])(insert|update|upsert|delete)\s+\w/im.test(body)) add('TRIGGER_LOGIC', null, `${logicLines} lines of logic in the trigger`);
  }

  pmdMore(name, kind, src, code, add, inLoop);
  for (const i of issues) i.file = name;
  return issues.sort((a, b) => sevRank(a.sev) - sevRank(b.sev) || (a.line || 0) - (b.line || 0));
}

const LOOSE = /\b(if|for|while|switch|catch|return|new|else)\b/;
/** Methods: [{name, params, start, open, end}] found in stripped code (brace-matched). */
export function methodsOf(code) {
  const out = [];
  const re = /\b(?:public|private|protected|global|static|override|virtual|abstract|webservice|testMethod)\b[\w\s<>\[\],.]*?\b(\w+)\s*\(([^()]*)\)\s*(?:throws\s+[\w\s,.]+)?\{/g;
  for (const m of code.matchAll(re)) {
    if (LOOSE.test(m[1])) continue;
    const open = m.index + m[0].length - 1;
    let d = 0, end = open;
    for (; end < code.length; end++) { if (code[end] === '{') d++; else if (code[end] === '}' && --d === 0) break; }
    out.push({ name: m[1], params: m[2].trim() ? m[2].split(',').length : 0, start: m.index, open, end });
  }
  return out;
}

// Extra PMD-style checks. code = comments and strings blanked; src = original text.
function pmdMore(name, kind, src, code, add, inLoop) {
  const isTest = /@isTest/i.test(code);
  const lc = code.split('\n');
  // Security
  for (const m of code.matchAll(/\bDatabase\s*\.\s*(query|countQuery|getQueryLocator)\s*\(([^;]*)/gi)) {
    if (/\+/.test(m[2]) && !/escapeSingleQuotes/i.test(src)) add('SOQL_INJECTION', m.index);
  }
  for (const m of src.matchAll(/setEndpoint\s*\(\s*'http:\/\//gi)) add('INSECURE_ENDPOINT', m.index);
  for (const m of src.matchAll(/setHeader\s*\(\s*'Authorization'/gi)) add('NAMED_CREDENTIAL', m.index);
  for (const m of src.matchAll(/Crypto\s*\.\s*(encrypt|decrypt)\w*\s*\([^;]*Blob\s*\.\s*valueOf\s*\(\s*'/gi)) add('BAD_CRYPTO', m.index);
  for (const m of code.matchAll(/new\s+PageReference\s*\(\s*([A-Za-z_]\w*)\s*\)/g)) add('OPEN_REDIRECT', m.index);
  if (/getParameters\s*\(\s*\)\s*\.\s*get\s*\(/i.test(code) && !/escape(Html4|SingleQuotes|EcmaScript|Xml)/i.test(src)) add('XSS_URL_PARAM', code.search(/getParameters\s*\(\s*\)\s*\.\s*get\s*\(/i));
  for (const m of src.matchAll(/Configuration\s*\.\s*disableTriggerCRUDSecurity|System\s*\.\s*debug\s*\([^;]*\b(password|secret|token|apikey|api_key)\b/gi)) add('DANGEROUS_METHOD', m.index);
  // Performance
  for (const m of code.matchAll(/\bMessaging\s*\.\s*sendEmail\s*\(|\bEventBus\s*\.\s*publish\s*\(|\.\s*send\s*\(\s*\w*req\w*\s*\)/gi)) if (inLoop(m.index)) add('LIMITS_IN_LOOP', m.index);
  for (const m of code.matchAll(/\bSchema\s*\.\s*(getGlobalDescribe|describeSObjects)\s*\(|\.\s*getDescribe\s*\(/gi)) if (inLoop(m.index)) add('DESCRIBE_IN_LOOP', m.index);
  const eager = code.search(/\.\s*getDescribe\s*\(\s*\)/);
  if (eager >= 0) add('EAGER_DESCRIBE', eager);
  for (const m of code.matchAll(/\[\s*SELECT\b[\s\S]*?\]/gi)) if (!/\b(WHERE|LIMIT)\b/i.test(m[0].replace(/\([^()]*\)/g, ''))) add('UNBOUNDED_QUERY', m.index);
  // Best practices
  if (isTest && kind === 'class') {
    if (!/\bSystem\s*\.\s*runAs\s*\(/i.test(code)) add('TEST_NO_RUNAS', null, 'No System.runAs in this test class');
    const two = [...code.matchAll(/\b(?:System\s*\.\s*assert(?:Equals|NotEquals)|Assert\s*\.\s*are(?:Not)?Equal)\s*\(([^;]*)\)\s*;/gi)].filter((m) => splitArgs(m[1]).length < 3);
    if (two.length) { add('ASSERT_NO_MESSAGE', two[0].index); if (two.length > 1) last(add).snippet += `  (+${two.length - 1} more)`; }
  }
  const glob = code.match(/\bglobal\s+(?:with\s+sharing\s+|without\s+sharing\s+|inherited\s+sharing\s+)?(?:virtual\s+|abstract\s+)?class\b/i);
  if (glob && !/\b(webservice|@RestResource|@InvocableMethod|implements\s+(Database\.Batchable|Schedulable|Messaging\.InboundEmailHandler))/i.test(src)) add('GLOBAL_MODIFIER', glob.index);
  const tm = code.search(/\btestMethod\b/i);
  if (tm >= 0) add('TESTMETHOD_KEYWORD', tm);
  const dbg = [...code.matchAll(/\bSystem\s*\.\s*debug\s*\(([^;]*)\)\s*;/gi)].filter((m) => splitArgs(m[1]).length < 2);
  if (dbg.length) { add('DEBUG_NO_LEVEL', dbg[0].index); if (dbg.length > 1) last(add).snippet += `  (+${dbg.length - 1} more)`; }
  // Design
  if (kind === 'class' && lc.length > 1000) add('CLASS_TOO_LONG', null, `${lc.length} lines`);
  const methods = methodsOf(code);
  const clsName = (code.match(/\bclass\s+(\w+)/i) || [])[1];
  for (const m of methods) {
    const body = code.slice(m.open, m.end + 1);
    const lines = body.split('\n').filter((l) => l.trim()).length;
    if (lines > 100) add('METHOD_TOO_LONG', m.start, `${m.name}: ${lines} lines`);
    if (m.params > 4) add('TOO_MANY_PARAMS', m.start);
    const cc = 1 + (body.match(/\b(if|for|while|catch|when)\b|&&|\|\||\?(?!\.)/g) || []).length;
    if (cc > 10) add('COMPLEX_METHOD', m.start), (last(add).snippet = `${m.name}: complexity ${cc}`);
    if (ifDepth(body) > 3) add('DEEP_NESTING', m.start);
    if (m.name === clsName && /\b(insert|update|upsert|delete)\s+\w|Database\s*\.\s*(insert|update|upsert|delete)\s*\(/i.test(body)) add('CSRF_DML', m.start);
    if (!/^[a-z]/.test(m.name) && m.name !== clsName) add('METHOD_NAMING', m.start);
  }
  if (kind === 'class') {
    const top = topLevel(code);
    const fields = (top.match(/^\s*(?:public|private|protected|global)\s+(?:static\s+)?(?:final\s+)?[\w<>\[\],.]+\s+\w+\s*(?:=[^;]*)?;/gim) || []).length;
    if (fields > 15) add('TOO_MANY_FIELDS', null, `${fields} fields`);
    if (/\bBoolean\s+equals\s*\(\s*Object\b/i.test(code) && !/\bInteger\s+hashCode\s*\(\s*\)/i.test(code)) add('EQUALS_NO_HASHCODE', code.search(/\bBoolean\s+equals\s*\(/i));
    if (clsName && !/^[A-Z]/.test(clsName)) add('CLASS_NAMING', code.search(/\bclass\s+/i));
  }
  // Error prone
  for (const m of code.matchAll(/\b(if\s*\([^)]*\)|while\s*\([^)]*\)|try|finally|else)\s*\{\s*\}/gi)) add('EMPTY_BLOCK', m.index);
  if (kind === 'trigger') for (const m of code.matchAll(/\bTrigger\s*\.\s*(new|old)\s*\[\s*0\s*\]/gi)) add('TRIGGER_MAP_INDEX', m.index);
  // Code style
  const nob = code.search(/\b(if|for|while)\s*\((?:[^()]|\([^()]*\))*\)\s*(?![\s{])[^;\n]*;/);
  if (nob >= 0) add('IF_NO_BRACES', nob);
  // Documentation: public/global methods and classes need a /** comment right above (annotations allowed).
  if (!isTest) {
    const undocumented = [...src.matchAll(/^[ \t]*(?:@\w+(?:\([^)]*\))?\s*)*(?:public|global)\b[^;{=]*?(?:class\s+\w+|\w+\s*\([^)]*\))\s*\{/gm)]
      .filter((m) => !/\*\/\s*$/.test(src.slice(Math.max(0, m.index - 400), m.index)));
    if (undocumented.length) { add('NO_APEXDOC', undocumented[0].index); if (undocumented.length > 1) last(add).snippet += `  (+${undocumented.length - 1} more)`; }
  }
}
// add() pushes onto the caller's issues; the latest one is read through this hook.
const last = (add) => add.issues[add.issues.length - 1];
function splitArgs(s) { const out = []; let d = 0, cur = ''; for (const c of s) { if ('([{'.includes(c)) d++; if (')]}'.includes(c)) d--; if (c === ',' && !d) { out.push(cur); cur = ''; } else cur += c; } if (cur.trim()) out.push(cur); return out; }
function ifDepth(body) { let max = 0; const st = []; let pend = false; for (let i = 0; i < body.length; i++) { if (/\bif\s*\(/y.test(body.slice(i, i + 4)) && (i === 0 || /\W/.test(body[i - 1]))) pend = true; const c = body[i]; if (c === '{') { st.push(pend); pend = false; max = Math.max(max, st.filter(Boolean).length); } else if (c === '}') st.pop(); } return max; }
function topLevel(code) { let d = 0, out = ''; for (const c of code) { if (c === '{') { d++; if (d === 1) { out += c; continue; } } if (c === '}') d--; if (d <= 1) out += c; } return out; }

/** Cross-file checks (e.g. several triggers on one object). triggers: [{Name, TableEnumOrId}] */
export function analyzeTriggers(triggers) {
  const by = {};
  for (const t of triggers) (by[t.TableEnumOrId] || (by[t.TableEnumOrId] = [])).push(t.Name);
  return Object.entries(by).filter(([, names]) => names.length > 1).map(([obj, names]) => ({
    rule: 'MULTI_TRIGGERS', ...RULES.MULTI_TRIGGERS, file: names.join(', '), line: null, snippet: `${names.length} triggers on ${obj}`,
  }));
}

/** Simple 0–100 health score for a file from its issues. */
export function fileScore(issues) {
  const w = { High: 15, Medium: 6, Low: 2, Info: 0 };
  return Math.max(0, 100 - issues.reduce((n, i) => n + (w[i.sev] || 0), 0));
}
