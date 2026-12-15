// Test data generator: realistic sample values for a Salesforce object's fields, from its describe.
// Pure functions (no DOM, no network) so they are tested in Node; the tab does the inserting.

const FIRST = ['Priya', 'John', 'Maria', 'Arjun', 'Emma', 'Wei', 'Fatima', 'Lucas', 'Aisha', 'Noah', 'Kavya', 'Olivia', 'Ravi', 'Sofia', 'Daniel', 'Meera'];
const LAST = ['Raman', 'Smith', 'Garcia', 'Kumar', 'Johnson', 'Chen', 'Khan', 'Silva', 'Patel', 'Brown', 'Iyer', 'Miller', 'Nair', 'Rossi', 'Lee', 'Das'];
const COMPANY = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Stark', 'Wayne', 'Hooli', 'Vandelay', 'Soylent', 'Tyrell', 'Cyberdyne', 'Wonka'];
const SUFFIX = ['Corp', 'Ltd', 'Inc', 'Group', 'Systems', 'Labs', 'Partners', 'Holdings'];
const CITY = ['Chennai', 'Austin', 'London', 'Toronto', 'Sydney', 'Bengaluru', 'Chicago', 'Singapore', 'Dublin', 'Denver'];
const STREET = ['Main St', 'Oak Ave', 'Park Rd', 'Lake View', 'Hill St', 'River Rd', 'Market St', 'Temple Rd'];
const TITLE = ['Manager', 'Director', 'Analyst', 'Engineer', 'Consultant', 'Administrator', 'VP Sales', 'Coordinator'];
const WORDS = 'sample test record created by SF DevKit test data generator for sandbox use only quick review follow up'.split(' ');

// Fields the platform fills itself, or that don't make sense to fake.
const SKIP = /^(Id|OwnerId|CreatedById|CreatedDate|LastModifiedById|LastModifiedDate|SystemModstamp|IsDeleted|Jigsaw|JigsawCompanyId|CleanStatus|DandbCompanyId|ConnectionReceivedId|ConnectionSentId|MasterRecordId|PhotoUrl|IndividualId)$/;

/** Is this field required on insert? */
export const isRequired = (f) => f.createable && !f.nillable && !f.defaultedOnCreate && f.type !== 'boolean';

/** The fields to fill: required ones, the name field, and (all=true) every other fillable field. */
export function planFields(describe, { all = false } = {}) {
  const names = new Set(describe.fields.map((f) => f.name));
  return describe.fields.filter((f) => {
    if (!f.createable || f.calculated || f.autoNumber || SKIP.test(f.name)) return false;
    if (['address', 'location', 'base64', 'anyType', 'complexvalue'].includes(f.type)) return false;
    // State & Country picklists: fill the Code picklist, not the text field next to it.
    if (/(Country|State)$/.test(f.name) && names.has(`${f.name}Code`)) return false;
    if (f.name === 'RecordTypeId') return false; // chosen separately from recordTypeInfos
    return all || isRequired(f) || f.nameField;
  });
}

/** Picklist values allowed for a dependent picklist, given the controller's value. validFor is a base64 bitmap. */
export function dependentValues(field, controller, controllerValue) {
  if (!field.dependentPicklist || !controller) return (field.picklistValues || []).filter((p) => p.active);
  const idx = controller.type === 'boolean' ? (controllerValue ? 1 : 0) : (controller.picklistValues || []).findIndex((p) => p.value === controllerValue);
  if (idx < 0) return [];
  return (field.picklistValues || []).filter((p) => {
    if (!p.active || !p.validFor) return false;
    const bytes = typeof atob === 'function' ? atob(p.validFor) : Buffer.from(p.validFor, 'base64').toString('binary');
    return ((bytes.charCodeAt(idx >> 3) || 0) & (0x80 >> (idx % 8))) !== 0;
  });
}

const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length) % arr.length];
const pad = (n) => String(n).padStart(2, '0');
const day = (offset) => { const d = new Date(Date.now() + offset * 86400000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const fit = (s, f) => (f.length ? String(s).slice(0, f.length) : String(s));

/** A sample value for field f in row n. ctx: { prefix, pools: {Object: [ids]}, record (values so far), fields (by name), rnd }. */
export function makeValue(f, n, ctx) {
  const rnd = ctx.rnd || Math.random;
  const pre = ctx.prefix ? `${ctx.prefix} ` : '';
  const uniq = `${n}${Math.floor(rnd() * 1e6).toString(36)}`;
  const nm = f.name.replace(/__c$/, '');
  switch (f.type) {
    case 'boolean': return rnd() < 0.5;
    case 'int': case 'double': case 'currency': case 'percent': {
      const scale = f.scale || 0;
      const max = f.type === 'percent' ? 100 : Math.min(10 ** Math.max(1, (f.precision || 9) - scale) - 1, 1000000);
      const v = Math.round(rnd() * max * 10 ** scale) / 10 ** scale;
      return f.type === 'int' ? Math.round(v) : v;
    }
    case 'date': return day(Math.floor(rnd() * 730) - 365);
    case 'datetime': return new Date(Date.now() + Math.floor((rnd() * 730 - 365) * 86400000)).toISOString();
    case 'time': return `${pad(8 + Math.floor(rnd() * 10))}:${pick(['00', '15', '30', '45'], rnd)}:00.000Z`;
    case 'email': return fit(`${(ctx.prefix || 'test').toLowerCase().replace(/[^a-z0-9]/g, '')}.user${uniq}@example.com`, f);
    case 'phone': return `+1 555 ${String(100 + Math.floor(rnd() * 900))} ${String(1000 + Math.floor(rnd() * 9000))}`;
    case 'url': return fit(`https://example.com/${(ctx.prefix || 'test').toLowerCase()}/${uniq}`, f);
    case 'reference': {
      const pool = (f.referenceTo || []).map((o) => (ctx.pools || {})[o] || []).find((p) => p.length);
      return pool ? pick(pool, rnd) : null;
    }
    case 'picklist': case 'multipicklist': case 'combobox': {
      const ctrl = f.controllerName && ctx.fields ? ctx.fields[f.controllerName] : null;
      const vals = dependentValues(f, ctrl, ctx.record ? ctx.record[f.controllerName] : undefined);
      if (!vals.length) return f.type === 'combobox' ? fit(`${pre}${f.label} ${n}`, f) : null;
      if (f.type !== 'multipicklist') return pick(vals, rnd).value;
      return [...new Set([pick(vals, rnd).value, pick(vals, rnd).value])].join(';');
    }
    case 'textarea': return fit(`${pre}${Array.from({ length: 12 }, () => pick(WORDS, rnd)).join(' ')}.`, f);
    default: break; // string, encryptedstring, id …
  }
  let v;
  if (/^FirstName$/.test(nm)) v = pick(FIRST, rnd);
  else if (/^LastName$/.test(nm)) v = `${pick(LAST, rnd)}${ctx.prefix ? ` ${ctx.prefix}` : ''}`;
  else if (/^(Company|Name)$/.test(nm) && /Account|Lead|Company/.test(ctx.object || '') ) v = `${pre}${pick(COMPANY, rnd)} ${pick(SUFFIX, rnd)} ${n}`;
  else if (/City$/.test(nm)) v = pick(CITY, rnd);
  else if (/Street$/.test(nm)) v = `${10 + Math.floor(rnd() * 990)} ${pick(STREET, rnd)}`;
  else if (/PostalCode$/.test(nm)) v = String(10000 + Math.floor(rnd() * 89999));
  else if (/Country$/.test(nm)) v = pick(['India', 'United States', 'United Kingdom', 'Canada', 'Australia'], rnd);
  else if (/State$/.test(nm)) v = pick(['TN', 'TX', 'CA', 'NY', 'ON'], rnd);
  else if (/^Title$/.test(nm)) v = pick(TITLE, rnd);
  else v = `${pre}${f.label} ${n}`;
  if (f.unique || f.externalId) v = `${v}-${uniq}`;
  return fit(v, f);
}

/** A typed-in fixed value in the field's JSON type. {n} in it becomes the row number. */
export function typed(f, v) {
  if (v === '') return '';
  if (f.type === 'boolean') return /^(true|1|yes|y)$/i.test(v.trim());
  if (['int', 'double', 'currency', 'percent'].includes(f.type)) { const x = Number(v.replace(/[,\s]/g, '')); return Number.isNaN(x) ? v : x; }
  return v;
}

/** n records for the plan. overrides: {field: {mode: 'auto'|'fixed'|'skip', value}}. recordTypes: [ids] to rotate. */
export function makeRecords(describe, plan, count, { prefix = 'TEST', pools = {}, overrides = {}, recordTypes = [], rnd = Math.random } = {}) {
  const fields = Object.fromEntries(describe.fields.map((f) => [f.name, f]));
  // Controllers first, so dependent picklists see their value.
  const inPlan = new Set(plan.map((f) => f.name));
  const depth = (f, seen = 0) => (f.controllerName && inPlan.has(f.controllerName) && seen < 5 ? 1 + depth(fields[f.controllerName], seen + 1) : 0);
  const order = plan.slice().sort((a, b) => depth(a) - depth(b));
  const out = [];
  for (let n = 1; n <= count; n++) {
    const rec = {};
    if (recordTypes.length) rec.RecordTypeId = recordTypes[(n - 1) % recordTypes.length];
    for (const f of order) {
      const o = overrides[f.name] || {};
      if (o.mode === 'skip') continue;
      const v = o.mode === 'fixed' ? typed(f, String(o.value ?? '').replace(/\{n\}/g, n)) : makeValue(f, n, { prefix, pools, record: rec, fields, rnd, object: describe.name });
      if (v !== null && v !== '') rec[f.name] = v;
    }
    out.push(rec);
  }
  return out;
}
