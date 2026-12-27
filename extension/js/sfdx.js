// SFDX source format ⇄ metadata (mdapi) format, for 🐙 Deploy from Git and Push to Git. Pure, no network.
// Covers what most repos hold: code files and bundles (same in both), "-meta.xml" renames, decomposed objects
// (fields, list views, record types, validation rules …), folder metadata, and static resources (file or folder).
import { writeZip, FOLDER_TYPES } from './zip.js';

const DEFAULT = 'main/default/';
export const OBJECT_CHILDREN = {
  fields: ['CustomField', 'field'], listViews: ['ListView', 'listView'], recordTypes: ['RecordType', 'recordType'],
  validationRules: ['ValidationRule', 'validationRule'], webLinks: ['WebLink', 'webLink'], compactLayouts: ['CompactLayout', 'compactLayout'],
  fieldSets: ['FieldSet', 'fieldSet'], businessProcesses: ['BusinessProcess', 'businessProcess'], sharingReasons: ['SharingReason', 'sharingReason'], indexes: ['Index', 'index'],
};
const FOLDER_META = { email: 'emailFolder', reports: 'reportFolder', dashboards: 'dashboardFolder', documents: 'documentFolder' };
const NS = 'http://soap.sforce.com/2006/04/metadata';
const enc = new TextEncoder(); const dec = new TextDecoder();
const txt = (b) => (typeof b === 'string' ? b : dec.decode(b));

/** The source root (".../main/default/") inside these paths, or null when they are not SFDX source format. */
export function sourceRoot(paths) {
  const p = paths.find((x) => x.includes(`/${DEFAULT}`) || x.startsWith(DEFAULT));
  if (!p) return null;
  const i = p.indexOf(DEFAULT);
  return p.slice(0, i + DEFAULT.length);
}

/** Top-level child elements of an XML document's root: [{tag, xml}]. Depth-aware, so <fields> inside <compactLayouts> stays put. */
function topChildren(xml) {
  const out = []; let depth = 0; let start = -1; let tag = '';
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)[^>]*?(\/?)>/g; let m;
  while ((m = re.exec(xml))) {
    if (!m[2]) continue;
    if (m[1]) { depth--; if (depth === 1) { out.push({ tag, xml: xml.slice(start, re.lastIndex) }); } }
    else if (m[3]) { if (depth === 1) out.push({ tag: m[2], xml: m[0] }); }
    else { if (depth === 1) { start = m.index; tag = m[2]; } depth++; }
  }
  return out;
}
const inner = (xml) => xml.replace(/^[\s\S]*?<[\w:]+[^>]*>/, '').replace(/<\/[\w:]+>\s*$/, '');

/** files: Map(sourceRel → bytes) relative to main/default/. Returns { files: Map(mdapiRel → bytes), from: Map(sourceRel → mdapiRel) }. */
export function sourceToMdapi(files) {
  const out = new Map(); const from = new Map();
  const objects = new Map(); // object name → { root, children: [{tag, xml}] }
  const resFolders = new Map(); // static resource folder → [{name, data}]
  const has = (p) => files.has(p);
  for (const [rel, data] of files) {
    const parts = rel.split('/');
    if (parts[0] === 'objects' && parts.length >= 3) {
      const obj = parts[1]; const o = objects.get(obj) || { root: null, children: [] }; objects.set(obj, o);
      if (parts.length === 3 && rel.endsWith('.object-meta.xml')) o.root = txt(data);
      else if (OBJECT_CHILDREN[parts[2]]) o.children.push({ tag: parts[2], xml: `<${parts[2]}>${inner(txt(data).replace(/<\?xml[^>]*\?>/, '').trim())}</${parts[2]}>` });
      from.set(rel, `objects/${obj}.object`);
      continue;
    }
    if (parts[0] === 'staticresources' && parts.length > 2) { // a folder resource: zip it
      const name = parts[1]; (resFolders.get(name) || resFolders.set(name, []).get(name)).push({ name: parts.slice(2).join('/'), data });
      from.set(rel, `staticresources/${name}.resource`); continue;
    }
    if (parts[0] === 'staticresources' && !rel.endsWith('-meta.xml')) { // X.js / X.zip → X.resource
      const name = parts[1].replace(/\.[^.]+$/, '');
      out.set(`staticresources/${name}.resource`, data); from.set(rel, `staticresources/${name}.resource`); continue;
    }
    const fm = FOLDER_META[parts[0]] && rel.match(new RegExp(`^(.*)\\.${FOLDER_META[parts[0]]}-meta\\.xml$`));
    if (fm) { out.set(`${fm[1]}-meta.xml`, data); from.set(rel, `${fm[1]}-meta.xml`); continue; }
    const meta = rel.match(/^(.*)-meta\.xml$/);
    if (meta && !has(meta[1]) && !['lwc', 'aura'].includes(parts[0]) && parts[0] !== 'staticresources') { out.set(meta[1], data); from.set(rel, meta[1]); continue; }
    out.set(rel, data); from.set(rel, rel);
  }
  for (const [obj, o] of objects) {
    const kids = o.children.sort((a, b) => a.tag.localeCompare(b.tag)).map((c) => `    ${c.xml}`).join('\n');
    const root = o.root || `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="${NS}">\n</CustomObject>\n`;
    out.set(`objects/${obj}.object`, enc.encode(root.replace(/<\/CustomObject>\s*$/, `${kids ? `${kids}\n` : ''}</CustomObject>\n`)));
  }
  for (const [name, list] of resFolders) out.set(`staticresources/${name}.resource`, writeZip(list));
  return { files: out, from };
}

/** files: [{name, data}] in metadata format. Returns [{name, data}] in source format (relative to main/default/). */
export function mdapiToSource(files) {
  const names = new Set(files.map((f) => f.name));
  const out = [];
  for (const f of files) {
    const parts = f.name.split('/');
    if (f.name === 'package.xml' || /^destructiveChanges/.test(f.name)) continue;
    if (parts.length < 2 || !FOLDER_TYPES[parts[0]]) { out.push(f); continue; } // not metadata: as is
    if (parts[0] === 'objects' && parts.length === 2 && f.name.endsWith('.object')) {
      const obj = parts[1].replace(/\.object$/, ''); const xml = txt(f.data);
      const keep = [];
      for (const c of topChildren(xml)) {
        const kind = OBJECT_CHILDREN[c.tag];
        if (!kind) { keep.push(c.xml); continue; }
        const full = (inner(c.xml).match(/<fullName>([^<]+)<\/fullName>/) || [])[1] || 'Unnamed';
        out.push({ name: `objects/${obj}/${c.tag}/${full}.${kind[1]}-meta.xml`, data: `<?xml version="1.0" encoding="UTF-8"?>\n<${kind[0]} xmlns="${NS}">${inner(c.xml)}</${kind[0]}>\n` });
      }
      out.push({ name: `objects/${obj}/${obj}.object-meta.xml`, data: `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="${NS}">\n${keep.map((k) => `    ${k}`).join('\n')}\n</CustomObject>\n` });
      continue;
    }
    const fm = FOLDER_META[parts[0]] && parts.length === 2 && f.name.match(/^(.*)-meta\.xml$/);
    if (fm && !names.has(fm[1])) { out.push({ name: `${fm[1]}.${FOLDER_META[parts[0]]}-meta.xml`, data: f.data }); continue; }
    const isMeta = f.name.endsWith('-meta.xml');
    const bundle = ['lwc', 'aura'].includes(parts[0]);
    if (!isMeta && !bundle && !names.has(`${f.name}-meta.xml`) && parts[0] !== 'staticresources') { out.push({ name: `${f.name}-meta.xml`, data: f.data }); continue; }
    out.push(f);
  }
  return out;
}

/** The source files that make up the component of a changed source file (whole object, bundle, resource folder, file + meta). */
export function sourceGroup(rel, all) {
  const parts = rel.split('/');
  if (['objects', 'lwc', 'aura'].includes(parts[0]) && parts.length >= 3) return all.filter((p) => p.startsWith(`${parts[0]}/${parts[1]}/`));
  if (parts[0] === 'staticresources') { const n = parts[1].replace(/(\.resource-meta\.xml|\.[^.]+)$/, ''); return all.filter((p) => p.startsWith(`staticresources/${n}.`) || p.startsWith(`staticresources/${n}/`)); }
  const base = rel.replace(/-meta\.xml$/, '');
  const group = all.filter((p) => p === base || p === `${base}-meta.xml` || (p.endsWith('-meta.xml') && p.replace(/\.[^./]+-meta\.xml$/, '') === base.replace(/\.[^./]+$/, '')));
  if (parts.length > 2 && FOLDER_META[parts[0]]) { const fm = `${parts.slice(0, -1).join('/')}.${FOLDER_META[parts[0]]}-meta.xml`; if (all.includes(fm)) group.push(fm); }
  return group;
}
