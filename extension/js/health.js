// Org Health Score: collects facts about an org with read-only queries, turns them into checks
// and a score out of 100. evaluate() and score() are pure (tested in Node).

export const CATEGORIES = ['Limits', 'Code', 'Automation', 'Security', 'Users', 'Data'];
const POINTS = { bad: 8, warn: 3, ok: 0, info: 0 };

/** raw: facts gathered by gather(). -> [{id, category, title, status, value, detail, fix}] */
export function evaluate(raw, { currentApi = 62 } = {}) {
  const out = [];
  const add = (c) => out.push(c);
  const pctUsed = (l) => (l && l.Max ? ((l.Max - l.Remaining) / l.Max) * 100 : null);

  // Limits
  if (raw.limits) {
    const watch = { DailyApiRequests: 'Daily API requests', DataStorageMB: 'Data storage', FileStorageMB: 'File storage', DailyAsyncApexExecutions: 'Daily async Apex', DailyBulkV2QueryJobs: 'Daily Bulk queries', SingleEmail: 'Single emails today', HourlyPublishedPlatformEvents: 'Platform events (hour)' };
    for (const [k, label] of Object.entries(watch)) {
      const p = pctUsed(raw.limits[k]);
      if (p == null) continue;
      const st = p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok';
      add({ id: `limit_${k}`, category: 'Limits', title: label, status: st, value: `${Math.round(p)}% used`, detail: `${(raw.limits[k].Max - raw.limits[k].Remaining).toLocaleString()} of ${raw.limits[k].Max.toLocaleString()}`, fix: st === 'ok' ? '' : 'Find what uses it (Org Limits tab) before you hit the limit.' });
    }
  }
  // Code
  if (raw.coverage != null) {
    const st = raw.coverage < 75 ? 'bad' : raw.coverage < 85 ? 'warn' : 'ok';
    add({ id: 'coverage', category: 'Code', title: 'Org-wide test coverage', status: st, value: `${raw.coverage}%`, detail: 'Production deploys need at least 75%.', fix: st === 'ok' ? '' : 'Write tests for the least covered classes (Code Coverage tab).' });
  }
  if (raw.apexVersions) {
    const old = raw.apexVersions.filter((c) => +c.ApiVersion < currentApi - 15);
    const st = old.length > 20 ? 'warn' : old.length ? 'info' : 'ok';
    add({ id: 'apex_api', category: 'Code', title: 'Apex on old API versions', status: st, value: `${old.length} of ${raw.apexVersions.length}`, detail: old.slice(0, 8).map((c) => `${c.Name} (v${c.ApiVersion})`).join(', '), fix: old.length ? 'Raise the API version when you next change these classes and re-run their tests.' : '' });
  }
  if (raw.failedJobs != null) {
    const st = raw.failedJobs > 20 ? 'bad' : raw.failedJobs > 0 ? 'warn' : 'ok';
    add({ id: 'failed_jobs', category: 'Code', title: 'Failed async Apex jobs (7 days)', status: st, value: String(raw.failedJobs), detail: raw.failedJobNames || '', fix: raw.failedJobs ? 'Open Setup → Apex Jobs to see the errors.' : '' });
  }
  if (raw.scheduledJobs != null) {
    const st = raw.scheduledJobs >= 90 ? 'bad' : raw.scheduledJobs >= 70 ? 'warn' : 'ok';
    add({ id: 'cron', category: 'Code', title: 'Scheduled Apex jobs', status: st, value: `${raw.scheduledJobs} of 100`, detail: 'Salesforce allows 100 scheduled Apex jobs.', fix: st === 'ok' ? '' : 'Remove jobs that are no longer needed.' });
  }
  // Automation
  if (raw.flows) {
    const pb = raw.flows.filter((f) => f.ProcessType === 'Workflow' && f.IsActive);
    add({ id: 'process_builder', category: 'Automation', title: 'Active Process Builder processes', status: pb.length ? 'warn' : 'ok', value: String(pb.length), detail: pb.slice(0, 8).map((f) => f.Label).join(', '), fix: pb.length ? 'Process Builder is retired; migrate these to Flow (Setup → Migrate to Flow).' : '' });
    const inactive = raw.flows.filter((f) => !f.IsActive);
    add({ id: 'inactive_flows', category: 'Automation', title: 'Inactive flows', status: inactive.length > 30 ? 'info' : 'ok', value: String(inactive.length), detail: 'Old inactive flows make the org harder to understand.', fix: inactive.length > 30 ? 'Delete flows you no longer need.' : '' });
  }
  if (raw.workflowRules != null) {
    add({ id: 'workflow_rules', category: 'Automation', title: 'Workflow rules', status: raw.workflowRules ? 'info' : 'ok', value: String(raw.workflowRules), detail: 'Workflow rules are retired too.', fix: raw.workflowRules ? 'Plan to move them to Flow.' : '' });
  }
  // Security
  if (raw.admins != null && raw.activeUsers) {
    const share = (raw.admins / raw.activeUsers) * 100;
    const st = raw.admins > 10 || (raw.activeUsers >= 20 && share > 10) ? 'bad' : raw.admins > 5 ? 'warn' : 'ok';
    add({ id: 'modify_all', category: 'Security', title: 'Users with Modify All Data', status: st, value: String(raw.admins), detail: `${Math.round(share)}% of active users. ${raw.adminNames || ''}`, fix: st === 'ok' ? '' : 'Give admin rights only to the few people who need them (Access Studio → risky access).' });
  }
  if (raw.viewAll != null) {
    add({ id: 'view_all', category: 'Security', title: 'Users with View All Data', status: raw.viewAll > 15 ? 'warn' : 'ok', value: String(raw.viewAll), detail: '', fix: raw.viewAll > 15 ? 'Review who can see every record.' : '' });
  }
  if (raw.owd) {
    const open = raw.owd.filter((o) => /ReadWrite|ReadWriteTransfer|All/.test(o.InternalSharingModel || ''));
    add({ id: 'owd', category: 'Security', title: 'Objects open to everyone (Public Read/Write)', status: open.length >= 3 ? 'warn' : open.length ? 'info' : 'ok', value: String(open.length), detail: open.map((o) => o.QualifiedApiName).join(', '), fix: open.length ? 'Check these sharing defaults are intended (Setup → Sharing Settings).' : '' });
  }
  if (raw.unassignedPermSets) {
    const n = raw.unassignedPermSets.length;
    add({ id: 'unused_ps', category: 'Security', title: 'Custom permission sets nobody has', status: n > 15 ? 'warn' : n ? 'info' : 'ok', value: String(n), detail: raw.unassignedPermSets.slice(0, 8).join(', '), fix: n ? 'Delete the ones you no longer need (Access Studio).' : '' });
  }
  // Users
  if (raw.staleUsers != null && raw.activeUsers) {
    const st = raw.staleUsers / raw.activeUsers > 0.2 && raw.staleUsers > 3 ? 'warn' : raw.staleUsers ? 'info' : 'ok';
    add({ id: 'stale_users', category: 'Users', title: 'Active users not logged in for 90 days', status: st, value: String(raw.staleUsers), detail: `of ${raw.activeUsers} active users`, fix: raw.staleUsers ? 'Freeze or deactivate them to save licences and reduce risk.' : '' });
  }
  // Data
  if (raw.bigObjects) {
    add({ id: 'record_counts', category: 'Data', title: 'Largest objects', status: 'info', value: raw.bigObjects[0] ? `${raw.bigObjects[0].name}: ${raw.bigObjects[0].count.toLocaleString()}` : '—', detail: raw.bigObjects.slice(0, 6).map((o) => `${o.name} ${o.count.toLocaleString()}`).join(', '), fix: '' });
  }
  for (const s of raw.skipped || []) add({ id: `skip_${s}`, category: 'Data', title: `Could not check: ${s}`, status: 'info', value: '—', detail: 'No permission, or not available in this edition.', fix: '' });
  return out;
}

/** {score, grade, byCategory:{cat:{score, bad, warn}}} */
export function score(checks) {
  let lost = 0;
  const byCategory = {};
  for (const c of CATEGORIES) byCategory[c] = { lost: 0, bad: 0, warn: 0, ok: 0 };
  for (const c of checks) {
    const p = POINTS[c.status] || 0;
    const cat = byCategory[c.category];
    cat.lost += p; cat[c.status] = (cat[c.status] || 0) + 1;
  }
  for (const c of CATEGORIES) { byCategory[c].lost = Math.min(byCategory[c].lost, 25); lost += byCategory[c].lost; byCategory[c].score = Math.max(0, 100 - byCategory[c].lost * 4); }
  const s = Math.max(0, Math.round(100 - lost));
  return { score: s, grade: s >= 90 ? 'A' : s >= 75 ? 'B' : s >= 60 ? 'C' : s >= 40 ? 'D' : 'E', byCategory };
}

/** Gathers the facts with read-only calls; anything that fails is listed in raw.skipped. */
export async function gather(conn, onStatus = () => {}) {
  const raw = { skipped: [] };
  const ns = conn.namespace ? ` OR NamespacePrefix = '${conn.namespace.replace(/\W/g, '')}'` : '';
  const steps = [
    ['limits', async () => { raw.limits = await conn.rest('/limits/'); }],
    ['coverage', async () => { const r = await conn.query('SELECT PercentCovered FROM ApexOrgWideCoverage', { tooling: true }); raw.coverage = r.records[0] ? r.records[0].PercentCovered : null; }],
    ['Apex versions', async () => { raw.apexVersions = (await conn.query(`SELECT Name, ApiVersion FROM ApexClass WHERE NamespacePrefix = null${ns}`)).records; }],
    ['async jobs', async () => { const r = await conn.query("SELECT ApexClass.Name FROM AsyncApexJob WHERE Status = 'Failed' AND CreatedDate = LAST_N_DAYS:7 LIMIT 2000"); raw.failedJobs = r.records.length; raw.failedJobNames = [...new Set(r.records.map((x) => x.ApexClass && x.ApexClass.Name).filter(Boolean))].slice(0, 6).join(', '); }],
    ['scheduled jobs', async () => { raw.scheduledJobs = (await conn.query("SELECT COUNT() FROM CronTrigger WHERE CronJobDetail.JobType = '7' AND State != 'DELETED'")).totalSize; }],
    ['flows', async () => { raw.flows = (await conn.query('SELECT Label, ProcessType, IsActive FROM FlowDefinitionView')).records; }],
    ['workflow rules', async () => { raw.workflowRules = (await conn.query('SELECT COUNT() FROM WorkflowRule', { tooling: true })).totalSize; }],
    ['active users', async () => { raw.activeUsers = (await conn.query("SELECT COUNT() FROM User WHERE IsActive = true AND UserType = 'Standard'")).totalSize; }],
    ['admins', async () => { const r = await conn.query('SELECT AssigneeId, Assignee.Name FROM PermissionSetAssignment WHERE PermissionSet.PermissionsModifyAllData = true AND Assignee.IsActive = true'); const ids = new Map(r.records.map((x) => [x.AssigneeId, x.Assignee && x.Assignee.Name])); raw.admins = ids.size; raw.adminNames = [...ids.values()].slice(0, 6).join(', '); }],
    ['view all', async () => { const r = await conn.query('SELECT AssigneeId FROM PermissionSetAssignment WHERE PermissionSet.PermissionsViewAllData = true AND Assignee.IsActive = true'); raw.viewAll = new Set(r.records.map((x) => x.AssigneeId)).size; }],
    ['sharing defaults', async () => { raw.owd = (await conn.query("SELECT QualifiedApiName, InternalSharingModel FROM EntityDefinition WHERE QualifiedApiName IN ('Account','Contact','Opportunity','Case','Lead','Contract','Order','Quote')")).records; }],
    ['permission sets', async () => { const r = await conn.query('SELECT Label, (SELECT Id FROM Assignments LIMIT 1) FROM PermissionSet WHERE IsOwnedByProfile = false AND IsCustom = true AND Type = \'Regular\''); raw.unassignedPermSets = r.records.filter((x) => !x.Assignments || !x.Assignments.totalSize).map((x) => x.Label); }],
    ['inactive logins', async () => { raw.staleUsers = (await conn.query("SELECT COUNT() FROM User WHERE IsActive = true AND UserType = 'Standard' AND (LastLoginDate < LAST_N_DAYS:90 OR LastLoginDate = null)")).totalSize; }],
    ['record counts', async () => { const r = await conn.rest('/limits/recordCount'); raw.bigObjects = (r.sObjects || []).sort((a, b) => b.count - a.count).slice(0, 10); }],
  ];
  for (const [name, fn] of steps) {
    onStatus(name);
    try { await fn(); } catch (e) { raw.skipped.push(name); }
  }
  return raw;
}
