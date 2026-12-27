// Automation Control: list and switch on/off validation rules, record-triggered flows and Apex triggers per object.
import { writeZip, buildPackageXml } from './zip.js';

const q = (list) => list.map((s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const xe = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

/** -> items [{kind:'vr'|'flow'|'trigger', id, object, name, active, ...}] for the given object API names. */
export async function loadAutomation(conn, objects) {
  if (!objects.length) return [];
  // Custom objects are referenced by their EntityDefinition DurableId (01I…) in flows and triggers.
  const ents = (await conn.query(`SELECT QualifiedApiName, DurableId FROM EntityDefinition WHERE QualifiedApiName IN (${q(objects)})`)).records;
  const byKey = new Map(ents.flatMap((e) => [[e.DurableId, e.QualifiedApiName], [e.QualifiedApiName, e.QualifiedApiName]]));
  const keys = [...byKey.keys()];
  const [vr, fl, tr] = await Promise.all([
    conn.query(`SELECT Id, ValidationName, Active, Description, ErrorMessage, EntityDefinition.QualifiedApiName FROM ValidationRule WHERE EntityDefinition.QualifiedApiName IN (${q(objects)})`, { tooling: true }),
    conn.query(`SELECT DurableId, ApiName, Label, ProcessType, TriggerType, TriggerObjectOrEventId, IsActive, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE TriggerObjectOrEventId IN (${q(keys)})`),
    conn.query(`SELECT Id, Name, Status, TableEnumOrId, ApiVersion, NamespacePrefix, UsageBeforeInsert, UsageBeforeUpdate, UsageBeforeDelete, UsageAfterInsert, UsageAfterUpdate, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE TableEnumOrId IN (${q(keys)})`, { tooling: true }),
  ]);
  const verIds = fl.records.flatMap((f) => [f.ActiveVersionId, f.LatestVersionId]).filter(Boolean);
  const vers = verIds.length ? (await conn.query(`SELECT Id, VersionNumber FROM Flow WHERE Id IN (${q([...new Set(verIds)])})`, { tooling: true })).records : [];
  const vnum = new Map(vers.map((v) => [v.Id, v.VersionNumber]));
  return [
    ...vr.records.map((r) => ({ kind: 'vr', id: r.Id, object: r.EntityDefinition?.QualifiedApiName, name: r.ValidationName, active: r.Active, note: r.ErrorMessage || r.Description || '' })),
    ...fl.records.map((r) => ({ kind: 'flow', id: r.DurableId, object: byKey.get(r.TriggerObjectOrEventId) || r.TriggerObjectOrEventId, name: r.ApiName, active: r.IsActive, note: `${r.Label} · ${r.TriggerType || r.ProcessType}`, triggerType: r.TriggerType, version: vnum.get(r.ActiveVersionId) || 0, latest: vnum.get(r.LatestVersionId) || 0 })),
    ...tr.records.map((r) => ({ kind: 'trigger', id: r.Id, object: byKey.get(r.TableEnumOrId) || r.TableEnumOrId, name: r.NamespacePrefix ? `${r.NamespacePrefix}__${r.Name}` : r.Name, active: r.Status === 'Active', managed: !!r.NamespacePrefix, apiVersion: r.ApiVersion, note: '', before: !!(r.UsageBeforeInsert || r.UsageBeforeUpdate || r.UsageBeforeDelete), after: !!(r.UsageAfterInsert || r.UsageAfterUpdate || r.UsageAfterDelete || r.UsageAfterUndelete), events: ['BeforeInsert', 'BeforeUpdate', 'BeforeDelete', 'AfterInsert', 'AfterUpdate', 'AfterDelete', 'AfterUndelete'].filter((k) => r[`Usage${k}`]).join(', ') })),
  ].sort((a, b) => a.object.localeCompare(b.object) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** Items whose wanted state differs from now -> changes [{kind,id,name,object,from,to,version,latest}]. */
export function planChanges(items, wanted) {
  return items.filter((i) => wanted.has(i.id) && wanted.get(i.id) !== i.active)
    .map((i) => ({ kind: i.kind, id: i.id, name: i.name, object: i.object, from: i.active, to: wanted.get(i.id), version: i.version, latest: i.latest, apiVersion: i.apiVersion }));
}

/** Changes that undo a saved batch (each one back to its old state). */
export const reverseChanges = (changes) => changes.map((c) => ({ ...c, from: c.to, to: c.from }));

/** Deploy package for changed Apex: classes [{name, body, apiVersion}] and triggers [{name, body, apiVersion, active}]. Pure. */
export function apexPackage(classes, triggers, apiVersion) {
  const meta = (tag, v, status) => `<?xml version="1.0" encoding="UTF-8"?>\n<${tag} xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>${xe(Number(v || apiVersion).toFixed(1))}</apiVersion>\n    <status>${status}</status>\n</${tag}>\n`;
  const files = [
    ...classes.flatMap((c) => [{ name: `classes/${c.name}.cls`, data: c.body }, { name: `classes/${c.name}.cls-meta.xml`, data: meta('ApexClass', c.apiVersion, 'Active') }]),
    ...triggers.flatMap((t) => [{ name: `triggers/${t.name}.trigger`, data: t.body }, { name: `triggers/${t.name}.trigger-meta.xml`, data: meta('ApexTrigger', t.apiVersion, t.active === false ? 'Inactive' : 'Active') }]),
  ];
  const types = {};
  if (classes.length) types.ApexClass = classes.map((c) => c.name);
  if (triggers.length) types.ApexTrigger = triggers.map((t) => t.name);
  files.push({ name: 'package.xml', data: buildPackageXml(types, apiVersion) });
  return files;
}

/** Metadata deploy package that sets trigger status. triggers: [{name, body, apiVersion, active}] */
export function triggerPackage(triggers, apiVersion) {
  const files = triggers.flatMap((t) => [
    { name: `triggers/${t.name}.trigger`, data: t.body },
    { name: `triggers/${t.name}.trigger-meta.xml`, data: `<?xml version="1.0" encoding="UTF-8"?>\n<ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>${xe(Number(t.apiVersion).toFixed(1))}</apiVersion>\n    <status>${t.active ? 'Active' : 'Inactive'}</status>\n</ApexTrigger>\n` },
  ]);
  files.push({ name: 'package.xml', data: buildPackageXml({ ApexTrigger: triggers.map((t) => t.name) }, apiVersion) });
  return files;
}

/** Deploys files (package.xml included) and waits. -> {status, failures: Map(fullName -> problem)} */
export async function deployFiles(conn, files, { onStatus = () => {}, checkOnly = false, name = 'deploy.zip' } = {}) {
  const blob = writeZip(files);
  const file = typeof File !== 'undefined' ? new File([blob], name, { type: 'application/zip' }) : Object.assign(blob, { name });
  const { id } = await conn.deployZip(file, { singlePackage: true, rollbackOnError: true, checkOnly, ignoreWarnings: true });
  let d = {};
  for (let t = 0; t < 600000; t += 2000) {
    d = (await conn.deployDetail(id)).deployResult || {};
    onStatus(`Deploying: ${d.status || 'Pending'}`);
    if (/^(Succeeded|SucceededPartial|Failed|Canceled)$/.test(d.status || '')) break;
    await sleep(2000);
  }
  return { id, status: d.status || 'Timed out', failures: new Map([].concat(d.details?.componentFailures || []).map((f) => [String(f.fullName), f.problem])) };
}

/** Applies changes. -> [{...change, ok, error}] */
export async function applyChanges(conn, changes, { onStatus = () => {} } = {}) {
  const out = [];
  for (const c of changes.filter((x) => x.kind !== 'trigger')) {
    onStatus(`${c.to ? 'Turning on' : 'Turning off'} ${c.name}…`);
    try {
      if (c.kind === 'vr') {
        const cur = await conn.tooling(`/sobjects/ValidationRule/${c.id}`);
        await conn.tooling(`/sobjects/ValidationRule/${c.id}`, { method: 'PATCH', body: { Metadata: { ...cur.Metadata, active: c.to } } });
      } else {
        // Turning on uses the version that was active before (kept in the change), else the latest version.
        const n = c.to ? (c.version || c.latest) : 0;
        await conn.tooling(`/sobjects/FlowDefinition/${c.id}`, { method: 'PATCH', body: { Metadata: { activeVersionNumber: n } } });
      }
      out.push({ ...c, ok: true });
    } catch (e) { out.push({ ...c, ok: false, error: e.message }); }
  }
  const trig = changes.filter((x) => x.kind === 'trigger');
  if (trig.length) {
    try {
      const bodies = (await conn.query(`SELECT Id, Name, Body, ApiVersion FROM ApexTrigger WHERE Id IN (${q(trig.map((t) => t.id))})`, { tooling: true })).records;
      const byId = new Map(bodies.map((b) => [b.Id, b]));
      const files = triggerPackage(trig.map((t) => ({ name: byId.get(t.id).Name, body: byId.get(t.id).Body, apiVersion: byId.get(t.id).ApiVersion, active: t.to })), conn.apiVersion);
      const { status, failures: fails } = await deployFiles(conn, files, { onStatus, name: 'triggers.zip' });
      const d = { status };
      for (const c of trig) {
        const name = byId.get(c.id).Name;
        const ok = d.status === 'Succeeded' || (d.status === 'SucceededPartial' && !fails.has(name));
        out.push({ ...c, ok, error: ok ? '' : fails.get(name) || [...fails.values()][0] || `Deploy ${d.status || 'did not finish in 10 minutes'}` });
      }
    } catch (e) { trig.forEach((c) => out.push({ ...c, ok: false, error: e.message })); }
  }
  return out;
}

/** Duplicate and assignment rules, which also run on save. -> [{kind, object, name, active}] */
export async function loadSaveRules(conn, objects) {
  const [dup, asg] = await Promise.all([
    conn.query(`SELECT DeveloperName, IsActive, SobjectType FROM DuplicateRule WHERE SobjectType IN (${q(objects)})`).catch(() => ({ records: [] })),
    conn.query(`SELECT Name, Active, SobjectType FROM AssignmentRule WHERE SobjectType IN (${q(objects)})`).catch(() => ({ records: [] })),
  ]);
  return [...dup.records.map((r) => ({ kind: 'dup', object: r.SobjectType, name: r.DeveloperName, active: r.IsActive })),
    ...asg.records.map((r) => ({ kind: 'assign', object: r.SobjectType, name: r.Name, active: r.Active }))];
}

/** Salesforce order of execution for one object, filled with what this org has. */
export function saveOrder(object, items, rules = []) {
  const on = (i) => i.object === object;
  const flows = (t) => items.filter((i) => on(i) && i.kind === 'flow' && i.triggerType === t);
  const step = (title, list = [], note = '') => ({ title, note, items: list });
  return [
    step('System validation', [], 'Required fields, field formats and lengths (from the browser or API).'),
    step('Before-save flows', flows('RecordBeforeSave'), 'Fast field updates on the same record.'),
    step('Before triggers', items.filter((i) => on(i) && i.kind === 'trigger' && i.before)),
    step('Validation rules', items.filter((i) => on(i) && i.kind === 'vr')),
    step('Duplicate rules', rules.filter((r) => r.object === object && r.kind === 'dup')),
    step('Record saved (not yet committed)'),
    step('After triggers', items.filter((i) => on(i) && i.kind === 'trigger' && i.after)),
    step('Assignment rules', rules.filter((r) => r.object === object && r.kind === 'assign'), 'Lead and Case only.'),
    step('Auto-response, workflow and escalation rules', [], 'Workflow rules are retired; check Setup if your org still has some.'),
    step('After-save flows', flows('RecordAfterSave')),
    step('Entitlement rules, roll-up summaries, parent record updates, sharing'),
    step('Commit', [], 'Then async work: after-save flow async paths, @future, queueables, emails.'),
    ...(flows('RecordBeforeDelete').length ? [step('Before-delete flows', flows('RecordBeforeDelete'), 'Run when a record is deleted.')] : []),
  ];
}
