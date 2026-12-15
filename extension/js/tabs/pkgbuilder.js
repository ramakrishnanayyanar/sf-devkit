import { $, esc, fmtDate, spinner, errorBox, empty, download, stamp, toast, copyText, modal } from '../util.js';
import { buildPackageXml, base64ToBlob, readZip, withPackageName } from '../zip.js';
import { deployFiles } from '../automation.js';
import { GROUPS, PRESETS, buildCatalog, fallbackCatalog, presetTypes, parsePackageXml, listAll } from '../mdtypes.js';

const DAY = 86400000;
const catalogCache = new Map();

export function mount(root, ctx) {
  const { conn } = ctx;
  let catalog = [];
  let cat = 'code';        // column 1: category
  let curType = '';        // column 2 -> 3: type whose members are listed
  const members = new Map(); // type -> listed components
  const chosen = new Map();  // type -> Set of member names ('*' = all)
  let stop = false;
  let lastZip = null;

  root.innerHTML = `
    <div class="pane-head"><h2>🧩 Package Builder</h2><p class="sub">Pick a category, then a metadata type, then tick the components you want. They collect in the Selected column. Download package.xml, or Retrieve the components as a zip you can deploy to another org. Already have a package.xml? Import it and Retrieve.</p></div>
    <div class="toolbar">
      <span data-el="presets">${Object.entries(PRESETS).map(([k, p]) => `<button class="btn sm" data-preset="${k}" title="Add these types to the Selected column (all members)">${p.label}</button>`).join('')}</span>
      <span class="grow"></span>
      <button class="btn" data-a="import">📥 Import package.xml</button><input type="file" accept=".xml" data-el="file" hidden>
    </div>
    <div class="pk4">
      <div class="pkc"><div class="pkh">1 · Category</div><div data-el="cats">${spinner('Reading metadata types…')}</div></div>
      <div class="pkc"><div class="pkh">2 · Metadata type</div><input class="input sm" data-el="tq" placeholder="Search all types…  e.g. Flow, GenAi"><div data-el="types"></div></div>
      <div class="pkc"><div class="pkh">3 · All <span data-el="mhead">metadata</span></div>
        <div class="pkf"><input class="input sm" data-el="q" placeholder="Filter by name…">
          <select class="input sm" data-el="since" title="Changed since"><option value="0">Any date</option><option value="1">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select>
          <input class="input sm" data-el="by" placeholder="Changed by…">
          <label class="chk mini"><input type="checkbox" data-el="nomanaged" checked> Hide managed</label></div>
        <div class="pkf"><label class="chk mini"><input type="checkbox" data-el="star"> All, including future ones (*)</label><span class="grow"></span><button class="btn sm ghost" data-a="selall">Tick shown</button><button class="btn sm ghost" data-a="selnone">Untick</button></div>
        <div data-el="list">${empty('Choose a type in column 2.')}</div></div>
      <div class="pkc"><div class="pkh">4 · Selected <span class="muted" data-el="scount"></span></div><div data-el="chosen"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="clear">Clear all</button></div></div>
    </div>
    <div class="toolbar">
      <button class="btn" data-a="xml">⬇ package.xml</button><button class="btn" data-a="copy">📋 Copy package.xml</button>
      <button class="btn" data-a="destr">⬇ destructiveChanges.xml</button>
      <span class="grow"></span>
 <button class="btn" data-a="changeset" title="Adds the selected components to an outbound change set in this org">📦 Add to change set</button>
      <button class="btn primary" data-a="retrieve" title="Downloads the selected components from this org as a deployable zip">⬇ Retrieve metadata (zip)</button>
    </div>
    <div data-el="after"></div>
    <pre class="log" data-el="preview" hidden></pre>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // ---------- column 1 & 2 ----------
  async function initCatalog() {
    const key = conn.host || 'org';
    try {
      if (!catalogCache.has(key)) catalogCache.set(key, buildCatalog(await conn.describeMetadata()));
      catalog = catalogCache.get(key);
      if (!catalog.length) throw new Error('No types returned');
    } catch (e) {
      catalog = fallbackCatalog();
      toast('Could not read the org\'s type list, showing the common types', 'info');
    }
    drawCats(); drawTypes(); drawChosen();
  }
  const nChosen = (t) => (chosen.get(t)?.has('*') ? '*' : chosen.get(t)?.size || 0);
  function drawCats() {
    el('cats').innerHTML = GROUPS.map((g) => {
      const types = catalog.filter((t) => t.group === g.id);
      if (!types.length) return '';
      const picked = types.filter((t) => nChosen(t.name)).length;
      return `<button class="pkrow ${g.id === cat && !el('tq').value.trim() ? 'on' : ''}" data-cat="${g.id}"><span>${esc(g.label)}</span><span class="muted">${picked ? `<b class="pkb">${picked}</b> ` : ''}${types.length}</span></button>`;
    }).join('');
  }
  function drawTypes() {
    const q = el('tq').value.trim().toLowerCase();
    const list = catalog.filter((t) => (q ? t.name.toLowerCase().includes(q) : t.group === cat));
    el('types').innerHTML = list.length ? list.map((t) => {
      const n = nChosen(t.name);
      return `<button class="pkrow ${t.name === curType ? 'on' : ''}" data-type="${esc(t.name)}" title="${t.parent ? `Child type of ${esc(t.parent)}` : t.inFolder ? 'Stored in folders' : ''}"><span>${esc(t.name)}${t.inFolder ? ' 📁' : ''}</span>${n ? `<b class="pkb">${n}</b>` : ''}</button>`;
    }).join('') : empty('No type matches.');
  }

  // ---------- column 3 ----------
  async function openType(t) {
    curType = t;
    drawTypes();
    el('mhead').textContent = t;
    el('star').checked = !!chosen.get(t)?.has('*');
    if (!members.has(t)) {
      el('list').innerHTML = spinner(`Listing ${t}…`);
      stop = false;
      try {
        const r = await listAll(conn, [t], catalog, { shouldStop: () => stop });
        members.set(t, r.items.sort((a, b) => a.fullName.localeCompare(b.fullName)));
        if (r.errors.length && !r.items.length) { el('list').innerHTML = errorBox(r.errors[0].message); return; }
      } catch (e) { el('list').innerHTML = errorBox(e); return; }
    }
    if (curType === t) drawMembers();
  }
  function shown() {
    const days = +el('since').value;
    const since = days ? Date.now() - (days - 1) * DAY - (Date.now() % DAY) : 0;
    const by = el('by').value.trim().toLowerCase();
    const q = el('q').value.trim().toLowerCase();
    return (members.get(curType) || []).filter((x) => (!since || new Date(x.lastModifiedDate).getTime() >= since)
      && (!by || (x.lastModifiedByName || '').toLowerCase().includes(by))
      && (!q || x.fullName.toLowerCase().includes(q))
      && (!el('nomanaged').checked || !/installed/i.test(x.manageableState || '')));
  }
  function drawMembers() {
    if (!curType) return;
    const set = chosen.get(curType) || new Set();
    const star = set.has('*');
    const list = shown();
    const all = members.get(curType) || [];
    el('list').innerHTML = list.length ? `<div class="muted mini">${list.length} of ${all.length} shown</div>` + list.slice(0, 3000).map((x) => `<label class="pkm"><input type="checkbox" data-pick="${esc(x.fullName)}" ${star || set.has(x.fullName) ? 'checked' : ''} ${star ? 'disabled' : ''}>
      <span><code>${esc(x.fullName)}</code>${x.isFolder ? ' 📁' : ''}<small class="muted">${esc(x.lastModifiedByName || '')}${x.lastModifiedDate ? ` · ${esc(fmtDate(x.lastModifiedDate))}` : ''}</small></span></label>`).join('')
      : empty(all.length ? 'Nothing matches these filters.' : `No ${curType} found in this org.`);
  }

  // ---------- column 4 ----------
  function drawChosen() {
    const types = [...chosen.keys()].filter((t) => chosen.get(t).size).sort();
    const total = types.reduce((a, t) => a + (chosen.get(t).has('*') ? 1 : chosen.get(t).size), 0);
    el('scount').textContent = total ? `${total} item(s) in ${types.length} type(s)` : '';
    el('chosen').innerHTML = types.length ? types.map((t) => `<div class="pksel"><button class="pkrow" data-type="${esc(t)}"><b>${esc(t)}</b><span class="muted">${nChosen(t)}</span></button>
      ${[...chosen.get(t)].sort().map((n) => `<div class="pkm2"><code>${n === '*' ? '* (all)' : esc(n)}</code><button class="btn sm ghost" data-unpick="${esc(t)}|${esc(n)}" title="Remove">✕</button></div>`).join('')}</div>`).join('')
      : empty('Nothing selected yet.');
    drawCats();
  }
  function toggle(t, n, on) {
    if (!chosen.has(t)) chosen.set(t, new Set());
    const set = chosen.get(t);
    if (on) set.add(n); else set.delete(n);
    if (!set.size) chosen.delete(t);
  }
  const selectedMap = () => Object.fromEntries([...chosen.entries()].filter(([, s]) => s.size).map(([t, s]) => [t, s.has('*') ? ['*'] : [...s].sort()]));
  function xml(destructive = false) {
    const m = selectedMap();
    if (!Object.keys(m).length) { toast('Select at least one component', 'info'); return null; }
    if (destructive && Object.values(m).some((v) => v.includes('*'))) { toast('destructiveChanges cannot use * : pick the members to delete', 'bad'); return null; }
    let s = buildPackageXml(m, conn.apiVersion);
    if (destructive) s = s.replace(/\n\s*<version>[^<]*<\/version>/, '');
    el('preview').hidden = false;
    el('preview').textContent = s;
    return s;
  }
  function applyImport(text) {
    const m = parsePackageXml(text);
    const names = Object.keys(m);
    if (!names.length) { toast('No <types> found in that file', 'bad'); return; }
    for (const [t, list] of Object.entries(m)) list.forEach((n) => toggle(t, n, true));
    drawChosen(); drawTypes(); if (curType) drawMembers();
    const have = new Set(catalog.map((t) => t.name));
    const unknown = names.filter((n) => !have.has(n));
    toast(`Imported ${names.length} type(s)${unknown.length ? ` (not in this org: ${unknown.join(', ')})` : ''}. Click Retrieve metadata to get the zip.`, 'ok');
  }

  // ---------- events ----------
  root.addEventListener('change', (e) => {
    const p = e.target.closest('[data-pick]');
    if (p) { toggle(curType, p.dataset.pick, p.checked); drawChosen(); drawTypes(); return; }
    if (e.target === el('star')) { toggle(curType, '*', e.target.checked); if (e.target.checked) [...(chosen.get(curType) || [])].forEach((n) => n !== '*' && toggle(curType, n, false)); drawChosen(); drawTypes(); drawMembers(); return; }
    if (e.target === el('file')) { const f = e.target.files[0]; if (f) f.text().then(applyImport); e.target.value = ''; return; }
    if (e.target.matches('[data-el="since"],[data-el="nomanaged"]')) drawMembers();
  });
  root.addEventListener('input', (e) => {
    if (e.target === el('tq')) { drawTypes(); drawCats(); return; }
    if (e.target.matches('[data-el="q"],[data-el="by"]')) drawMembers();
  });
  root.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cat]');
    if (c) { cat = c.dataset.cat; el('tq').value = ''; drawCats(); drawTypes(); return; }
    const t = e.target.closest('[data-type]');
    if (t) { openType(t.dataset.type); return; }
    const u = e.target.closest('[data-unpick]');
    if (u) { const i = u.dataset.unpick.indexOf('|'); toggle(u.dataset.unpick.slice(0, i), u.dataset.unpick.slice(i + 1), false); drawChosen(); drawTypes(); drawMembers(); return; }
    const pr = e.target.closest('[data-preset]');
    if (pr) { presetTypes(pr.dataset.preset, catalog).forEach((ty) => toggle(ty, '*', true)); drawChosen(); drawTypes(); toast(`${PRESETS[pr.dataset.preset].label}: all members of its types added`, 'ok'); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'selall') { shown().forEach((x) => toggle(curType, x.fullName, true)); drawChosen(); drawTypes(); drawMembers(); }
    if (act === 'selnone') { shown().forEach((x) => toggle(curType, x.fullName, false)); drawChosen(); drawTypes(); drawMembers(); }
    if (act === 'clear') { chosen.clear(); drawChosen(); drawTypes(); drawMembers(); el('after').innerHTML = ''; }
    if (act === 'import') {
      const body = modal('Import package.xml', `<p class="muted">Choose a package.xml file or paste its content. Its components go into the Selected column; then click Retrieve metadata to get them as a zip.</p>
        <div class="toolbar"><button class="btn" data-imp="file">📄 Choose file…</button></div>
        <textarea class="input" data-imp="text" rows="10" style="width:100%;font-family:monospace" placeholder="<Package>…</Package>"></textarea>
        <div class="toolbar"><button class="btn primary" data-imp="go">Import pasted XML</button></div>`);
      body.addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-imp]');
        if (!b) return;
        if (b.dataset.imp === 'file') { body.closest('.modal').remove(); el('file').click(); }
        if (b.dataset.imp === 'go') { const txt = $('[data-imp="text"]', body).value; body.closest('.modal').remove(); applyImport(txt); }
      });
    }
    if (act === 'xml') { const s = xml(); if (s) download(`package_${stamp()}.xml`, s, 'text/xml'); }
    if (act === 'copy') { const s = xml(); if (s) copyText(s); }
    if (act === 'destr') { const s = xml(true); if (s) { download(`destructiveChanges_${stamp()}.xml`, s, 'text/xml'); toast('Deploy it with an empty package.xml (types: none). Double-check before deleting anything.', 'info'); } }
    if (act === 'retrieve') {
      const m = selectedMap();
      if (!Object.keys(m).length) { toast('Select at least one component', 'info'); return; }
      a.disabled = true;
      const label = a.textContent;
      el('after').innerHTML = '';
      try {
        const r = await conn.retrievePackage(m, (st) => { a.textContent = `⏳ ${st}…`; });
        const name = `retrieve_${(conn.org?.Name || conn.host).replace(/[^\w-]+/g, '_')}_${stamp()}.zip`;
        lastZip = new File([base64ToBlob(r.zipBase64)], name, { type: 'application/zip' });
        download(name, lastZip, 'application/zip');
        el('after').innerHTML = `<div class="ok-box">✔ ${esc(name)} downloaded. It holds package.xml and the component files, ready to deploy to another org.
          <div class="toolbar"><button class="btn primary" data-a="todeploy">🚀 Open it in Validate & Deploy</button><span class="muted">Switch to the target org first (Org Switcher), then validate.</span></div>
          ${r.messages.length ? `<details><summary>${r.messages.length} warning(s) from Salesforce</summary><ul class="mini">${r.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></details>` : ''}</div>`;
      } catch (err) { el('after').innerHTML = errorBox(err); }
      a.disabled = false; a.textContent = label;
    }
    if (act === 'changeset') {
      const m = selectedMap();
      if (!Object.keys(m).length) { toast('Select at least one component', 'info'); return; }
      const n = Object.values(m).reduce((s2, v) => s2 + v.length, 0);
      const body = modal('📦 Add to outbound change set', `<p>Salesforce has no direct way to add to a change set, so this retrieves the ${n} selected component(s) and deploys them back to <b>this org</b> unchanged, with the change set's name. Salesforce then adds them to that change set (it makes a new one if none has the name).</p>
        ${conn.isProduction ? '<div class="card warn">🔴 Production org: the deploy runs Apex tests when Apex is included, like any deploy.</div>' : ''}
        <label>Change set name <input class="input" data-el="csn" placeholder="Exactly as in Setup › Outbound Change Sets"></label>
        <div class="toolbar"><span class="muted" data-el="css"></span><span class="grow"></span><button class="btn primary" data-go>Add ${n} component(s)</button></div>`);
      body.querySelector('[data-go]').addEventListener('click', async (ev) => {
        const name = body.querySelector('[data-el="csn"]').value.trim();
        const st = body.querySelector('[data-el="css"]');
        if (!name) { st.textContent = 'Type the change set name'; return; }
        ev.target.disabled = true;
        try {
          st.textContent = 'Retrieving…';
          const r = await conn.retrievePackage(m, (x) => { st.textContent = `Retrieving: ${x}`; });
          const z = await readZip(new File([base64ToBlob(r.zipBase64)], 'r.zip'));
          const files = [];
          for (const e of z.entries) files.push({ name: e.name, data: e.name === 'package.xml' ? withPackageName(await z.text(e), name) : await z.bytes(e) });
          const res = await deployFiles(conn, files, { onStatus: (x) => { st.textContent = x; }, name: 'changeset.zip' });
          st.innerHTML = res.status === 'Succeeded' ? `✅ Added to change set <b>${esc(name)}</b>. Open Setup › Outbound Change Sets to upload it.`
            : `<span class="err-n">${esc(res.status)}</span> ${[...res.failures].map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ')}`;
        } catch (err) { st.innerHTML = `<span class="err-n">${esc(err.message)}</span>`; }
        ev.target.disabled = false;
      });
    }
    if (act === 'todeploy' && lastZip) ctx.go('deploy', { file: lastZip });
  });

  initCatalog();
  return {};
}
