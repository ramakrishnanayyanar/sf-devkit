// Bulk field creation: rows -> CustomField metadata (pure: no DOM, no network).
import { buildPackageXml } from './zip.js';

// What each field type needs: drives the form (only the inputs a type uses, required ones marked) and checkRow.
// kind: num | text | area | bool | select | object.  req: must be filled.  def: value used when empty.
const NUMERIC = [{ key: 'Length', label: 'Total digits', kind: 'num', req: true, def: 18, min: 1, max: 18, hint: 'Digits including decimals (max 18)' },
  { key: 'Decimals', label: 'Decimal places', kind: 'num', def: 0, min: 0, max: 17 }];
const UNIQUE = [{ key: 'Unique', label: 'Unique', kind: 'bool' }, { key: 'ExternalId', label: 'External ID', kind: 'bool' }];
const PICK = [{ key: 'Values', label: 'Values', kind: 'area', req: true, hint: 'One value per line (or separated by ;)' },
  { key: 'Restricted', label: 'Restrict to these values', kind: 'bool', def: 'yes' }, { key: 'Sorted', label: 'Sort A–Z', kind: 'bool' }];
export const TYPE_SPEC = {
  Text: { label: 'Text', required: true, opts: [{ key: 'Length', label: 'Length', kind: 'num', req: true, def: 255, min: 1, max: 255 }, ...UNIQUE, { key: 'Default', label: 'Default value', kind: 'text' }] },
  TextArea: { label: 'Text Area', required: true, opts: [{ key: 'Default', label: 'Default value', kind: 'text' }] },
  LongTextArea: { label: 'Text Area (Long)', opts: [{ key: 'Length', label: 'Length', kind: 'num', req: true, def: 32768, min: 256, max: 131072 }, { key: 'VisibleLines', label: 'Visible lines', kind: 'num', req: true, def: 3, min: 2, max: 50 }] },
  Html: { label: 'Text Area (Rich)', opts: [{ key: 'Length', label: 'Length', kind: 'num', req: true, def: 32768, min: 256, max: 131072 }, { key: 'VisibleLines', label: 'Visible lines', kind: 'num', req: true, def: 10, min: 10, max: 50 }] },
  Number: { label: 'Number', required: true, opts: [...NUMERIC, ...UNIQUE, { key: 'Default', label: 'Default value', kind: 'text', hint: 'A number or a formula' }] },
  Currency: { label: 'Currency', required: true, opts: [...NUMERIC.map((o) => (o.key === 'Decimals' ? { ...o, def: 2 } : o)), { key: 'Default', label: 'Default value', kind: 'text' }] },
  Percent: { label: 'Percent', required: true, opts: [...NUMERIC, { key: 'Default', label: 'Default value', kind: 'text' }] },
  Checkbox: { label: 'Checkbox', opts: [{ key: 'Default', label: 'Default', kind: 'select', options: [['no', 'Unchecked'], ['yes', 'Checked']], def: 'no' }] },
  Date: { label: 'Date', required: true, opts: [{ key: 'Default', label: 'Default value', kind: 'text', hint: 'Formula, e.g. TODAY() + 30' }] },
  DateTime: { label: 'Date/Time', required: true, opts: [{ key: 'Default', label: 'Default value', kind: 'text', hint: 'Formula, e.g. NOW()' }] },
  Email: { label: 'Email', required: true, opts: [...UNIQUE, { key: 'Default', label: 'Default value', kind: 'text' }] },
  Phone: { label: 'Phone', required: true, opts: [{ key: 'Default', label: 'Default value', kind: 'text' }] },
  Url: { label: 'URL', required: true, opts: [{ key: 'Default', label: 'Default value', kind: 'text' }] },
  Picklist: { label: 'Picklist', required: true, opts: [...PICK, { key: 'Default', label: 'First value is the default', kind: 'bool' }] },
  MultiselectPicklist: { label: 'Picklist (Multi-Select)', opts: [...PICK, { key: 'VisibleLines', label: 'Visible lines', kind: 'num', req: true, def: 4, min: 3, max: 10 }] },
  Lookup: { label: 'Lookup Relationship', required: true, opts: [{ key: 'ReferenceTo', label: 'Related to', kind: 'object', req: true, hint: 'Object API name, e.g. Account' },
    { key: 'RelationshipLabel', label: 'Related list label', kind: 'text', hint: 'Shown on the related object (default: the field label)' },
    { key: 'DeleteConstraint', label: 'If the related record is deleted', kind: 'select', options: [['SetNull', 'Clear this field'], ['Restrict', 'Don’t allow the deletion']], def: 'SetNull', hint: 'Required lookups always block the deletion' }] },
  MasterDetail: { label: 'Master-Detail Relationship', opts: [{ key: 'ReferenceTo', label: 'Master (parent) object', kind: 'object', req: true, hint: 'Object API name, e.g. Account. The object must have no records yet, or create a lookup and convert it.' },
    { key: 'RelationshipLabel', label: 'Related list label', kind: 'text', hint: 'Shown on the master object (default: the field label)' },
    { key: 'SecondMaster', label: 'This is the second master-detail on the object', kind: 'bool', hint: 'Junction objects: the first master-detail is the primary one' },
    { key: 'Reparentable', label: 'Allow reparenting', kind: 'bool' },
    { key: 'WriteNeedsRead', label: 'Edit needs only Read access on the master', kind: 'bool', def: 'yes', hint: 'Off = users need Read/Write on the master to add or edit detail records' }] },
  AutoNumber: { label: 'Auto Number', opts: [{ key: 'DisplayFormat', label: 'Display format', kind: 'text', req: true, def: 'A-{0000}', hint: 'Must include {0}, e.g. INV-{YYYY}-{0000}' }, { key: 'ExternalId', label: 'External ID', kind: 'bool' }] },
  Formula: { label: 'Formula', opts: [{ key: 'ReturnType', label: 'Return type', kind: 'select', req: true, def: 'Text', options: ['Text', 'Number', 'Currency', 'Percent', 'Checkbox', 'Date', 'DateTime'].map((t) => [t, t]) },
    { key: 'Formula', label: 'Formula', kind: 'area', req: true, hint: 'e.g. Amount__c * 0.1' },
    { key: 'Decimals', label: 'Decimal places', kind: 'num', def: 2, min: 0, max: 17, hint: 'Number, Currency and Percent results' },
    { key: 'BlankAsZero', label: 'Treat blank fields as zero', kind: 'bool' }] },
};
export const TYPES = Object.keys(TYPE_SPEC);
// The first 11 keep the old order, so rows pasted without a header still line up.
export const COLUMNS = ['Label', 'ApiName', 'Type', 'Length', 'Decimals', 'Values', 'ReferenceTo', 'Required', 'Default', 'HelpText', 'Description',
  'Unique', 'ExternalId', 'VisibleLines', 'Restricted', 'Sorted', 'DeleteConstraint', 'RelationshipLabel', 'DisplayFormat', 'ReturnType', 'Formula', 'BlankAsZero', 'Access', 'SecondMaster', 'Reparentable', 'WriteNeedsRead'];

// "Long Text Area", "Rich text", "Auto number", "Multi-select picklist" -> the type keys above.
const ALIAS = { longtext: 'LongTextArea', textarealong: 'LongTextArea', richtext: 'Html', richtextarea: 'Html', textarearich: 'Html', html: 'Html',
  multiselect: 'MultiselectPicklist', multiselectpicklist: 'MultiselectPicklist', picklistmultiselect: 'MultiselectPicklist', datetime: 'DateTime',
  lookuprelationship: 'Lookup', masterdetail: 'MasterDetail', masterdetailrelationship: 'MasterDetail', md: 'MasterDetail', autonumber: 'AutoNumber', url: 'Url', checkbox: 'Checkbox', boolean: 'Checkbox' };
export function typeOf(t) {
  const k = String(t || 'Text').toLowerCase().replace(/[^a-z]/g, '');
  return TYPES.find((x) => x.toLowerCase() === k) || ALIAS[k] || String(t || '').trim();
}
/** Option value for a row: what was typed, else the type's default. */
export const optValue = (r, o) => (r[o.key] === undefined || r[o.key] === '' ? (o.def ?? '') : r[o.key]);

const xe = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const yes = (v) => /^(true|yes|y|1|x)$/i.test(String(v ?? '').trim());

/** "Annual Revenue (USD)" -> "Annual_Revenue_USD__c" */
export function apiNameOf(label) {
  const base = String(label || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!base) return '';
  const n = (/^[A-Za-z]/.test(base) ? base : `X${base}`).slice(0, 40).replace(/_+$/, '');
  return n ? `${n}__c` : '';
}

/** Rows pasted from Excel/Sheets (tab separated). A first row that names the columns is used as the header. */
export function parsePasted(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  return cellsToRows(lines.map((l) => l.split('\t').map((c) => c.trim())));
}
/** Table cells (from paste, CSV or Excel) -> rows keyed by COLUMNS. */
export function cellsToRows(cells) {
  cells = cells.filter((r) => r.some((c) => String(c ?? '').trim()));
  if (!cells.length) return [];
  const low = COLUMNS.map((c) => c.toLowerCase());
  const key = (c) => String(c ?? '').toLowerCase().replace(/[\s_]+/g, '');
  const head = cells[0].every((c) => !String(c ?? '').trim() || low.includes(key(c))) ? cells.shift().map((c) => COLUMNS[low.indexOf(key(c))]) : COLUMNS;
  return cells.map((r) => {
    const o = Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? '').trim()]).filter(([h]) => h));
    if ('Type' in o) o.Type = typeOf(o.Type);
    return o;
  });
}

const values = (r) => String(r.Values || '').split(/[;\n|]/).map((v) => v.trim()).filter(Boolean);

/** -> error text, or '' when the row can be created. existing: lower-case API names already on the object. */
export function checkRow(r, existing = new Set()) {
  const name = r.ApiName || apiNameOf(r.Label);
  if (!String(r.Label || '').trim()) return 'Label is required';
  if (String(r.Label).length > 40) return 'Label can be at most 40 characters';
  const base = name.replace(/__c$/, '');
  if (!name.endsWith('__c') || !/^[A-Za-z][A-Za-z0-9_]*$/.test(base) || /__/.test(base) || /_$/.test(base)) return 'API name must start with a letter, use letters, numbers and single underscores, and end with __c';
  if (name.length > 43) return 'API name can be at most 40 characters before __c';
  if (existing.has(name.toLowerCase())) return 'A field with this API name already exists';
  const spec = TYPE_SPEC[r.Type];
  if (!spec) return `Type must be one of: ${TYPES.join(', ')}`;
  for (const o of spec.opts) {
    const v = String(optValue(r, o)).trim();
    if (o.req && !v) return `${o.label} is required for ${spec.label}`;
    if (o.kind === 'num' && v !== '') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < o.min || n > o.max) return `${o.label} must be a whole number from ${o.min.toLocaleString()} to ${o.max.toLocaleString()}`;
    }
  }
  if (['Number', 'Currency', 'Percent'].includes(r.Type) && Number(optValue(r, spec.opts[1])) > Number(optValue(r, spec.opts[0]))) return 'Decimal places cannot be more than total digits';
  if (/Picklist/.test(r.Type)) {
    const v = values(r);
    if (new Set(v.map((x) => x.toLowerCase())).size !== v.length) return 'Picklist values must be unique';
    if (v.some((x) => x.length > 255)) return 'Each picklist value can be at most 255 characters';
    if (v.length > 1000) return 'A picklist can have at most 1,000 values';
  }
  if (r.Type === 'AutoNumber' && !/\{0+\}/.test(optValue(r, spec.opts[0]))) return 'Display format must include {0}, e.g. A-{0000}';
  if (yes(r.Required) && !spec.required) return `${spec.label} fields cannot be required`;
  return '';
}

/** <fields> XML for one row. */
export function fieldXml(r) {
  const name = r.ApiName || apiNameOf(r.Label);
  const t = r.Type;
  const spec = TYPE_SPEC[t] || { opts: [] };
  const o = (key) => { const x = spec.opts.find((y) => y.key === key); return x ? String(optValue(r, x)).trim() : String(r[key] ?? '').trim(); };
  const tags = [['fullName', name], ['label', r.Label]];
  if (r.Description) tags.push(['description', r.Description]);
  if (r.HelpText) tags.push(['inlineHelpText', r.HelpText]);
  let extra = '';
  const required = spec.required && yes(r.Required);
  if (required) tags.push(['required', 'true']);
  if (spec.opts.some((x) => x.key === 'ExternalId') && yes(r.ExternalId)) tags.push(['externalId', 'true']);
  if (spec.opts.some((x) => x.key === 'Unique') && yes(r.Unique)) tags.push(['unique', 'true'], ...(t === 'Text' ? [['caseSensitive', 'false']] : []));
  if (t === 'Text') tags.push(['length', o('Length')]);
  if (t === 'LongTextArea' || t === 'Html') tags.push(['length', o('Length')], ['visibleLines', o('VisibleLines')]);
  if (['Number', 'Currency', 'Percent'].includes(t)) tags.push(['precision', o('Length')], ['scale', o('Decimals') || 0]);
  if (t === 'MultiselectPicklist') tags.push(['visibleLines', o('VisibleLines')]);
  if (t === 'Checkbox') tags.push(['defaultValue', yes(o('Default')) ? 'true' : 'false']);
  if (/Picklist/.test(t)) {
    extra = `        <valueSet>\n            <restricted>${yes(o('Restricted')) ? 'true' : 'false'}</restricted>\n            <valueSetDefinition>\n                <sorted>${yes(o('Sorted')) ? 'true' : 'false'}</sorted>\n${values(r).map((v, i) => `                <value>\n                    <fullName>${xe(v)}</fullName>\n                    <default>${i === 0 && t === 'Picklist' && yes(r.Default) ? 'true' : 'false'}</default>\n                    <label>${xe(v)}</label>\n                </value>\n`).join('')}            </valueSetDefinition>\n        </valueSet>\n`;
  }
  if (t === 'Lookup') {
    const rel = name.replace(/__c$/, '');
    // A required lookup cannot be cleared, so Salesforce only allows Restrict for it.
    tags.push(['referenceTo', o('ReferenceTo')], ['relationshipName', rel.slice(0, 40)], ['relationshipLabel', (o('RelationshipLabel') || String(r.Label)).slice(0, 40)], ['deleteConstraint', required ? 'Restrict' : (o('DeleteConstraint') === 'Restrict' ? 'Restrict' : 'SetNull')]);
  }
  if (t === 'MasterDetail') {
    const rel = name.replace(/__c$/, '');
    tags.push(['referenceTo', o('ReferenceTo')], ['relationshipName', rel.slice(0, 40)], ['relationshipLabel', (o('RelationshipLabel') || String(r.Label)).slice(0, 40)],
      ['relationshipOrder', yes(r.SecondMaster) ? 1 : 0], ['reparentableMasterDetail', yes(o('Reparentable')) ? 'true' : 'false'], ['writeRequiresMasterRead', yes(o('WriteNeedsRead')) ? 'true' : 'false']);
  }
  if (t === 'AutoNumber') tags.push(['displayFormat', o('DisplayFormat')]);
  if (t === 'Formula') {
    const rt = o('ReturnType') || 'Text';
    tags.push(['formula', o('Formula')], ['formulaTreatBlanksAs', yes(r.BlankAsZero) ? 'BlankAsZero' : 'BlankAsBlank']);
    if (['Number', 'Currency', 'Percent'].includes(rt)) tags.push(['precision', 18], ['scale', o('Decimals') || 0]);
    tags.push(['type', rt]);
  } else {
    const d = String(r.Default ?? '').trim();
    if (d && !['Checkbox', 'Picklist', 'MultiselectPicklist', 'AutoNumber', 'LongTextArea', 'Html'].includes(t)) tags.push(['defaultValue', /^(Text|TextArea|Email|Phone|Url)$/.test(t) && !/^["']/.test(d) ? `"${d.replace(/"/g, '\\"')}"` : d]);
    tags.push(['type', t]);
  }
  return `    <fields>\n${tags.map(([k, v]) => `        <${k}>${xe(v)}</${k}>\n`).join('')}${extra}    </fields>\n`;
}

/** Salesforce keeps formula and auto number fields read-only: they can be given read access, never edit. */
export const readOnlyType = (r) => ['Formula', 'AutoNumber'].includes(r.Type);
/** Master-detail fields take their access from the master record: Salesforce allows no field permissions on them. */
export const inheritsAccess = (r) => r.Type === 'MasterDetail';

/** <CustomObject> header tags for a new object. o: {label, plural, nameLabel, nameType: 'Text'|'AutoNumber', format, sharing} */
export function objectXml(o) {
  const t = (k, v) => `    <${k}>${xe(v)}</${k}>\n`;
  return t('label', o.label) + t('pluralLabel', o.plural || `${o.label}s`) + t('deploymentStatus', 'Deployed') + t('sharingModel', o.sharing || 'ReadWrite')
    + t('enableReports', 'true') + t('enableActivities', 'true') + t('enableHistory', 'true') + t('enableSearch', 'true')
    + `    <nameField>\n        <label>${xe(o.nameLabel || `${o.label} Name`)}</label>\n        <type>${o.nameType === 'AutoNumber' ? 'AutoNumber' : 'Text'}</type>\n${o.nameType === 'AutoNumber' ? `        <displayFormat>${xe(o.format || 'A-{0000}')}</displayFormat>\n        <startingNumber>1</startingNumber>\n` : ''}    </nameField>\n`;
}

/** Deploy files that add the rows' fields to object (and create the object when newObject is given). */
export function fieldPackage(object, rows, apiVersion, newObject = null) {
  const names = rows.map((r) => `${object}.${r.ApiName || apiNameOf(r.Label)}`);
  const types = { ...(names.length ? { CustomField: names } : {}), ...(newObject ? { CustomObject: [object] } : {}) };
  return [
    { name: `objects/${object}.object`, data: `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">\n${newObject ? objectXml(newObject) : ''}${rows.map(fieldXml).join('')}</CustomObject>\n` },
    { name: 'package.xml', data: buildPackageXml(types, apiVersion) },
  ];
}

/** ObjectPermissions records for a new object. */
export function objectPermissionRecords(object, parentIds, { edit = true } = {}) {
  return parentIds.map((pid) => ({ attributes: { type: 'ObjectPermissions' }, ParentId: pid, SobjectType: object, PermissionsRead: true, PermissionsCreate: edit, PermissionsEdit: edit, PermissionsDelete: edit, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }));
}

/** FieldPermissions records giving the new fields to permission sets / profiles (PermissionSet ids). */
export function fieldPermissionRecords(object, rows, parentIds, { edit = true } = {}) {
  return parentIds.flatMap((pid) => rows.filter((r) => !(yes(r.Required) && TYPE_SPEC[r.Type]?.required) && !inheritsAccess(r)) // required and master-detail fields always get access
    .map((r) => ({ attributes: { type: 'FieldPermissions' }, ParentId: pid, SobjectType: object, Field: `${object}.${r.ApiName || apiNameOf(r.Label)}`, PermissionsRead: true, PermissionsEdit: edit && !readOnlyType(r) })));
}

/** One deploy for the same fields on several existing objects. */
export function fieldsPackage(objects, rows, apiVersion) {
  const files = objects.map((o) => ({ name: `objects/${o}.object`, data: `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">\n${rows.map(fieldXml).join('')}</CustomObject>\n` }));
  const names = objects.flatMap((o) => rows.map((r) => `${o}.${r.ApiName || apiNameOf(r.Label)}`));
  return [...files, { name: 'package.xml', data: buildPackageXml({ CustomField: names }, apiVersion) }];
}

/** How a new field sits on a page layout. */
export const layoutBehavior = (r) => (readOnlyType(r) ? 'Readonly' : (TYPE_SPEC[r.Type]?.required && yes(r.Required)) || inheritsAccess(r) ? 'Required' : 'Edit');

/**
 * Adds fields to a layout's Metadata (Tooling API JSON) and returns a copy. Pure.
 * Goes into the first section that has columns (the main "Information" section), spread over its columns, skipping fields already there.
 * items: [{ field: 'Region__c', behavior: 'Edit' }]  -> { meta, added }
 */
export function addFieldsToLayout(meta, items, sectionIndex = null) {
  const m = JSON.parse(JSON.stringify(meta || {}));
  const sections = m.layoutSections || [];
  const onLayout = new Set(sections.flatMap((s) => (s.layoutColumns || []).flatMap((c) => (c.layoutItems || []).map((i) => i.field)).filter(Boolean)));
  const todo = items.filter((i) => !onLayout.has(i.field));
  if (!todo.length) return { meta: m, added: 0 };
  let sec = sectionIndex != null && sections[sectionIndex] && (sections[sectionIndex].layoutColumns || []).length ? sections[sectionIndex]
    : sections.find((s) => (s.layoutColumns || []).length && s.style !== 'CustomLinks');
  if (!sec) { sec = { label: 'Information', style: 'TwoColumnsTopToBottom', customLabel: false, detailHeading: true, editHeading: true, layoutColumns: [{ layoutItems: [] }, { layoutItems: [] }] }; sections.unshift(sec); m.layoutSections = sections; }
  for (const it of todo) {
    const col = sec.layoutColumns.reduce((a, c) => ((c.layoutItems || []).length < (a.layoutItems || []).length ? c : a));
    (col.layoutItems ||= []).push({ field: it.field, behavior: it.behavior });
  }
  return { meta: m, added: todo.length };
}

/** "Account-Account %28Marketing%29 Layout" -> { object: 'Account', name: 'Account (Marketing) Layout' } */
export function layoutName(fullName) {
  const i = String(fullName).indexOf('-');
  let name = String(fullName).slice(i + 1);
  try { name = decodeURIComponent(name); } catch { /* keep as is */ }
  return { object: String(fullName).slice(0, i), name };
}

/** A likely type from the label ("Contract End Date" -> Date). Pure; '' when nothing fits. */
export function guessType(label) {
  const l = ` ${String(label || '').toLowerCase()} `;
  const has = (re) => re.test(l);
  if (has(/\b(date ?time|timestamp|\w+ at)\b/) && !has(/\bdate\b(?! ?time)/)) return 'DateTime';
  if (has(/\b(date|birthday|dob|deadline|expir\w*|due)\b/)) return 'Date';
  if (has(/\be-?mail\b/)) return 'Email';
  if (has(/\b(phone|mobile|fax|cell)\b/)) return 'Phone';
  if (has(/\b(url|website|web site|link)\b/)) return 'Url';
  if (has(/\b(percent|percentage|pct|rate|ratio)\b|%/)) return 'Percent';
  if (has(/\b(amount|price|cost|fee|revenue|salary|total|budget|balance|value)\b/)) return 'Currency';
  if (has(/\b(count|qty|quantity|number of|no of|age|score|units?|days|hours)\b/)) return 'Number';
  if (has(/^ (is|has|can|should|allow|enable|active|opt)\b/)) return 'Checkbox';
  if (has(/\b(notes|comments|description|details|summary)\b/)) return 'LongTextArea';
  return '';
}

const APEX_RETURN = { Text: 'STRING', Number: 'DECIMAL', Currency: 'DECIMAL', Percent: 'DECIMAL', Checkbox: 'BOOLEAN', Date: 'DATE', DateTime: 'DATETIME' };
const apexStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
/**
 * Anonymous Apex that runs a formula on one record with Salesforce's own FormulaEval and reports through an exception
 * (executeAnonymous returns no debug log): "FX_OK:<value>" or "FX_ERR:<message>". recordId '' = the last modified record.
 */
export function formulaEvalApex(object, returnType, formula, recordId = '') {
  if (!/^[A-Za-z]\w*$/.test(object)) throw new Error('Bad object name');
  if (recordId && !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(recordId)) throw new Error('That is not a record Id');
  return `class FxResult extends Exception {}
String out;
try {
  FormulaEval.FormulaInstance f = Formula.builder().withType(${object}.class).withReturnType(FormulaEval.FormulaReturnType.${APEX_RETURN[returnType] || 'STRING'}).withFormula(${apexStr(formula)}).build();
  List<String> fields = new List<String>(f.getReferencedFields());
  if (fields.isEmpty()) fields.add('Id');
  List<SObject> recs = Database.query('SELECT ' + String.join(fields, ',') + ' FROM ${object} ${recordId ? `WHERE Id = \\'${recordId}\\'` : 'ORDER BY LastModifiedDate DESC'} LIMIT 1');
  if (recs.isEmpty()) out = 'FX_ERR:No ${object} record found to try the formula on';
  else out = 'FX_OK:' + recs[0].Id + '|' + String.valueOf(f.evaluate(recs[0]));
} catch (Exception e) { out = 'FX_ERR:' + e.getMessage(); }
throw new FxResult(out);`;
}

/** executeAnonymous result -> { ok, id, value } or { ok: false, error } */
export function formulaEvalResult(r) {
  if (r && r.compiled === false) return { ok: false, error: /FormulaEval|Formula\.builder|Invalid type/i.test(r.compileProblem || '') ? 'This org cannot run formulas from Apex (FormulaEval needs a recent Salesforce release). Use ✔ Check with Salesforce instead.' : r.compileProblem };
  const m = /FX_(OK|ERR):([\s\S]*)$/.exec(r?.exceptionMessage || '');
  if (!m) return { ok: false, error: r?.exceptionMessage || 'No result' };
  if (m[1] === 'ERR') return { ok: false, error: m[2] };
  const k = m[2].indexOf('|');
  return { ok: true, id: m[2].slice(0, k), value: m[2].slice(k + 1) };
}

/** Sections of a layout that can take fields: [{index, label}]. Pure. */
export const layoutSections = (meta) => (meta?.layoutSections || []).map((s, index) => ({ index, label: s.label || `Section ${index + 1}`, ok: (s.layoutColumns || []).length && s.style !== 'CustomLinks' })).filter((s) => s.ok);

/** A row's own Access cell: "Sales User; Support Agent:read" -> [{name, edit}]. Pure. */
export function parseAccess(cell) {
  return String(cell || '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(.*?)\s*:\s*(read|edit)$/i);
    return m ? { name: m[1].trim(), edit: m[2].toLowerCase() === 'edit' } : { name: x, edit: true };
  });
}
