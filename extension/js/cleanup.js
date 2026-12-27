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

// ---------- Custom objects: no Database.merge, so move child lookups to the kept record, then delete the duplicates ----------
export const canMerge = (name) => MERGEABLE.includes(name) || /__c$/.test(name);
const NO_REPARENT = /^(Attachment|ContentDocumentLink|Note|EntitySubscription|FeedItem|ProcessInstance|TopicAssignment|DuplicateRecordItem|EmailMessage)$/;

/** Child lookup fields that can be moved to another parent: [{ child, field }]. Pure. */
export function reparentRels(desc, max = 40) {
  const seen = new Set();
  return (desc.childRelationships || []).filter((r) => r.field && /^\w+$/.test(r.childSObject) && /^\w+$/.test(r.field) && !NO_REPARENT.test(r.childSObject) && !/(History|Share|Feed|ChangeEvent)$/.test(r.childSObject))
    .filter((r) => { const k = `${r.childSObject}.${r.field}`; return !seen.has(k) && seen.add(k); }).slice(0, max).map((r) => ({ child: r.childSObject, field: r.field }));
}

/** Anonymous Apex for one batch: all child lookups move, then the duplicates are deleted. All or nothing:
 *  if any move or the delete fails, the batch is rolled back so no child record is lost by a cascade delete. Pure. */
export function customMergeApex(objName, merges, rels) {
  if (!/^\w+__c$/.test(objName)) throw new Error('Only custom objects use this merge.');
  const pairs = [];
  for (const m of merges) {
    if (!ID.test(m.masterId) || !m.dupIds.every((d) => ID.test(d))) throw new Error('Bad record Id.');
    m.dupIds.forEach((d) => pairs.push(`'${d}' => '${m.masterId}'`));
  }
  const lines = [`Map<Id, Id> keep = new Map<Id, Id>{${pairs.join(', ')}};`, 'Set<Id> dups = keep.keySet();', 'Savepoint sp = Database.setSavepoint();', 'try {'];
  for (const r of rels) lines.push(`  { List<SObject> rows = Database.query('SELECT Id, ${r.field} FROM ${r.child} WHERE ${r.field} IN :dups'); for (SObject x : rows) x.put('${r.field}', keep.get((Id) x.get('${r.field}'))); if (!rows.isEmpty()) update rows; }`);
  lines.push(`  delete [SELECT Id FROM ${objName} WHERE Id IN :dups];`, `  System.debug(LoggingLevel.ERROR, 'SFDK merged ' + dups.size());`,
    '} catch (Exception e) { Database.rollback(sp); System.debug(LoggingLevel.ERROR, \'SFDK merge failed: \' + e.getMessage()); throw e; }');
  return lines.join('\n');
}

// ---------- Related (child) records of duplicates: shown per record, and they move to the kept record on merge ----------
const SKIP_REL = /(History|Histories|Share|Shares|Feed|Feeds|ChangeEvent|Tags|ActivityHistories|OpenActivities|CombinedAttachments|AttachedContentDocuments|ProcessInstances|ProcessSteps|RecordActions|TopicAssignments|FeedSubscriptionsForEntity|Personas|EmailMessages|LookedUpFromActivities|DuplicateRecordItems)$/;
const FIRST = ['Contacts', 'Opportunities', 'Cases', 'Tasks', 'Events', 'Contracts', 'Orders', 'Assets', 'Notes', 'Attachments', 'ContentDocumentLinks', 'OpportunityContactRoles', 'CaseComments', 'CampaignMembers'];

/** Up to 15 child relationships worth showing for a merge (common standard ones first, then custom). Pure. */
export function childRels(desc, max = 15) {
  const rels = (desc.childRelationships || []).filter((r) => r.relationshipName && !r.deprecatedAndHidden && !SKIP_REL.test(r.relationshipName));
  const rank = (r) => { const i = FIRST.indexOf(r.relationshipName); return i >= 0 ? i : r.relationshipName.endsWith('__r') ? 50 : 100; };
  return [...new Map(rels.map((r) => [r.relationshipName, r])).values()].sort((a, b) => rank(a) - rank(b) || a.relationshipName.localeCompare(b.relationshipName)).slice(0, max)
    .map((r) => ({ name: r.relationshipName, label: r.relationshipName.replace(/__r$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ') }));
}

/** SOQL reading child records per parent (counted from each subquery, capped at 200). Pure. */
export const childCountSoql = (obj, rels, ids) => `SELECT Id, ${rels.map((r) => `(SELECT Id FROM ${r.name} LIMIT 200)`).join(', ')} FROM ${obj} WHERE Id IN (${ids.map((i) => `'${i}'`).join(',')})`;

/** { recordId: { label: count } } from childCountSoql rows; empty relationships left out. Pure. */
export function childCounts(rows, rels) {
  const out = {};
  for (const r of rows) {
    const m = {};
    for (const rel of rels) { const n = r[rel.name]?.totalSize ?? r[rel.name]?.records?.length ?? 0; if (n) m[rel.label] = n; }
    out[r.Id] = m;
  }
  return out;
}

/** "3 Contacts · 1 Opportunities" (200 means 200+). Pure. */
export const kidsText = (m = {}) => Object.entries(m).map(([l, n]) => `${n >= 200 ? '200+' : n} ${l}`).join(' · ');
