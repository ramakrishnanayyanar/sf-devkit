// Deploy preview: compares the files of a deployment zip with the same components retrieved from
// the target org, so you can see what a deploy will add, change or leave as it is.
import { readZip, base64ToBlob } from './zip.js';
import { parsePackageXml } from './mdtypes.js';

/** Text compared after ignoring line endings, trailing spaces, blank lines and the XML declaration. */
export function normalize(text) {
  return String(text ?? '').replace(/^﻿/, '').replace(/<\?xml[^>]*\?>\s*/, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '').join('\n');
}

/** "classes/Foo.cls-meta.xml" -> {folder:'classes', component:'Foo'}; bundles group by folder name. */
export function componentOf(rel) {
  const parts = rel.split('/');
  const folder = parts[0];
  if (['lwc', 'aura', 'experiences', 'staticresources', 'waveTemplates'].includes(folder) && parts.length > 2) return { folder, component: parts[1] };
  const file = parts.slice(1).join('/');
  return { folder, component: file.replace(/-meta\.xml$/, '').replace(/\.[^./]+$/, '') };
}

/** files: {rel: text}, target: {rel: text} -> [{folder, component, status, files:[{rel, status}]}] */
export function compareFiles(files, target) {
  const comps = new Map();
  for (const [rel, text] of Object.entries(files)) {
    if (rel === 'package.xml' || /^destructiveChanges/.test(rel)) continue;
    const { folder, component } = componentOf(rel);
    const key = `${folder}/${component}`;
    const c = comps.get(key) || { folder, component, files: [] };
    let status;
    if (!(rel in target)) status = 'new';
    else status = normalize(text) === normalize(target[rel]) ? 'same' : 'changed';
    c.files.push({ rel, status });
    comps.set(key, c);
  }
  const rank = { changed: 0, new: 1, same: 2 };
  return [...comps.values()].map((c) => {
    const st = c.files.some((f) => f.status === 'changed') ? 'changed' : c.files.every((f) => f.status === 'new') ? 'new' : c.files.some((f) => f.status === 'new') ? 'changed' : 'same';
    return { ...c, status: st };
  }).sort((a, b) => rank[a.status] - rank[b.status] || a.folder.localeCompare(b.folder) || a.component.localeCompare(b.component));
}

/** Reads every file of a zip below `prefix` into {rel: text}. */
export async function zipTexts(blob, prefix = '') {
  const z = await readZip(blob);
  const out = {};
  for (const e of z.entries) {
    if (!e.name.startsWith(prefix)) continue;
    const rel = e.name.slice(prefix.length);
    if (!rel || rel.endsWith('/')) continue;
    try { out[rel] = await z.text(e); } catch (err) { out[rel] = `(could not read: ${err.message})`; }
  }
  return out;
}

const CUSTOM = String.raw`[A-Za-z]\w*__(?:c|mdt|e)`;
/**
 * Custom objects and fields that the code in a zip uses: Apex, triggers, flows and LWC. Pure.
 * Objects come from SOQL FROM, new / List< / Map< types and flow <object> tags; fields from Obj__c.Field__c
 * and from the custom fields of a SOQL SELECT on a custom object.
 * shortcut: a regex reading, not a parser (a field on a standard object is only seen as Account.Field__c in flows); upgrade if it misses real cases.
 * -> { objects: Map(name -> Set(files)), fields: Map('Obj.Field' -> Set(files)) }
 */
export function referencedCustom(files) {
  const objects = new Map(); const fields = new Map();
  const add = (m, k, f) => m.set(k, (m.get(k) || new Set()).add(f));
  for (const [rel, raw] of Object.entries(files)) {
    if (!/\.(cls|trigger|js|html)$|\.flow-meta\.xml$|\.flow$/.test(rel) || /-meta\.xml$/.test(rel) && !/\.flow-meta\.xml$/.test(rel)) continue;
    const text = String(raw).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(new RegExp(String.raw`\bFROM\s+(${CUSTOM})\b`, 'gi'))) add(objects, m[1], rel);
    for (const m of text.matchAll(new RegExp(String.raw`(?:\bnew\s+|<|,\s*)(${CUSTOM})\s*[(>\[]`, 'g'))) add(objects, m[1], rel);
    for (const m of text.matchAll(new RegExp(String.raw`<object>(${CUSTOM})</object>`, 'g'))) add(objects, m[1], rel);
    for (const m of text.matchAll(new RegExp(String.raw`\b(${CUSTOM}|[A-Z]\w+)\.(${CUSTOM.replace('(?:c|mdt|e)', 'c')})\b`, 'g'))) {
      if (/^(Schema|SObjectType|Trigger|System)$/.test(m[1])) continue;
      add(fields, `${m[1]}.${m[2]}`, rel); if (/__(c|mdt|e)$/.test(m[1])) add(objects, m[1], rel);
    }
    for (const m of text.matchAll(new RegExp(String.raw`\bSELECT\s+([\s\S]+?)\s+FROM\s+(${CUSTOM})\b`, 'gi'))) {
      for (const f of m[1].split(',').map((x) => x.trim())) if (/^[A-Za-z]\w*__c$/.test(f)) add(fields, `${m[2]}.${f}`, rel);
    }
  }
  return { objects, fields };
}

/** Custom objects and fields the zip itself brings: object folders/files and package.xml members. Pure. */
export function packageProvides(files, types = {}) {
  const objects = new Set(types.CustomObject || []); const fields = new Set(types.CustomField || []);
  for (const [rel, text] of Object.entries(files)) {
    let m = /^objects\/([^/.]+)(?:\.object(?:-meta\.xml)?|\/)/.exec(rel);
    if (m) objects.add(m[1]);
    if ((m = /^objects\/([^/]+)\/fields\/([^/.]+)\.field-meta\.xml$/.exec(rel))) fields.add(`${m[1]}.${m[2]}`);
    if ((m = /^objects\/([^/.]+)\.object$/.exec(rel))) for (const f of String(text).matchAll(/<fields>\s*<fullName>([^<]+)<\/fullName>/g)) fields.add(`${m[1]}.${f[1]}`);
  }
  return { objects, fields };
}

/** What the code uses that neither the zip nor the org has. -> [{kind, name, usedBy:[files]}] */
export async function missingDependencies(conn, files, types) {
  const refs = referencedCustom(files); const has = packageProvides(files, types);
  const g = await conn.describeGlobal();
  const inOrg = new Set(g.sobjects.map((o) => o.name.toLowerCase()));
  const out = [];
  const lc = (s) => s.toLowerCase();
  const pkgObj = new Set([...has.objects].map(lc)); const pkgFld = new Set([...has.fields].map(lc));
  for (const [o, by] of refs.objects) if (!pkgObj.has(lc(o)) && !inOrg.has(lc(o))) out.push({ kind: 'Object', name: o, usedBy: [...by] });
  const byObj = new Map();
  for (const [k, by] of refs.fields) { const [o] = k.split('.'); if (!pkgFld.has(lc(k)) && inOrg.has(lc(o))) byObj.set(o, [...(byObj.get(o) || []), [k, by]]); }
  for (const [o, list] of byObj) {
    let names;
    try { names = new Set((await conn.describe(o)).fields.map((f) => lc(f.name))); } catch (e) { continue; }
    for (const [k, by] of list) if (!names.has(lc(k.split('.')[1]))) out.push({ kind: 'Field', name: k, usedBy: [...by] });
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/**
 * Full preview: retrieve the package.xml components from conn and compare.
 * -> {components, deletes:[{type, member, exists}], counts, retrieveMessages}
 */
export async function previewDeploy(conn, zipFile, { prefix = '', packageXml, destructiveXml = '', onStatus = () => {} } = {}) {
  const files = await zipTexts(zipFile, prefix);
  const types = parsePackageXml(packageXml || files['package.xml'] || '');
  if (!Object.keys(types).length) throw new Error('package.xml lists no components.');
  onStatus('Retrieving the same components from the org');
  const r = await conn.retrievePackage(types, (s) => onStatus(`Retrieving from the org (${s})`));
  const target = await zipTexts(base64ToBlob(r.zipBase64));
  const components = compareFiles(files, target);
  const deletes = [];
  const destr = parsePackageXml(destructiveXml || files['destructiveChanges.xml'] || '') ;
  for (const [type, members] of Object.entries(destr)) for (const m of members) deletes.push({ type, member: m });
  if (deletes.length) {
    try {
      const listed = await conn.listMetadata([...new Set(deletes.map((d) => d.type))]);
      const have = new Set(listed.map((x) => `${x.type}|${x.fullName}`));
      deletes.forEach((d) => { d.exists = have.has(`${d.type}|${d.member}`); });
    } catch (e) { deletes.forEach((d) => { d.exists = null; }); }
  }
  const counts = { new: 0, changed: 0, same: 0 };
  components.forEach((c) => { counts[c.status]++; });
  let missing = [];
  try { onStatus('Checking what the code uses'); missing = await missingDependencies(conn, files, types); } catch (e) { missing = null; }
  return { components, deletes, counts, files, target, missing, retrieveMessages: r.messages || [] };
}
