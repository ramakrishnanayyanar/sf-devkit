import { $, esc, spinner, errorBox, empty, table, toast, stamp } from '../util.js';
import { writeZip } from '../zip.js';
import { parseIds, listFiles, fileBytes, uploadFile, zipNames } from '../files.js';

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
      <label class="btn" title="Upload to the first record above">⬆ Upload to first record<input type="file" multiple data-el="up" hidden></label>
      <button class="btn" data-a="dl" disabled>⬇ Download selected</button>
      <span class="muted" data-el="st"></span>
    </div>
    <div data-el="out">${empty('Paste record Ids or a query, then List files.', '📎')}</div>`;
  const out = $('[data-el="out"]', root);
  const st = $('[data-el="st"]', root);
  const dl = $('[data-a="dl"]', root);

  async function recordIds() {
    const t = $('[data-el="ids"]', root).value.trim();
    if (/^select\b/i.test(t)) return (await conn.query(t, { max: 2000 })).records.map((r) => r.Id).filter(Boolean);
    return parseIds(t);
  }

  function draw() {
    dl.disabled = !picked.size;
    dl.textContent = `⬇ Download ${picked.size ? `${picked.size} selected` : 'selected'}`;
    out.innerHTML = files.length ? table([
      { key: 'pick', label: '', render: (f, i) => `<input type="checkbox" data-i="${i}" ${picked.has(i) ? 'checked' : ''} aria-label="Select ${esc(f.fileName)}">` },
      { key: 'fileName', label: 'File', render: (f, i) => `<button class="link" data-one="${i}">${esc(f.fileName)}</button>` },
      { key: 'kind', label: 'Kind', render: (f) => (f.kind === 'file' ? 'File' : 'Attachment') },
      { key: 'size', label: 'Size', render: (f) => size(f.size) },
      { key: 'recordId', label: 'Record' },
      { key: 'created', label: 'Created', render: (f) => esc(String(f.created || '').slice(0, 10)) },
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

  $('[data-el="up"]', root).addEventListener('change', async (e) => {
    const chosen = [...e.target.files]; e.target.value = '';
    if (!chosen.length) return;
    const ids = await recordIds().catch(() => []);
    if (!ids.length) { toast('Paste the record Id to upload to first', 'info'); return; }
    if (conn.isProduction && !confirm(`Production org: upload ${chosen.length} file(s) to ${ids[0]}?`)) return;
    let ok = 0;
    for (const f of chosen) {
      st.textContent = `Uploading ${f.name}…`;
      try { await uploadFile(conn, ids[0], f); ok++; } catch (err) { toast(`${f.name}: ${err.message}`, 'bad'); }
    }
    st.textContent = `${ok} of ${chosen.length} uploaded to ${ids[0]}`;
    if (ok) list();
  });

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-a],[data-one]'); if (!t) return;
    if (t.dataset.one) return download([Number(t.dataset.one)]);
    const a = t.dataset.a;
    if (a === 'list') list();
    if (a === 'dl') download([...picked]);
    if (a === 'all') { files.forEach((_, i) => picked.add(i)); draw(); }
    if (a === 'none') { picked.clear(); draw(); }
  });
  out.addEventListener('change', (e) => { const c = e.target.closest('[data-i]'); if (c) { if (c.checked) picked.add(Number(c.dataset.i)); else picked.delete(Number(c.dataset.i)); dl.disabled = !picked.size; dl.textContent = `⬇ Download ${picked.size} selected`; } });

  return { receive({ recordId, arg }) { recordId ||= arg; if (recordId) { $('[data-el="ids"]', root).value = recordId; list(); } } };
}
