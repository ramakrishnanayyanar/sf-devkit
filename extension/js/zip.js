// Minimal zip reader (no libraries): lists entries and reads text files.
// Uses the browser's DecompressionStream for deflate.

export async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This is not a valid .zip file.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    if (!name.endsWith('/')) entries.push({ name, method, csize, size, off });
    p += 46 + nlen + elen + clen;
  }

  async function bytes(entry) {
    const nlen = dv.getUint16(entry.off + 26, true);
    const elen = dv.getUint16(entry.off + 28, true);
    const start = entry.off + 30 + nlen + elen;
    const data = buf.subarray(start, start + entry.csize);
    if (entry.method === 0) return data;
    if (entry.method !== 8) throw new Error(`Unsupported compression in ${entry.name}`);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const text = async (entry) => dec.decode(await bytes(entry));

  return { entries, text, bytes };
}

export const FOLDER_TYPES = {
  classes: 'ApexClass', triggers: 'ApexTrigger', pages: 'ApexPage', components: 'ApexComponent',
  lwc: 'LightningComponentBundle', aura: 'AuraDefinitionBundle', objects: 'CustomObject', flows: 'Flow',
  layouts: 'Layout', permissionsets: 'PermissionSet', profiles: 'Profile', staticresources: 'StaticResource',
  customMetadata: 'CustomMetadata', labels: 'CustomLabels', tabs: 'CustomTab', applications: 'CustomApplication',
  flexipages: 'FlexiPage', email: 'EmailTemplate', reports: 'Report', dashboards: 'Dashboard',
  workflows: 'Workflow', quickActions: 'QuickAction', globalValueSets: 'GlobalValueSet',
  namedCredentials: 'NamedCredential', remoteSiteSettings: 'RemoteSiteSetting', settings: 'Settings',
};

/** Summarises a deployment zip: package.xml location, components per type, Apex classes. */
export async function analyzeDeployZip(file) {
  const z = await readZip(file);
  const pkg = z.entries.find((e) => e.name === 'package.xml') || z.entries.find((e) => /^[^/]+\/package\.xml$/.test(e.name));
  if (!pkg) throw new Error('No package.xml found in the zip (root or first folder).');
  const prefix = pkg.name.slice(0, -'package.xml'.length);
  const singlePackage = prefix === '';
  const byType = {};
  const classes = [];
  const triggers = [];
  const triggerEntries = [];
  const hasDestructive = z.entries.some((e) => /destructiveChanges(Pre|Post)?\.xml$/.test(e.name));
  for (const e of z.entries) {
    if (!e.name.startsWith(prefix)) continue;
    const rel = e.name.slice(prefix.length);
    if (rel === 'package.xml' || rel.endsWith('-meta.xml') || /^destructiveChanges/.test(rel)) continue;
    const folder = rel.split('/')[0];
    if (!rel.includes('/')) continue;
    const type = FOLDER_TYPES[folder] || folder;
    if (folder === 'lwc' || folder === 'aura') {
      const bundle = rel.split('/')[1];
      byType[type] = byType[type] || new Set();
      byType[type].add(bundle);
      continue;
    }
    const member = rel.split('/').slice(1).join('/').replace(/\.[^.]+$/, '');
    byType[type] = byType[type] || new Set();
    byType[type].add(member);
    if (folder === 'classes' && rel.endsWith('.cls')) classes.push({ name: member, entry: e });
    if (folder === 'triggers' && rel.endsWith('.trigger')) { triggers.push(member); triggerEntries.push({ name: member, entry: e }); }
  }
  const testClasses = [];
  const normalClasses = [];
  const sources = []; // Apex source for the pre-deploy code check
  for (const c of classes) {
    let isTest = false;
    try { const body = await z.text(c.entry); isTest = /@isTest/i.test(body); sources.push({ name: c.name, kind: 'class', body }); } catch (e) { isTest = /test/i.test(c.name); }
    (isTest ? testClasses : normalClasses).push(c.name);
  }
  for (const t of triggerEntries) { try { sources.push({ name: t.name, kind: 'trigger', body: await z.text(t.entry) }); } catch { /* unreadable entry: skip the check for it */ } }
  const counts = Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, v.size]));
  return { singlePackage, prefix, counts, testClasses, normalClasses, triggers, hasDestructive, sources, packageXml: await z.text(pkg) };
}

/** Builds package.xml text from {Type: [members]}. */
export function buildPackageXml(typesMap, version) {
  const x = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const types = Object.keys(typesMap).sort().map((t) =>
    `    <types>\n${[...typesMap[t]].sort().map((m) => `        <members>${x(m)}</members>`).join('\n')}\n        <name>${x(t)}</name>\n    </types>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${types}\n    <version>${version}</version>\n</Package>\n`;
}

/** package.xml that deploys into a package or outbound change set: adds or replaces <fullName>. */
export function withPackageName(xml, name) {
  const x = String(name).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const clean = String(xml).replace(/\s*<fullName>[\s\S]*?<\/fullName>/, '');
  return clean.replace(/(<Package[^>]*>)/, `$1\n    <fullName>${x}</fullName>`);
}

/** base64 -> Blob */
export function base64ToBlob(b64, type = 'application/zip') {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

// ---------- Writing zips (stored, no compression: valid for Excel and the Metadata API) ----------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** files: [{name, data: string|Uint8Array}] -> Uint8Array of a zip file */
export function writeZipBytes(files) {
  const enc = new TextEncoder();
  const parts = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const csize = central.reduce((n, p) => n + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
export function writeZip(files, type = 'application/zip') { return new Blob([writeZipBytes(files)], { type }); }
