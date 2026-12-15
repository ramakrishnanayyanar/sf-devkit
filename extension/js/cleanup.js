// Data Cleanup: find duplicate records, pick the record to keep, merge, and mass update. Pure helpers.

export const MERGEABLE = ['Account', 'Contact', 'Lead', 'Case']; // objects Database.merge supports
const ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;
const COMPANY_WORDS = /\b(the|inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|gmbh|pvt|private|pte|sa|ag|bv|group)\b/g;

/** How a field is compared. */
export const MODES = { exact: 'Exact (ignore case and spaces)', company: 'Company name (ignore Inc, LLC, Ltd…)', name: 'Name (ignore punctuation)', email: 'Email', phone: 'Phone (digits only)', domain: 'Email / website domain' };

/** The comparison that fits a field best. Pure. */
export function autoMode(field, objName = '') {
  if (!field) return 'exact';
  if (field.type === 'email') return 'email';
  if (field.type === 'phone') return 'phone';
  if (field.type === 'url') return 'domain';
  if (field.name === 'Name' && objName === 'Account') return 'company';
  if (/^(Name|FirstName|LastName)$/.test(field.name)) return 'name';
  return 'exact';
}

/** The value as compared. Empty string means "blank, don't match on it". Pure. */
export function normalize(value, mode = 'exact') {
  let s = value == null ? '' : String(value).toLowerCase().trim();
  switch (mode) {
    case 'email': return s.replace(/\s+/g, '');
    case 'phone': { const d = s.replace(/\D/g, ''); return d.length >= 7 ? d.slice(-10) : ''; } // last 10 digits: +1 / 0 prefixes match
    case 'domain': {
      const m = s.match(/@([^\s>]+)$/) || s.match(/^(?:[a-z]+:\/\/)?(?:www\.)?([^/:?#\s]+)/);
      return m ? m[1].replace(/^www\./, '') : '';
    }
    case 'company': s = s.replace(/&/g, ' and ').replace(/[.,'’"()]/g, ' ').replace(COMPANY_WORDS, ' '); break;
    case 'name': s = s.replace(/[.,'’"()\-]/g, ' '); break;
    default: break;
  }
  return s.replace(/[^\p{L}\p{N}@.+\- ]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Groups of 2+ records that match on every rule. rules: [{ field, mode }]. Pure. */
export function findDuplicates(records, rules) {
  if (!rules.length) throw new Error('Pick at least one field to match on.');
  const groups = new Map();
  for (const r of records) {
    const parts = rules.map((x) => normalize(r[x.field], x.mode));
    if (parts.some((p) => !p)) continue; // a blank never counts as a match
    const key = parts.join(' | ');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups].filter(([, rs]) => rs.length > 1).map(([key, rs]) => ({ key, records: rs })).sort((a, b) => b.records.length - a.records.length || a.key.localeCompare(b.key));
}

/** Which record of a group to keep. strategy: oldest | newest | filled (most fields filled). Pure. */
export function pickMaster(records, strategy = 'oldest', fields = []) {
  const filled = (r) => fields.filter((f) => r[f] != null && r[f] !== '').length;
  const by = {
    oldest: (a, b) => String(a.CreatedDate).localeCompare(String(b.CreatedDate)),
    newest: (a, b) => String(b.LastModifiedDate).localeCompare(String(a.LastModifiedDate)),
    filled: (a, b) => filled(b) - filled(a) || String(a.CreatedDate).localeCompare(String(b.CreatedDate)),
  }[strategy] || ((a, b) => 0);
  return [...records].sort(by)[0].Id;
}

/** Anonymous Apex that merges each group into its master, 2 records per merge call (the platform limit).
 *  merges: [{ masterId, dupIds }]. Each merge is tried on its own so one failure doesn't stop the rest. Pure. */
export function mergeApex(objName, merges) {
  if (!MERGEABLE.includes(objName)) throw new Error(`Salesforce can only merge ${MERGEABLE.join(', ')} records.`);
  const lines = [`Integer ok = 0, bad = 0;`];
  for (const m of merges) {
    if (!ID.test(m.masterId) || !m.dupIds.every((d) => ID.test(d))) throw new Error('Bad record Id.');
    for (let i = 0; i < m.dupIds.length; i += 2) {
      const ids = m.dupIds.slice(i, i + 2).map((d) => `'${d}'`).join(',');
      lines.push(`try { Database.merge(new ${objName}(Id='${m.masterId}'), new List<Id>{${ids}}); ok++; } catch (Exception e) { bad++; System.debug(LoggingLevel.ERROR, 'SFDK merge ${m.masterId}: ' + e.getMessage()); }`);
    }
  }
  lines.push(`System.debug(LoggingLevel.ERROR, 'SFDK merged ' + ok + ', failed ' + bad);`);
  return lines.join('\n');
}

/** Splits merges into Apex runs that stay under the DML limit (150 per transaction) and URL size. Pure. */
export function mergeBatches(merges, maxCalls = 40) {
  const out = [];
  let cur = [];
  let calls = 0;
  for (const m of merges) {
    const c = Math.ceil(m.dupIds.length / 2);
    if (cur.length && calls + c > maxCalls) { out.push(cur); cur = []; calls = 0; }
    cur.push(m);
    calls += c;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Records for a composite update: one field set to one value, 200 per request. Pure. */
export function updateChunks(objName, ids, field, value, size = 200) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size).map((Id) => ({ attributes: { type: objName }, Id, [field]: value })));
  return out;
}

/** Ways to clean a text value. */
export const CLEANERS = {
  trim: 'Trim spaces at the start and end',
  spaces: 'Trim and collapse double spaces',
  title: 'Title Case (acme ltd → Acme Ltd)',
  upper: 'UPPER CASE',
  lower: 'lower case',
  digits: 'Digits only (phones, ids)',
  nolines: 'Remove line breaks',
};
/** Cleans one value. Pure. */
export function cleanValue(v, how) {
  if (v == null) return v;
  const s = String(v);
  switch (how) {
    case 'trim': return s.trim();
    case 'spaces': return s.replace(/\s+/g, ' ').trim();
    case 'title': return s.toLowerCase().replace(/(^|[\s\-/'(])([a-zà-ÿ])/g, (m, p, c) => p + c.toUpperCase());
    case 'upper': return s.toUpperCase();
    case 'lower': return s.toLowerCase();
    case 'digits': return s.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
    case 'nolines': return s.replace(/\s*[\r\n]+\s*/g, ' ').trim();
    default: return s;
  }
}

/** One aggregate query counting filled values per field (COUNT(field) skips blanks). */
export function fillRateSoql(obj, fields, where = '') {
  return `SELECT COUNT(Id) total, ${fields.map((f, i) => `COUNT(${f}) f${i}`).join(', ')} FROM ${obj}${where ? ` WHERE ${where}` : ''}`;
}
/** Aggregate row -> [{field, filled, total, pct}] sorted emptiest first. Pure. */
export function fillRates(row, fields) {
  const total = Number(row.total ?? row.expr0 ?? 0);
  return fields.map((f, i) => { const filled = Number(row[`f${i}`] || 0); return { field: f, filled, total, pct: total ? Math.round((filled / total) * 1000) / 10 : 0 }; }).sort((a, b) => a.pct - b.pct);
}
