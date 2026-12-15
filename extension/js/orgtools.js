// Pure helpers for: Apex test factory, privileged access, report cleanup, release notes.

const apexStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const pascal = (s) => String(s).replace(/__c$/i, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** Fields a test record must set: createable, required (not nillable), no default, not boolean. */
export const requiredFields = (fields) => fields.filter((f) => f.createable && f.nillable === false && !f.defaultedOnCreate && f.type !== 'boolean' && !['Id', 'OwnerId'].includes(f.name));

/** Apex value for a field type ('i' is the loop index variable). */
export function sampleValue(f, label) {
  switch (f.type) {
    case 'email': return `'test' + i + '@example.com'`;
    case 'phone': return `'555010' + i`;
    case 'url': return `'https://example.com/' + i`;
    case 'int': case 'double': case 'currency': case 'percent': return '1';
    case 'date': return 'Date.today()';
    case 'datetime': return 'Datetime.now()';
    case 'time': return 'Time.newInstance(9, 0, 0, 0)';
    case 'picklist': case 'multipicklist': { const v = (f.picklistValues || []).find((p) => p.active); return v ? apexStr(v.value) : `'Test'`; }
    case 'textarea': return `'Test ${label}'`;
    default: {
      const max = f.length || 80;
      const base = `Test ${label} `.slice(0, Math.max(1, max - 4));
      return `${apexStr(base)} + i`;
    }
  }
}

/** Apex @isTest factory class. objects: [{name, label, fields}] where the first is the main object; required lookups to others in the list get a parent created first. */
export function apexFactory(objects, className = 'TestDataFactory') {
  const known = new Map(objects.map((o) => [o.name, o]));
  const methods = objects.map((o) => {
    const req = requiredFields(o.fields);
    const lines = []; const params = []; const setup = [];
    for (const f of req) {
      if (f.type === 'reference') {
        const target = (f.referenceTo || []).find((t) => known.has(t) && t !== o.name);
        const p = `${f.name.replace(/__c$/i, '').replace(/Id$/, '')}Id`.replace(/^./, (c) => c.toLowerCase());
        if (target) { setup.push(`        Id ${p}Value = ${p} != null ? ${p} : create${pascal(target)}s(1, true)[0].Id;`); lines.push(`                ${f.name} = ${p}Value`); params.push(`Id ${p}`); } else lines.push(`                ${f.name} = null /* TODO: required lookup to ${(f.referenceTo || []).join('/')} */`);
      } else lines.push(`                ${f.name} = ${sampleValue(f, o.label || o.name)}`);
    }
    const sig = [`Integer count`, ...params, `Boolean doInsert`].join(', ');
    const p = pascal(o.name);
    return `    /** ${count(req)} required field(s) set. Add the fields your tests need. */
    public static List<${o.name}> create${p}s(${sig}) {
${setup.join('\n')}${setup.length ? '\n' : ''}        List<${o.name}> recs = new List<${o.name}>();
        for (Integer i = 0; i < count; i++) {
            recs.add(new ${o.name}(
${lines.join(',\n') || `                /* no required fields */`}
            ));
        }
        if (doInsert) insert recs;
        return recs;
    }`;
  });
  // convenience overloads: create<Obj>s(count, doInsert) for objects whose method takes parent Ids
  const overloads = objects.map((o) => {
    const ps = requiredFields(o.fields).filter((f) => f.type === 'reference' && (f.referenceTo || []).some((t) => known.has(t) && t !== o.name));
    if (!ps.length) return '';
    const p = pascal(o.name);
    return `\n    public static List<${o.name}> create${p}s(Integer count, Boolean doInsert) {\n        return create${p}s(count, ${ps.map(() => 'null').join(', ')}, doInsert);\n    }`;
  }).join('');
  return `@IsTest
public class ${className} {
${methods.join('\n\n')}${overloads}
}
`;
}
const count = (a) => a.length;

/** Powerful permissions worth reviewing, with why. */
export const PRIVILEGED = [
  ['PermissionsModifyAllData', 'Modify All Data', 'Can edit and delete every record and change most setup'],
  ['PermissionsViewAllData', 'View All Data', 'Can read every record, ignoring sharing'],
  ['PermissionsManageUsers', 'Manage Users', 'Can create users, reset passwords, assign profiles and permission sets'],
  ['PermissionsAuthorApex', 'Author Apex', 'Can write and run Apex code (runs as system)'],
  ['PermissionsCustomizeApplication', 'Customize Application', 'Can change objects, fields, page layouts and automation'],
  ['PermissionsViewSetup', 'View Setup and Configuration', 'Can see every setup page'],
  ['PermissionsManageSharing', 'Manage Sharing', 'Can change sharing rules and org-wide defaults'],
  ['PermissionsResetPasswords', 'Reset User Passwords and Unlock Users', 'Can reset other users’ passwords'],
  ['PermissionsExportReport', 'Export Reports', 'Can export report data to files'],
  ['PermissionsApiEnabled', 'API Enabled', 'Can use the API (data loaders, integrations, this extension)'],
];

/** Reports not run since `months` ago (or never). */
export function staleReports(reports, months = 6, now = Date.now()) {
  const cut = now - months * 30.4 * 86400000;
  return reports.filter((r) => !r.LastRunDate || Date.parse(r.LastRunDate) < cut)
    .map((r) => ({ ...r, last: r.LastRunDate ? String(r.LastRunDate).slice(0, 10) : 'Never' }))
    .sort((a, b) => (a.LastRunDate ? Date.parse(a.LastRunDate) : 0) - (b.LastRunDate ? Date.parse(b.LastRunDate) : 0));
}

/** Release notes as Markdown. items: [{type, name, by, created, modified}] in the date range; from/to are YYYY-MM-DD. */
export function releaseNotes(items, from, to, title = 'Release notes') {
  const groups = new Map();
  for (const i of items) (groups.get(i.type) || groups.set(i.type, []).get(i.type)).push(i);
  const isNew = (i) => i.created && String(i.created).slice(0, 10) >= from;
  const people = [...new Set(items.map((i) => i.by).filter(Boolean))].sort();
  const lines = [`# ${title}`, '', `Changes from ${from} to ${to}: ${items.length} component(s)${people.length ? ` by ${people.join(', ')}` : ''}.`, ''];
  for (const [type, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = list.filter(isNew).length;
    lines.push(`## ${type} (${list.length}${n ? `, ${n} new` : ''})`, '');
    for (const i of list.sort((a, b) => String(b.modified).localeCompare(String(a.modified)))) lines.push(`- ${isNew(i) ? '🆕 ' : ''}**${i.name}** — ${isNew(i) ? 'added' : 'changed'} ${String(i.modified).slice(0, 10)}${i.by ? ` by ${i.by}` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}
