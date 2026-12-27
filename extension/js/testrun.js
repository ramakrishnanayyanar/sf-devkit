// Test Runner engine: find test classes, run them asynchronously, poll, collect results and coverage.

export const isTestClass = (body) => /@\s*istest\b|\btestmethod\b/i.test(String(body || ''));

/** Test classes of this org (its own code, not managed packages). conn.query(soql) */
export async function findTestClasses(conn) {
  const ns = conn.namespace || '';
  const where = ns ? `(NamespacePrefix = null OR NamespacePrefix = '${ns.replace(/\W/g, '')}')` : 'NamespacePrefix = null';
  const r = await conn.query(`SELECT Id, Name, Body, LastModifiedDate FROM ApexClass WHERE ${where} AND Status = 'Active' ORDER BY Name`);
  return (r.records || []).filter((c) => isTestClass(c.Body)).map((c) => ({ id: c.Id, name: c.Name, methods: (String(c.Body).match(/(@\s*istest[^\n]*\n\s*)?(?:public\s+|private\s+|global\s+)?static\s+(?:testmethod\s+)?void\s+\w+\s*\(/gi) || []).length, modified: c.LastModifiedDate }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DONE = new Set(['Completed', 'Failed', 'Aborted']);

/** Starts an async run. -> job id */
// methods: run only these test methods of the one class in classIds.
export async function startRun(conn, classIds, methods) {
  const body = methods && methods.length ? { tests: [{ classId: classIds[0], testMethods: methods }] } : { classids: classIds.join(',') };
  const id = await conn.tooling('/runTestsAsynchronous/', { method: 'POST', body });
  return String(id).replace(/"/g, '');
}

/** Polls until every class in the job is done. onProgress({done, total, items}) */
export async function waitForRun(conn, jobId, { onProgress = () => {}, shouldStop = () => false, pollMs = 2500, maxPolls = 720 } = {}) {
  let items = [];
  for (let i = 0; i < maxPolls; i++) {
    const r = await conn.query(`SELECT Id, Status, ExtendedStatus, ApexClassId, ApexClass.Name FROM ApexTestQueueItem WHERE ParentJobId = '${jobId}'`);
    items = r.records || [];
    const done = items.filter((x) => DONE.has(x.Status)).length;
    onProgress({ done, total: items.length, items });
    if (items.length && done === items.length) break;
    if (shouldStop()) break;
    await sleep(pollMs);
  }
  return items;
}

export async function abortRun(conn, items) {
  const open = items.filter((x) => !DONE.has(x.Status));
  for (let i = 0; i < open.length; i += 200) {
    await conn.rest('/composite/sobjects', { method: 'PATCH', body: { allOrNone: false, records: open.slice(i, i + 200).map((x) => ({ attributes: { type: 'ApexTestQueueItem' }, Id: x.Id, Status: 'Aborted' })) } });
  }
  return open.length;
}

export async function fetchResults(conn, jobId) {
  const r = await conn.query(`SELECT Id, Outcome, MethodName, Message, StackTrace, RunTime, ApexClassId, ApexClass.Name FROM ApexTestResult WHERE AsyncApexJobId = '${jobId}' ORDER BY ApexClass.Name, MethodName`);
  return (r.records || []).map((x) => ({ cls: x.ApexClass ? x.ApexClass.Name : x.ApexClassId, classId: x.ApexClassId, method: x.MethodName, outcome: x.Outcome, message: x.Message || '', stack: x.StackTrace || '', ms: x.RunTime || 0 }));
}

/** {passed, failed, skipped, total, ms, byClass:[{cls, passed, failed, ms}]} */
export function summarize(results) {
  const by = new Map();
  let passed = 0; let failed = 0; let skipped = 0; let ms = 0;
  for (const r of results) {
    const c = by.get(r.cls) || { cls: r.cls, classId: r.classId, passed: 0, failed: 0, ms: 0 };
    if (r.outcome === 'Pass') { passed++; c.passed++; } else if (r.outcome === 'Fail' || r.outcome === 'CompileFail') { failed++; c.failed++; } else skipped++;
    c.ms += r.ms; ms += r.ms;
    by.set(r.cls, c);
  }
  return { passed, failed, skipped, total: results.length, ms, byClass: [...by.values()].sort((a, b) => b.failed - a.failed || a.cls.localeCompare(b.cls)) };
}

/** Merges ApexCodeCoverage rows (one per test method and class) into one row per class. Pure.
 *  Lines covered by any test count as covered. */
export function mergeCoverage(records) {
  const by = new Map();
  for (const r of records || []) {
    const id = r.ApexClassOrTriggerId;
    const c = by.get(id) || { id, name: r.ApexClassOrTrigger?.Name || id, cov: new Set(), unc: new Set(), maxCov: 0, maxUnc: 0, lines: !!r.Coverage };
    if (r.Coverage) { (r.Coverage.coveredLines || []).forEach((l) => c.cov.add(l)); (r.Coverage.uncoveredLines || []).forEach((l) => c.unc.add(l)); }
    c.maxCov = Math.max(c.maxCov, r.NumLinesCovered || 0);
    c.maxUnc = Math.max(c.maxUnc, (r.NumLinesCovered || 0) + (r.NumLinesUncovered || 0));
    by.set(id, c);
  }
  return [...by.values()].map((c) => {
    let covered; let total;
    if (c.lines) { for (const l of c.cov) c.unc.delete(l); covered = c.cov.size; total = c.cov.size + c.unc.size; } else { covered = c.maxCov; total = c.maxUnc; }
    return { id: c.id, name: c.name, covered, uncovered: total - covered, total, pct: total ? Math.round((covered / total) * 100) : null };
  }).sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || a.name.localeCompare(b.name));
}

/** Coverage produced by the given test classes, plus each class's org-wide coverage from all tests. */
export async function runCoverage(conn, testClassIds) {
  const ids = (testClassIds || []).filter((x) => /^01p[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(x));
  if (!ids.length) return [];
  const where = `ApexTestClassId IN (${ids.map((x) => `'${x}'`).join(',')})`;
  let r;
  try { r = await conn.query(`SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered, Coverage FROM ApexCodeCoverage WHERE ${where}`, { tooling: true }); } catch (e) { r = await conn.query(`SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverage WHERE ${where}`, { tooling: true }); }
  const rows = mergeCoverage(r.records);
  const covIds = rows.map((x) => x.id).filter((x) => /^01[pq][a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(x));
  if (covIds.length) {
    try {
      const a = await conn.query(`SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId IN (${covIds.map((x) => `'${x}'`).join(',')})`, { tooling: true });
      const m = new Map(a.records.map((x) => [x.ApexClassOrTriggerId, x]));
      for (const row of rows) { const x = m.get(row.id); const t = x ? (x.NumLinesCovered || 0) + (x.NumLinesUncovered || 0) : 0; row.orgPct = t ? Math.round(((x.NumLinesCovered || 0) / t) * 100) : null; }
    } catch (e) { /* org-wide column stays empty */ }
  }
  return rows;
}

/** Line coverage of one class/trigger: {covered:Set, uncovered:Set, pct} or null */
export async function lineCoverage(conn, id) {
  const r = await conn.query(`SELECT Coverage, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${id}'`, { tooling: true });
  const rec = (r.records || [])[0];
  if (!rec || !rec.Coverage) return null;
  const covered = new Set(rec.Coverage.coveredLines || []);
  const uncovered = new Set(rec.Coverage.uncoveredLines || []);
  const total = covered.size + uncovered.size;
  return { covered, uncovered, pct: total ? Math.round((covered.size / total) * 100) : null };
}

/** Test classes for code changed in the last `days` days: tests that covered it before, tests named after it, and changed tests.
 *  -> {ids:Set, changed:[{id,name}], noTests:[name]} */
export async function testsForChanged(conn, days, testClasses) {
  const ns = conn.namespace ? `(NamespacePrefix = null OR NamespacePrefix = '${conn.namespace.replace(/\W/g, '')}')` : 'NamespacePrefix = null';
  const d = Math.max(1, Math.min(365, +days || 7));
  const [cls, trg] = await Promise.all([
    conn.query(`SELECT Id, Name FROM ApexClass WHERE ${ns} AND LastModifiedDate = LAST_N_DAYS:${d}`),
    conn.query(`SELECT Id, Name FROM ApexTrigger WHERE ${ns} AND LastModifiedDate = LAST_N_DAYS:${d}`),
  ]);
  const testIds = new Set(testClasses.map((t) => t.id));
  const changed = [...cls.records, ...trg.records].map((r) => ({ id: r.Id, name: r.Name }));
  const ids = new Set(changed.filter((c) => testIds.has(c.id)).map((c) => c.id));
  const code = changed.filter((c) => !testIds.has(c.id));
  const covered = new Map(); // code id -> test ids
  for (let i = 0; i < code.length; i += 200) {
    const r = await conn.query(`SELECT ApexTestClassId, ApexClassOrTriggerId FROM ApexCodeCoverage WHERE ApexClassOrTriggerId IN ('${code.slice(i, i + 200).map((c) => c.id).join("','")}')`, { tooling: true }).catch(() => ({ records: [] }));
    for (const x of r.records) (covered.get(x.ApexClassOrTriggerId) || covered.set(x.ApexClassOrTriggerId, new Set()).get(x.ApexClassOrTriggerId)).add(x.ApexTestClassId);
  }
  const noTests = [];
  for (const c of code) {
    const byName = testClasses.filter((t) => t.name.toLowerCase().replace(/_?tests?$|^tests?_?/i, '') === c.name.toLowerCase());
    const found = [...(covered.get(c.id) || []), ...byName.map((t) => t.id)].filter((id) => testIds.has(id));
    found.forEach((id) => ids.add(id));
    if (!found.length) noTests.push(c.name);
  }
  return { ids, changed, noTests };
}

/** Keeps the last `keep` outcomes per test method; returns {hist, flaky:[{test, passes, runs}]}. */
export function updateTestHistory(hist, results, keep = 10) {
  const out = { ...(hist || {}) };
  for (const r of results) {
    if (r.outcome === 'Skip') continue;
    const k = `${r.cls}.${r.method}`;
    out[k] = [...(out[k] || []), r.outcome === 'Pass' ? 'P' : 'F'].slice(-keep);
  }
  const flaky = Object.entries(out).filter(([, h]) => h.includes('P') && h.includes('F')).map(([test, h]) => ({ test, passes: h.filter((x) => x === 'P').length, runs: h.length, last: h.join('') }));
  return { hist: out, flaky };
}

/** Test method names in a test class: methods marked @isTest or testMethod (comments ignored). */
export function testMethods(text) {
  const src = String(text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const out = [];
  const re = /(@istest\b(?:\s*\([^)]*\))?|\btestmethod\b)[\s\w]*?\bvoid\s+(\w+)\s*\(/gi;
  for (let m; (m = re.exec(src));) if (!out.includes(m[2])) out.push(m[2]);
  return out;
}
