// Pure helpers for: log replay, flow → Apex tests, backup diff.
import { apexValue } from './flowdebug.js';

// ---------- ⏯ Log replay: one step per executed statement, with the variables known at that point ----------
/** -> [{ line, unit, vars: {name: value}, event }] (needs Apex_code FINEST for VARIABLE_ASSIGNMENT). */
export function replaySteps(log, max = 5000) {
  const steps = []; const stack = []; let vars = {};
  for (const l of String(log || '').split('\n')) {
    const p = l.split('|'); const ev = p[1];
    if (ev === 'METHOD_ENTRY' || ev === 'CONSTRUCTOR_ENTRY') { stack.push({ unit: p[p.length - 1], vars }); vars = {}; continue; }
    if (ev === 'CODE_UNIT_STARTED') { stack.push({ unit: p[p.length - 1], vars }); vars = {}; continue; }
    if (ev === 'METHOD_EXIT' || ev === 'CONSTRUCTOR_EXIT' || ev === 'CODE_UNIT_FINISHED') { const s = stack.pop(); vars = s ? s.vars : {}; continue; }
    const line = +(p[2] || '').replace(/\D/g, '');
    if (ev === 'VARIABLE_ASSIGNMENT' && p[3]) { vars = { ...vars, [p[3]]: p.slice(4).join('|').replace(/\|0x[0-9a-f]+$/, '') }; if (steps.length) steps[steps.length - 1].vars = vars; continue; }
    if (/^(STATEMENT_EXECUTE|SOQL_EXECUTE_BEGIN|DML_BEGIN|EXCEPTION_THROWN|USER_DEBUG|FATAL_ERROR)$/.test(ev) && line) {
      steps.push({ line, unit: (stack[stack.length - 1] || {}).unit || 'anonymous', vars, event: ev, detail: ev === 'STATEMENT_EXECUTE' ? '' : p.slice(3).join('|') });
      if (steps.length >= max) break;
    }
  }
  return steps;
}
/** The Apex class name in a unit like "AccSvc.run(String)" or "[EXTERNAL]|01p…|AccSvc.run()" (null for triggers/anonymous). */
export const unitClass = (unit) => ((String(unit).match(/^(\w+)(?:\.\w+)+\(/) || [])[1] || null);

// ---------- 🧪 Flow tests → Apex test class ----------
/** tests: [{name, vals:{var: text}, expect:{var: value}, wantErr}], vars: {inputs:[{name,type,many}], outputs:[…]} */
export function flowApexTest(apiName, tests, vars) {
  const cls = `${apiName.replace(/\W/g, '_')}_FlowTest`.slice(0, 40);
  const meth = (t, i) => `test_${(t.name || `case_${i + 1}`).replace(/\W+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || `case_${i + 1}`}`;
  const body = tests.map((t, i) => {
    const ins = vars.inputs.filter((v) => String(t.vals?.[v.name] ?? '').trim() !== '' && !v.object)
      .map((v) => `        inputs.put('${v.name}', ${apexValue(v.type, t.vals[v.name])});`).join('\n');
    const outs = Object.entries(t.expect || {}).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
      .map(([k, v]) => `        System.assertEquals(${v === null ? 'null' : typeof v === 'string' ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : v}, ${typeof v === 'number' ? `(Decimal) ` : ''}fi.getVariableValue('${k}'), '${k}');`).join('\n');
    return `    @IsTest
    static void ${meth(t, i)}() {
        Map<String, Object> inputs = new Map<String, Object>();
${ins}
        Flow.Interview fi = Flow.Interview.createInterview('${apiName}', inputs);
        Test.startTest();
${t.wantErr ? `        Boolean failed = false;
        try { fi.start(); } catch (Exception e) { failed = true; }
        Test.stopTest();
        System.assert(failed, 'The flow should fail for these inputs');` : `        fi.start();
        Test.stopTest();
${outs || '        // No simple outputs to compare: add your own asserts.'}`}
    }`;
  });
  return `@IsTest
private class ${cls} {
    // Made by SF DevKit from the Flow Debug test cases of ${apiName}.
${body.join('\n\n')}
}
`;
}

// ---------- 📦 Backup diff ----------
/** a, b: Map(name -> text). -> [{name, kind: 'added'|'removed'|'changed'}] */
export function zipDiff(a, b) {
  const out = [];
  for (const [n, t] of b) { if (!a.has(n)) out.push({ name: n, kind: 'added' }); else if (a.get(n) !== t) out.push({ name: n, kind: 'changed' }); }
  for (const n of a.keys()) if (!b.has(n)) out.push({ name: n, kind: 'removed' });
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

/** True when Apex text seems to hold a password, key, token or session id, so it is not kept in history. */
export function looksSecret(text) {
  return /\b(password|passwd|pwd|secret|client_?secret|api_?key|access_?token|token)\b\s*[:=]|\.setPassword\s*\(|Bearer\s+[\w.-]{20,}|\b00D\w{12,15}![\w.]{20,}/i.test(String(text || ''));
}

/** DEPLOYMENT.md for a finished deployment: where, who, when, what and the tests, to keep with the deployed package in Git. Pure. */
export function deployRecordMd(d, { org = '', user = '', zipName = '', git = null } = {}) {
  const det = d.details || {};
  const comps = [].concat(det.componentSuccesses || []).filter((c) => c.fullName && c.componentType && c.fullName !== 'package.xml');
  const rtr = det.runTestResult || {};
  const byType = {};
  for (const c of comps) (byType[c.componentType] ||= []).push(`${c.fullName}${c.created === 'true' || c.created === true ? ' (new)' : ''}`);
  const out = [`# Deployment ${d.id || ''}`, '', `- Org: ${org}`, `- By: ${user}`, `- Started: ${d.startDate || ''}`, `- Completed: ${d.completedDate || ''}`,
    `- Status: ${d.status || ''}`, `- Package: ${zipName}`, `- Test level: ${d.runTestsEnabled === 'true' || d.runTestsEnabled === true ? 'tests run' : 'no tests'} (${d.numberTestsCompleted ?? 0} passed, ${d.numberTestErrors ?? 0} failed)`,
    '', `## Components (${comps.length})`];
  for (const t of Object.keys(byType).sort()) out.push('', `### ${t}`, ...byType[t].sort().map((n) => `- ${n}`));
  if (git) {
    out.push('', '## From Git', `- Repository: ${git.repo}`, `- Branch: ${git.branch}${git.folder ? ` (folder ${git.folder})` : ''}`, `- Commit: ${git.head || ''}`, ...(git.base ? [`- Changes since: ${git.base}`] : []));
    if (git.commits?.length) out.push('', '### What changed', ...git.commits.map((c) => `- ${c.msg} (${String(c.sha).slice(0, 7)}${c.author ? `, ${c.author}` : ''})`));
  }
  const cov = [].concat(rtr.codeCoverage || []).filter((c) => c.name);
  if (cov.length) {
    out.push('', '## Code coverage');
    for (const c of cov) { const n = +c.numLocations || 0; const u = +c.numLocationsNotCovered || 0; out.push(`- ${c.name}: ${n ? Math.round(((n - u) / n) * 100) : 100}%`); }
  }
  return out.join('\n') + '\n';
}

/** ⭐ Review ask: after 5 deploys or 10 queries (doubling, tripling… after each "Later"); never after Rate or "Don't ask". Pure. */
export function reviewStep(s = {}, win) {
  const n = { d: 0, q: 0, next: 1, done: false, ...s };
  if (n.done) return { state: n, ask: false };
  if (win === 'deploy') n.d++; else if (win === 'query') n.q++;
  return { state: n, ask: n.d >= 5 * n.next || n.q >= 10 * n.next };
}
