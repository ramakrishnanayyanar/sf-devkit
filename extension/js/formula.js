// Formula Editor engine: highlighting, local checks (brackets, quotes, functions, argument counts,
// field names) and suggestions for Salesforce formulas. No DOM here, so it is tested in Node.

const H = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// name: [minArgs, maxArgs (Infinity = any), short help]
export const FUNCTIONS = {
  // logical
  IF: [3, 3, 'IF(test, value_if_true, value_if_false)'], AND: [1, Infinity, 'AND(a, b, ...)'], OR: [1, Infinity, 'OR(a, b, ...)'], NOT: [1, 1, 'NOT(test)'],
  CASE: [4, Infinity, 'CASE(expr, v1, r1, v2, r2, ..., else)'], ISBLANK: [1, 1, 'ISBLANK(field)'], ISNULL: [1, 1, 'ISNULL(field)'], BLANKVALUE: [2, 2, 'BLANKVALUE(field, substitute)'],
  NULLVALUE: [2, 2, 'NULLVALUE(field, substitute)'], ISNUMBER: [1, 1, 'ISNUMBER(text)'], ISPICKVAL: [2, 2, "ISPICKVAL(picklist, 'value')"], ISCHANGED: [1, 1, 'ISCHANGED(field)'],
  ISNEW: [0, 0, 'ISNEW()'], ISCLONE: [0, 0, 'ISCLONE()'], PRIORVALUE: [1, 1, 'PRIORVALUE(field)'], ISOWNERCHANGED: [0, 0, ''],
  // text
  TEXT: [1, 1, 'TEXT(value)'], VALUE: [1, 1, 'VALUE(text)'], LEN: [1, 1, 'LEN(text)'], LEFT: [2, 2, 'LEFT(text, n)'], RIGHT: [2, 2, 'RIGHT(text, n)'], MID: [3, 3, 'MID(text, start, n)'],
  FIND: [2, 3, 'FIND(search, text[, start])'], CONTAINS: [2, 2, 'CONTAINS(text, compare)'], BEGINS: [2, 2, 'BEGINS(text, compare)'], SUBSTITUTE: [3, 3, 'SUBSTITUTE(text, old, new)'],
  TRIM: [1, 1, 'TRIM(text)'], UPPER: [1, 2, 'UPPER(text)'], LOWER: [1, 2, 'LOWER(text)'], LPAD: [2, 3, 'LPAD(text, len[, pad])'], RPAD: [2, 3, 'RPAD(text, len[, pad])'],
  BR: [0, 0, 'BR()'], HYPERLINK: [2, 3, 'HYPERLINK(url, label[, target])'], IMAGE: [2, 4, 'IMAGE(url, alt[, h, w])'], INCLUDES: [2, 2, "INCLUDES(multiselect, 'value')"],
  REGEX: [2, 2, 'REGEX(text, regex)'], CASESAFEID: [1, 1, 'CASESAFEID(id)'], INITCAP: [1, 1, 'INITCAP(text)'],
  GETSESSIONID: [0, 0, ''], HTMLENCODE: [1, 1, ''], JSENCODE: [1, 1, ''], JSINHTMLENCODE: [1, 1, ''], URLENCODE: [1, 1, ''], REVERSE: [1, 1, 'REVERSE(text)'],
PICKLISTCOUNT: [1, 1, 'PICKLISTCOUNT(multiselect)'],
  // math
  ABS: [1, 1, 'ABS(n)'], CEILING: [1, 1, 'CEILING(n)'], FLOOR: [1, 1, 'FLOOR(n)'], ROUND: [2, 2, 'ROUND(n, digits)'], MCEILING: [1, 1, ''], MFLOOR: [1, 1, ''],
  MAX: [1, Infinity, 'MAX(a, b, ...)'], MIN: [1, Infinity, 'MIN(a, b, ...)'], MOD: [2, 2, 'MOD(n, divisor)'], SQRT: [1, 1, 'SQRT(n)'], EXP: [1, 1, 'EXP(n)'], LN: [1, 1, 'LN(n)'], LOG: [1, 1, 'LOG(n)'],
  TRUNC: [1, 2, 'TRUNC(n[, digits])'], DISTANCE: [3, 3, "DISTANCE(loc1, loc2, 'mi')"], GEOLOCATION: [2, 2, 'GEOLOCATION(lat, lon)'],
  // date / time
  TODAY: [0, 0, 'TODAY()'], NOW: [0, 0, 'NOW()'], TIMENOW: [0, 0, 'TIMENOW()'], DATE: [3, 3, 'DATE(year, month, day)'], DATEVALUE: [1, 1, 'DATEVALUE(datetime or text)'],
  DATETIMEVALUE: [1, 1, 'DATETIMEVALUE(text)'], TIMEVALUE: [1, 1, 'TIMEVALUE(text)'], YEAR: [1, 1, 'YEAR(date)'], MONTH: [1, 1, 'MONTH(date)'], DAY: [1, 1, 'DAY(date)'],
  WEEKDAY: [1, 1, 'WEEKDAY(date)'], ADDMONTHS: [2, 2, 'ADDMONTHS(date, n)'], HOUR: [1, 1, 'HOUR(time)'], MINUTE: [1, 1, 'MINUTE(time)'], SECOND: [1, 1, 'SECOND(time)'],
  MILLISECOND: [1, 1, 'MILLISECOND(time)'], ISOWEEK: [1, 1, 'ISOWEEK(date)'], ISOYEAR: [1, 1, 'ISOYEAR(date)'], DAYOFYEAR: [1, 1, 'DAYOFYEAR(date)'], UNIXTIMESTAMP: [1, 1, ''], FROMUNIXTIME: [1, 1, ''],
  // other
  CURRENCYRATE: [1, 1, ''], GETRECORDIDS: [1, 1, ''], VLOOKUP: [3, 3, 'VLOOKUP(field, lookup_field, key)'], PARENTGROUPVAL: [2, 4, ''], PREVGROUPVAL: [2, 3, ''],
  REQUIRESCRIPT: [1, Infinity, ''], LINKTO: [2, 4, ''], URLFOR: [1, 4, ''], INCLUDE: [1, 2, ''], 
};
const FN_NAMES = Object.keys(FUNCTIONS);
const GLOBALS = ['$User', '$Profile', '$UserRole', '$Organization', '$Setup', '$Label', '$Api', '$System', '$Permission', '$RecordType', '$CustomMetadata', '$Network', '$Site', '$Resource'];
const CONSTS = ['TRUE', 'FALSE', 'NULL'];

/** Tokens: [{t:'fn'|'id'|'gl'|'str'|'num'|'op'|'('|')'|','|'cm'|'ws'|'bad', v, i}] */
export function tokenize(text) {
  const s = String(text ?? '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    let m;
    if (/\s/.test(c)) { m = /^\s+/.exec(s.slice(i))[0]; out.push({ t: 'ws', v: m, i }); i += m.length; continue; }
    if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); const v = e < 0 ? s.slice(i) : s.slice(i, e + 2); out.push({ t: e < 0 ? 'badcm' : 'cm', v, i }); i += v.length; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < s.length && s[j] !== c) { if (s[j] === '\\') j++; j++; }
      const v = s.slice(i, j + 1); out.push({ t: j >= s.length ? 'badstr' : 'str', v, i }); i += v.length; continue;
    }
    if ((m = /^\d+(?:\.\d+)?/.exec(s.slice(i)))) { out.push({ t: 'num', v: m[0], i }); i += m[0].length; continue; }
    if ((m = /^\$?[A-Za-z_][\w]*(?:\.[A-Za-z_$][\w]*)*/.exec(s.slice(i)))) {
      const v = m[0];
      const after = s.slice(i + v.length).match(/^\s*\(/);
      const t = v.startsWith('$') ? 'gl' : after && !v.includes('.') ? 'fn' : CONSTS.includes(v.toUpperCase()) ? 'kw' : 'id';
      out.push({ t, v, i }); i += v.length; continue;
    }
    if ((m = /^(<>|!=|==|<=|>=|&&|\|\||[-+*/^&=<>!])/.exec(s.slice(i)))) { out.push({ t: 'op', v: m[0], i }); i += m[0].length; continue; }
    if ('(),'.includes(c)) { out.push({ t: c, v: c, i }); i += 1; continue; }
    out.push({ t: 'bad', v: c, i }); i += 1;
  }
  return out;
}

const CLS = { fn: 'fn', gl: 'an', str: 'st', badstr: 'st', num: 'nu', kw: 'kw', cm: 'cm', badcm: 'cm', op: 'op', id: 'fd' };
export function highlightFormula(text) {
  return tokenize(text).map((k) => (CLS[k.t] ? `<span class="tk-${CLS[k.t]}">${H(k.v)}</span>` : H(k.v))).join('');
}

/** Line and column (1-based) of an offset. */
export function lineCol(text, i) {
  const before = String(text).slice(0, i).split('\n');
  return { line: before.length, col: before[before.length - 1].length + 1 };
}

/**
 * Local checks. ctx: {fields: Set|Array of field API names (lower case ok), relationships: Set of relationship names}
 * -> [{i, msg, level:'error'|'warn'}]
 */
export function checkFormula(text, ctx = {}) {
  const toks = tokenize(text).filter((k) => k.t !== 'ws' && k.t !== 'cm');
  const problems = [];
  const fields = new Set([...(ctx.fields || [])].map((f) => String(f).toLowerCase()));
  const rels = new Set([...(ctx.relationships || [])].map((f) => String(f).toLowerCase()));
  const stack = []; // {name, i, args}
  for (const t of tokenize(text)) {
    if (t.t === 'badstr') problems.push({ i: t.i, msg: 'This text is missing its closing quote', level: 'error' });
    if (t.t === 'badcm') problems.push({ i: t.i, msg: 'This comment is missing its closing */', level: 'error' });
    if (t.t === 'bad') problems.push({ i: t.i, msg: `Unexpected character "${t.v}"`, level: 'error' });
  }
  for (let n = 0; n < toks.length; n++) {
    const t = toks[n];
    const prev = toks[n - 1];
    if (t.t === 'fn') {
      const name = t.v.toUpperCase();
      if (!FUNCTIONS[name]) problems.push({ i: t.i, msg: `Unknown function ${t.v}`, level: 'error' });
      if (toks[n + 1] && toks[n + 1].t === '(') { stack.push({ name, i: t.i, args: 0, empty: true }); n++; continue; }
    }
    if (t.t === '(') { stack.push({ name: '', i: t.i, args: 0, empty: true }); continue; }
    if (t.t === ',') {
      const top = stack[stack.length - 1];
      if (!top || !top.name) { problems.push({ i: t.i, msg: 'Comma outside a function call', level: 'error' }); continue; }
      if (top.empty || (prev && (prev.t === ',' || prev.t === '('))) problems.push({ i: t.i, msg: `Empty argument in ${top.name}`, level: 'error' });
      top.args++; top.empty = true; continue;
    }
    if (t.t === ')') {
      const top = stack.pop();
      if (!top) { problems.push({ i: t.i, msg: 'Extra closing bracket )', level: 'error' }); continue; }
      if (top.name) {
        const count = top.args + (top.empty && top.args === 0 ? 0 : 1);
        if (prev && prev.t === ',') problems.push({ i: t.i, msg: `Empty last argument in ${top.name}`, level: 'error' });
        const spec = FUNCTIONS[top.name];
        if (spec) {
          const [min, max] = spec;
          if (count < min || count > max) problems.push({ i: top.i, msg: `${top.name} takes ${min === max ? min : max === Infinity ? `at least ${min}` : `${min} to ${max}`} argument${max === 1 && min === 1 ? '' : 's'}, found ${count}${spec[2] ? `. Use ${spec[2]}` : ''}`, level: 'error' });
        }
      } else if (top.empty) problems.push({ i: top.i, msg: 'Empty brackets ()', level: 'error' });
      const outer = stack[stack.length - 1]; if (outer) outer.empty = false;
      continue;
    }
    const top = stack[stack.length - 1];
    if (top) top.empty = false;
    if (t.t === 'id' && fields.size) {
      const parts = t.v.split('.');
      const root = parts[0].toLowerCase();
      if (parts.length === 1 && !fields.has(root)) problems.push({ i: t.i, msg: `Unknown field ${t.v}`, level: 'error' });
      if (parts.length > 1 && !rels.has(root) && !fields.has(root)) problems.push({ i: t.i, msg: `Unknown relationship ${parts[0]}`, level: 'warn' });
    }
    if (t.t === 'op' && (t.v === '==' || t.v === '&&' || t.v === '||')) { /* valid in formulas */ }
    if ((t.t === 'id' || t.t === 'num' || t.t === 'str' || t.t === 'kw' || t.t === 'gl') && prev && ['id', 'num', 'str', 'kw', 'gl', ')'].includes(prev.t)) problems.push({ i: t.i, msg: 'Missing operator or comma before this', level: 'error' });
  }
  for (const s of stack) problems.push({ i: s.i, msg: s.name ? `${s.name}( is not closed` : 'Bracket ( is not closed', level: 'error' });
  const last = toks[toks.length - 1];
  if (last && last.t === 'op') problems.push({ i: last.i, msg: 'The formula ends with an operator', level: 'error' });
  if (!toks.length) problems.push({ i: 0, msg: 'The formula is empty', level: 'warn' });
  return problems.sort((a, b) => a.i - b.i);
}

/**
 * Suggestions at a caret. desc: {fields:[{name,label,type,relationshipName}]}
 * -> {start, prefix, items:[{label, insert, detail, kind}]}
 */
export function formulaSuggest(text, pos, desc = {}) {
  const before = String(text).slice(0, pos);
  const m = /(\$?[A-Za-z_][\w]*(?:\.[\w]*)*)$/.exec(before);
  const word = m ? m[1] : '';
  const start = pos - word.length;
  if (/["'][^"']*$/.test(before.replace(/"[^"]*"|'[^']*'/g, ''))) return { start, prefix: '', items: [] };
  const fields = desc.fields || [];
  const items = [];
  if (word.includes('.')) {
    const path = word.split('.');
    const pre = path.pop();
    if (path[0].startsWith('$')) {
      if (path.length === 1 && /^\$(User|Profile|UserRole|Organization)$/i.test(path[0])) for (const f of (desc.globalFields && desc.globalFields[path[0]]) || ['Id', 'FirstName', 'LastName', 'Email', 'Username', 'Name']) items.push({ label: f, insert: f, kind: 'field', detail: path[0] });
    } else {
      const rel = fields.find((f) => f.relationshipName && f.relationshipName.toLowerCase() === path[path.length - 1].toLowerCase());
      for (const f of (rel && desc.related && desc.related[rel.relationshipName]) || []) items.push({ label: f.name, insert: f.name, kind: 'field', detail: f.label });
    }
    return { start: pos - pre.length, prefix: pre, items: rankF(items, pre) };
  }
  for (const f of fields) {
    items.push({ label: f.name, insert: f.name, kind: 'field', detail: `${f.label} · ${f.type}` });
    if (f.relationshipName) items.push({ label: `${f.relationshipName}.`, insert: `${f.relationshipName}.`, kind: 'rel', detail: `${f.label} (lookup)`, keepOpen: true });
  }
  for (const n of FN_NAMES) items.push({ label: n, insert: `${n}(`, kind: 'fn', detail: FUNCTIONS[n][2] || 'function' });
  for (const g of GLOBALS) items.push({ label: g, insert: `${g}.`, kind: 'gl', detail: 'global', keepOpen: true });
  for (const c of CONSTS) items.push({ label: c, insert: c, kind: 'kw', detail: '' });
  return { start, prefix: word, items: word ? rankF(items, word) : [] };
}
function rankF(items, prefix) {
  const p = prefix.toLowerCase();
  const score = (it) => { const l = it.label.toLowerCase(); return l.startsWith(p) ? 0 : l.includes(p) ? 1 : (it.detail || '').toLowerCase().includes(p) ? 2 : 9; };
  return items.map((it) => [score(it), it]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0] || a[1].label.length - b[1].label.length).slice(0, 40).map(([, it]) => it);
}

/** Pretty-prints a formula: one argument per line for nested functions. */
export function formatFormula(text) {
  const toks = tokenize(text).filter((t) => t.t !== 'ws');
  let out = ''; let depth = 0; const kinds = [];
  const ind = () => '\n' + '    '.repeat(depth);
  for (let n = 0; n < toks.length; n++) {
    const t = toks[n];
    if (t.t === 'fn' && toks[n + 1] && toks[n + 1].t === '(') {
      // short calls stay on one line
      let d = 0; let j = n + 1; let len = 0;
      for (; j < toks.length; j++) { if (toks[j].t === '(') d++; if (toks[j].t === ')') { d--; if (!d) break; } len += toks[j].v.length + 1; }
      if (len < 40 && !toks.slice(n + 2, j).some((x) => x.t === 'fn')) { out += toks.slice(n, j + 1).map((x) => (x.t === ',' ? ', ' : x.t === 'op' ? ` ${x.v} ` : x.v)).join(''); n = j; continue; }
      out += t.v + '('; depth++; kinds.push('fn'); out += ind(); n++; continue;
    }
    if (t.t === '(') { out += '('; kinds.push('p'); continue; }
    if (t.t === ')') { if (kinds.pop() === 'fn') { depth = Math.max(0, depth - 1); out += ind() + ')'; } else out += ')'; continue; }
    if (t.t === ',') { out += kinds[kinds.length - 1] === 'fn' ? ',' + ind() : ', '; continue; }
    if (t.t === 'op') { out += ` ${t.v} `; continue; }
    if (t.t === 'cm') { out += t.v + ind(); continue; }
    out += t.v;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n\s*\n/g, '\n').trim();
}

/** How a record value reads inside a formula: "Text", 12.5, TRUE, NULL. Pure. */
export function formulaLiteral(v) {
  if (v === null || v === undefined || v === '') return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Field and global references a formula reads, first spelling kept, no repeats. Pure. */
export function formulaRefs(text) {
  const seen = new Map();
  for (const k of tokenize(text)) if ((k.t === 'id' || k.t === 'gl') && !seen.has(k.v.toLowerCase())) seen.set(k.v.toLowerCase(), k.v);
  return [...seen.values()];
}

/** The formula with every reference found in values (Map of lower-case ref → literal) swapped for its value.
 *  Structure, functions, strings and comments stay as written. Returns { text, html }. Pure. */
export function substituteRefs(text, values) {
  let out = '', html = '';
  for (const k of tokenize(text)) {
    const lit = (k.t === 'id' || k.t === 'gl') ? values.get(k.v.toLowerCase()) : undefined;
    if (lit !== undefined) { out += lit; html += `<span class="fx-val" title="${H(k.v)}">${H(lit)}</span>`; continue; }
    out += k.v;
    html += CLS[k.t] ? `<span class="tk-${CLS[k.t]}">${H(k.v)}</span>` : H(k.v);
  }
  return { text: out, html };
}
