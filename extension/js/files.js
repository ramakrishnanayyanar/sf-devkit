// Files & Attachments: list, download and upload record files (Salesforce Files and classic Attachments).

const q = (list) => list.map((s) => `'${String(s).replace(/'/g, "\\'")}'`).join(',');
export const MAX_UPLOAD = 37 * 1024 * 1024; // REST JSON body limit is 50 MB after base64

/** Record Ids from free text (15 or 18 characters, any separator). */
export function parseIds(text) {
  return [...new Set((String(text || '').match(/\b[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?\b/g) || []).filter((s) => /\d/.test(s)))];
}

/** Unique, safe zip paths: "<record>/<name>", adding " (2)" for repeats. */
export function zipNames(files) {
  const seen = new Map();
  return files.map((f) => {
    const clean = (s) => String(s || 'file').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 150);
    let n = `${clean(f.folder)}/${clean(f.fileName)}`;
    const k = n.toLowerCase();
    const c = (seen.get(k) || 0) + 1; seen.set(k, c);
    if (c > 1) n = n.replace(/(\.[^./]+)?$/, (ext) => ` (${c})${ext || ''}`);
    return n;
  });
}

/** -> [{kind:'file'|'attachment', id, recordId, fileName, size, created}] */
export async function listFiles(conn, recordIds) {
  const out = [];
  for (let i = 0; i < recordIds.length; i += 100) {
    const ids = q(recordIds.slice(i, i + 100));
    const [links, atts] = await Promise.all([
      conn.query(`SELECT Id, LinkedEntityId, ContentDocumentId, ContentDocument.Title, ContentDocument.FileExtension, ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate FROM ContentDocumentLink WHERE LinkedEntityId IN (${ids})`),
      conn.query(`SELECT Id, ParentId, Name, BodyLength, CreatedDate FROM Attachment WHERE ParentId IN (${ids})`).catch(() => ({ records: [] })),
    ]);
    for (const l of links.records) {
      const d = l.ContentDocument || {};
      out.push({ kind: 'file', id: d.LatestPublishedVersionId, linkId: l.Id, docId: l.ContentDocumentId, recordId: l.LinkedEntityId, title: d.Title, ext: d.FileExtension, fileName: d.FileExtension && !String(d.Title).toLowerCase().endsWith(`.${d.FileExtension}`) ? `${d.Title}.${d.FileExtension}` : d.Title, size: d.ContentSize, created: d.CreatedDate });
    }
    for (const a of atts.records) out.push({ kind: 'attachment', id: a.Id, recordId: a.ParentId, fileName: a.Name, size: a.BodyLength, created: a.CreatedDate });
  }
  return out;
}

/** File bytes (Uint8Array). */
export function fileBytes(conn, f) {
  return conn.rest(f.kind === 'file' ? `/sobjects/ContentVersion/${f.id}/VersionData` : `/sobjects/Attachment/${f.id}/Body`, { binary: true });
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** Uploads a browser File to a record as a Salesforce File. -> ContentVersion id */
export async function uploadFile(conn, recordId, file) {
  if (file.size > MAX_UPLOAD) throw new Error(`${file.name} is larger than 37 MB; upload it in Salesforce instead`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = await conn.rest('/sobjects/ContentVersion', { method: 'POST', body: { Title: file.name.replace(/\.[^.]+$/, ''), PathOnClient: file.name, VersionData: b64(bytes), FirstPublishLocationId: recordId } });
  return r.id;
}

/** Record Ids to delete. unlink: take Files off these records only (the file stays, with its other records);
 *  otherwise delete the Files themselves (from every record). Attachments are always deleted. */
export function deleteIds(files, { unlink = true } = {}) {
  return [...new Set(files.map((f) => (f.kind === 'attachment' ? f.id : unlink ? f.linkId : f.docId)).filter(Boolean))];
}

/** Deletes records 200 at a time. -> { ok, errors: [message] } */
export async function deleteFiles(conn, ids) {
  let ok = 0; const errors = [];
  for (let i = 0; i < ids.length; i += 200) {
    const r = await conn.deleteRecords(ids.slice(i, i + 200));
    for (const x of r || []) { if (x.success) ok++; else errors.push((x.errors || []).map((e) => e.message).join('; ') || 'failed'); }
  }
  return { ok, errors };
}

const IMG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' };
const TEXT = /^(txt|csv|log|json|xml|html?|css|js|md|cls|trigger|apex|soql|yaml|yml|properties|sql)$/;
/** How to preview a file by its name: { type: 'image'|'pdf'|'text'|null, mime } */
export function previewKind(fileName) {
  const ext = (String(fileName).match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
  if (IMG[ext]) return { type: 'image', mime: IMG[ext] };
  if (ext === 'pdf') return { type: 'pdf', mime: 'application/pdf' };
  if (TEXT.test(ext)) return { type: 'text', mime: 'text/plain' };
  return { type: null };
}
export const PREVIEW_MAX = 10 * 1024 * 1024;

/** Renames a File (its title, the extension stays) or an Attachment (its name). */
export async function renameFile(conn, f, name) {
  const n = String(name || '').trim();
  if (!n) throw new Error('Type a name.');
  if (f.kind === 'file') {
    const title = f.ext && n.toLowerCase().endsWith(`.${f.ext.toLowerCase()}`) ? n.slice(0, -(f.ext.length + 1)) : n;
    await conn.rest(`/sobjects/ContentDocument/${f.docId}`, { method: 'PATCH', body: { Title: title } });
  } else await conn.rest(`/sobjects/Attachment/${f.id}`, { method: 'PATCH', body: { Name: n } });
}
