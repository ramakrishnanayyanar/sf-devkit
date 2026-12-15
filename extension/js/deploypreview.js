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
  return { components, deletes, counts, files, target, retrieveMessages: r.messages || [] };
}
