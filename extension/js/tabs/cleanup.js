// Data Cleanup: find duplicates (any object), merge them (Account, Contact, Lead, Case), mass update fields,
// clean text values, and see how full each field is.
import { $, esc, fmtDate, spinner, errorBox, empty, toCSV, download, stamp, toast } from '../util.js';
import { confirmWrite } from '../guard.js';
import { coerce } from '../inlineedit.js';
import { canMerge, reparentRels, customMergeApex, MODES, autoMode, findDuplicates, pickMaster, mergeApex, mergeBatches, childRels, childCountSoql, childCounts, kidsText, CLEANERS, cleanValue, fillRateSoql, fillRates } from '../cleanup.js';

const SHOW_GROUPS = 300; // groups drawn at once; export has all
const UPDATE_MAX = 10000; // records per mass update run
const MATCHABLE = new Set(['string', 'email', 'phone', 'url', 'picklist', 'textarea', 'reference', 'id', 'date', 'double', 'int', 'currency']);
const TEXTY = new Set(['string', 'email', 'phone', 'url', 'textarea']);
const PRESETS = {
  Account: [['Same name', 'Name:company'], ['Name + billing city', 'Name:company,BillingCity:exact'], ['Same website', 'Website:domain'], ['Same phone', 'Phone:phone']],
  Contact: [['Same email', 'Email:email'], ['Same name + account', 'Name:name,AccountId:exact'], ['Same phone', 'Phone:phone'], ['Same name', 'Name:name']],
  Lead: [['Same email', 'Email:email'], ['Same name + company', 'Name:name,Company:company'], ['Same phone', 'Phone:phone'], ['Same company', 'Company:company']],
  Case: [['Same subject + contact', 'Subject:exact,ContactId:exact'], ['Same subject', 'Subject:exact']],
  '*': [['Same name', 'Name:name']],
};
const QUICK = [['Created in the last 2 years', 'CreatedDate = LAST_N_YEARS:2'], ['Changed this year', 'LastModifiedDate = THIS_YEAR'], ['Owned by me', 'OwnerId = :me'], ['Created by me', 'CreatedById = :me']];

export function mount(root, ctx) {
  const { conn } = ctx;
  let desc = null;
  let groups = [];
  let view = 'dups';
  const modeOpts = Object.entries(MODES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');

  root.innerHTML = `
    <div class="pane-head"><h2>🧹 Data Cleanup</h2><p class="sub">Find and merge duplicates, update many records at once, clean messy text and see which fields are empty. Everything runs as you, with your permissions, and a backup CSV downloads before anything changes.</p></div>
    <div class="dc-top">
      <div class="dc-obj"><small class="muted">Object</small><input class="input" data-el="obj" list="cl-objs" placeholder="Account, Contact, Invoice__c…" autocomplete="off"><datalist id="cl-objs"></datalist></div>
      <div class="dc-info" data-el="objinfo"><span class="muted">Pick an object to start.</span></div>
    </div>
    <div class="dc-tabs" role="tablist">${[['dups', '🔁 Find & merge duplicates'], ['update', '✏️ Mass update'], ['clean', '🧼 Clean values'], ['quality', '📊 Data quality']].map(([k, l]) => `<button class="dc-tab${k === view ? ' on' : ''}" data-view="${k}" role="tab">${l}</button>`).join('')}</div>

    <section data-sec="dups">
      <div class="br-card">
        <div class="br-h">Match records when… <span class="grow"></span><span data-el="presets" class="dc-presets"></span></div>
        <div data-el="rules"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="addrule">+ Add a field</button></div>
        <div class="br-h">Only these records <small class="muted">(optional)</small></div>
        <div class="dc-chips">${QUICK.map(([l, w]) => `<button class="srch-chip" data-quick="${esc(w)}">${esc(l)}</button>`).join('')}</div>
        <input class="input" data-el="where" placeholder="SOQL filter, e.g. CreatedDate = LAST_N_YEARS:2 AND Industry = 'Energy'">
        <div class="pkf"><label class="mini">Columns to compare <input class="input sm" data-el="showcols" list="cl-fields" placeholder="e.g. Phone, BillingCity, OwnerId" style="width:280px"></label><datalist id="cl-fields"></datalist>
          <span class="grow"></span><select class="input sm" data-el="max"><option value="10000">Scan up to 10,000</option><option value="50000" selected>Scan up to 50,000</option><option value="100000">Scan up to 100,000</option></select>
          <button class="btn primary" data-a="find">🔍 Find duplicates</button></div>
      </div>
      <div data-el="dupout"></div>
    </section>

    <section data-sec="update" hidden>
      <div class="br-card">
        <div class="br-h">Which records <small class="muted">(required)</small></div>
        <div class="dc-chips">${QUICK.map(([l, w]) => `<button class="srch-chip" data-uquick="${esc(w)}">${esc(l)}</button>`).join('')}</div>
        <input class="input" data-el="uwhere" placeholder="SOQL filter, e.g. Status = 'Open - Not Contacted' AND CreatedDate < LAST_N_MONTHS:6">
        <div class="br-h">Set these fields</div>
        <div data-el="urows"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="addu">+ Another field</button><span class="grow"></span><button class="btn primary" data-a="preview">👀 Preview</button></div>
      </div>
      <div data-el="updout"></div>
    </section>

    <section data-sec="clean" hidden>
      <div class="br-card">
        <div class="pkf"><label class="mini">Field <select class="input sm" data-el="cfield"><option value="">Text field…</option></select></label>
          <label class="mini">How <select class="input sm" data-el="chow">${Object.entries(CLEANERS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label></div>
        <input class="input" data-el="cwhere" placeholder="Only records where… (optional SOQL filter)">
        <div class="pkf"><span class="muted mini">Only records whose value actually changes are updated.</span><span class="grow"></span><button class="btn primary" data-a="cpreview">👀 Preview changes</button></div>
      </div>
      <div data-el="cleanout"></div>
    </section>

    <section data-sec="quality" hidden>
      <div class="br-card">
        <div class="pkf"><input class="input sm" data-el="qwhere" placeholder="Only records where… (optional SOQL filter)" style="flex:1">
          <label class="chk mini"><input type="checkbox" data-el="qcustom"> Custom fields only</label><button class="btn primary" data-a="quality">📊 Check fill rate</button></div>
        <div class="muted mini">Counts how many records have a value in each field, with one query. Long text fields can't be counted and are skipped.</div>
      </div>
      <div data-el="qout"></div>
    </section>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // ---------- object ----------
  let objsLoaded = false;
  el('obj').addEventListener('focus', async () => {
    if (objsLoaded) return;
    objsLoaded = true;
    try { $('#cl-objs', root).innerHTML = (await conn.describeGlobal()).sobjects.filter((o) => o.queryable && o.updateable && !/(History|Share|Feed|ChangeEvent|__mdt|__e)$/.test(o.name)).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); } catch (e) { objsLoaded = false; }
  });
  el('obj').addEventListener('change', loadObject);
  const fieldOf = (n) => desc?.fields.find((f) => f.name.toLowerCase() === String(n).toLowerCase());
  let nRules = 1;
  function drawRules(keep = []) {
    const match = [...desc.fields].sort((a, b) => a.label.localeCompare(b.label)).filter((f) => MATCHABLE.has(f.type) && !f.encrypted).map((f) => `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)})</option>`).join('');
    el('rules').innerHTML = Array.from({ length: nRules }, (_, i) => `<div class="dc-rule"><b>${i ? 'and' : 'Same'}</b>
      <select class="input sm" data-f="${i}"><option value="">${i ? 'another field…' : 'field…'}</option>${match}</select>
      <select class="input sm" data-m="${i}">${modeOpts}</select>${i ? `<button class="btn sm ghost" data-delrule="${i}" aria-label="Remove">✕</button>` : ''}</div>`).join('');
    keep.forEach((r, i) => { if (!r) return; const s = root.querySelector(`[data-f="${i}"]`); s.value = r.field; root.querySelector(`[data-m="${i}"]`).value = r.mode || autoMode(fieldOf(r.field), desc.name); });
  }
  function applyPreset(spec) {
    const rs = spec.split(',').map((x) => { const [field, mode] = x.split(':'); return { field: fieldOf(field)?.name, mode }; }).filter((r) => r.field);
    nRules = Math.max(1, rs.length);
    drawRules(rs);
  }
  async function loadObject() {
    const name = el('obj').value.trim();
    if (desc && desc.name.toLowerCase() === name.toLowerCase()) return;
    desc = null; groups = [];
    ['dupout', 'updout', 'cleanout', 'qout'].forEach((k) => { el(k).innerHTML = ''; });
    if (!/^\w+$/.test(name)) return;
    el('objinfo').innerHTML = spinner('Reading fields…');
    try {
      desc = await conn.describe(name);
      const fields = [...desc.fields].sort((a, b) => a.label.localeCompare(b.label));
      $('#cl-fields', root).innerHTML = fields.map((f) => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join('');
      el('cfield').innerHTML = '<option value="">Text field…</option>' + fields.filter((f) => TEXTY.has(f.type) && f.updateable && !f.calculated).map((f) => `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)})</option>`).join('');
      nUpd = 1; drawURows([]);
      el('presets').innerHTML = (PRESETS[desc.name] || PRESETS['*']).filter(([, spec]) => spec.split(',').every((x) => fieldOf(x.split(':')[0]))).map(([l, spec]) => `<button class="srch-chip" data-preset="${esc(spec)}">${esc(l)}</button>`).join('');
      nRules = 1; drawRules();
      const first = (PRESETS[desc.name] || PRESETS['*']).find(([, spec]) => spec.split(',').every((x) => fieldOf(x.split(':')[0])));
      if (first) applyPreset(first[1]);
      let count = '';
      try { count = (await conn.query(`SELECT COUNT() FROM ${desc.name}`)).totalSize.toLocaleString(); } catch (e) { /* large or not countable */ }
      el('objinfo').innerHTML = `<b>${esc(desc.label)}</b> <span class="muted">${esc(desc.name)}</span>${count ? ` · ${count} records` : ''} · ${canMerge(desc.name) ? `<span class="oc-env oc-dev">✓ can merge${/__c$/.test(desc.name) ? ' (moves related records, then deletes duplicates)' : ''}</span>` : '<span class="oc-env oc-sbx">find & export only</span>'}`;
    } catch (e) { el('objinfo').innerHTML = errorBox(e); }
  }

  // ---------- duplicates ----------
  const rules = () => Array.from({ length: nRules }, (_, i) => ({ field: root.querySelector(`[data-f="${i}"]`)?.value, mode: root.querySelector(`[data-m="${i}"]`)?.value })).filter((r) => r.field);
  const matchFields = () => rules().map((r) => r.field);
  const meWhere = (w) => w.replace(/:me\b/g, `'${String(conn.user?.Id || '').replace(/\W/g, '')}'`);
  let findSeq = 0;
  let lastScan = null;
  async function find() {
    const me = ++findSeq;
    if (!desc) { el('dupout').innerHTML = errorBox('Pick an object first.'); return; }
    const rs = rules();
    if (!rs.length) { el('dupout').innerHTML = errorBox('Pick at least one field to match on.'); return; }
    const where = meWhere(el('where').value.trim());
    const extra = ['Name', 'CreatedDate', 'LastModifiedDate'].filter((f) => fieldOf(f));
    const show = el('showcols').value.split(',').map((x) => fieldOf(x.trim())?.name).filter(Boolean);
    const cols = [...new Set(['Id', ...extra, ...rs.map((r) => r.field), ...show])];
    const soql = `SELECT ${cols.join(', ')} FROM ${desc.name}${where ? ` WHERE ${where}` : ''}${fieldOf('CreatedDate') ? ' ORDER BY CreatedDate' : ''}`;
    el('dupout').innerHTML = spinner('Reading records…');
    try {
      const res = await conn.query(soql, { max: Number(el('max').value), onProgress: (n, total) => { if (me === findSeq) el('dupout').innerHTML = spinner(`Reading records: ${n.toLocaleString()} of ${Number(total).toLocaleString()}…`); } });
      if (me !== findSeq) return;
      groups = findDuplicates(res.records, rs).map((g) => ({ ...g, on: true, over: {}, master: pickMaster(g.records, 'oldest', cols) }));
      lastScan = { scanned: res.records.length, total: res.totalSize, cols };
      el('dupout').innerHTML = `
        <div data-el="dsum"></div>
        <div class="dc-bar">
          <label class="mini">Keep <select class="input sm" data-el="master"><option value="oldest">the oldest record</option><option value="newest">the most recently changed</option><option value="filled">the one with most fields filled</option></select></label>
          <button class="btn sm ghost" data-a="all">Select all</button><button class="btn sm ghost" data-a="none">None</button>
          <input class="input sm" data-el="gq" placeholder="Search groups…"><span class="grow"></span>
          <button class="btn sm" data-a="csv">⬇ CSV</button>
          ${canMerge(desc.name) ? '<button class="btn danger" data-a="merge">🔀 Merge selected…</button>' : ''}
        </div>
        <p class="muted mini">✅ = the record that is kept. Click a <span class="dc-diff">highlighted value</span> in another row to copy it to the kept record when merging.</p>
        <div data-el="groups"></div>`;
      drawSummary(); drawGroups();
      if (canMerge(desc.name)) loadKids(me);
    } catch (e) { if (me === findSeq) el('dupout').innerHTML = errorBox(e); }
  }
  // Related records of every record in the groups shown, so you see what moves to the kept record.
  let kids = {}; let kidRels = [];
  async function loadKids(me) {
    kids = {}; kidRels = childRels(desc);
    if (!kidRels.length) return;
    const ids = groups.slice(0, SHOW_GROUPS).flatMap((g) => g.records.map((r) => r.Id));
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      let rows;
      try { rows = (await conn.query(childCountSoql(desc.name, kidRels, part))).records; } catch {
        // one relationship this org won't let us read: ask each alone and keep the ones that work
        const ok = [];
        for (const rel of kidRels) { try { await conn.query(childCountSoql(desc.name, [rel], part.slice(0, 1))); ok.push(rel); } catch { /* skip it */ } }
        kidRels = ok; if (!ok.length) return;
        rows = (await conn.query(childCountSoql(desc.name, kidRels, part)).catch(() => ({ records: [] }))).records;
      }
      if (me !== findSeq) return;
      Object.assign(kids, childCounts(rows, kidRels));
    }
    drawGroups();
  }
  const kidsOf = (ids) => { const t = {}; for (const id of ids) for (const [l, n] of Object.entries(kids[id] || {})) t[l] = (t[l] || 0) + n; return t; };

  function drawSummary() {
    if (!el('dsum')) return;
    const on = groups.filter((g) => g.on);
    const extra = on.reduce((n, g) => n + g.records.length - 1, 0);
    el('dsum').innerHTML = `<div class="cards">
      <div class="card"><div class="v">${lastScan.scanned.toLocaleString()}</div><div class="l">records scanned${lastScan.total > lastScan.scanned ? ` of ${Number(lastScan.total).toLocaleString()}` : ''}</div></div>
      <div class="card ${groups.length ? 'warn' : 'ok'}"><div class="v">${groups.length.toLocaleString()}</div><div class="l">duplicate groups</div></div>
      <div class="card"><div class="v">${on.length.toLocaleString()}</div><div class="l">groups selected</div></div>
      <div class="card"><div class="v">${extra.toLocaleString()}</div><div class="l">records to merge away</div></div></div>`;
  }
  function drawGroups() {
    const box = el('groups');
    if (!box) return;
    if (!groups.length) { box.innerHTML = empty('No duplicates found with these rules. Try a looser match (e.g. Company name) or fewer fields. 🎉', '🔁'); return; }
    const q = (el('gq')?.value || '').toLowerCase();
    const cols = lastScan.cols.filter((c) => c !== 'Id');
    const shown = groups.map((g, gi) => [g, gi]).filter(([g]) => !q || g.key.toLowerCase().includes(q) || g.records.some((r) => cols.some((c) => String(r[c] ?? '').toLowerCase().includes(q))));
    const val = (r, c) => (/Date$/.test(c) && r[c] ? fmtDate(r[c]) : r[c] ?? '');
    box.innerHTML = shown.slice(0, SHOW_GROUPS).map(([g, gi]) => {
      const m = g.records.find((r) => r.Id === g.master) || g.records[0];
      return `<div class="dc-group${g.on ? '' : ' off'}">
        <div class="dc-gh"><label class="chk"><input type="checkbox" data-g="${gi}" ${g.on ? 'checked' : ''}> <b>${esc(g.key)}</b></label><span class="pkb">${g.records.length}</span>
          ${Object.keys(g.over).length ? `<span class="muted mini">· ${Object.keys(g.over).length} value(s) taken from duplicates <button class="link mini" data-reset="${gi}">↺ undo</button></span>` : ''}</div>
        ${kidRels.length ? (() => { const mv = kidsText(kidsOf(g.records.map((r) => r.Id).filter((id) => id !== g.master))); return mv ? `<div class="muted mini" style="margin:0 0 6px">🔗 On merge, these move to the kept record: <b>${esc(mv)}</b></div>` : ''; })() : ''}
        <div class="table-wrap"><table class="grid"><thead><tr><th>Keep</th><th>Id</th>${cols.map((c) => `<th>${esc(fieldOf(c)?.label || c)}</th>`).join('')}${kidRels.length ? '<th>Related records</th>' : ''}</tr></thead><tbody>
          ${g.records.map((r) => { const keep = r.Id === g.master; return `<tr class="${keep ? 'dc-keep' : ''}"><td><input type="radio" name="m${gi}" data-g="${gi}" value="${esc(r.Id)}" ${keep ? 'checked' : ''} aria-label="Keep ${esc(r.Id)}">${keep ? ' ✅' : ''}</td>
            <td><a target="_blank" rel="noopener" href="${esc(conn.recordUrl(r.Id))}">${esc(r.Id)}</a></td>
            ${cols.map((c) => {
              if (keep && c in g.over) return `<td><b class="dc-over" title="Taken from a duplicate">${esc(g.over[c] ?? '')}</b></td>`;
              const differs = !keep && String(r[c] ?? '') !== String(m[c] ?? '') && r[c] != null && r[c] !== '' && fieldOf(c)?.updateable && !/Date$/.test(c);
              return `<td>${differs ? `<button class="dc-diff" data-take="${gi}|${esc(c)}|${esc(r.Id)}" title="Use this value on the kept record">${esc(val(r, c))}</button>` : esc(val(r, c))}</td>`;
            }).join('')}${kidRels.length ? `<td class="mini">${kids[r.Id] ? esc(kidsText(kids[r.Id])) || '<span class="muted">none</span>' : '<span class="muted">…</span>'}</td>` : ''}</tr>`; }).join('')}
        </tbody></table></div></div>`;
    }).join('') + (shown.length > SHOW_GROUPS ? `<div class="note">Showing the first ${SHOW_GROUPS} of ${shown.length} groups. Export CSV has all of them; merge works on every selected group.</div>` : '');
  }
  function exportCsv() {
    const cols = lastScan.cols;
    const rows = groups.flatMap((g, gi) => g.records.map((r) => ({ group: gi + 1, key: g.key, keep: r.Id === g.master ? 'KEEP' : 'merge', ...Object.fromEntries(cols.map((c) => [c, r[c] ?? ''])) })));
    download(`duplicates-${desc.name}-${stamp()}.csv`, toCSV([{ key: 'group', label: 'Group' }, { key: 'key', label: 'Match' }, { key: 'keep', label: 'Action' }, ...cols.map((c) => ({ key: c, label: c }))], rows));
  }
  async function merge() {
    const chosen = groups.filter((g) => g.on);
    const merges = chosen.map((g) => ({ masterId: g.master, dupIds: g.records.map((r) => r.Id).filter((id) => id !== g.master) }));
    if (!merges.length) { toast('Select at least one group.'); return; }
    const n = merges.reduce((s, m) => s + m.dupIds.length, 0);
    const moving = kidsText(kidsOf(merges.flatMap((m) => m.dupIds)));
    const overs = chosen.filter((g) => Object.keys(g.over).length);
    if (!(await confirmWrite(conn, `Merge ${merges.length} ${desc.label} group(s)? ${n} record(s) will be merged into the record marked Keep and moved to the Recycle Bin (restorable for 15 days). Related records move to the kept record${moving ? ` (${moving})` : ''}.${/__c$/.test(desc.name) ? ' Custom object: DevKit moves every child lookup to the kept record, then deletes the duplicates; if any step fails, that batch is rolled back. Files, notes and attachments are not moved.' : ''}${overs.length ? ` First, ${overs.length} kept record(s) get the values you picked from their duplicates.` : ''} A CSV of every group downloads first.`))) return;
    exportCsv();
    const done = el('dsum');
    try {
      if (overs.length) {
        done.innerHTML = spinner('Copying picked values to the kept records…');
        const recs = overs.map((g) => ({ attributes: { type: desc.name }, Id: g.master, ...g.over }));
        for (let i = 0; i < recs.length; i += 200) {
          const res = await conn.updateRecords(recs.slice(i, i + 200));
          const bad = res.find((r) => !r.success);
          if (bad) throw new Error(`Could not copy values to a kept record: ${(bad.errors || []).map((x) => x.message).join('; ')}. Nothing was merged.`);
        }
      }
      const custom = /__c$/.test(desc.name), rels = custom ? reparentRels(desc) : [];
      const batches = mergeBatches(merges, custom ? 50 : 40);
      for (let i = 0; i < batches.length; i++) {
        done.innerHTML = spinner(`Merging: batch ${i + 1} of ${batches.length}…`);
        const r = await conn.executeAnonymous(custom ? customMergeApex(desc.name, batches[i], rels) : mergeApex(desc.name, batches[i]));
        if (!r.compiled) throw new Error(`Apex did not compile: ${r.compileProblem}`);
        if (!r.success) throw new Error(r.exceptionMessage || 'Merge failed.');
      }
      const all = merges.flatMap((m) => m.dupIds);
      const left = new Set();
      for (let i = 0; i < all.length; i += 300) {
        const ids = all.slice(i, i + 300).map((id) => `'${id}'`).join(',');
        (await conn.query(`SELECT Id FROM ${desc.name} WHERE Id IN (${ids})`)).records.forEach((r) => left.add(r.Id.slice(0, 15)));
      }
      const failed = all.filter((id) => left.has(id.slice(0, 15)));
      const okGroups = new Set(merges.filter((m) => m.dupIds.every((id) => !left.has(id.slice(0, 15)))).map((m) => m.masterId));
      groups = groups.filter((g) => !(g.on && okGroups.has(g.master)));
      drawSummary(); drawGroups();
      el('dsum').insertAdjacentHTML('afterbegin', failed.length
        ? errorBox(`Merged ${all.length - failed.length} record(s); ${failed.length} could not be merged (still listed). Common reasons: different record types, owners you can't edit, a validation rule, or a Person Account. Check Debug Logs for "SFDK merge".`)
        : `<div class="note">✅ Merged ${all.length} record(s). They are in the Recycle Bin for 15 days.</div>`);
      // Check that the related records really are on the kept records now.
      const kept = [...okGroups].slice(0, 100);
      if (kidRels.length && kept.length && moving) {
        const now = childCounts((await conn.query(childCountSoql(desc.name, kidRels, kept)).catch(() => ({ records: [] }))).records, kidRels);
        const total = {}; for (const m of Object.values(now)) for (const [l, c] of Object.entries(m)) total[l] = (total[l] || 0) + c;
        el('dsum').insertAdjacentHTML('afterbegin', `<div class="note">🔗 Related records on the kept record(s) now: <b>${esc(kidsText(total) || 'none')}</b></div>`);
      }
    } catch (e) { done.innerHTML = errorBox(e); }
  }

  // ---------- mass update (several fields) ----------
  let nUpd = 1;
  let pending = null;
  const readU = () => Array.from({ length: nUpd }, (_, i) => ({ f: root.querySelector(`[data-uf="${i}"]`)?.value || '', v: root.querySelector(`[data-uv="${i}"]`)?.value || '' }));
  function drawURows(keep = readU()) {
    if (!desc) return;
    keep = Array.from({ length: nUpd }, (_, i) => keep[i] || { f: '', v: '' });
    const opts = [...desc.fields].sort((a, b) => a.label.localeCompare(b.label)).filter((f) => f.updateable && !f.calculated).map((f) => `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)})</option>`).join('');
    el('urows').innerHTML = keep.map((k, i) => {
      const f = fieldOf(k.f);
      const pick = f?.type === 'boolean' ? ['true', 'false'] : (f?.picklistValues || []).filter((p) => p.active).map((p) => p.value);
      return `<div class="dc-rule"><select class="input sm" data-uf="${i}"><option value="">Field…</option>${opts}</select><b>=</b>
        ${pick.length ? `<select class="input sm" data-uv="${i}"><option value="">(blank)</option>${pick.map((v) => `<option${v === k.v ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`
        : `<input class="input sm" data-uv="${i}" value="${esc(k.v)}" placeholder="${f ? `${f.type}${f.type === 'date' ? ' YYYY-MM-DD' : ''} (blank = clear)` : 'New value'}" ${/int|double|currency|percent/.test(f?.type) ? 'type="number" step="any"' : f?.type === 'date' ? 'type="date"' : ''}>`}
        ${i ? `<button class="btn sm ghost" data-delu="${i}" aria-label="Remove">✕</button>` : ''}</div>`;
    }).join('');
    keep.forEach((k, i) => { root.querySelector(`[data-uf="${i}"]`).value = k.f; });
  }
  async function preview() {
    pending = null;
    const out = el('updout');
    if (!desc) { out.innerHTML = errorBox('Pick an object first.'); return; }
    const where = meWhere(el('uwhere').value.trim());
    if (!where) { out.innerHTML = errorBox('Add a filter so only the records you mean are changed.'); return; }
    const sets = [];
    for (let i = 0; i < nUpd; i++) {
      const f = fieldOf(root.querySelector(`[data-uf="${i}"]`).value);
      if (!f) continue;
      try { sets.push({ field: f, value: coerce(root.querySelector(`[data-uv="${i}"]`).value, f) }); } catch (e) { out.innerHTML = errorBox(`${f.label}: ${e.message}`); return; }
    }
    if (!sets.length) { out.innerHTML = errorBox('Pick at least one field to set.'); return; }
    out.innerHTML = spinner('Counting records…');
    try {
      const show = [...new Set(['Id', ...(fieldOf('Name') ? ['Name'] : []), ...sets.map((s) => s.field.name)])];
      const res = await conn.query(`SELECT ${show.join(', ')} FROM ${desc.name} WHERE ${where}`, { max: UPDATE_MAX });
      if (!res.records.length) { out.innerHTML = empty('No records match this filter.'); return; }
      pending = { sets, records: res.records };
      const more = res.totalSize > res.records.length;
      out.innerHTML = `<div class="br-card"><div class="br-h">${res.records.length.toLocaleString()} record(s) will change ${more ? `<span class="muted mini">(${Number(res.totalSize).toLocaleString()} match; ${UPDATE_MAX.toLocaleString()} per run)</span>` : ''}</div>
        <div class="dc-chips">${sets.map((s) => `<span class="fchip">${esc(s.field.label)} → <b>${esc(s.value === null ? '(blank)' : String(s.value))}</b></span>`).join('')}</div>
        <div class="table-wrap"><table class="grid"><thead><tr>${show.map((c) => `<th>${esc(fieldOf(c)?.label || c)}${sets.some((s) => s.field.name === c) ? ' (now → new)' : ''}</th>`).join('')}</tr></thead><tbody>
        ${res.records.slice(0, 8).map((r) => `<tr>${show.map((c) => { const s = sets.find((x) => x.field.name === c); return `<td>${s ? `<span class="muted">${esc(r[c] ?? '—')}</span> → <b>${esc(s.value === null ? '(blank)' : String(s.value))}</b>` : esc(r[c] ?? '')}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
        ${res.records.length > 8 ? `<div class="note">…and ${(res.records.length - 8).toLocaleString()} more.</div>` : ''}
        <div class="pkf"><span class="grow"></span><button class="btn danger" data-a="update">Update ${res.records.length.toLocaleString()} record(s)…</button></div></div>`;
    } catch (e) { out.innerHTML = errorBox(e); }
  }
  async function writeAll(out, recs, label, backupCols, backupRows) {
    if (!(await confirmWrite(conn, `${label}? A backup CSV of the current values downloads first, so you can put them back with Data Import (Update).`))) return;
    download(`backup-${desc.name}-${stamp()}.csv`, toCSV(backupCols.map((c) => ({ key: c, label: c })), backupRows));
    const errors = [];
    let ok = 0;
    try {
      for (let i = 0; i < recs.length; i += 200) {
        out.innerHTML = spinner(`Updating: ${i.toLocaleString()} of ${recs.length.toLocaleString()}…`);
        const part = recs.slice(i, i + 200);
        const res = await conn.updateRecords(part);
        res.forEach((r, j) => { if (r.success) ok++; else errors.push({ Id: part[j].Id, error: (r.errors || []).map((x) => x.message).join('; ') }); });
      }
    } catch (e) { errors.push({ Id: '', error: e.message || String(e) }); }
    lastErrors = errors;
    out.innerHTML = `<div class="note">${errors.length ? '⚠️' : '✅'} Updated ${ok.toLocaleString()} record(s)${errors.length ? `, ${errors.length} failed` : ''}. To undo, load the backup CSV in Data Import (Update).</div>${errors.length ? '<button class="btn sm" data-a="errcsv">⬇ Errors CSV</button>' : ''}`;
  }
  async function update() {
    if (!pending) return;
    const { sets, records } = pending;
    pending = null;
    const recs = records.map((r) => ({ attributes: { type: desc.name }, Id: r.Id, ...Object.fromEntries(sets.map((s) => [s.field.name, s.value])) }));
    const cols = ['Id', ...sets.map((s) => s.field.name)];
    await writeAll(el('updout'), recs, `Set ${sets.map((s) => `${s.field.label} = ${s.value === null ? '(blank)' : s.value}`).join(', ')} on ${recs.length} ${desc.label} record(s)`, cols, records.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? '']))));
  }
  let lastErrors = [];

  // ---------- clean values ----------
  let cleanPending = null;
  async function cleanPreview() {
    const out = el('cleanout');
    cleanPending = null;
    const f = fieldOf(el('cfield').value);
    if (!desc || !f) { out.innerHTML = errorBox('Pick an object and a text field.'); return; }
    const how = el('chow').value;
    const where = meWhere(el('cwhere').value.trim());
    out.innerHTML = spinner('Reading values…');
    try {
      const res = await conn.query(`SELECT Id, ${fieldOf('Name') && f.name !== 'Name' ? 'Name, ' : ''}${f.name} FROM ${desc.name} WHERE ${f.name} != null${where ? ` AND (${where})` : ''}`, { max: UPDATE_MAX });
      const changes = res.records.map((r) => ({ r, after: cleanValue(r[f.name], how) })).filter((x) => x.after !== x.r[f.name]);
      if (!changes.length) { out.innerHTML = empty(`All ${res.records.length.toLocaleString()} value(s) are already clean. 🎉`, '🧼'); return; }
      cleanPending = { f, changes };
      out.innerHTML = `<div class="br-card"><div class="br-h">${changes.length.toLocaleString()} of ${res.records.length.toLocaleString()} value(s) will change</div>
        <div class="table-wrap"><table class="grid"><thead><tr><th>Record</th><th>Now</th><th>After</th></tr></thead><tbody>
        ${changes.slice(0, 15).map(({ r, after }) => `<tr><td><a target="_blank" rel="noopener" href="${esc(conn.recordUrl(r.Id))}">${esc(r.Name || r.Id)}</a></td><td class="muted"><code>${esc(JSON.stringify(r[f.name]))}</code></td><td><b><code>${esc(JSON.stringify(after))}</code></b></td></tr>`).join('')}</tbody></table></div>
        ${changes.length > 15 ? `<div class="note">…and ${(changes.length - 15).toLocaleString()} more.</div>` : ''}
        <div class="pkf"><span class="grow"></span><button class="btn danger" data-a="clean">🧼 Clean ${changes.length.toLocaleString()} value(s)…</button></div></div>`;
    } catch (e) { out.innerHTML = errorBox(e); }
  }
  async function clean() {
    if (!cleanPending) return;
    const { f, changes } = cleanPending;
    cleanPending = null;
    await writeAll(el('cleanout'), changes.map(({ r, after }) => ({ attributes: { type: desc.name }, Id: r.Id, [f.name]: after })), `Clean ${f.label} on ${changes.length} ${desc.label} record(s)`, ['Id', f.name], changes.map(({ r }) => ({ Id: r.Id, [f.name]: r[f.name] })));
  }

  // ---------- data quality ----------
  async function quality() {
    const out = el('qout');
    if (!desc) { out.innerHTML = errorBox('Pick an object first.'); return; }
    const fields = desc.fields.filter((f) => f.aggregatable && f.name !== 'Id' && !['textarea', 'base64', 'location', 'address'].includes(f.type) && (!el('qcustom').checked || f.custom)).map((f) => f.name);
    if (!fields.length) { out.innerHTML = empty('No countable fields.'); return; }
    out.innerHTML = spinner('Counting…');
    try {
      const where = meWhere(el('qwhere').value.trim());
      const rows = [];
      for (let i = 0; i < fields.length; i += 100) {
        const part = fields.slice(i, i + 100);
        const r = (await conn.query(fillRateSoql(desc.name, part, where))).records[0] || {};
        rows.push(...fillRates(r, part));
      }
      rows.sort((a, b) => a.pct - b.pct);
      const total = rows[0]?.total || 0;
      const empties = rows.filter((x) => x.filled === 0).length;
      out.innerHTML = `<div class="cards"><div class="card"><div class="v">${total.toLocaleString()}</div><div class="l">records</div></div>
        <div class="card ${empties ? 'warn' : 'ok'}"><div class="v">${empties}</div><div class="l">fields never filled</div></div>
        <div class="card"><div class="v">${rows.filter((x) => x.pct < 20).length}</div><div class="l">fields under 20% filled</div></div></div>
        <div class="pkf"><span class="grow"></span><button class="btn sm" data-a="qcsv">⬇ CSV</button></div>
        <div class="dc-q">${rows.map((x) => `<div class="dc-qr"><span class="dc-qn">${esc(fieldOf(x.field)?.label || x.field)} <small class="muted">${esc(x.field)}</small></span>
          <div class="bar ${x.pct < 20 ? 'bad' : x.pct < 60 ? 'warn' : 'ok'}"><span style="width:${x.pct}%"></span></div><b>${x.pct}%</b><small class="muted">${x.filled.toLocaleString()}</small></div>`).join('')}</div>`;
      lastQuality = rows.map((x) => ({ ...x, label: fieldOf(x.field)?.label }));
    } catch (e) { out.innerHTML = errorBox(e); }
  }
  let lastQuality = [];

  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    if (v) { view = v.dataset.view; root.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b === v)); root.querySelectorAll('[data-sec]').forEach((s) => { s.hidden = s.dataset.sec !== view; }); return; }
    const pr = e.target.closest('[data-preset]');
    if (pr && desc) { applyPreset(pr.dataset.preset); return; }
    const qk = e.target.closest('[data-quick],[data-uquick]');
    if (qk) { const inp = el(qk.dataset.quick ? 'where' : 'uwhere'); const w = qk.dataset.quick || qk.dataset.uquick; if (!inp.value.includes(w)) inp.value = inp.value.trim() ? `${inp.value.trim()} AND ${w}` : w; return; }
    const tk = e.target.closest('[data-take]');
    if (tk) { const [gi, c, id] = tk.dataset.take.split('|'); const g = groups[+gi]; g.over[c] = g.records.find((r) => r.Id === id)[c]; drawGroups(); return; }
    const rs = e.target.closest('[data-reset]');
    if (rs) { groups[+rs.dataset.reset].over = {}; drawGroups(); return; }
    const dr = e.target.closest('[data-delrule]');
    if (dr) { const keep = rules().filter((_, i) => i !== +dr.dataset.delrule); nRules = Math.max(1, nRules - 1); drawRules(keep); return; }
    const du = e.target.closest('[data-delu]');
    if (du) { const keep = readU().filter((_, k) => k !== +du.dataset.delu); nUpd--; drawURows(keep); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'addrule' && desc && nRules < 4) { const keep = rules(); nRules++; drawRules(keep); }
    if (a === 'addu' && desc && nUpd < 10) { const keep = readU(); nUpd++; drawURows(keep); }
    if (a === 'find') find();
    if (a === 'csv') exportCsv();
    if (a === 'merge') merge();
    if (a === 'all' || a === 'none') { groups.forEach((g) => { g.on = a === 'all'; }); drawSummary(); drawGroups(); }
    if (a === 'preview') preview();
    if (a === 'update') update();
    if (a === 'cpreview') cleanPreview();
    if (a === 'clean') clean();
    if (a === 'quality') quality();
    if (a === 'qcsv') download(`fill-rate-${desc.name}-${stamp()}.csv`, toCSV(['field', 'label', 'filled', 'total', 'pct'], lastQuality));
    if (a === 'errcsv') download(`update-errors-${stamp()}.csv`, toCSV([{ key: 'Id', label: 'Id' }, { key: 'error', label: 'Error' }], lastErrors));
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.f !== undefined) root.querySelector(`[data-m="${t.dataset.f}"]`).value = autoMode(fieldOf(t.value), desc?.name);
    if (t.dataset.el === 'master') { for (const g of groups) { g.master = pickMaster(g.records, t.value, matchFields()); g.over = {}; } drawGroups(); }
    if (t.dataset.uf !== undefined) { pending = null; drawURows(); }
    if (t.dataset.g !== undefined) { const g = groups[t.dataset.g]; if (t.type === 'radio') { g.master = t.value; g.over = {}; drawGroups(); } else { g.on = t.checked; t.closest('.dc-group')?.classList.toggle('off', !t.checked); } drawSummary(); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.dataset.el === 'gq') { drawGroups(); const q = el('gq'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
    if (e.target.dataset.el === 'uwhere' || e.target.dataset.uv !== undefined) { pending = null; if (el('updout').querySelector('[data-a="update"]')) el('updout').innerHTML = '<div class="note">Changed: click Preview again.</div>'; }
  });
  return { receive({ object }) { if (object) { el('obj').value = object; loadObject(); } } };
}
