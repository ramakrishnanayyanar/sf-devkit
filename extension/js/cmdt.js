// Custom Metadata (__mdt) records cannot be inserted with the data APIs. They are deployed as metadata:
// customMetadata/<Type>.<Record>.md files plus a package.xml, sent through the Metadata API.
import { writeZip } from './zip.js';

const xe = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
export const isCmdt = (name) => /__mdt$/i.test(String(name || ''));
const typeBase = (t) => t.replace(/__mdt$/i, '');

/** Fields that are written into the .md file: custom fields of the type (not system fields). */
export function cmdtFields(desc) {
  return (desc.fields || []).filter((f) => /__c$/.test(f.name) && !f.calculated).map((f) => ({ name: f.name, type: f.type }));
}

function xsiType(type, v) {
  if (typeof v === 'boolean' || type === 'boolean') return 'xsd:boolean';
  if (['double', 'int', 'currency', 'percent', 'long'].includes(type)) return 'xsd:double';
  if (type === 'date') return 'xsd:date';
  if (type === 'datetime') return 'xsd:dateTime';
  return 'xsd:string';
}
const toBool = (v) => (typeof v === 'boolean' ? v : /^(true|1|yes|y)$/i.test(String(v).trim()));

/** rec: {DeveloperName, MasterLabel|Label, Field__c...} -> XML text of one record file */
export function recordXml(rec, fields) {
  const label = rec.MasterLabel ?? rec.Label ?? rec.DeveloperName;
  const values = fields.filter((f) => f.name in rec).map((f) => {
    const v = rec[f.name];
    if (v === null || v === undefined || v === '') return `    <values>\n        <field>${xe(f.name)}</field>\n        <value xsi:nil="true"/>\n    </values>`;
    const t = xsiType(f.type, v);
    const val = t === 'xsd:boolean' ? String(toBool(v)) : String(v);
    return `    <values>\n        <field>${xe(f.name)}</field>\n        <value xsi:type="${t}">${xe(val)}</value>\n    </values>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<CustomMetadata xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
    <label>${xe(String(label).slice(0, 40))}</label>
    <protected>${toBool(rec.IsProtected ?? false)}</protected>
${values.join('\n')}
</CustomMetadata>
`;
}

export function validName(n) { return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(n) && !/__/.test(n) && !/_$/.test(n); }

/** -> {files:[{name,data}], members:[], problems:[{row, error}]} */
export function buildCmdtPackage(type, records, fields, apiVersion = '62.0') {
  const base = typeBase(type);
  const files = []; const members = []; const problems = [];
  records.forEach((r, i) => {
    const dev = String(r.DeveloperName || '').trim();
    if (!validName(dev)) { problems.push({ row: i, name: dev, error: 'DeveloperName must start with a letter and use only letters, numbers and single underscores (max 40)' }); return; }
    if (members.includes(`${base}.${dev}`)) { problems.push({ row: i, name: dev, error: 'Duplicate DeveloperName' }); return; }
    members.push(`${base}.${dev}`);
    files.push({ name: `customMetadata/${base}.${dev}.md`, data: recordXml(r, fields) });
  });
  files.push({ name: 'package.xml', data: `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
    <types>
${members.map((m) => `        <members>${xe(m)}</members>`).join('\n')}
        <name>CustomMetadata</name>
    </types>
    <version>${xe(apiVersion)}</version>
</Package>
` });
  return { files, members, problems };
}

const DONE = /^(Succeeded|SucceededPartial|Failed|Canceled)$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Deploys the records to conn's org. -> {status, deployed, errors:[{name, error}], id} */
export async function deployCmdt(conn, type, records, fields, { onStatus = () => {}, pollMs = 2000, maxWait = 600000 } = {}) {
  const pkg = buildCmdtPackage(type, records, fields, conn.apiVersion);
  if (!pkg.members.length) return { status: 'Failed', deployed: 0, errors: pkg.problems.map((p) => ({ name: p.name, error: p.error })), id: null };
  const blob = writeZip(pkg.files);
  const file = typeof File !== 'undefined' ? new File([blob], 'cmdt.zip', { type: 'application/zip' }) : Object.assign(blob, { name: 'cmdt.zip' });
  onStatus(`Deploying ${pkg.members.length} records`);
  const start = await conn.deployZip(file, { singlePackage: true, rollbackOnError: false, checkOnly: false, ignoreWarnings: true });
  const id = start.id;
  let d = {};
  for (let t = 0; t < maxWait; t += pollMs) {
    const r = await conn.deployDetail(id);
    d = r.deployResult || {};
    onStatus(`Deploying: ${d.status || 'Pending'} (${d.numberComponentsDeployed || 0}/${d.numberComponentsTotal || pkg.members.length})`);
    if (DONE.test(d.status || '')) break;
    await sleep(pollMs);
  }
  const fails = [].concat((d.details && d.details.componentFailures) || []);
  const errors = pkg.problems.map((p) => ({ name: p.name, error: p.error }))
    .concat(fails.map((f) => ({ name: String(f.fullName || '').split('.').pop(), error: f.problem })));
  return { status: d.status || 'Unknown', deployed: Number(d.numberComponentsDeployed) || 0, errors, id };
}

/** Reads all records of a type from an org, ready for deployCmdt. */
export async function readCmdt(conn, type, desc, where = '') {
  const fields = cmdtFields(desc);
  const sel = ['Id', 'DeveloperName', 'MasterLabel', ...fields.map((f) => f.name)];
  const r = await conn.query(`SELECT ${[...new Set(sel)].join(', ')} FROM ${type}${where ? ` WHERE ${where}` : ''}`);
  return { fields, records: r.records || [] };
}
