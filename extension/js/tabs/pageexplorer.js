// Page Explorer: for a record, which Lightning page a user sees and why, every page assignment for the object
// (list and matrix), unused pages, the page's actions, components and Dynamic Forms fields with their filters,
// why a field is or isn't shown, two pages compared, and a CSV export.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp } from '../util.js';
import { userPicker } from '../userpick.js';
import {
  explainPage, lightningApps, otherAppAssignments, recordPages, explainFlexiPage,
  assignmentMatrix, unusedPages, comparePages, checkField,
} from '../pageinfo.js';

const LEVEL = { org: 'Org default', app: 'App default', rtprofile: 'App, record type and profile' };
const left = (s) => (s < 60 ? `${s} s` : `${Math.ceil(s / 60)} min`);
const filt = (f) => (f ? esc(f) : '<span class="muted">always</span>');

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📄 Page Explorer</h2><p class="sub">Give a record Id to see which Lightning page a user gets and why (org default, app default, or app + record type + profile), or pick an object and one of its pages. Shows every assignment (list and matrix), unused pages, the page's actions, components and Dynamic Forms fields with their filters, why a field is hidden, and compares two pages.</p></div>
    <div class="toolbar">
      <input class="input" data-el="rid" placeholder="Record Id, e.g. 001…" style="width:220px">
      <input class="input" data-el="user" list="pe-users" placeholder="View as user (default: you)" style="width:260px"><datalist id="pe-users"></datalist>
      <button class="btn primary" data-a="go">Explain page</button>
    </div>
    <div class="toolbar">
      <span class="muted">or</span>
      <input class="input" data-el="obj" list="pe-objs" placeholder="Object, e.g. Account" style="width:200px"><datalist id="pe-objs"></datalist>
      <select class="input" data-el="fp" style="width:240px"><option value="">Pick an object first</option></select>
      <select class="input" data-el="fp2" style="width:240px"><option value="">Compare with… (optional)</option></select>
      <button class="btn" data-a="page">Show page</button>
    </div>
    <div data-el="out">${empty('On a record page, click Kit → "📄 Page Explorer", or pick an object above.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const pickUser = userPicker(el('user'), $('#pe-users', root), conn, { activeOnly: true });

  let run = 0; // newest run wins
  let cur = null; // { objName, r }

  async function go(objName) {
    const me = ++run;
    const id = el('rid').value.trim();
    if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id)) { el('out').innerHTML = errorBox('Paste a 15 or 18 character record Id.'); return; }
    const u = pickUser.get();
    if (el('user').value.trim() && !u) { el('out').innerHTML = errorBox('Pick the user from the list, or clear the box to use yourself.'); return; }
    try {
      if (!objName) {
        const o = (await conn.describeGlobal()).sobjects.find((x) => x.keyPrefix && id.startsWith(x.keyPrefix));
        if (!o) throw new Error('No object uses this Id prefix.');
        objName = o.name;
      }
      const r = await explainPage(conn, objName, id, (m) => { el('out').innerHTML = spinner(m); }, u?.Id);
      if (me !== run) return;
      draw(objName, r);
      // The page the user sees is known now; the other apps' assignments only fill the tables, so load them after.
      await loadOthers(me, objName, r, r.ctx.app);
    } catch (e) { if (me === run) el('out').innerHTML = errorBox(e); }
  }

  async function goPage() {
    const me = ++run;
    const o = el('obj').value.trim();
    const fp = pages[el('fp').value];
    const fp2 = pages[el('fp2').value];
    if (!fp) { el('out').innerHTML = errorBox('Pick an object, then one of its Lightning pages.'); return; }
    try {
      const r = await explainFlexiPage(conn, o, fp, (m) => { el('out').innerHTML = spinner(m); });
      r.objName = o;
      r.chosen = { page: fp.fullName };
      if (fp2 && fp2 !== fp) {
        const r2 = await explainFlexiPage(conn, o, fp2, (m) => { el('out').innerHTML = spinner(m); });
        r.compare = { label: fp2.MasterLabel, rows: comparePages(r, r2) };
      }
      if (me !== run) return;
      draw(o, r);
      await loadOthers(me, o, r, '');
    } catch (e) { if (me === run) el('out').innerHTML = errorBox(e); }
  }

  async function loadOthers(me, objName, r, skipApp) {
    try {
      const names = await lightningApps(conn, skipApp);
      if (me !== run) return;
      if (names.length) {
        const more = await otherAppAssignments(conn, objName, names, (done, total, s) => {
          if (me === run) el('prog').innerHTML = spinner(`Reading apps' page assignments: ${done}/${total}${s != null && done < total ? ` · about ${left(s)} left` : ''}`);
        });
        if (me !== run) return;
        r.assignments = [...r.assignments, ...more];
      }
      r.unused = unusedPages(await recordPages(conn, objName), r.assignments); // only meaningful once every app is read
      if (me === run) draw(objName, r);
    } catch (e) { if (me === run) el('prog').innerHTML = errorBox(`Apps' assignments could not be read: ${e.message || e}`); }
  }

  // Object → its record pages.
  let objsLoaded = false;
  el('obj').addEventListener('focus', async () => {
    if (objsLoaded) return;
    objsLoaded = true;
    try { $('#pe-objs', root).innerHTML = (await conn.describeGlobal()).sobjects.filter((o) => o.layoutable).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); } catch (e) { objsLoaded = false; }
  });
  let pages = [];
  el('obj').addEventListener('change', async () => {
    el('fp').innerHTML = '<option value="">Loading pages…</option>';
    try {
      pages = await recordPages(conn, el('obj').value.trim());
      const opts = pages.map((f, i) => `<option value="${i}">${esc(f.MasterLabel)} (${esc(f.fullName)})</option>`).join('');
      el('fp').innerHTML = pages.length ? opts : '<option value="">No Lightning record pages for this object</option>';
      el('fp2').innerHTML = `<option value="">Compare with… (optional)</option>${opts}`;
    } catch (e) { pages = []; el('fp').innerHTML = `<option value="">${esc(e.message || e)}</option>`; }
  });

  function matrixHtml(r) {
    const m = assignmentMatrix(r.assignments);
    if (!m.apps.length) return empty(m.orgPage ? `Every app uses the org default ${m.orgPage}.` : 'No app assignments.');
    const fall = (row) => row.def || m.orgPage || 'Salesforce default';
    return `<div class="table-wrap"><table class="grid"><thead><tr><th>App</th><th>App default</th>${m.profiles.map((p) => `<th>${esc(p)}</th>`).join('')}</tr></thead><tbody>${m.apps.map((row) => `<tr><td>${esc(row.label)}</td><td><code>${esc(row.def || '—')}</code></td>${m.profiles.map((p) => `<td>${row.cells[p]
      ? row.cells[p].map((x) => `<div><small class="muted">${esc(x.recordType ? x.recordType.replace(/^\w+\./, '') : 'any RT')}:</small> <code>${esc(x.page)}</code></div>`).join('')
      : `<span class="muted">${esc(fall(row))}</span>`}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="note">Org default: <code>${esc(m.orgPage || 'Salesforce default')}</code>. Grey cells fall back to the app default, then the org default. Profiles without any assignment are not columns.</div>`;
  }

  function draw(objName, r) {
    cur = { objName, r };
    const c = r.chosen;
    const builder = r.page ? `${conn.lightningUrl}/visualEditor/appBuilder.app?id=${encodeURIComponent(r.page.Id)}` : '';
    const appBuilderBtn = builder ? `<a class="btn sm" target="_blank" rel="noopener" href="${esc(builder)}">Edit in Lightning App Builder ↗</a>` : '';
    const same = (a) => !r.byPage && c && a.level === c.level && a.app === c.app && a.page === c.page && (a.recordType || '') === (c.recordType || '') && (a.profile || '') === (c.profile || '');
    const who = r.uid && r.uid !== conn.user?.Id ? r.userName : '';
    const head = r.byPage ? `
      <div class="card">
        <h3 style="margin:0 0 6px">${esc(r.page.MasterLabel)} <small class="muted">${esc(c.page)}</small> ${appBuilderBtn}</h3>
        <div>Where this page is assigned is marked <span class="badge ok">this page</span>. Give a record Id to see which page a user actually gets.</div>
      </div>` : `
      <div class="card">
        <h3 style="margin:0 0 6px">${c ? `${esc(r.page?.MasterLabel || c.page)} <small class="muted">${esc(c.page)}</small>` : 'Salesforce default record page'} ${appBuilderBtn}</h3>
        <div>${who ? `Viewing as <b>${esc(who)}</b>. ` : ''}${c ? `Shown because of the <b>${esc(LEVEL[c.level])}</b> assignment${c.level === 'org' ? '' : ` in app <b>${esc(c.appLabel || c.app)}</b>`}${c.level === 'rtprofile' ? ` for record type <b>${esc(c.recordType || '(any)')}</b> and profile <b>${esc(c.profile)}</b>` : ''}.`
    : 'No custom Lightning page is assigned for this app, record type and profile, so Salesforce shows its default page.'}</div>
        <div class="form-grid" style="margin-top:8px">
          <div><small class="muted">App (last used)</small><div>${esc(r.app?.Label || 'Unknown (open the record in an app first)')}</div></div>
          <div><small class="muted">Record type</small><div>${esc(r.recordTypeLabel || 'None / Master')}</div></div>
          <div><small class="muted">Profile</small><div>${esc(r.profileLabel)}</div></div>
          <div><small class="muted">Page layout</small><div>${esc(r.layout?.name || '—')}</div></div>
        </div>
        <div class="note">Worked out from the assignment rules for desktop (most specific wins). Phone assignments are separate.${who ? ' Live actions are only available for yourself, so the action list comes from the page.' : ''}</div>
      </div>`;
    el('out').innerHTML = `${head}
      <div class="toolbar"><button class="btn sm" data-a="csv">⬇ Export CSV</button></div>
      <div data-el="prog"></div>
      ${r.byPage ? '' : `<details open><summary>Why can't I see a field?</summary><div class="toolbar"><input class="input" data-el="fld" list="pe-flds" placeholder="Field API name" style="width:260px"><datalist id="pe-flds"></datalist><button class="btn sm" data-a="why">Check</button></div><div data-el="whyout"></div></details>`}
      <details open><summary>All page assignments for ${esc(objName)} <span class="cnt">${r.assignments.length}</span></summary>${r.assignments.length ? table([
    { key: 'level', label: 'Level', render: (a) => `${esc(LEVEL[a.level])}${same(a) ? ' <span class="badge ok">applies</span>' : r.byPage && a.page === c.page ? ' <span class="badge ok">this page</span>' : ''}` },
    { key: 'app', label: 'App', render: (a) => esc(a.appLabel || a.app || 'All apps') },
    { key: 'recordType', label: 'Record type', render: (a) => esc(a.level === 'rtprofile' ? (a.recordType || '(any)') : '') },
    { key: 'profile', label: 'Profile', render: (a) => esc(a.profile || '') },
    { key: 'page', label: 'Lightning page', render: (a) => `<code>${esc(a.page)}</code>` },
  ], r.assignments) : empty('No custom record pages are assigned for this object.')}</details>
      <details><summary>Assignment matrix (app × profile)</summary>${matrixHtml(r)}</details>
      ${r.unused ? `<details><summary>Unused pages <span class="cnt">${r.unused.length}</span></summary>${r.unused.length ? table([
    { key: 'MasterLabel', label: 'Page' }, { key: 'fullName', label: 'API name', render: (p) => `<code>${esc(p.fullName)}</code>` },
    { key: 'Id', label: '', render: (p) => `<a class="btn sm" target="_blank" rel="noopener" href="${esc(`${conn.lightningUrl}/visualEditor/appBuilder.app?id=${encodeURIComponent(p.Id)}`)}">Open ↗</a>` },
  ], r.unused) : empty('Every record page of this object is assigned somewhere.')}<div class="note">Not assigned as org default or in any Lightning app. Check before deleting: a page can still be used for phone or opened by link.</div></details>` : ''}
      ${r.compare ? `<details open><summary>Compare with ${esc(r.compare.label)} <span class="cnt">${r.compare.rows.filter((x) => !x.same).length} differences</span></summary>${table([
    { key: 'kind', label: 'Type' }, { key: 'item', label: 'Item', render: (x) => `<code>${esc(x.item)}</code>` },
    { key: 'a', label: esc(r.page.MasterLabel), render: (x) => (x.a == null ? '<span class="badge bad">missing</span>' : filt(x.a === 'always' ? '' : x.a)) },
    { key: 'b', label: esc(r.compare.label), render: (x) => (x.b == null ? '<span class="badge bad">missing</span>' : filt(x.b === 'always' ? '' : x.b)) },
    { key: 'same', label: '', render: (x) => (x.same ? '<span class="muted">same</span>' : '<span class="badge warn">differs</span>') },
  ], r.compare.rows)}</details>` : ''}
      <details open><summary>Actions <span class="cnt">${r.actions.length}</span> <small class="muted">${r.actions.some((a) => a.shown != null) ? `${r.actions.filter((a) => a.shown).length} shown to you` : esc(r.actions[0]?.source || '')}</small></summary>${r.actions.length ? table([
    { key: 'action', label: 'Action', render: (a) => `${a.label ? esc(a.label) + ' ' : ''}<code>${esc(a.action)}</code>` },
    { key: 'shown', label: 'For you now', render: (a) => (a.shown === false ? '<span class="badge">hidden</span>' : a.shown ? '<span class="badge ok">shown</span>' : '') },
    { key: 'filter', label: 'Shown when', render: (a) => filt(a.filter) },
  ], r.actions) : empty(r.byPage ? 'This page has no Dynamic Actions, so the actions come from the page layout. Give a record Id to see them.' : 'No actions found.')}</details>
      <details><summary>Components <span class="cnt">${r.components.length}</span> <small class="muted">${r.components.filter((x) => x.filter).length} with filters</small></summary>${r.components.length ? table([
    { key: 'region', label: 'Region' },
    { key: 'component', label: 'Component', render: (x) => `<code>${esc(x.component)}</code>${x.label ? ` <small class="muted">${esc(x.label)}</small>` : ''}` },
    { key: 'filter', label: 'Shown when', render: (x) => filt(x.filter) },
  ], r.components) : empty(r.page ? 'No components.' : 'The default page has no components to list.')}</details>
      <details><summary>Dynamic Forms fields <span class="cnt">${r.fields.length}</span> <small class="muted">${r.fields.filter((x) => x.filter).length} with filters</small></summary>${r.fields.length ? table([
    { key: 'region', label: 'Section' },
    { key: 'field', label: 'Field', render: (x) => `<code>${esc(x.field)}</code>` },
    { key: 'filter', label: 'Shown when', render: (x) => filt(x.filter) },
  ], r.fields) : empty('This page does not use Dynamic Forms (fields come from the page layout).')}</details>`;
    if (!r.byPage) conn.describe(objName).then((d) => { const dl = $('#pe-flds', root); if (dl) dl.innerHTML = d.fields.map((f) => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join(''); }).catch(() => {});
  }

  async function why() {
    const name = el('fld').value.trim();
    if (!/^\w+$/.test(name)) { el('whyout').innerHTML = errorBox('Type a field API name, e.g. Status__c.'); return; }
    el('whyout').innerHTML = spinner('Checking field-level security, the page and the layout…');
    try {
      const res = await checkField(conn, cur.r, name);
      el('whyout').innerHTML = `<ul style="list-style:none;padding:0;margin:6px 0">${res.map((x) => `<li>${x.ok === true ? '✅' : x.ok === false ? '❌' : '⚠️'} ${esc(x.text)}</li>`).join('')}</ul>`;
    } catch (e) { el('whyout').innerHTML = errorBox(e); }
  }

  function exportCsv() {
    const { objName, r } = cur;
    const rows = [
      ...r.assignments.map((a) => ({ section: 'Assignment', name: a.page, detail: [LEVEL[a.level], a.appLabel || a.app, a.recordType, a.profile].filter(Boolean).join(' / '), filter: '' })),
      ...(r.unused || []).map((p) => ({ section: 'Unused page', name: p.fullName, detail: p.MasterLabel, filter: '' })),
      ...r.actions.map((a) => ({ section: 'Action', name: a.action, detail: [a.label, a.shown === false ? 'hidden' : a.shown ? 'shown' : ''].filter(Boolean).join(' / '), filter: a.filter })),
      ...r.components.map((x) => ({ section: 'Component', name: x.component, detail: [x.region, x.label].filter(Boolean).join(' / '), filter: x.filter })),
      ...r.fields.map((x) => ({ section: 'Field', name: x.field, detail: x.region, filter: x.filter })),
      ...(r.compare?.rows || []).filter((x) => !x.same).map((x) => ({ section: `Compare (${x.kind})`, name: x.item, detail: `${r.page.MasterLabel}: ${x.a ?? 'missing'} | ${r.compare.label}: ${x.b ?? 'missing'}`, filter: '' })),
    ];
    const cols = [{ key: 'section', label: 'Section' }, { key: 'name', label: 'Name' }, { key: 'detail', label: 'Detail' }, { key: 'filter', label: 'Shown when' }];
    download(`page-explorer-${objName}-${(r.chosen?.page || 'default').replace(/[^\w-]+/g, '_')}-${stamp()}.csv`, toCSV(cols, rows));
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'go') go();
    if (a === 'page') goPage();
    if (a === 'why') why();
    if (a === 'csv' && cur) exportCsv();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target === el('rid')) go();
    if (e.target.dataset.el === 'fld') why();
  });
  return {
    receive({ object, recordId }) { if (recordId) { el('rid').value = recordId; go(/^\w+$/.test(object || '') && object !== 'Record' ? object : ''); } },
  };
}
