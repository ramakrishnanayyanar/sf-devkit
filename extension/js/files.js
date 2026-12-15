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
      conn.query(`SELECT LinkedEntityId, ContentDocument.Title, ContentDocument.FileExtension, ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate FROM ContentDocumentLink WHERE LinkedEntityId IN (${ids})`),
      conn.query(`SELECT Id, ParentId, Name, BodyLength, CreatedDate FROM Attachment WHERE ParentId IN (${ids})`).catch(() => ({ records: [] })),
    ]);
    for (const l of links.records) {
      const d = l.ContentDocument || {};
      out.push({ kind: 'file', id: d.LatestPublishedVersionId, recordId: l.LinkedEntityId, fileName: d.FileExtension && !String(d.Title).toLowerCase().endsWith(`.${d.FileExtension}`) ? `${d.Title}.${d.FileExtension}` : d.Title, size: d.ContentSize, created: d.CreatedDate });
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
