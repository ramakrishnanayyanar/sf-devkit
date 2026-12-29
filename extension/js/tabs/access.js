import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, debounce, toast, load, save } from '../util.js';
import { confirmWrite } from '../guard.js';
import {
  OBJ_PERMS, RISKY_PERMS, CATEGORIES, loadSets, loadSnapshots, compareRows, setName, findDuplicates,
  mergeSnapshots, migrationPlan, applySystemPerms, insertCollection, systemPermFields, permLabel, apiName, idList, chunk,
  applyObjDeps, applyFieldDeps, cloneSnaps, diffChanges, changeCount, saveChanges,
  traceStatus, objText, findRedundant, baselineFromRows, diffBaseline, rowCoverage, nonEmptyColumns, expandObjectRows,
  loadFieldMeta, buildReportHtml,
} from '../access-core.js';

const MAX_COMPARE = 20;

export function mount(root, ctx) {
  const { conn } = ctx;
  let sets = null; // all PermissionSet rows
  const byId = {};

  root.innerHTML = `
    <div class="pane-head"><h2>🧭 Access Studio</h2><p class="sub">Compare profiles and permission sets, audit who has risky access, and move profile permissions into permission sets. To give or take back access for many users at once, use <button class="link" data-goto-bulk>👥 Bulk Assign</button>.</p></div>
    <div class="subtabs" role="tablist">
      <button class="subtab sel" data-sub="compare">⚖️ Compare</button>
      <button class="subtab" data-sub="analyze">🗃 Permission Sets &amp; Groups</button>
      <button class="subtab" data-sub="effective">👤 Access Trace</button>
      <button class="subtab" data-sub="migrate">🔁 Profile → Permission Set</button>
      <button class="subtab" data-sub="manage">🗂 Permission Manager</button>
      <button class="subtab" data-sub="groups">👥 Groups &amp; Queues</button>
    </div>
    <div data-sub-pane="compare"></div>
    <div data-sub-pane="analyze" hidden></div>
    <div data-sub-pane="effective" hidden></div>
    <div data-sub-pane="migrate" hidden></div>
    <div data-sub-pane="manage" hidden></div>
    <div data-sub-pane="groups" hidden></div>`;
  root.querySelector('[data-goto-bulk]')?.addEventListener('click', () => ctx.go('bulkassign'));

  const pane = (n) => $(`[data-sub-pane="${n}"]`, root);
  const isProd = () => conn.isProduction;

  async function ensureSets() {
    if (!sets) {
      sets = await loadSets(conn);
      for (const s of sets) byId[s.Id] = s;
    }
    return sets;
  }
  const userCols = {}; // 'U:<id>' -> { name, username, psIds }
  const nameOf = (id) => (userCols[id] ? `User: ${userCols[id].name}` : setName(byId[id]) || id);

  // ---------------------------------------------------------------- Compare
  const compareState = { selected: new Set(), result: null };
  function renderCompare() {
    const p = pane('compare');
    p.innerHTML = `
      <div class="split-2">
        <div>
          <h4>1. Pick up to ${MAX_COMPARE} profiles, permission sets or users</h4>
          <input class="input wide" data-el="cq" placeholder="Filter by name…">
          <div class="chips-line"><label class="chk"><input type="checkbox" data-el="cprof" checked> Profiles</label>
          <label class="chk"><input type="checkbox" data-el="cps" checked> Permission sets</label>
          <label class="chk"><input type="checkbox" data-el="cgrp"> Groups</label></div>
          <div class="picklist" data-el="clist">${spinner('Loading…')}</div>
          <div class="form-grid"><label>Add a user (shows their total access) <input class="input" data-el="cu" placeholder="Type a name…" list="cmpUsers" autocomplete="off"><datalist id="cmpUsers"></datalist></label>
          <label><span>&nbsp;</span><button class="btn" data-a="cuadd">+ Add user</button></label></div>
          <div class="form-grid"><label>…or add the active users of <select data-el="cfrom"><option value="">— profile or permission set —</option></select></label>
          <label><span>&nbsp;</span><button class="btn" data-a="cfromadd">+ Add users</button></label></div>
          <div class="tags" data-el="cusers"></div>
          <div class="note" data-el="ccount">0 selected</div>
        </div>
        <div>
          <h4>2. What to compare</h4>
          <div class="form-grid">
            <label>Category <select data-el="ccat">${CATEGORIES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
            <label>Objects (optional) <input class="input" data-el="cobj" placeholder="Account, Opportunity, Invoice__c"></label>
          </div>
          <label class="chk"><input type="checkbox" data-el="cdiff" checked> Show only differences</label>
          <label class="chk"><input type="checkbox" data-el="cedit"> ✏️ Edit mode (tick / untick, then Save)</label>
          <div class="note">Field permissions can be large. List objects above to keep it fast. To grant new field access in Edit mode, list the objects.</div>
          <details class="tools"><summary>Matrix tools</summary>
            <label class="chk"><input type="checkbox" data-el="thide" data-tool> Hide empty columns</label>
            <label class="chk"><input type="checkbox" data-el="tpct" data-tool> Show % of columns per row</label>
            <label class="chk"><input type="checkbox" data-el="texp" data-tool> One row per object permission</label>
            <label class="chk"><input type="checkbox" data-el="tcls" data-tool> Field data classification</label>
            <label class="chk"><input type="checkbox" data-el="tsens" data-tool> Only classified (sensitive) fields</label>
          </details>
          <div class="toolbar"><button class="btn primary" data-a="crun">Compare</button> <button class="btn" data-a="ccsv" data-el="ccsv" disabled>⬇ CSV</button>
            <button class="btn" data-a="cbase" data-el="cbase" disabled>📌 Save baseline</button> <button class="btn" data-a="cchg" data-el="cchg" disabled>🕘 What changed</button>
            <button class="btn" data-a="crep" data-el="crep" disabled>🖨 Report</button></div>
        </div>
      </div>
      <div data-el="cout"></div>`;
    const el = (n) => $(`[data-el="${n}"]`, p);
    const drawList = () => {
      const q = el('cq').value.toLowerCase();
      const want = (s) => (s.IsOwnedByProfile ? el('cprof').checked : (s.Type === 'Group' || s.PermissionSetGroupId) ? el('cgrp').checked : el('cps').checked);
      const rows = (sets || []).filter((s) => want(s) && (!q || nameOf(s.Id).toLowerCase().includes(q) || (s.Name || '').toLowerCase().includes(q)));
      el('clist').innerHTML = rows.length ? rows.slice(0, 500).map((s) => `<label class="pick"><input type="checkbox" value="${esc(s.Id)}" ${compareState.selected.has(s.Id) ? 'checked' : ''}> ${esc(nameOf(s.Id))}${s.NamespacePrefix ? ` <span class="badge muted">${esc(s.NamespacePrefix)}</span>` : ''}</label>`).join('') : empty('Nothing matches.');
      el('ccount').textContent = `${compareState.selected.size} selected`;
    };
    ensureSets().then(() => {
      drawList();
      const profs = sets.filter((x) => x.IsOwnedByProfile).sort((a, b) => nameOf(a.Id).localeCompare(nameOf(b.Id)));
      const pss = sets.filter((x) => !x.IsOwnedByProfile && x.Type !== 'Muting').sort((a, b) => nameOf(a.Id).localeCompare(nameOf(b.Id)));
      el('cfrom').innerHTML = '<option value="">— profile or permission set —</option>'
        + `<optgroup label="Profiles">${profs.map((x) => `<option value="${esc(x.Id)}">${esc(x.Profile ? x.Profile.Name : x.Label)}</option>`).join('')}</optgroup>`
        + `<optgroup label="Permission sets &amp; groups">${pss.map((x) => `<option value="${esc(x.Id)}">${esc(nameOf(x.Id))}</option>`).join('')}</optgroup>`;
    }).catch((e) => { el('clist').innerHTML = errorBox(e); });
    ['cq'].forEach((n) => el(n).addEventListener('input', debounce(drawList, 150)));
    ['cprof', 'cps', 'cgrp'].forEach((n) => el(n).addEventListener('change', drawList));
    el('clist').addEventListener('change', (e) => {
      const cb = e.target;
      if (cb.type !== 'checkbox') return;
      if (cb.checked) {
        if (compareState.selected.size >= MAX_COMPARE) { cb.checked = false; toast(`Pick up to ${MAX_COMPARE}.`, 'warn'); return; }
        compareState.selected.add(cb.value);
      } else compareState.selected.delete(cb.value);
      el('ccount').textContent = `${compareState.selected.size} selected`;
    });
    let ufound = [];
    el('cu').addEventListener('input', debounce(async () => {
      const q = el('cu').value.trim();
      if (q.length < 2 || ufound.some((u) => `${u.Name} (${u.Username})` === q)) return;
      const like = `'%${q.replace(/['\\%_]/g, (c) => '\\' + c)}%'`;
      try {
        ufound = (await conn.query(`SELECT Id, Name, Username FROM User WHERE IsActive = true AND (Name LIKE ${like} OR Username LIKE ${like}) LIMIT 20`)).records;
        $('#cmpUsers').innerHTML = ufound.map((u) => `<option value="${esc(u.Name)} (${esc(u.Username)})">`).join('');
      } catch (e) { /* ignore */ }
    }, 300));
    const drawUsers = () => {
      el('cusers').innerHTML = Object.entries(userCols).filter(([k]) => compareState.selected.has(k)).map(([k, u]) => `<span class="tag">👤 ${esc(u.name)} <a href="#" data-rmuser="${esc(k)}">✕</a></span>`).join(' ');
      el('ccount').textContent = `${compareState.selected.size} selected`;
    };
    el('cusers').addEventListener('click', (e) => {
      const x = e.target.closest('[data-rmuser]');
      if (!x) return;
      e.preventDefault();
      compareState.selected.delete(x.dataset.rmuser);
      drawUsers();
    });
    p.addEventListener('click', async (e) => {
      if (!e.target.closest('[data-a="cfromadd"]')) return;
      const src = byId[el('cfrom').value];
      if (!src) { toast('Choose a profile or permission set.', 'warn'); return; }
      const room = MAX_COMPARE - compareState.selected.size;
      if (room <= 0) { toast(`Already ${MAX_COMPARE} columns.`, 'warn'); return; }
      try {
        const r = src.IsOwnedByProfile
          ? await conn.query(`SELECT Id, Name, Username FROM User WHERE IsActive = true AND ProfileId = '${src.ProfileId}' ORDER BY Name LIMIT ${room + 1}`)
          : await conn.query(`SELECT Assignee.Id, Assignee.Name, Assignee.Username FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSetId = '${src.Id}' ORDER BY Assignee.Name LIMIT ${room + 1}`);
        const users = r.records.map((x) => x.Assignee || x).slice(0, room);
        users.forEach((u) => { const key = `U:${u.Id}`; userCols[key] = { name: u.Name, username: u.Username, id: u.Id }; compareState.selected.add(key); });
        drawUsers();
        toast(r.records.length > room ? `Added ${users.length} users (column limit reached).` : `Added ${users.length} user(s).`, r.records.length > room ? 'warn' : 'ok');
      } catch (err) { toast(err.message, 'bad'); }
    });
    p.addEventListener('click', (e) => {
      if (!e.target.closest('[data-a="cuadd"]')) return;
      const q = el('cu').value.trim();
      const u = ufound.find((x) => `${x.Name} (${x.Username})` === q);
      if (!u) { toast('Pick a user from the list.', 'warn'); return; }
      if (compareState.selected.size >= MAX_COMPARE) { toast(`Pick up to ${MAX_COMPARE}.`, 'warn'); return; }
      const key = `U:${u.Id}`;
      userCols[key] = { name: u.Name, username: u.Username, id: u.Id };
      compareState.selected.add(key);
      el('cu').value = '';
      drawUsers();
    });
    el('cdiff').addEventListener('change', () => compareState.result && drawCompare());
    p.querySelectorAll('[data-tool]').forEach((t) => t.addEventListener('change', async () => {
      const R = compareState.result;
      if (!R) return;
      if ((t.dataset.el === 'tcls' || t.dataset.el === 'tsens') && t.checked && R.cat === 'fields' && !R.fieldMeta) {
        el('cout').insertAdjacentHTML('afterbegin', spinner('Reading field classification…'));
        const objs = R.objects.length ? R.objects : [...new Set(R.ids.flatMap((id) => Object.keys(R.data.snaps[id].fields).map((f) => f.split('.')[0])))];
        R.fieldMeta = await loadFieldMeta(conn, objs);
      }
      drawCompare();
    }));
    p.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'crun') runCompare();
      if (a.dataset.a === 'ccsv' && compareState.result) {
        const { ids, rows } = compareState.result;
        if (!rows) return;
        const cols = [{ key: 'group', label: 'Group' }, { key: 'label', label: 'Permission' }, ...ids.map((id) => ({ key: id, label: nameOf(id) })), { key: 'differs', label: 'Differs' }];
        download(`access_compare_${el('ccat').value}_${stamp()}.csv`, toCSV(cols, rows.map((r) => ({ group: r.group, label: r.label, ...r.values, differs: r.differs ? 'Yes' : 'No' }))));
      }
    });

    const EDITABLE = new Set(['system', 'objects', 'fields']);
    const OBJ_SHORT = { PermissionsRead: 'R', PermissionsCreate: 'C', PermissionsEdit: 'E', PermissionsDelete: 'D', PermissionsViewAllRecords: 'VA', PermissionsModifyAllRecords: 'MA' };
    el('cedit').addEventListener('change', () => {
      if (el('cedit').checked && compareState.result && !EDITABLE.has(compareState.result.cat)) { toast('Edit works for system, object and field permissions.', 'warn'); el('cedit').checked = false; return; }
      if (el('cedit').checked) el('cdiff').checked = false;
      if (compareState.result) prepareRows().then(drawCompare);
    });

    /** Loads permission sets / profiles, and for user columns merges everything assigned to the user. */
    async function loadCompareData(ids, cat, objects) {
      const realIds = ids.filter((id) => !userCols[id]);
      const userIds = ids.filter((id) => userCols[id]);
      for (const k of userIds) {
        const r = await conn.query(`SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${userCols[k].id}'`);
        userCols[k].psIds = [...new Set(r.records.map((x) => x.PermissionSetId))];
      }
      const all = [...new Set([...realIds, ...userIds.flatMap((k) => userCols[k].psIds)])];
      const data = await loadSnapshots(conn, all, { categories: [cat], objects, onStatus: (m) => { el('cout').innerHTML = spinner(m); } });
      for (const k of userIds) {
        const { merged } = mergeSnapshots(data.snaps, userCols[k].psIds);
        data.snaps[k] = merged;
      }
      return data;
    }

    async function runCompare() {
      const ids = [...compareState.selected];
      if (ids.length < 1 || (ids.length < 2 && !el('cedit').checked)) { el('cout').innerHTML = errorBox('Pick at least two to compare (or one in Edit mode).'); return; }
      const cat = el('ccat').value;
      if (el('cedit').checked && !EDITABLE.has(cat)) { el('cout').innerHTML = errorBox('Edit mode works for system, object and field permissions.'); return; }
      const objects = el('cobj').value.split(/[\s,]+/).filter(Boolean);
      el('cout').innerHTML = spinner('Loading permissions…');
      try {
        const data = await loadCompareData(ids, cat, objects);
        compareState.result = { ids, cat, objects, data, edit: cloneSnaps(data.snaps) };
        compareState.result.colNames = Object.fromEntries(ids.map((id) => [id, nameOf(id)]));
        if (cat === 'fields' && (el('tcls').checked || el('tsens').checked)) {
          const objs = objects.length ? objects : [...new Set(ids.flatMap((id) => Object.keys(data.snaps[id].fields).map((f) => f.split('.')[0])))];
          compareState.result.fieldMeta = await loadFieldMeta(conn, objs);
        }
        ['ccsv', 'cbase', 'cchg', 'crep'].forEach((n) => { el(n).disabled = false; });
        await prepareRows();
        drawCompare();
      } catch (err) { el('cout').innerHTML = errorBox(err); }
    }

    /** Works out which rows to show; Edit mode also lists permissions nobody has yet so they can be granted. */
    async function prepareRows() {
      const R = compareState.result;
      const { ids, cat, data } = R;
      let keys;
      if (cat === 'system') {
        keys = new Set(ids.flatMap((id) => [...R.edit[id].system, ...data.snaps[id].system]));
        if (el('cedit').checked) Object.keys(data.labels).forEach((k) => keys.add(k));
        R.keys = [...keys].sort((a, b) => permLabel(a, data.labels).localeCompare(permLabel(b, data.labels)));
      } else if (cat === 'objects') {
        keys = new Set(ids.flatMap((id) => [...Object.keys(data.snaps[id].objects), ...Object.keys(R.edit[id].objects)]));
        if (el('cedit').checked) R.objects.forEach((o) => keys.add(o));
        R.keys = [...keys].sort();
      } else if (cat === 'fields') {
        keys = new Set(ids.flatMap((id) => [...Object.keys(data.snaps[id].fields), ...Object.keys(R.edit[id].fields)]));
        if (el('cedit').checked) {
          for (const o of R.objects) {
            try {
              const d = await conn.describe(o);
              d.fields.filter((f) => f.permissionable).forEach((f) => keys.add(`${d.name}.${f.name}`));
            } catch (e) { toast(`Could not read fields of ${o}`, 'warn'); }
          }
        }
        R.keys = [...keys].sort();
      } else {
        R.keys = null;
      }
    }

    const valueText = (snap, cat, key) => {
      if (cat === 'system') return snap.system.has(key) ? '✔' : '';
      if (cat === 'objects') return objText(snap.objects[key]);
      if (cat === 'fields') { const f = snap.fields[key]; return f ? (f.edit ? 'Edit' : f.read ? 'Read' : '') : ''; }
      return '';
    };

    function editCell(psId, key) {
      const { cat, edit, data } = compareState.result;
      const now = edit[psId];
      const was = data.snaps[psId];
      const changed = valueText(now, cat, key) !== valueText(was, cat, key);
      let inner;
      if (cat === 'system') {
        inner = `<input type="checkbox" data-ps="${esc(psId)}" data-k="${esc(key)}" ${now.system.has(key) ? 'checked' : ''}>`;
      } else if (cat === 'objects') {
        const o = now.objects[key] || {};
        inner = OBJ_PERMS.map(([k, l]) => `<label class="mini" title="${esc(l)}"><input type="checkbox" data-ps="${esc(psId)}" data-k="${esc(key)}" data-p="${k}" ${o[k] ? 'checked' : ''}>${OBJ_SHORT[k]}</label>`).join('');
      } else {
        const f = now.fields[key] || {};
        inner = ['read', 'edit'].map((k) => `<label class="mini"><input type="checkbox" data-ps="${esc(psId)}" data-k="${esc(key)}" data-p="${k}" ${f[k] ? 'checked' : ''}>${k === 'read' ? 'R' : 'E'}</label>`).join('');
      }
      return `<span class="ecell ${changed ? 'chg' : ''}" data-cell="${esc(psId)}|${esc(key)}">${inner}</span>`;
    }

    function pendingChanges() {
      const R = compareState.result;
      return diffChanges(R.data.snaps, R.edit, R.ids.filter((id) => !userCols[id]));
    }

    function drawCompare() {
      const R = compareState.result;
      const { ids, cat, data } = R;
      const editing = el('cedit').checked && EDITABLE.has(cat);
      let rows;
      if (R.keys) {
        rows = R.keys.map((key) => {
          const values = Object.fromEntries(ids.map((id) => [id, valueText(R.edit[id], cat, key)]));
          const label = cat === 'system' ? permLabel(key, data.labels) : key;
          const group = cat === 'system' ? 'System' : cat === 'objects' ? 'Object' : key.split('.')[0];
          return { key, label, group, values, differs: new Set(Object.values(values)).size > 1 };
        });
      } else {
        rows = compareRows(R.edit, ids, cat, data);
      }
      R.baseRows = rows;
      // Matrix tools (view only; editing always shows the full grid).
      if (!editing && cat === 'objects' && el('texp').checked) rows = expandObjectRows(rows);
      const meta = cat === 'fields' ? R.fieldMeta || {} : null;
      if (meta && el('tsens').checked) rows = rows.filter((r) => meta[r.key] && (meta[r.key].security || meta[r.key].compliance));
      R.rows = rows;
      const only = el('cdiff').checked;
      const q = (R.filter || '').toLowerCase();
      const shown = rows.filter((r) => (!only || r.differs) && (!q || `${r.label} ${r.key}`.toLowerCase().includes(q)));
      const colIds = !editing && el('thide').checked ? nonEmptyColumns(shown, ids) : ids;
      const hidden = ids.length - colIds.length;
      R.view = { shown, colIds };
      const diffCount = rows.filter((r) => r.differs).length;
      const pend = editing ? changeCount(pendingChanges()) : 0;
      el('cout').innerHTML = `
        <div class="cards small">
          <div class="card"><div class="v">${rows.length.toLocaleString()}</div><div class="l">${editing ? 'Rows' : 'Permissions found'}</div></div>
          <div class="card ${diffCount ? 'bad' : 'ok'}"><div class="v">${diffCount.toLocaleString()}</div><div class="l">Differ</div></div>
          ${editing ? `<div class="card ${pend ? 'warn' : ''}"><div class="v" data-el="pend">${pend}</div><div class="l">Unsaved changes</div></div>` : `<div class="card ok"><div class="v">${(rows.length - diffCount).toLocaleString()}</div><div class="l">Same in all</div></div>`}
        </div>
        <div class="toolbar">
          <input class="input sm" data-el="cfilter" placeholder="Filter rows…" value="${esc(R.filter || '')}">
          ${editing ? `<button class="btn primary" data-a="csave" ${pend ? '' : 'disabled'}>💾 Save ${pend ? pend + ' change(s)' : ''}</button> <button class="btn" data-a="cundo" ${pend ? '' : 'disabled'}>↺ Undo all</button>
          <span class="note">${cat === 'objects' ? 'R Read · C Create · E Edit · D Delete · VA View All · MA Modify All. ' : cat === 'fields' ? 'R Read · E Edit. ' : ''}Changed cells are highlighted. Nothing is saved until you click Save.</span>` : ''}
        </div>
        ${hidden ? `<div class="note">${hidden} column(s) with nothing in these rows are hidden.</div>` : ''}
        ${shown.length ? table([
          { key: 'group', label: 'Group', render: (r) => `<small>${esc(r.group)}</small>` },
          { key: 'label', label: 'Permission', render: (r) => esc(r.label) },
          ...(meta && (el('tcls').checked || el('tsens').checked) ? [{ key: 'cls', label: 'Data classification', render: (r) => { const m = meta[r.key]; return m ? [m.security && `<span class="badge ${/confidential|restricted|mission/i.test(m.security) ? 'bad' : 'warn'}">${esc(m.security)}</span>`, m.compliance && `<small>${esc(m.compliance)}</small>`, m.status && `<small class="muted">${esc(m.status)}</small>`].filter(Boolean).join(' ') : ''; } }] : []),
          ...(!editing && el('tpct').checked ? [{ key: 'pct', label: '% cols', cls: 'ctr', render: (r) => `${rowCoverage(r, colIds)}%` }] : []),
          ...colIds.map((id) => ({
            key: id, label: nameOf(id), cls: 'ctr',
            render: (r) => (editing && !userCols[id] ? editCell(id, r.key) : r.values[id] ? `<span class="${r.differs ? 'hl' : ''}">${esc(r.values[id])}</span>` : `<span class="muted">${r.differs ? '—' : ''}</span>`),
          })),
        ], shown, { maxRows: 3000 }) : empty(only ? 'No differences for this category.' : 'No permissions found.')}
        <div data-el="cchgout"></div>
        <div data-el="clog"></div>`;
      el('cfilter').addEventListener('input', debounce(() => { R.filter = el('cfilter').value; drawCompare(); el('cfilter').focus(); }, 300));
    }

    // ---- Baselines and report
    const baseKey = () => `accessBaselines:${conn.orgId || conn.host}`;
    const catLabel = (c) => (CATEGORIES.find(([k]) => k === c) || [c, c])[1];
    p.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      const R = compareState.result;
      if (!R) return;
      if (a.dataset.a === 'cbase') {
        const list = await load(baseKey(), []);
        const when = new Date();
        list.unshift({
          id: String(when.getTime()), name: `${catLabel(R.cat)} · ${R.ids.length} columns · ${when.toLocaleString()}`, date: when.toISOString(),
          cat: R.cat, objects: R.objects, cols: Object.fromEntries(R.ids.map((id) => [id, nameOf(id)])), rows: baselineFromRows(R.baseRows || R.rows),
        });
        await save(baseKey(), list.slice(0, 20));
        toast('Baseline saved in this browser. Run the same comparison later and click "What changed".', 'ok');
      }
      if (a.dataset.a === 'cchg') {
        const list = (await load(baseKey(), [])).filter((b) => b.cat === R.cat);
        const out = el('cchgout');
        if (!list.length) { out.innerHTML = `<div class="note">No saved baseline for ${esc(catLabel(R.cat))} in this org yet. Click 📌 Save baseline first.</div>`; return; }
        out.innerHTML = `<h4>What changed since a baseline</h4><div class="toolbar"><select data-el="bsel">${list.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select>
          <button class="btn primary" data-a="bshow">Show changes</button> <button class="btn" data-a="bdel">Delete baseline</button></div><div data-el="bout"></div>`;
      }
      if (a.dataset.a === 'bshow' || a.dataset.a === 'bdel') {
        const list = await load(baseKey(), []);
        const b = list.find((x) => x.id === el('bsel').value);
        if (!b) return;
        if (a.dataset.a === 'bdel') {
          if (!confirm(`Delete baseline "${b.name}"?`)) return;
          await save(baseKey(), list.filter((x) => x.id !== b.id));
          el('cchgout').innerHTML = '';
          toast('Baseline deleted', 'ok');
          return;
        }
        const cols = R.ids.filter((id) => id in b.cols);
        const missing = Object.keys(b.cols).filter((id) => !R.ids.includes(id));
        const changes = diffBaseline(b.rows, R.baseRows || R.rows, cols);
        R.lastDiff = { baseline: b, changes };
        el('bout').innerHTML = `
          ${missing.length ? `<div class="note">Not in the current comparison, so not checked: ${esc(missing.map((id) => b.cols[id]).join(', '))}</div>` : ''}
          ${!cols.length ? errorBox('None of the baseline columns are in this comparison. Pick the same profiles / sets / users.') : changes.length ? table([
            { key: 'col', label: 'Profile / set / user', render: (r) => esc(nameOf(r.col)) },
            { key: 'kind', label: 'Change', render: (r) => `<span class="badge ${r.kind === 'Added' ? 'ok' : r.kind === 'Removed' ? 'bad' : 'warn'}">${r.kind}</span>` },
            { key: 'label', label: 'Permission' }, { key: 'before', label: 'Before' }, { key: 'after', label: 'Now' },
          ], changes) : `<div class="ok-box">No changes since ${esc(new Date(b.date).toLocaleString())}.</div>`}`;
      }
      if (a.dataset.a === 'crep') {
        const { shown, colIds } = R.view || { shown: R.rows, colIds: R.ids };
        const sections = [{
          heading: `${catLabel(R.cat)}${R.objects.length ? ' — ' + R.objects.join(', ') : ''}`,
          intro: `${shown.length} row(s) across ${colIds.length} column(s)${el('cdiff').checked ? ', differences only' : ''}.`,
          columns: [{ key: 'group', label: 'Group' }, { key: 'label', label: 'Permission' }, ...colIds.map((id) => ({ key: id, label: nameOf(id) }))],
          rows: shown.map((r) => ({ group: r.group, label: r.label, ...r.values })),
        }];
        if (R.lastDiff) {
          sections.push({
            heading: `Changes since baseline (${new Date(R.lastDiff.baseline.date).toLocaleString()})`,
            columns: [{ key: 'col', label: 'Profile / set / user' }, { key: 'kind', label: 'Change' }, { key: 'label', label: 'Permission' }, { key: 'before', label: 'Before' }, { key: 'after', label: 'Now' }],
            rows: R.lastDiff.changes.map((c) => ({ ...c, col: nameOf(c.col) })),
            cellClass: (r, k) => (k === 'kind' ? r.kind.toLowerCase() : ''),
          });
        }
        const html = buildReportHtml({ title: 'Access review — permission matrix', org: conn.org ? conn.org.Name : conn.host, when: new Date().toLocaleString(), by: conn.user && conn.user.Name, sections });
        download(`access_report_${R.cat}_${stamp()}.html`, html, 'text/html;charset=utf-8');
        toast('Report downloaded. Open it and use Print → Save as PDF.', 'ok');
      }
    });

    el('cout').addEventListener('change', (e) => {
      const cb = e.target;
      if (!cb.matches || !cb.matches('input[data-ps]')) return;
      const R = compareState.result;
      const psId = cb.dataset.ps;
      const key = cb.dataset.k;
      const snap = R.edit[psId];
      if (R.cat === 'system') {
        if (cb.checked) snap.system.add(key); else snap.system.delete(key);
      } else if (R.cat === 'objects') {
        snap.objects[key] = applyObjDeps(snap.objects[key] || {}, cb.dataset.p, cb.checked);
      } else if (R.cat === 'fields') {
        snap.fields[key] = { ...(snap.fields[key] || { sobject: key.split('.')[0] }), ...applyFieldDeps(snap.fields[key], cb.dataset.p, cb.checked) };
      }
      const cell = cb.closest('[data-cell]');
      cell.outerHTML = editCell(psId, key);
      const n = changeCount(pendingChanges());
      const pendEl = $('[data-el="pend"]', p);
      if (pendEl) pendEl.textContent = n;
      const save = $('[data-a="csave"]', p);
      if (save) { save.disabled = !n; save.textContent = `💾 Save ${n ? n + ' change(s)' : ''}`; }
      const undo = $('[data-a="cundo"]', p);
      if (undo) undo.disabled = !n;
    });

    p.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      const R = compareState.result;
      if (a.dataset.a === 'cundo' && R) { R.edit = cloneSnaps(R.data.snaps); drawCompare(); }
      if (a.dataset.a === 'csave' && R) {
        const ch = pendingChanges();
        const n = changeCount(ch);
        if (!n) return;
        const where = `${conn.org ? conn.org.Name : conn.host}${isProd() ? ' (PRODUCTION)' : ''}`;
        const touched = [...new Set([...ch.system, ...ch.objects, ...ch.fields].map((c) => nameOf(c.psId)))];
        const removals = ch.system.filter((c) => !c.value).length
          + ch.objects.filter((c) => OBJ_PERMS.some(([k]) => c.before[k] && !c.after[k])).length
          + ch.fields.filter((c) => (c.before.read && !c.after.read) || (c.before.edit && !c.after.edit)).length;
        if (!(await confirmWrite(conn, `Save ${n} change(s) to ${where}?\n\nAffects: ${touched.join(', ')}\n${removals ? `\n⚠ ${removals} change(s) REMOVE access from users.` : ''}\n\nTip: click "⬇ CSV" first to keep a copy of the current permissions.`))) return;
        a.disabled = true;
        const logEl = el('clog');
        logEl.innerHTML = spinner('Saving…');
        try {
          const lines = [];
          const res = await saveChanges(conn, ch, byId, (m) => lines.push(m));
          logEl.innerHTML = `<div class="${res.errors.length ? 'error-box' : 'ok-box'}">${res.errors.length ? `Saved with ${res.errors.length} problem(s).` : `✔ All ${n} change(s) saved.`}</div>`
            + lines.map((l) => `<div class="logline ok">${esc(l)}</div>`).join('')
            + res.errors.map((x) => `<div class="logline bad">✖ ${esc(x.psId ? nameOf(x.psId) + ' — ' : '')}${esc(permLabel(x.item, R.data.labels))}: ${esc(x.error)}</div>`).join('')
            + (res.errors.some((x) => /standard profile|cannot be modified|INSUFFICIENT_ACCESS|not permitted/i.test(x.error)) ? '<div class="note">Standard profiles cannot be changed through the API. Clone the profile or use a permission set instead.</div>' : '');
          const keep = logEl.innerHTML;
          // Reload so the grid shows what the org now has.
          const data = await loadCompareData(R.ids, R.cat, R.objects);
          R.data = data;
          R.edit = cloneSnaps(data.snaps);
          await prepareRows();
          drawCompare();
          el('clog').innerHTML = keep;
          toast(res.errors.length ? 'Saved with some problems — see the log' : 'Saved', res.errors.length ? 'warn' : 'ok');
        } catch (err) { logEl.innerHTML = errorBox(err); a.disabled = false; }
      }
    });
  }

  // ---------------------------------------------------------------- Analyzer
  function renderAnalyze() {
    const p = pane('analyze');
    p.innerHTML = `<div class="toolbar"><button class="btn primary" data-a="aload">Analyze permission sets</button> <button class="btn" data-a="adup" data-el="adup" disabled>Find duplicates</button> <button class="btn" data-a="ared">♻️ Redundant assignments</button> <label class="chk"><input type="checkbox" data-el="aredf"> include field permissions (slower)</label> <button class="btn" data-a="acsv" data-el="acsv" disabled>⬇ CSV</button></div><div data-el="aout">${empty('Click Analyze to list every permission set and group with its assignments.')}</div><div data-el="adupout"></div><div data-el="aredout"></div>`;
    const el = (n) => $(`[data-el="${n}"]`, p);
    let rows = [];
    p.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'aload') analyze();
      if (a.dataset.a === 'adup') dupes();
      if (a.dataset.a === 'ared') redundant();
      if (a.dataset.a === 'aredcsv' && redRows.length) download(`redundant_assignments_${stamp()}.csv`, toCSV([{ key: 'ps', label: 'Permission set / group' }, { key: 'profile', label: 'Profile' }, { key: 'count', label: 'Users' }, { key: 'users', label: 'User names' }], redRows));
      if (a.dataset.a === 'acsv') download(`permission_sets_${stamp()}.csv`, toCSV([
        { key: 'label', label: 'Label' }, { key: 'name', label: 'API Name' }, { key: 'kind', label: 'Type' }, { key: 'ns', label: 'Namespace' },
        { key: 'license', label: 'License' }, { key: 'users', label: 'Active users (direct)' }, { key: 'groups', label: 'In groups' }, { key: 'flags', label: 'Flags' },
      ], rows));
    });
    async function analyze() {
      el('aout').innerHTML = spinner('Reading permission sets, groups and assignments…');
      try {
        await ensureSets();
        const [cnt, comps, groups] = await Promise.all([
          conn.query('SELECT PermissionSetId, COUNT(Id) c FROM PermissionSetAssignment WHERE Assignee.IsActive = true GROUP BY PermissionSetId', { max: 100000 }),
          conn.query('SELECT PermissionSetGroupId, PermissionSetGroup.MasterLabel, PermissionSetId FROM PermissionSetGroupComponent', { max: 100000 }).catch(() => ({ records: [] })),
          conn.query('SELECT Id, DeveloperName, MasterLabel, Status, Description FROM PermissionSetGroup ORDER BY MasterLabel').catch(() => ({ records: [] })),
        ]);
        const users = Object.fromEntries(cnt.records.map((r) => [r.PermissionSetId, r.c ?? r.expr0]));
        const inGroups = {};
        const groupMembers = {};
        for (const c of comps.records) {
          (inGroups[c.PermissionSetId] || (inGroups[c.PermissionSetId] = [])).push(c.PermissionSetGroup ? c.PermissionSetGroup.MasterLabel : c.PermissionSetGroupId);
          (groupMembers[c.PermissionSetGroupId] || (groupMembers[c.PermissionSetGroupId] = [])).push(c.PermissionSetId);
        }
        const custom = sets.filter((s) => !s.IsOwnedByProfile && !(s.Type === 'Group' || s.PermissionSetGroupId));
        rows = custom.map((s) => {
          const u = users[s.Id] || 0;
          const g = inGroups[s.Id] || [];
          const flags = [];
          if (s.Type === 'Muting') flags.push('Muting');
          else if (!u && !g.length) flags.push('Unused');
          if (!s.IsCustom && !s.NamespacePrefix) flags.push('Standard');
          return { id: s.Id, label: s.Label, name: s.Name, kind: s.Type || (s.IsCustom ? 'Custom' : 'Standard'), ns: s.NamespacePrefix || '', license: s.License ? s.License.Name : '', users: u, groups: g.join(', '), flags: flags.join(', ') };
        }).sort((a, b) => b.users - a.users || a.label.localeCompare(b.label));
        const groupAggregate = Object.fromEntries(sets.filter((s) => s.PermissionSetGroupId).map((s) => [s.PermissionSetGroupId, s.Id]));
        const grows = groups.records.map((g) => {
          const members = groupMembers[g.Id] || [];
          return {
            label: g.MasterLabel, name: g.DeveloperName, status: g.Status,
            components: members.filter((id) => !byId[id] || byId[id].Type !== 'Muting').map(nameOf).join(', '),
            muting: members.filter((id) => byId[id] && byId[id].Type === 'Muting').map(nameOf).join(', '),
            users: users[groupAggregate[g.Id]] || 0,
          };
        });
        const unused = rows.filter((r) => r.flags.includes('Unused') && !r.ns).length;
        el('aout').innerHTML = `
          <div class="cards small">
            <div class="card"><div class="v">${rows.length}</div><div class="l">Permission sets</div></div>
            <div class="card"><div class="v">${grows.length}</div><div class="l">Groups</div></div>
            <div class="card ${unused ? 'warn' : 'ok'}"><div class="v">${unused}</div><div class="l">Unused (not managed)</div></div>
            <div class="card"><div class="v">${rows.filter((r) => r.kind === 'Muting').length}</div><div class="l">Muting sets</div></div>
            <div class="card ${grows.some((g) => g.status && g.status !== 'Updated') ? 'warn' : 'ok'}"><div class="v">${grows.filter((g) => g.status && g.status !== 'Updated').length}</div><div class="l">Groups not "Updated"</div></div>
          </div>
          <h4>Permission sets <input class="input sm" placeholder="Filter…" data-el="af"></h4>
          <div data-el="at"></div>
          <h4>Permission set groups</h4>
          ${grows.length ? table([
            { key: 'label', label: 'Group' }, { key: 'name', label: 'API name', render: (r) => `<code>${esc(r.name)}</code>` },
            { key: 'status', label: 'Status', render: (r) => `<span class="badge ${r.status === 'Updated' ? 'ok' : 'warn'}">${esc(r.status || '')}</span>` },
            { key: 'users', label: 'Active users' }, { key: 'components', label: 'Permission sets', render: (r) => `<small>${esc(r.components)}</small>` },
            { key: 'muting', label: 'Muting', render: (r) => `<small>${esc(r.muting)}</small>` },
          ], grows) : empty('No permission set groups in this org.')}`;
        const draw = () => {
          const q = ($('[data-el="af"]', p).value || '').toLowerCase();
          $('[data-el="at"]', p).innerHTML = table([
            { key: 'label', label: 'Permission set', render: (r) => `<a href="${esc(conn.baseUrl)}/${esc(r.id)}" target="_blank" rel="noopener">${esc(r.label)}</a>` },
            { key: 'name', label: 'API name', render: (r) => `<code>${esc(r.name)}</code>` },
            { key: 'kind', label: 'Type' }, { key: 'ns', label: 'Namespace' }, { key: 'license', label: 'License' },
            { key: 'users', label: 'Active users' }, { key: 'groups', label: 'In groups', render: (r) => `<small>${esc(r.groups)}</small>` },
            { key: 'flags', label: 'Flags', render: (r) => r.flags.split(', ').filter(Boolean).map((f) => `<span class="badge ${f === 'Unused' ? 'warn' : 'muted'}">${esc(f)}</span>`).join(' ') },
          ], rows.filter((r) => !q || `${r.label} ${r.name} ${r.flags}`.toLowerCase().includes(q)));
        };
        $('[data-el="af"]', p).addEventListener('input', debounce(draw, 150));
        draw();
        el('adup').disabled = false;
        el('acsv').disabled = false;
      } catch (err) { el('aout').innerHTML = errorBox(err); }
    }
    let redRows = [];
    async function redundant() {
      const out = el('aredout');
      out.innerHTML = spinner('Reading every permission set assignment of active users…');
      try {
        await ensureSets();
        const psa = await conn.query('SELECT AssigneeId, Assignee.ProfileId, PermissionSetId FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSet.IsOwnedByProfile = false', { max: 500000 });
        const profPs = Object.fromEntries(sets.filter((x) => x.IsOwnedByProfile && x.ProfileId).map((x) => [x.ProfileId, x.Id]));
        const assignments = psa.records
          .map((r) => ({ userId: r.AssigneeId, psId: r.PermissionSetId, profilePsId: profPs[r.Assignee && r.Assignee.ProfileId] }))
          .filter((a) => a.profilePsId && byId[a.psId] && byId[a.psId].Type !== 'Muting');
        const ids = [...new Set(assignments.flatMap((a) => [a.psId, a.profilePsId]))];
        const cats = ['system', 'objects', 'setup', ...(el('aredf').checked ? ['fields'] : [])];
        const data = await loadSnapshots(conn, ids, { categories: cats, onStatus: (m) => { out.innerHTML = spinner(`${m} (${ids.length} profiles and sets)`); } });
        const groups = findRedundant(data.snaps, assignments);
        const allUsers = [...new Set(groups.flatMap((g) => g.users))];
        const names = await conn.userNames(allUsers.slice(0, 2000));
        redRows = groups.map((g) => ({ ps: nameOf(g.psId), profile: nameOf(g.profilePsId).replace(/^Profile: /, ''), count: g.users.length, users: g.users.map((u) => names[u] || u).join(', ') }));
        const total = groups.reduce((n, g) => n + g.users.length, 0);
        out.innerHTML = `<h4>Redundant assignments</h4>
          <p class="sub">A permission set (or group) assigned to users whose profile already gives everything in it: system, object${el('aredf').checked ? ', field' : ''} and Apex / Visualforce / custom permission access${el('aredf').checked ? '' : ' (fields not checked)'}. Removing these assignments would not change what those users can do today.</p>
          ${groups.length ? `<div class="cards small"><div class="card warn"><div class="v">${total}</div><div class="l">Redundant assignments</div></div><div class="card"><div class="v">${groups.length}</div><div class="l">Set + profile pairs</div></div></div>
          <div class="toolbar"><button class="btn" data-a="aredcsv">⬇ CSV</button></div>
          ${table([{ key: 'ps', label: 'Permission set / group' }, { key: 'profile', label: 'Users on profile' }, { key: 'count', label: 'Users' }, { key: 'users', label: 'Who', render: (r) => `<small>${esc(r.users.length > 300 ? r.users.slice(0, 300) + '…' : r.users)}</small>` }], redRows)}
          <div class="note">Check with the set's owner before removing: it may be there for a planned profile change, a future license, or tab / app settings not covered here.</div>`
          : '<div class="ok-box">No redundant assignments found: every assigned permission set adds something beyond the user\'s profile.</div>'}`;
      } catch (err) { out.innerHTML = errorBox(err); }
    }
    async function dupes() {
      const ids = rows.filter((r) => r.kind !== 'Muting' && !r.ns).map((r) => r.id);
      el('adupout').innerHTML = spinner(`Comparing ${ids.length} permission sets…`);
      try {
        const data = await loadSnapshots(conn, ids, { categories: ['system', 'objects'], onStatus: (m) => { el('adupout').innerHTML = spinner(m); } });
        const groups = findDuplicates(data.snaps, ids);
        el('adupout').innerHTML = `<h4>Duplicates (same system and object permissions)</h4>${groups.length
          ? groups.map((g) => `<div class="dup">${g.map((id) => `<span class="tag">${esc(nameOf(id))}</span>`).join(' ')}</div>`).join('') + '<div class="note">Field, Apex and tab access are not part of this check. Compare them in the Compare tab before merging.</div>'
          : '<div class="ok-box">No duplicate permission sets found.</div>'}`;
      } catch (err) { el('adupout').innerHTML = errorBox(err); }
    }
  }

  // ---------------------------------------------------------------- Effective access
  function renderEffective() {
    const p = pane('effective');
    p.innerHTML = `
      <h4>A. Trace a user's access</h4>
      <p class="sub">For each permission: what the profile gives, what every assigned permission set or group adds, and the combined result.
      <span class="badge ok">Extra</span> = adds access the profile does not give · <span class="badge warn">Overlap</span> = only repeats the profile.</p>
      <div class="form-grid">
        <label>User <input class="input" data-el="eu" placeholder="Type a name…" list="accessUsers" autocomplete="off"><datalist id="accessUsers"></datalist></label>
        <label>Category <select data-el="ecat">${CATEGORIES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <label>Objects (optional) <input class="input" data-el="eobj" placeholder="Account, Case"></label>
      </div>
      <div class="chips-line"><label class="chk"><input type="checkbox" data-el="eextra"> Only rows where a set adds extra access</label></div>
      <div class="toolbar"><button class="btn primary" data-a="erun">Trace access</button> <button class="btn" data-a="ecsv" data-el="ecsv" disabled>⬇ CSV</button> <button class="btn" data-a="erep" data-el="erep" disabled>🖨 Report</button></div>
      <div data-el="eout"></div>
      <h4>B. Who has risky permissions?</h4>
      <div class="chips-line">${RISKY_PERMS.map(([k, l], i) => `<label class="chk"><input type="checkbox" value="${k}" data-risky ${i < 9 ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
      <div class="toolbar"><button class="btn primary" data-a="rrun">Run audit</button> <button class="btn" data-a="rcsv" data-el="rcsv" disabled>⬇ CSV</button></div>
      <div data-el="rout"></div>
      <h4>C. Who has this access?</h4>
      <div class="form-grid">
        <label>Kind <select data-el="wkind"><option value="perm">System permission</option><option value="obj">Object access</option><option value="fld">Field access</option></select></label>
        <label data-el="wwhatl">Permission API name <input class="input" data-el="wwhat" placeholder="ModifyAllData, ViewSetup, ApiEnabled…"></label>
        <label data-el="wlvl" hidden>Level <select data-el="wlevel"></select></label>
      </div>
      <div class="toolbar"><button class="btn primary" data-a="wrun">Find users</button> <button class="btn" data-a="wcsv" data-el="wcsv" disabled>⬇ CSV</button></div>
      <div data-el="wout"></div>`;
    const el = (n) => $(`[data-el="${n}"]`, p);
    let whoRows = [];
    const WLEVELS = { obj: [['Read', 'Read'], ['Create', 'Create'], ['Edit', 'Edit'], ['Delete', 'Delete'], ['ViewAllRecords', 'View All'], ['ModifyAllRecords', 'Modify All']], fld: [['Read', 'Read'], ['Edit', 'Edit']] };
    el('wkind').addEventListener('change', () => {
      const k = el('wkind').value;
      el('wwhatl').firstChild.textContent = { perm: 'Permission API name ', obj: 'Object API name ', fld: 'Field (Object.Field) ' }[k];
      el('wwhat').placeholder = { perm: 'ModifyAllData, ViewSetup, ApiEnabled…', obj: 'Account', fld: 'Account.AnnualRevenue' }[k];
      el('wlvl').hidden = k === 'perm';
      if (k !== 'perm') el('wlevel').innerHTML = WLEVELS[k].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    });
    async function runWho() {
      const k = el('wkind').value; const what = el('wwhat').value.trim().replace(/^Permissions/i, ''); const lvl = el('wlevel').value;
      const ok = k === 'fld' ? /^\w+\.\w+$/.test(what) : /^\w+$/.test(what);
      if (!ok) { el('wout').innerHTML = errorBox(k === 'fld' ? 'Type the field as Object.Field' : 'Type an API name'); return; }
      const sub = k === 'perm' ? `SELECT Id FROM PermissionSet WHERE Permissions${what} = true`
        : k === 'obj' ? `SELECT ParentId FROM ObjectPermissions WHERE SobjectType = '${what}' AND Permissions${lvl} = true`
          : `SELECT ParentId FROM FieldPermissions WHERE Field = '${what}' AND Permissions${lvl} = true`;
      el('wout').innerHTML = spinner('Finding users…');
      try {
        const r = await conn.query(`SELECT Assignee.Name, Assignee.Username, Assignee.Profile.Name, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Type, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSetId IN (${sub}) ORDER BY Assignee.Name LIMIT 5000`);
        const by = new Map();
        for (const x of r.records) {
          const via = x.PermissionSet?.IsOwnedByProfile ? `👤 Profile: ${x.Assignee?.Profile?.Name || ''}` : x.PermissionSetGroup ? `🧩 Group: ${x.PermissionSetGroup.MasterLabel}` : `🔑 ${x.PermissionSet?.Label || ''}`;
          const u = by.get(x.Assignee.Username) || { name: x.Assignee.Name, username: x.Assignee.Username, profile: x.Assignee.Profile?.Name || '', via: [] };
          if (!u.via.includes(via)) u.via.push(via);
          by.set(x.Assignee.Username, u);
        }
        whoRows = [...by.values()].map((u) => ({ ...u, from: u.via.join(' · ') }));
        const label = k === 'perm' ? what : `${(WLEVELS[k].find(([v]) => v === lvl) || [, lvl])[1]} on ${what}`;
        el('wout').innerHTML = whoRows.length ? `<p class="muted"><b>${whoRows.length}</b> active user(s) have <b>${esc(label)}</b>.${r.records.length >= 5000 ? ' Showing the first 5,000 assignments.' : ''}</p>${table([{ key: 'name', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'profile', label: 'Profile' }, { key: 'from', label: 'Given by' }], whoRows)}` : empty(`No active user has ${esc(label)}.`, '✅');
        el('wcsv').disabled = !whoRows.length;
      } catch (e) { el('wout').innerHTML = errorBox(/No such column|INVALID_FIELD/.test(e.message) ? `${what} is not a ${k === 'perm' ? 'system permission' : k === 'obj' ? 'object' : 'field'} Salesforce knows. ${e.message}` : e); }
    }
    let found = [];
    let user = null;
    let trace = null; // { cols, rows, summary }
    let riskRows = [];
    el('eu').addEventListener('input', debounce(async () => {
      const q = el('eu').value.trim();
      const pick = found.find((u) => `${u.Name} (${u.Username})` === q);
      if (pick) { user = pick; return; }
      if (q.length < 2) return;
      const like = `'%${q.replace(/['\\%_]/g, (c) => '\\' + c)}%'`;
      try {
        found = (await conn.query(`SELECT Id, Name, Username, Profile.Name FROM User WHERE IsActive = true AND (Name LIKE ${like} OR Username LIKE ${like}) LIMIT 20`)).records;
        $('#accessUsers').innerHTML = found.map((u) => `<option value="${esc(u.Name)} (${esc(u.Username)})">`).join('');
      } catch (e) { /* ignore */ }
    }, 300));

    async function runTrace() {
      const q = el('eu').value.trim();
      user = found.find((u) => `${u.Name} (${u.Username})` === q) || user;
      if (!user) { el('eout').innerHTML = errorBox('Pick a user from the list.'); return; }
      const cat = el('ecat').value;
      const objects = el('eobj').value.split(/[\s,]+/).filter(Boolean);
      el('eout').innerHTML = spinner('Reading assignments…');
      try {
        await ensureSets();
        const psa = await conn.query(`SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${user.Id}'`);
        const ids = [...new Set(psa.records.map((r) => r.PermissionSetId))];
        const profileId = ids.find((id) => byId[id] && byId[id].IsOwnedByProfile);
        const others = ids.filter((id) => id !== profileId);
        const data = await loadSnapshots(conn, ids, { categories: [cat], objects, onStatus: (m) => { el('eout').innerHTML = spinner(m); } });
        const { merged } = mergeSnapshots(data.snaps, ids);
        const snapsPlus = { ...data.snaps, __combined: merged };
        const cols = [profileId, ...others].filter(Boolean);
        const base = compareRows(snapsPlus, [...cols, '__combined'], cat, data);
        const profSnap = profileId ? data.snaps[profileId] : null;
        const rows = base.filter((r) => r.values.__combined).map((r) => {
          const status = Object.fromEntries(others.map((id) => [id, traceStatus(profSnap, data.snaps[id], cat, r.key)]));
          const extra = others.some((id) => status[id] === 'extra');
          return { ...r, status, extra };
        });
        const summary = others.map((id) => {
          const ex = rows.filter((r) => r.status[id] === 'extra').length;
          const ov = rows.filter((r) => r.status[id] === 'overlap').length;
          return { id, extra: ex, overlap: ov };
        });
        trace = { cols, others, profileId, rows, summary, cat, objects, labels: data.labels };
        el('ecsv').disabled = false;
        el('erep').disabled = false;
        drawTrace();
      } catch (err) { el('eout').innerHTML = errorBox(err); }
    }

    function drawTrace() {
      const T = trace;
      const shown = el('eextra').checked ? T.rows.filter((r) => r.extra) : T.rows;
      const catName = (CATEGORIES.find(([k]) => k === T.cat) || [, T.cat])[1];
      el('eout').innerHTML = `
        <div class="note">${esc(user.Name)} · ${esc(catName)}${T.objects.length ? ' · ' + esc(T.objects.join(', ')) : ''}</div>
        <div class="trace-sum">
          ${T.profileId ? `<div class="tline base"><b>Profile</b> ${esc(nameOf(T.profileId).replace(/^Profile: /, ''))}</div>` : ''}
          ${T.summary.map((x) => `<div class="tline"><b>${esc(nameOf(x.id))}</b>
            ${x.extra ? `<span class="badge ok">adds ${x.extra} extra</span>` : ''}
            ${x.overlap ? `<span class="badge warn">${x.overlap} overlap</span>` : ''}
            ${!x.extra ? `<span class="muted">adds nothing beyond the profile for ${esc(catName.toLowerCase())}</span>` : ''}</div>`).join('') || '<div class="tline muted">No permission sets or groups assigned.</div>'}
          <div class="tline comb"><b>Combined</b> ${T.rows.length} item(s) granted, ${T.rows.filter((r) => r.extra).length} of them only through permission sets or groups</div>
        </div>
        ${T.summary.some((x) => !x.extra) ? '<div class="note">"Adds nothing" is about this category only. Check the other categories (or use Redundant assignments in Permission Sets &amp; Groups) before removing an assignment.</div>' : ''}
        ${shown.length ? table([
          { key: 'label', label: 'Permission', render: (r) => esc(r.label) },
          ...T.cols.map((id) => ({
            key: id, label: id === T.profileId ? 'Profile' : nameOf(id), cls: 'ctr',
            render: (r) => {
              const v = r.values[id];
              if (!v) return '';
              const st = r.status[id];
              return `<span class="tcell ${st || 'base'}">${esc(v)}</span>`;
            },
          })),
          { key: '__combined', label: 'Combined', cls: 'ctr', render: (r) => `<b class="${r.extra ? 'tcell extra' : ''}">${esc(r.values.__combined)}</b>` },
        ], shown, { maxRows: 3000 }) : empty('Nothing to show.')}`;
    }

    const traceCsvRows = () => trace.rows.map((r) => ({
      label: r.label,
      ...Object.fromEntries(trace.cols.map((id) => [id, r.values[id] ? `${r.values[id]}${r.status[id] ? ' (' + r.status[id] + ')' : ''}` : ''])),
      combined: r.values.__combined, extra: r.extra ? 'Yes' : 'No',
    }));
    const traceCols = () => [{ key: 'label', label: 'Permission' }, ...trace.cols.map((id) => ({ key: id, label: id === trace.profileId ? nameOf(id) : nameOf(id) })), { key: 'combined', label: 'Combined' }, { key: 'extra', label: 'From sets only' }];

    async function runRisky() {
      const perms = [...p.querySelectorAll('[data-risky]:checked')].map((c) => c.value);
      if (!perms.length) { el('rout').innerHTML = errorBox('Tick at least one permission.'); return; }
      el('rout').innerHTML = spinner('Checking active users…');
      try {
        await ensureSets();
        const byUser = {};
        for (const perm of perms) {
          const r = await conn.query(`SELECT AssigneeId, Assignee.Name, Assignee.Username, Assignee.Profile.Name, PermissionSetId FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND PermissionSet.${perm} = true`, { max: 200000 });
          for (const a of r.records) {
            const u = byUser[a.AssigneeId] || (byUser[a.AssigneeId] = { name: a.Assignee.Name, username: a.Assignee.Username, profile: a.Assignee.Profile ? a.Assignee.Profile.Name : '', perms: {}, });
            (u.perms[perm] || (u.perms[perm] = new Set())).add(nameOf(a.PermissionSetId));
          }
        }
        const label = Object.fromEntries(RISKY_PERMS);
        riskRows = Object.values(byUser).map((u) => ({
          name: u.name, username: u.username, profile: u.profile, count: Object.keys(u.perms).length,
          perms: Object.keys(u.perms).map((k) => label[k]).join(', '),
          from: Object.entries(u.perms).map(([k, s]) => `${label[k]}: ${[...s].join(' / ')}`).join('; '),
          viaPS: Object.values(u.perms).some((s) => [...s].some((n) => !n.startsWith('Profile:'))),
        })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        el('rout').innerHTML = riskRows.length ? `
          <div class="cards small">
            <div class="card bad"><div class="v">${riskRows.length}</div><div class="l">Active users with at least one</div></div>
            ${perms.map((k) => `<div class="card"><div class="v">${riskRows.filter((r) => r.perms.includes(label[k])).length}</div><div class="l">${esc(label[k])}</div></div>`).join('')}
          </div>
          ${table([
            { key: 'name', label: 'User' }, { key: 'username', label: 'Username', render: (r) => `<small>${esc(r.username)}</small>` },
            { key: 'profile', label: 'Profile' }, { key: 'count', label: '#' },
            { key: 'from', label: 'Permission → granted by', render: (r) => `<small>${esc(r.from)}</small>` },
          ], riskRows)}` : '<div class="ok-box">No active user has the selected permissions.</div>';
        el('rcsv').disabled = !riskRows.length;
      } catch (err) { el('rout').innerHTML = errorBox(err); }
    }

    el('eextra').addEventListener('change', () => trace && drawTrace());
    p.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'erun') runTrace();
      if (a.dataset.a === 'rrun') runRisky();
      if (a.dataset.a === 'wrun') runWho();
      if (a.dataset.a === 'wcsv') download(`who_has_access_${stamp()}.csv`, toCSV([{ key: 'name', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'profile', label: 'Profile' }, { key: 'from', label: 'Given by' }], whoRows));
      if (a.dataset.a === 'ecsv' && trace) download(`access_trace_${user ? user.Username : ''}_${stamp()}.csv`, toCSV(traceCols(), traceCsvRows()));
      if (a.dataset.a === 'erep' && trace) {
        const catName = (CATEGORIES.find(([k]) => k === trace.cat) || [, trace.cat])[1];
        const html = buildReportHtml({
          title: `Access trace — ${user.Name}`, org: conn.org ? conn.org.Name : conn.host, when: new Date().toLocaleString(), by: conn.user && conn.user.Name,
          sections: [
            { heading: 'Assignments', columns: [{ key: 'name', label: 'Profile / permission set / group' }, { key: 'extra', label: `Extra (${catName})` }, { key: 'overlap', label: 'Overlap' }],
              rows: [...(trace.profileId ? [{ name: nameOf(trace.profileId), extra: 'base', overlap: '' }] : []), ...trace.summary.map((x) => ({ name: nameOf(x.id), extra: x.extra, overlap: x.overlap }))] },
            { heading: `${catName}${trace.objects.length ? ' — ' + trace.objects.join(', ') : ''}`, columns: traceCols(), rows: traceCsvRows(),
              cellClass: (r, k) => { const v = String(r[k] || ''); return v.includes('(extra)') ? 'extra' : v.includes('(overlap)') ? 'overlap' : ''; } },
          ],
        });
        download(`access_trace_${user.Username}_${stamp()}.html`, html, 'text/html;charset=utf-8');
        toast('Report downloaded. Open it and use Print → Save as PDF.', 'ok');
      }
      if (a.dataset.a === 'rcsv') download(`risky_permissions_${stamp()}.csv`, toCSV([{ key: 'name', label: 'User' }, { key: 'username', label: 'Username' }, { key: 'profile', label: 'Profile' }, { key: 'perms', label: 'Risky permissions' }, { key: 'from', label: 'Granted by' }], riskRows));
    });
  }

  // ---------------------------------------------------------------- Migration
  function renderMigrate() {
    const p = pane('migrate');
    p.innerHTML = `
      <div class="note">Copies a profile's permissions into a new permission set, then (optionally) assigns it to that profile's active users. The profile itself is not changed. Try it in a sandbox first.</div>
      <div class="form-grid">
        <label>Profile to migrate <select data-el="mprof"><option>Loading…</option></select></label>
        <label>Leave out what this profile already has <select data-el="mbase"><option value="">— nothing, copy everything —</option></select></label>
      </div>
      <div class="chips-line">
        <label class="chk"><input type="checkbox" data-mcat="system" checked> System permissions</label>
        <label class="chk"><input type="checkbox" data-mcat="objects" checked> Object permissions</label>
        <label class="chk"><input type="checkbox" data-mcat="fields" checked> Field permissions</label>
        <label class="chk"><input type="checkbox" data-mcat="setup" checked> Apex / Visualforce / custom permissions</label>
        <label class="chk"><input type="checkbox" data-mcat="tabs"> Tab settings</label>
      </div>
      <div class="toolbar"><button class="btn primary" data-a="mprev">Preview</button></div>
      <div data-el="mout"></div>`;
    const el = (n) => $(`[data-el="${n}"]`, p);
    let plan = null;
    let profileRow = null;
    let createdId = null;

    ensureSets().then(() => {
      const profs = sets.filter((s) => s.IsOwnedByProfile).sort((a, b) => nameOf(a.Id).localeCompare(nameOf(b.Id)));
      const opts = profs.map((s) => `<option value="${esc(s.Id)}">${esc(s.Profile ? s.Profile.Name : s.Label)}</option>`).join('');
      el('mprof').innerHTML = '<option value="">— choose profile —</option>' + opts;
      el('mbase').innerHTML = '<option value="">— nothing, copy everything —</option>' + opts;
      const min = profs.find((s) => s.Profile && /^Minimum Access/i.test(s.Profile.Name));
      if (min) el('mbase').value = min.Id;
    }).catch((e) => { el('mout').innerHTML = errorBox(e); });

    async function preview() {
      const psId = el('mprof').value;
      if (!psId) { el('mout').innerHTML = errorBox('Choose a profile.'); return; }
      const baseId = el('mbase').value;
      const cats = [...p.querySelectorAll('[data-mcat]:checked')].map((c) => c.dataset.mcat);
      if (!cats.length) { el('mout').innerHTML = errorBox('Tick at least one kind of permission.'); return; }
      profileRow = byId[psId];
      el('mout').innerHTML = spinner('Reading the profile…');
      try {
        const ids = baseId && baseId !== psId ? [psId, baseId] : [psId];
        const data = await loadSnapshots(conn, ids, { categories: cats, onStatus: (m) => { el('mout').innerHTML = spinner(m); } });
        const { updateable } = systemPermFields(await conn.describe('PermissionSet'));
        plan = migrationPlan(data.snaps[psId], baseId && baseId !== psId ? data.snaps[baseId] : null, { updateable });
        plan.labels = data.labels;
        plan.setupNames = data.setupNames;
        const users = await conn.query(`SELECT COUNT() FROM User WHERE IsActive = true AND ProfileId = '${profileRow.ProfileId}'`);
        plan.userCount = users.totalSize;
        const profName = profileRow.Profile ? profileRow.Profile.Name : profileRow.Label;
        const defLabel = `${profName} Access`;
        el('mout').innerHTML = `
          <div class="cards small">
            <div class="card"><div class="v">${plan.system.length}</div><div class="l">System permissions</div></div>
            <div class="card"><div class="v">${plan.objects.length}</div><div class="l">Objects</div></div>
            <div class="card"><div class="v">${plan.fields.length.toLocaleString()}</div><div class="l">Fields</div></div>
            <div class="card"><div class="v">${plan.setup.length}</div><div class="l">Apex / VF / custom perms</div></div>
            <div class="card"><div class="v">${plan.tabs.length}</div><div class="l">Tabs</div></div>
            <div class="card"><div class="v">${plan.userCount}</div><div class="l">Active users on profile</div></div>
          </div>
          ${plan.skippedSystem.length ? `<div class="note">${plan.skippedSystem.length} system permission(s) can only live on a profile and will stay there: ${esc(plan.skippedSystem.map((x) => permLabel(x, plan.labels)).join(', '))}</div>` : ''}
          <details><summary>System permissions (${plan.system.length})</summary><div class="tags">${plan.system.map((x) => `<span class="tag">${esc(permLabel(x, plan.labels))}</span>`).join(' ') || '<span class="muted">none</span>'}</div></details>
          <details><summary>Objects (${plan.objects.length})</summary>${table([{ key: 'SobjectType', label: 'Object' }, ...OBJ_PERMS.map(([k, l]) => ({ key: k, label: l, cls: 'ctr', render: (r) => (r[k] ? '✔' : '') }))], plan.objects)}</details>
          <details><summary>Fields (${plan.fields.length.toLocaleString()})</summary>${table([{ key: 'Field', label: 'Field' }, { key: 'PermissionsRead', label: 'Read', cls: 'ctr', render: (r) => (r.PermissionsRead ? '✔' : '') }, { key: 'PermissionsEdit', label: 'Edit', cls: 'ctr', render: (r) => (r.PermissionsEdit ? '✔' : '') }], plan.fields, { maxRows: 500 })}</details>
          <h4>Create the permission set</h4>
          <div class="form-grid">
            <label>Label <input class="input" data-el="mlabel" value="${esc(defLabel)}"></label>
            <label>API name <input class="input" data-el="mname" value="${esc(apiName(defLabel))}"></label>
          </div>
          <div class="toolbar"><button class="btn primary" data-a="mcreate">Create permission set</button> <button class="btn" data-a="mcsv">⬇ Plan as CSV</button></div>
          <div data-el="mlog"></div>`;
        el('mlabel').addEventListener('input', () => { el('mname').value = apiName(el('mlabel').value); });
      } catch (err) { el('mout').innerHTML = errorBox(err); }
    }

    const log = (msg, cls = '') => {
      const box = el('mlog');
      box.insertAdjacentHTML('beforeend', `<div class="logline ${cls}">${esc(msg)}</div>`);
    };

    async function create() {
      const label = el('mlabel').value.trim();
      const name = apiName(el('mname').value.trim());
      if (!label) { toast('Enter a label.', 'warn'); return; }
      const where = `${conn.org ? conn.org.Name : conn.host}${isProd() ? ' (PRODUCTION)' : ''}`;
      const total = plan.system.length + plan.objects.length + plan.fields.length + plan.setup.length + plan.tabs.length;
      if (!(await confirmWrite(conn, `Create permission set "${label}" in ${where} with ${total.toLocaleString()} permission(s)?\n\nThe profile and its users are not changed.`))) return;
      el('mlog').innerHTML = '';
      $('[data-a="mcreate"]', p).disabled = true;
      try {
        const res = await conn.rest('/sobjects/PermissionSet', { method: 'POST', body: { Name: name, Label: label, Description: `Created by SF DevKit from profile ${profileRow.Profile ? profileRow.Profile.Name : profileRow.Label} on ${new Date().toISOString().slice(0, 10)}` } });
        createdId = res.id;
        log(`✔ Created permission set ${label} (${createdId})`, 'ok');
        if (plan.system.length) {
          log(`Adding ${plan.system.length} system permissions…`);
          const r = await applySystemPerms((body) => conn.rest(`/sobjects/PermissionSet/${createdId}`, { method: 'PATCH', body }), plan.system);
          log(`✔ ${r.applied.length} system permissions added`, 'ok');
          r.failed.forEach((f) => log(`✖ ${permLabel(f.perm, plan.labels)}: ${f.error}`, 'bad'));
        }
        const steps = [
          ['ObjectPermissions', 'object permissions', plan.objects.map((o) => ({ ParentId: createdId, ...o }))],
          ['FieldPermissions', 'field permissions', plan.fields.map((f) => ({ ParentId: createdId, SobjectType: f.SobjectType, Field: f.Field, PermissionsRead: f.PermissionsRead, PermissionsEdit: f.PermissionsEdit }))],
          ['SetupEntityAccess', 'Apex / Visualforce / custom permission access', plan.setup.map((s) => ({ ParentId: createdId, SetupEntityId: s.SetupEntityId }))],
          ['PermissionSetTabSetting', 'tab settings', plan.tabs.map((t) => ({ ParentId: createdId, Name: t.Name, Visibility: t.Visibility }))],
        ];
        for (const [type, what, recs] of steps) {
          if (!recs.length) continue;
          log(`Adding ${recs.length.toLocaleString()} ${what}…`);
          const r = await insertCollection(conn, type, recs);
          log(`✔ ${r.ok.toLocaleString()} ${what} added`, 'ok');
          if (r.errors.length) {
            log(`✖ ${r.errors.length} ${what} could not be added (first: ${r.errors[0].error})`, 'bad');
            plan.failures = (plan.failures || []).concat(r.errors.map((x) => ({ type, ...x.record, error: x.error })));
          }
        }
        el('mlog').insertAdjacentHTML('beforeend', `
          <div class="ok-box">Done. <a href="${esc(conn.baseUrl)}/${esc(createdId)}" target="_blank" rel="noopener">Open the permission set</a>.</div>
          ${plan.failures ? '<button class="btn sm" data-a="mfail">⬇ Items that failed (CSV)</button>' : ''}
          <h4>Next: assign it</h4>
          <div class="toolbar"><button class="btn primary" data-a="massign" ${plan.userCount ? '' : 'disabled'}>Assign to ${plan.userCount} active user(s) on this profile</button></div>
          <div class="note">After checking that users still have the access they need, you can move them to a lighter profile (for example Minimum Access - Salesforce) in Setup. DevKit does not change profiles.</div>`);
      } catch (err) {
        log(`✖ ${err.message}`, 'bad');
      } finally { $('[data-a="mcreate"]', p).disabled = false; }
    }

    async function assign() {
      if (!createdId) return;
      const where = `${conn.org ? conn.org.Name : conn.host}${isProd() ? ' (PRODUCTION)' : ''}`;
      if (!(await confirmWrite(conn, `Assign the new permission set to ${plan.userCount} active user(s) on this profile in ${where}?`))) return;
      try {
        const users = await conn.query(`SELECT Id FROM User WHERE IsActive = true AND ProfileId = '${profileRow.ProfileId}'`, { max: 100000 });
        const existing = new Set();
        for (const g of chunk(users.records.map((u) => u.Id), 200)) {
          const r = await conn.query(`SELECT AssigneeId FROM PermissionSetAssignment WHERE PermissionSetId = '${createdId}' AND AssigneeId IN (${idList(g)})`);
          r.records.forEach((x) => existing.add(x.AssigneeId));
        }
        const recs = users.records.filter((u) => !existing.has(u.Id)).map((u) => ({ PermissionSetId: createdId, AssigneeId: u.Id }));
        log(`Assigning to ${recs.length} user(s)…`);
        const r = await insertCollection(conn, 'PermissionSetAssignment', recs);
        log(`✔ Assigned to ${r.ok} user(s)`, 'ok');
        if (r.errors.length) log(`✖ ${r.errors.length} assignment(s) failed (first: ${r.errors[0].error})`, 'bad');
      } catch (err) { log(`✖ ${err.message}`, 'bad'); }
    }

    p.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'mprev') preview();
      if (a.dataset.a === 'mcreate') create();
      if (a.dataset.a === 'massign') assign();
      if (a.dataset.a === 'mcsv' && plan) {
        const rows = [
          ...plan.system.map((x) => ({ kind: 'System', item: permLabel(x, plan.labels), access: 'Yes' })),
          ...plan.objects.map((o) => ({ kind: 'Object', item: o.SobjectType, access: OBJ_PERMS.filter(([k]) => o[k]).map(([, l]) => l).join(', ') })),
          ...plan.fields.map((f) => ({ kind: 'Field', item: f.Field, access: f.PermissionsEdit ? 'Edit' : 'Read' })),
          ...plan.setup.map((s) => ({ kind: s.type, item: plan.setupNames[s.SetupEntityId] || s.SetupEntityId, access: 'Enabled' })),
          ...plan.tabs.map((t) => ({ kind: 'Tab', item: t.Name, access: t.Visibility })),
        ];
        download(`profile_migration_plan_${stamp()}.csv`, toCSV([{ key: 'kind', label: 'Type' }, { key: 'item', label: 'Item' }, { key: 'access', label: 'Access' }], rows));
      }
      if (a.dataset.a === 'mfail' && plan && plan.failures) {
        download(`profile_migration_failures_${stamp()}.csv`, toCSV([{ key: 'type', label: 'Type' }, { key: 'SobjectType', label: 'Object' }, { key: 'Field', label: 'Field' }, { key: 'SetupEntityId', label: 'Setup entity' }, { key: 'Name', label: 'Tab' }, { key: 'error', label: 'Error' }], plan.failures));
      }
    });
  }

  // ---------------------------------------------------------------- wiring
  const rendered = {};
  function show(sub) {
    root.querySelectorAll('.subtab').forEach((b) => b.classList.toggle('sel', b.dataset.sub === sub));
    root.querySelectorAll('[data-sub-pane]').forEach((d) => { d.hidden = d.dataset.subPane !== sub; });
    if (!rendered[sub]) {
      rendered[sub] = true;
      ({ compare: renderCompare, analyze: renderAnalyze, effective: renderEffective, migrate: renderMigrate,
        manage: () => import('./permmgr.js').then((m) => m.mountManager(pane('manage'), ctx)),
        groups: () => import('./groupsq.js').then((m) => m.mountGroups(pane('groups'), ctx)) })[sub]();
    }
  }
  root.querySelector('.subtabs').addEventListener('click', (e) => {
    const b = e.target.closest('.subtab[data-sub]');
    if (b) show(b.dataset.sub);
  });
  show('compare');
  return {};
}
