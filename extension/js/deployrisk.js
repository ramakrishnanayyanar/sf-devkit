// Deploy risk summary (DEP-1). Pure: takes analyzeDeployZip() output plus the chosen options,
// returns plain-language warnings shown before Validate / Deploy. Tested in Node.

/** Likely test class names for an Apex class or trigger. */
function testNamesFor(name) {
  const n = name.toLowerCase();
  return [`${n}test`, `${n}_test`, `test${n}`, `test_${n}`, `${n}tests`, `${n}_tests`];
}

/**
 * @param info  { counts, testClasses, normalClasses, triggers, hasDestructive }
 * @param opts  { prod, testLevel, runTests: string[] }
 * @returns [{ severity: 'high'|'medium'|'low', text }]
 */
export function deployRisks(info, { prod = false, testLevel = '', runTests = [] } = {}) {
  const out = [];
  const add = (severity, text) => out.push({ severity, text });
  const c = info.counts || {};
  const apex = (info.normalClasses || []).length + (info.triggers || []).length;
  const total = Object.values(c).reduce((a, b) => a + b, 0);

  if (info.hasDestructive) add(prod ? 'high' : 'medium', `This zip deletes components (destructiveChanges)${prod ? ' in PRODUCTION' : ''}. Deleted fields lose their data, and the recycle bin does not bring back metadata.`);
  if (prod && testLevel === 'NoTestRun') add('high', 'Production deployments cannot skip tests. Choose a test level.');
  if (prod && apex && testLevel === 'RunSpecifiedTests' && !runTests.length) add('high', 'This zip has Apex but no test classes are listed. Production needs tests that cover each class and trigger to at least 75%.');
  if (testLevel === 'RunSpecifiedTests' && apex) {
    const listed = new Set(runTests.map((t) => t.toLowerCase()));
    const zipTests = new Set((info.testClasses || []).map((t) => t.toLowerCase()));
    const uncovered = [...(info.normalClasses || []), ...(info.triggers || [])].filter((n) => !testNamesFor(n).some((t) => listed.has(t)));
    if (uncovered.length && runTests.length) add('medium', `No listed test is named after ${uncovered.length} class(es) or trigger(s): ${uncovered.slice(0, 8).join(', ')}${uncovered.length > 8 ? '…' : ''}. Each one still needs 75% coverage from the tests you run.`);
    const missing = runTests.filter((t) => !zipTests.has(t.toLowerCase()));
    if (missing.length && (info.testClasses || []).length) add('low', `${missing.length} listed test class(es) are not in the zip, so the org's current version will run: ${missing.slice(0, 6).join(', ')}.`);
  }
  if (prod && testLevel === 'RunLocalTests' && apex) add('low', 'All local tests will run. In a large org this can take a long time; Run specified tests is faster if you know which tests cover this change.');
  if (c.Profile) add('medium', `${c.Profile} profile(s) included. A profile deploy changes only what is in the file, but it can switch off field, class or page access that the file leaves out for items in the same deployment. Check them before deploying.`);
  if (c.PermissionSet) add('low', `${c.PermissionSet} permission set(s) included. Access listed in the file replaces what is in the org for those items.`);
  if (c.Flow) add('low', `${c.Flow} flow(s) included. Each deploys as a new version; check whether it should be active after the deploy.`);
  if (c.CustomObject) add('low', `${c.CustomObject} object(s) included. Changing a field type or removing picklist values can fail or lose data.`);
  if (c.Settings) add('medium', `${c.Settings} org setting file(s) included. Settings apply to the whole org.`);
  if (c.SharingRules || c.sharingRules) add('medium', 'Sharing rules included. Sharing is recalculated after deploy, which can take time and change who sees records.');
  if (c.Workflow) add('low', 'Workflow rules included. Workflow is being retired; consider moving these to flows.');
  if (total > 500) add('low', `${total} components. Large deployments take longer and are harder to roll back; consider splitting.`);
  if (!total && !info.hasDestructive) add('medium', 'No components found in the zip.');
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/** One number for the whole deploy, 0 (safe) to 100, and its level. Pure. */
export function riskScore(risks) {
  const w = { high: 35, medium: 12, low: 3 };
  const score = Math.min(100, (risks || []).reduce((a, r) => a + (w[r.severity] || 0), 0));
  return { score, level: score >= 35 ? 'high' : score >= 12 ? 'medium' : 'low', label: score >= 35 ? '🔴 High risk' : score >= 12 ? '🟠 Medium risk' : '🟢 Low risk' };
}
