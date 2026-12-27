// ♻️ Recycle Bin: deleted records of the objects you pick (queryAll, IsDeleted = true), with Restore.
import { $, esc, spinner, errorBox, empty, table, toast, fmtDate, load, save, toCSV, download, stamp } from '../util.js';
import { writeZip } from '../zip.js';
import { confirmWrite } from '../guard.js';
import { DEFAULT_OBJECTS, deletedRecords, restoreNotes } from '../recycle.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  const picked = new Set();
  root.innerHTML = `
    <div class="pane-head"><h2>♻️ Recycle Bin</h2>
      <p class="sub">Records deleted in the last 15 days, for the objects you list. Tick them and Restore. Records emptied from the bin, or older than 15 days, are gone for good.</p></div>
    <div class="toolbar">
      <input class="input" data-el="objs" list="rbObjs" style="flex:1;min-width:280px" placeholder="${DEFAULT_OBJECTS}"><datalist id="rbObjs"></datalist>
      <button class="btn sm" data-a="custom" title="Add every custom object you can delete">＋ All custom objects</button>
      <button class="btn primary" data-a="find">Show deleted records</button>
    </div>
    <div class="toolbar">
      <input class="input" data-el="q" placeholder="Filter by name, object or who deleted it…" style="min-width:260px">
      <span class="grow"></span><span class="muted" data-el="st"></span>
      <label class="chk" title="On: every field of each record, read by Id (one CSV per object, a zip when there are several). Off: only this list."><input type="checkbox" data-el="allf" checked> All fields</label>
      <button class="btn" data-a="export" disabled>⬇ Export</button>
      <button class="btn primary" data-a="restore" disabled>♻️ Restore selected</button>
      <button class="btn danger" data-a="empty" disabled title="Delete the ticked records for good (export them first)">🔥 Empty selected</button>
    </div>
    <div data-el="out">${empty('Click "Show deleted records".', '♻️')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const restoreBtn = $('[data-a="restore"]', root);
  let global = null;
  const deletable = async () => (global ||= (await conn.describeGlobal()).sobjects.filter((o) => o.queryable && o.deletable && o.undeletable !== false));
  load('recycleObjects', DEFAULT_OBJECTS).then((v) => { el('objs').value = v; }).catch(() => { el('objs').value = DEFAULT_OBJECTS; });
  deletable().then((l) => { $('#rbObjs', root).innerHTML = l.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); }).catch(() => {});

  const shown = () => {
    const q = el('q').value.trim().toLowerCase();
    return rows.filter((r) => !q || `${r.name} ${r.object} ${r.by}`.toLowerCase().includes(q));
  };
  function draw() {
    const list = shown();
    const ex = $('[data-a="export"]', root); ex.disabled = !rows.length; ex.textContent = picked.size ? `⬇ Export ${picked.size} selected` : '⬇ Export all shown';
    $('[data-a="empty"]', root).disabled = !picked.size;
    restoreBtn.disabled = !picked.size;
    restoreBtn.textContent = `♻️ Restore ${picked.size || ''} selected`.replace('  ', ' ');
    el('out').innerHTML = rows.length ? table([
      { key: 'p', label: '', render: (r) => `<input type="checkbox" data-id="${esc(r.id)}" ${picked.has(r.id) ? 'checked' : ''} aria-label="Select ${esc(r.name)}">` },
      { key: 'object', label: 'Object' },
      { key: 'name', label: 'Name' },
      { key: 'id', label: 'Id' },
      { key: 'when', label: 'Deleted', render: (r) => esc(fmtDate(r.when)) },
      { key: 'by', label: 'Deleted by' },
    ], list, { maxRows: 5000 }) + `<div class="toolbar"><button class="btn sm ghost" data-a="all">Select all shown</button><button class="btn sm ghost" data-a="none">None</button><span class="muted mini">${list.length} of ${rows.length} deleted record(s)</span></div>`
      : empty('No deleted records for these objects.');
  }

  async function find() {
    const names = el('objs').value.split(/[\s,;]+/).filter(Boolean);
    if (!names.length) { el('objs').value = DEFAULT_OBJECTS; return find(); }
    save('recycleObjects', names.join(', ')).catch(() => {});
    el('out').innerHTML = spinner('Looking in the Recycle Bin…');
    picked.clear();
    const r = await deletedRecords(conn, names, { onObject: (o) => { el('st').textContent = `${o}…`; } });
    rows = r.rows; const { failed } = r;
    el('st').textContent = failed.length ? `${failed.length} object(s) skipped` : '';
    draw();
    if (failed.length) toast(failed.slice(0, 3).join(' · '), 'warn');
  }

  // ⬇ Export: the ticked rows, or all shown. With All fields, every field of each record, per object.
  async function exportRows() {
    const list = picked.size ? rows.filter((r) => picked.has(r.id)) : shown();
    if (!list.length) return;
    list.forEach((r) => exported.add(r.id));
    const name = `recycle-bin_${stamp()}`;
    if (!el('allf').checked) {
      download(`${name}.csv`, toCSV([{ key: 'object', label: 'Object' }, { key: 'name', label: 'Name' }, { key: 'id', label: 'Id' }, { key: 'when', label: 'Deleted' }, { key: 'by', label: 'Deleted by' }], list));
      return;
    }
    const byObj = new Map(); for (const r of list) (byObj.get(r.object) || byObj.set(r.object, []).get(r.object)).push(r.id);
    const files = [];
    for (const [obj, ids] of byObj) {
      el('st').textContent = `Reading ${obj}…`;
      const fields = (await conn.describe(obj)).fields.filter((f) => !['address', 'location'].includes(f.type)).map((f) => f.name);
      const recs = [];
      for (let i = 0; i < ids.length; i += 200) {
        const r = await conn.query(`SELECT ${fields.join(', ')} FROM ${obj} WHERE Id IN ('${ids.slice(i, i + 200).join("','")}')`, { all: true, max: 200 });
        recs.push(...r.records.map(({ attributes, ...x }) => x)); // eslint-disable-line no-unused-vars
      }
      files.push({ name: `${obj}.csv`, data: toCSV(fields, recs) });
    }
    el('st').textContent = '';
    if (files.length === 1) download(`${name}_${files[0].name}`, files[0].data);
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(writeZip(files)); a.download = `${name}.zip`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
    toast(`Exported ${list.length} record(s)`, 'ok');
  }

  // 🔥 Empty: deletes the ticked records for good (Database.emptyRecycleBin). Asks to export first.
  let exported = new Set();
  async function emptyBin() {
    const ids = [...picked];
    const notSaved = ids.filter((id) => !exported.has(id)).length;
    const msg = `Delete ${ids.length} record(s) FOR GOOD? They can't be restored afterwards, not even by Salesforce Support.${notSaved ? `\n\n${notSaved} of them were not exported here yet: click ⬇ Export first to keep a copy.` : ''}`;
    if (!(await confirmWrite(conn, msg, { typeName: true }))) return;
    let ok = 0; const errs = [];
    for (let i = 0; i < ids.length; i += 200) {
      el('st').textContent = `Emptying ${Math.min(i + 200, ids.length)} of ${ids.length}…`;
      const list = ids.slice(i, i + 200).filter((x) => /^[a-zA-Z0-9]{15,18}$/.test(x));
      const r = await conn.executeAnonymousWithLog(`List<Database.EmptyRecycleBinResult> rs = Database.emptyRecycleBin(new List<Id>{${list.map((x) => `'${x}'`).join(',')}});
for (Database.EmptyRecycleBinResult x : rs) { if (!x.isSuccess()) System.debug(LoggingLevel.ERROR, 'RB_FAIL:' + x.getId() + ':' + (x.getErrors().isEmpty() ? '' : x.getErrors()[0].getMessage())); }`, [['Apex_code', 'ERROR']]);
      if (!r.compiled || !r.success) { errs.push(r.compileProblem || r.exceptionMessage); break; }
      const fails = (r.debugLog || '').split('\n').filter((l) => l.includes('|USER_DEBUG|') && l.includes('RB_FAIL:')).map((l) => l.slice(l.indexOf('RB_FAIL:') + 8));
      ok += list.length - fails.length; errs.push(...fails);
    }
    el('st').textContent = `${ok} deleted for good${errs.length ? `, ${errs.length} failed` : ''}`;
    if (errs.length) toast(errs[0], 'bad'); else toast(`${ok} record(s) emptied from the Recycle Bin`, 'ok');
    picked.clear(); find();
  }

  async function restore() {
    const ids = [...picked];
    const counts = {}; for (const r of rows) if (picked.has(r.id)) counts[r.object] = (counts[r.object] || 0) + 1;
    el('st').textContent = 'Checking what a restore will run…';
    const objs = Object.keys(counts).map((o) => `'${o.replace(/[^\w]/g, '')}'`).join(',');
    const trig = objs ? await conn.query(`SELECT Name, TableEnumOrId, UsageAfterUndelete, Status FROM ApexTrigger WHERE TableEnumOrId IN (${objs})`).then((r) => r.records, () => []) : [];
    el('st').textContent = '';
    if (!(await confirmWrite(conn, `Restore ${ids.length} record(s) from the Recycle Bin?\n\n${restoreNotes(counts, trig)}`))) return;
    let ok = 0; const errs = [];
    for (let i = 0; i < ids.length; i += 200) {
      el('st').textContent = `Restoring ${Math.min(i + 200, ids.length)} of ${ids.length}…`;
      try {
        for (const r of await conn.undeleteRecords(ids.slice(i, i + 200))) { if (r.success) ok++; else errs.push(r.errors[0]?.message || 'failed'); }
      } catch (e) { errs.push(e.message); break; }
    }
    el('st').textContent = `${ok} restored${errs.length ? `, ${errs.length} failed` : ''}`;
    if (errs.length) toast(errs[0], 'bad'); else toast(`${ok} record(s) restored`, 'ok');
    rows = rows.filter((r) => !picked.has(r.id) || errs.length); picked.clear();
    if (errs.length) find(); else draw();
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'find') find();
    if (a === 'restore') restore().catch((err) => toast(err.message, 'bad'));
    if (a === 'empty') emptyBin().catch((err) => toast(err.message, 'bad'));
    if (a === 'export') exportRows().catch((err) => { el('st').textContent = ''; toast(err.message, 'bad'); });
    if (a === 'all') { shown().forEach((r) => picked.add(r.id)); draw(); }
    if (a === 'none') { picked.clear(); draw(); }
    if (a === 'custom') {
      try {
        const have = new Set(el('objs').value.split(/[\s,;]+/).filter(Boolean));
        (await deletable()).filter((o) => o.custom && o.name.endsWith('__c')).forEach((o) => have.add(o.name));
        el('objs').value = [...have].join(', ');
      } catch (err) { toast(err.message, 'bad'); }
    }
  });
  el('out').addEventListener('change', (e) => { const c = e.target.closest('[data-id]'); if (!c) return; if (c.checked) picked.add(c.dataset.id); else picked.delete(c.dataset.id); restoreBtn.disabled = !picked.size; $('[data-a="empty"]', root).disabled = !picked.size; restoreBtn.textContent = `♻️ Restore ${picked.size || ''} selected`.replace('  ', ' '); $('[data-a="export"]', root).textContent = picked.size ? `⬇ Export ${picked.size} selected` : '⬇ Export all shown'; });
  el('q').addEventListener('input', draw);
  el('objs').addEventListener('keydown', (e) => { if (e.key === 'Enter') find(); });
  return {};
}
