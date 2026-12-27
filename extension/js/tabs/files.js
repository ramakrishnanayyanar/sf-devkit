import { $, esc, spinner, errorBox, empty, table, toast, stamp, modal } from '../util.js';
import { confirmWrite } from '../guard.js';
import { writeZip } from '../zip.js';
import { parseIds, listFiles, fileBytes, uploadFile, zipNames, deleteIds, deleteFiles, previewKind, PREVIEW_MAX, renameFile } from '../files.js';

const size = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function save(name, bytes, type = 'application/octet-stream') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let files = [];
  const picked = new Set();

  root.innerHTML = `
    <div class="pane-head"><h2>📎 Files &amp; Attachments</h2>
      <p class="sub">See, download and upload the files on records: Salesforce Files and classic Attachments. Paste record Ids, or a SOQL query that returns Id. Many files download as one zip, one folder per record.</p></div>
    <textarea class="code" rows="3" data-el="ids" placeholder="001xx0000012345, 001xx0000067890…  or  SELECT Id FROM Account WHERE Industry = 'Energy'"></textarea>
    <div class="toolbar">
      <button class="btn primary" data-a="list">List files</button>
      <span class="grow"></span>
      <label class="btn" title="Upload to the first record above, or drop files anywhere on this page">⬆ Upload (or drop files here)<input type="file" multiple data-el="up" hidden></label>
      <label class="chk" title="Upload once, then share the same File with every record listed above"><input type="checkbox" data-el="share"> Share with all listed records</label>
      <button class="btn" data-a="dl" disabled>⬇ Download selected</button>
      <button class="btn danger" data-a="del" disabled>🗑 Delete selected</button>
      <span class="muted" data-el="st"></span>
    </div>
    <div data-el="out">${empty('Paste record Ids or a query, then List files.', '📎')}</div>`;
  const out = $('[data-el="out"]', root);
  const st = $('[data-el="st"]', root);
  const dl = $('[data-a="dl"]', root);
  const del = $('[data-a="del"]', root);
  const syncBtns = () => { dl.disabled = del.disabled = !picked.size; dl.textContent = `⬇ Download ${picked.size ? `${picked.size} selected` : 'selected'}`; del.textContent = `🗑 Delete ${picked.size ? `${picked.size} selected` : 'selected'}`; };

  async function recordIds() {
    const t = $('[data-el="ids"]', root).value.trim();
    if (/^select\b/i.test(t)) return (await conn.query(t, { max: 2000 })).records.map((r) => r.Id).filter(Boolean);
    return parseIds(t);
  }

  function draw() {
    syncBtns();
    out.innerHTML = files.length ? table([
      { key: 'pick', label: '', render: (f, i) => `<input type="checkbox" data-i="${i}" ${picked.has(i) ? 'checked' : ''} aria-label="Select ${esc(f.fileName)}">` },
      { key: 'fileName', label: 'File', render: (f, i) => `<button class="link" data-one="${i}">${esc(f.fileName)}</button>` },
      { key: 'kind', label: 'Kind', render: (f) => (f.kind === 'file' ? 'File' : 'Attachment') },
      { key: 'size', label: 'Size', render: (f) => size(f.size) },
      { key: 'recordId', label: 'Record' },
      { key: 'created', label: 'Created', render: (f) => esc(String(f.created || '').slice(0, 10)) },
      { key: 'act', label: '', render: (f, i) => `<span style="white-space:nowrap">${previewKind(f.fileName).type && (f.size || 0) <= PREVIEW_MAX ? `<button class="btn sm ghost" data-row="view" data-r="${i}" title="Preview">👁</button>` : ''}<button class="btn sm ghost" data-row="edit" data-r="${i}" title="Rename">✏️</button><button class="btn sm ghost" data-row="del" data-r="${i}" title="Delete">🗑</button></span>` },
    ], files.map((f, i) => ({ ...f, i })), { host: conn.host, maxRows: 5000 })
      + `<div class="toolbar"><button class="btn sm ghost" data-a="all">Select all</button><button class="btn sm ghost" data-a="none">None</button><span class="muted mini">${files.length} file(s) · ${size(files.reduce((s, f) => s + (f.size || 0), 0))}</span></div>`
      : empty('These records have no files or attachments.');
  }

  async function list() {
    out.innerHTML = spinner('Looking for files…');
    try {
      const ids = await recordIds();
      if (!ids.length) { out.innerHTML = empty('No record Ids found.'); return; }
      files = await listFiles(conn, ids);
      picked.clear(); draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  async function download(idx) {
    const sel = idx.map((i) => files[i]);
    try {
      if (sel.length === 1) { st.textContent = 'Downloading…'; save(sel[0].fileName, await fileBytes(conn, sel[0])); st.textContent = ''; return; }
      const names = zipNames(sel.map((f) => ({ folder: f.recordId, fileName: f.fileName })));
      const parts = [];
      let failed = 0;
      for (let n = 0; n < sel.length; n++) {
        st.textContent = `Downloading ${n + 1} of ${sel.length}…`;
        try { parts.push({ name: names[n], data: await fileBytes(conn, sel[n]) }); } catch (e) { failed++; parts.push({ name: `${names[n]}.error.txt`, data: e.message }); }
      }
      save(`files-${stamp()}.zip`, writeZip(parts));
      st.textContent = failed ? `${failed} file(s) failed (see .error.txt in the zip)` : `${sel.length} files saved`;
    } catch (e) { st.textContent = ''; toast(e.message, 'bad'); }
  }

  // 🗑 Files can be taken off the record (kept elsewhere) or deleted everywhere; Attachments are deleted.
  function askDelete(idx = [...picked]) {
    const sel = idx.map((i) => files[i]);
    const nFiles = sel.filter((f) => f.kind === 'file').length; const nAtt = sel.length - nFiles;
    const body = modal(sel.length === 1 ? `Delete ${sel[0].fileName}` : `Delete ${sel.length} files`, `
      <p>${nFiles ? `<b>${nFiles}</b> Salesforce File(s)` : ''}${nFiles && nAtt ? ' and ' : ''}${nAtt ? `<b>${nAtt}</b> Attachment(s)` : ''}:</p>
      <div style="margin:6px 0 12px;font-size:12px;display:block">${sel.slice(0, 8).map((f) => `<div>• ${esc(f.fileName)} <span class="muted">on ${esc(f.recordId)}</span></div>`).join('')}${sel.length > 8 ? `<div>…and ${sel.length - 8} more</div>` : ''}</div>
      ${nFiles ? `<div style="display:grid;gap:10px"><label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="fdel" value="unlink" checked><span><b>Remove the Files from these records only</b><br><span class="muted mini">The File stays, with any other records it is shared on.</span></span></label>
      <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="fdel" value="all"><span><b>Delete the Files completely</b><br><span class="muted mini">From every record. They go to the Recycle Bin.</span></span></label></div>` : ''}
      ${nAtt ? '<p class="muted mini">Attachments are deleted (they go to the Recycle Bin).</p>' : ''}
      <div class="toolbar"><span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn danger" data-n="go">🗑 Delete</button></div>`, { wide: false });
    $('[data-n="go"]', body).onclick = async () => {
      const unlink = (body.querySelector('[name="fdel"]:checked') || {}).value !== 'all';
      const ids = deleteIds(sel, { unlink });
      body.closest('.modal').remove();
      if (conn.isProduction && !(await confirmWrite(conn, `Delete ${sel.length} file(s) in PRODUCTION?`))) return;
      st.textContent = 'Deleting…';
      try {
        const r = await deleteFiles(conn, ids);
        st.textContent = `${r.ok} deleted${r.errors.length ? `, ${r.errors.length} failed` : ''}`;
        if (r.errors.length) toast(r.errors[0], 'bad'); else toast(`${r.ok} deleted`, 'ok');
        list();
      } catch (e) { st.textContent = ''; toast(e.message, 'bad'); }
    };
  }

  // 👁 small preview: images, PDFs and text files (up to 10 MB), read from the org.
  async function preview(f) {
    const k = previewKind(f.fileName);
    const body = modal(f.fileName, spinner('Loading preview…'));
    try {
      const bytes = await fileBytes(conn, f);
      if (!body.isConnected) return;
      if (k.type === 'text') { body.innerHTML = `<pre class="log" style="max-height:60vh;overflow:auto">${esc(new TextDecoder().decode(bytes.slice(0, 200000)))}</pre>`; return; }
      const url = URL.createObjectURL(new Blob([bytes], { type: k.mime }));
      new MutationObserver((_, o) => { if (!body.isConnected) { URL.revokeObjectURL(url); o.disconnect(); } }).observe(document.body, { childList: true });
      body.innerHTML = k.type === 'image'
        ? `<div style="text-align:center"><img src="${url}" alt="${esc(f.fileName)}" style="max-width:100%;max-height:65vh;border-radius:8px"></div>`
        : `<iframe src="${url}" title="${esc(f.fileName)}" style="width:100%;height:70vh;border:0;border-radius:8px"></iframe>`;
    } catch (e) { body.innerHTML = errorBox(e); }
  }

  // ✏️ rename: a File's title (its extension stays), an Attachment's name.
  function edit(f) {
    const body = modal('Rename', `<label>${f.kind === 'file' ? 'File title' : 'Attachment name'} <input class="input" data-n="nm" value="${esc(f.kind === 'file' ? f.title : f.fileName)}"></label>
      ${f.kind === 'file' && f.ext ? `<p class="muted mini">Keeps the .${esc(f.ext)} extension. A File's title is the same on every record it is shared on.</p>` : ''}
      <div class="toolbar"><span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-n="ok">💾 Save</button></div>`, { wide: false });
    const inp = $('[data-n="nm"]', body); inp.focus(); inp.select();
    const go = async () => {
      if (conn.isProduction && !(await confirmWrite(conn, `Rename ${f.fileName} in PRODUCTION?`))) return;
      try { await renameFile(conn, f, inp.value); body.closest('.modal')?.remove(); toast('Renamed', 'ok'); list(); } catch (e) { toast(e.message, 'bad'); }
    };
    $('[data-n="ok"]', body).onclick = go;
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  }

  // Upload: to the first record; with "share", the same File is then linked to every other listed record.
  async function uploadMany(chosen) {
    if (!chosen.length) return;
    const ids = await recordIds().catch(() => []);
    if (!ids.length) { toast('Paste the record Id to upload to first', 'info'); return; }
    const share = ids.length > 1 && $('[data-el="share"]', root).checked;
    if (conn.isProduction && !confirm(`Production org: upload ${chosen.length} file(s) to ${share ? `${ids.length} records` : ids[0]}?`)) return;
    let ok = 0;
    for (const f of chosen) {
      st.textContent = `Uploading ${f.name}…`;
      try {
        const cv = await uploadFile(conn, ids[0], f); ok++;
        if (share) {
          const doc = (await conn.query(`SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${cv}'`)).records[0].ContentDocumentId;
          for (let i = 1; i < ids.length; i += 200) await conn.insertRecords(ids.slice(i, i + 200).map((rid) => ({ attributes: { type: 'ContentDocumentLink' }, ContentDocumentId: doc, LinkedEntityId: rid, ShareType: 'V' })));
        }
      } catch (err) { toast(`${f.name}: ${err.message}`, 'bad'); }
    }
    st.textContent = `${ok} of ${chosen.length} uploaded to ${share ? `${ids.length} records (one shared File each)` : ids[0]}`;
    if (ok) list();
  }
  $('[data-el="up"]', root).addEventListener('change', (e) => { const chosen = [...e.target.files]; e.target.value = ''; uploadMany(chosen); });
  // Drag & drop files anywhere on this page.
  root.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); root.classList.add('drop-on'); } });
  root.addEventListener('dragleave', (e) => { if (e.target === root || !root.contains(e.relatedTarget)) root.classList.remove('drop-on'); });
  root.addEventListener('drop', (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); root.classList.remove('drop-on'); uploadMany([...e.dataTransfer.files]); });

  root.addEventListener('click', (e) => {
    const r = e.target.closest('[data-row]');
    if (r) { const i = Number(r.dataset.r); if (r.dataset.row === 'view') preview(files[i]); if (r.dataset.row === 'edit') edit(files[i]); if (r.dataset.row === 'del') askDelete([i]); return; }
    const t = e.target.closest('[data-a],[data-one]'); if (!t) return;
    if (t.dataset.one) return download([Number(t.dataset.one)]);
    const a = t.dataset.a;
    if (a === 'list') list();
    if (a === 'dl') download([...picked]);
    if (a === 'del') askDelete();
    if (a === 'all') { files.forEach((_, i) => picked.add(i)); draw(); }
    if (a === 'none') { picked.clear(); draw(); }
  });
  out.addEventListener('change', (e) => { const c = e.target.closest('[data-i]'); if (c) { if (c.checked) picked.add(Number(c.dataset.i)); else picked.delete(Number(c.dataset.i)); syncBtns(); } });

  return { receive({ recordId, arg }) { recordId ||= arg; if (recordId) { $('[data-el="ids"]', root).value = recordId; list(); } } };
}
