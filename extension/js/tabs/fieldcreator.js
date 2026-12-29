import { $, esc, errorBox, empty, toast, modal, download, toCSV, stamp } from '../util.js';
import { TYPES, TYPE_SPEC, COLUMNS, apiNameOf, parsePasted, cellsToRows, checkRow, fieldPackage, fieldsPackage, fieldPermissionRecords, objectPermissionRecords, optValue, typeOf, addFieldsToLayout, layoutName, layoutBehavior, readOnlyType, inheritsAccess, guessType, formulaEvalApex, formulaEvalResult, layoutSections, parseAccess } from '../fieldgen.js';
import { checkFormula } from '../formula.js';
import { confirmWrite } from '../guard.js';
import { parseCSV } from './dataimport.js';
import { readXlsx } from '../xlsx.js';
import { deployFiles } from '../automation.js';

const blank = (type = 'Text') => ({ ...Object.fromEntries(COLUMNS.map((c) => [c, ''])), Type: type });
const yes = (v) => /^(true|yes|y|1|x)$/i.test(String(v ?? '').trim());
// One example row per type: the downloadable template shows what each type needs.
const EXAMPLES = { Text: { Label: 'Customer Code', Length: '20', Unique: 'yes', ExternalId: 'yes' }, TextArea: { Label: 'Short Note' }, LongTextArea: { Label: 'Long Notes' }, Html: { Label: 'Rich Notes' },
  Number: { Label: 'Units', Length: '10', Decimals: '0' }, Currency: { Label: 'Amount', Length: '16', Decimals: '2' }, Percent: { Label: 'Discount', Length: '5', Decimals: '2' },
  Checkbox: { Label: 'Is Active', Default: 'yes' }, Date: { Label: 'Contract End', Default: 'TODAY() + 365' }, DateTime: { Label: 'Last Contact' }, Email: { Label: 'Billing Email' }, Phone: { Label: 'Mobile' }, Url: { Label: 'Website Link' },
  Picklist: { Label: 'Region', Values: 'North;South;East;West', Required: 'yes' }, MultiselectPicklist: { Label: 'Products', Values: 'A;B;C' },
  Lookup: { Label: 'Primary Account', ReferenceTo: 'Account', DeleteConstraint: 'SetNull' }, AutoNumber: { Label: 'Invoice Number', DisplayFormat: 'INV-{0000}' }, MasterDetail: { Label: 'Project', ReferenceTo: 'Project__c', WriteNeedsRead: 'yes' },
  Formula: { Label: 'Tax', ReturnType: 'Currency', Formula: 'Amount__c * 0.1', Decimals: '2' } };

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [blank()];
  let objects = [];            // existing objects the fields go on (one deploy for all)
  const existingBy = new Map(); // object -> Set of lower-case field API names already there
  const relsBy = new Map();     // object -> relationship names (for Account.Name style formula paths)
  let parents = []; // permission sets and profiles

  root.innerHTML = `
    <div class="pane-head"><h2>➕ Field Creator</h2>
      <p class="sub">Create many custom fields at once on one or more objects (or a new object), add them to page layouts and give them to profiles or permission sets in the same step. Pick a type and only the settings that type needs are shown (required ones marked *). Paste or import many fields from Excel or CSV.</p></div>
    <label class="chk"><input type="checkbox" data-el="isnew"> 🆕 Create a new custom object</label>
    <div class="form-grid" data-el="newobj" hidden>
      <label>Label <input class="input" data-el="olabel" placeholder="Invoice"></label>
      <label>Plural label <input class="input" data-el="oplural" placeholder="Invoices"></label>
      <label>API name <input class="input" data-el="oapi" placeholder="Invoice__c"></label>
      <label>Record name <input class="input" data-el="oname" placeholder="Invoice Name"></label>
      <label>Record name type <select class="input" data-el="otype"><option value="Text">Text</option><option value="AutoNumber">Auto number</option></select></label>
      <label>Auto number format <input class="input" data-el="ofmt" value="INV-{0000}"></label>
      <label>Default sharing <select class="input" data-el="oshare"><option value="ReadWrite">Public Read/Write</option><option value="Read">Public Read Only</option><option value="Private">Private</option></select></label>
    </div>
    <div class="toolbar">
      <label class="fc-objs" data-el="objwrap">Objects <span data-el="chips"></span><input class="input" data-el="obj" list="fcObjs" placeholder="Add an object: Account, Invoice__c…" autocomplete="off" title="Each field is created on every object listed"></label><datalist id="fcObjs"></datalist>
      <span class="grow"></span><span class="muted" data-el="info"></span>
    </div>
    <div class="toolbar fc-tools">
      <button class="btn sm primary" data-a="add">+ New field</button>
      <button class="btn sm" data-a="paste">📋 Paste from Excel</button>
      <label class="btn sm">📂 Import CSV / Excel<input type="file" accept=".csv,.txt,.xlsx" data-el="file" hidden></label>
      <button class="btn sm ghost" data-a="export" title="Save the fields on this page to edit them in Excel and import them later">⬇ Export fields</button>
      <button class="btn sm ghost" data-a="tpl" title="One example row per field type, showing which columns each type needs">⬇ Example template</button>
      <span class="grow"></span><button class="btn sm ghost" data-a="reset">🗑 Reset fields</button>
    </div>
    <div data-el="grid"></div>
    <div class="fc-acc-h"><b>Field access</b> <span class="muted mini">New fields are hidden from everyone until access is given. Pick who can see them.</span></div>
    <div class="pk3">
      <div class="pkc"><div class="pkh">Give access to</div><div data-el="pkinds"></div>
        <label class="mini" title="Used for the next ones you tick. Change it per profile or permission set in Selected.">Access for new picks <select class="input sm" data-el="pedit"><option value="1">Read and edit</option><option value="0">Read only</option></select></label></div>
      <div class="pkc"><div class="pkh" data-el="phead">Profiles</div>
        <input class="input sm" data-el="pq" placeholder="Filter by name…">
        <div class="pkf"><span class="muted mini" data-el="pshown"></span><span class="grow"></span><button class="btn sm ghost" data-a="ptick">Tick shown</button><button class="btn sm ghost" data-a="puntick">Untick</button></div>
        <div data-el="plist">${empty('Loading…')}</div></div>
      <div class="pkc"><div class="pkh">Selected <span class="muted" data-el="pcount"></span></div><div data-el="pchosen"></div>
        <div class="pkf"><button class="btn sm ghost" data-a="pclear">Clear all</button></div></div>
    </div>
    <div class="toolbar"><button class="btn" data-a="check" title="Validate only: nothing is created">✔ Check</button><button class="btn primary" data-a="create">🚀 Create fields…</button><span class="muted" data-el="st"></span></div>
    <div data-el="out"></div>`;
  const grid = $('[data-el="grid"]', root);
  const out = $('[data-el="out"]', root);
  const st = $('[data-el="st"]', root);
  const objIn = $('[data-el="obj"]', root);

  conn.describeGlobal().then((g) => { objNames = new Map(g.sobjects.map((o) => [o.name.toLowerCase(), o.name])); objLabels = new Map(g.sobjects.map((o) => [o.name, o.label])); $('#fcObjs', root).innerHTML = g.sobjects.filter((o) => o.createable && o.layoutable).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); }).catch(() => {});
  conn.query('SELECT Id, Name, Label, IsOwnedByProfile, Profile.Name FROM PermissionSet WHERE IsCustom = true OR IsOwnedByProfile = true ORDER BY IsOwnedByProfile DESC, Label', { max: 5000 })
    .then((r) => { parents = r.records.map((p) => ({ id: p.Id, prof: p.IsOwnedByProfile, name: p.IsOwnedByProfile ? p.Profile?.Name || p.Label : p.Label })).sort((a, b) => a.name.localeCompare(b.name)); drawParents(); })
    .catch((e) => { $('[data-el="plist"]', root).innerHTML = errorBox(e); });

  const picked = new Set();
  const readOnly = new Set(); // picked ids that get Read only (the rest get Read and edit)
  const pick = (id) => { if (!picked.has(id)) { picked.add(id); if ($('[data-el="pedit"]', root).value === '0') readOnly.add(id); else readOnly.delete(id); } };
  const unpick = (id) => { picked.delete(id); readOnly.delete(id); };
  let pkind = 'prof';
  const pShown = () => { const f = $('[data-el="pq"]', root).value.toLowerCase(); return parents.filter((p) => p.prof === (pkind === 'prof') && (!f || p.name.toLowerCase().includes(f))); };
  function drawParents() {
    const n = (prof) => parents.filter((p) => p.prof === prof).length;
    const sel = (prof) => parents.filter((p) => p.prof === prof && picked.has(p.id)).length;
    $('[data-el="pkinds"]', root).innerHTML = [['prof', '👤 Profiles', true], ['ps', '🔑 Permission sets', false]].map(([k, l, prof]) => `<button class="pkrow${k === pkind ? ' on' : ''}" data-pk="${k}"><span>${l}</span><span>${sel(prof) ? `<span class="pkb">${sel(prof)}</span> ` : ''}<span class="muted">${n(prof)}</span></span></button>`).join('');
    $('[data-el="phead"]', root).textContent = pkind === 'prof' ? 'All profiles' : 'All permission sets';
    const list = pShown();
    $('[data-el="pshown"]', root).textContent = `${list.length} of ${n(pkind === 'prof')} shown`;
    $('[data-el="plist"]', root).innerHTML = list.map((p) => `<label class="pkm"><input type="checkbox" value="${esc(p.id)}" ${picked.has(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`).join('') || empty('No match');
    const chosen = parents.filter((p) => picked.has(p.id));
    $('[data-el="pcount"]', root).textContent = chosen.length ? `${chosen.length}` : '';
    $('[data-el="pchosen"]', root).innerHTML = chosen.length ? [[true, '👤 Profiles'], [false, '🔑 Permission sets']].filter(([prof]) => chosen.some((p) => p.prof === prof)).map(([prof, l]) => `<div class="pksel"><button class="pkrow" data-pk="${prof ? 'prof' : 'ps'}"><b>${l}</b><span class="muted">${chosen.filter((p) => p.prof === prof).length}</span></button>
      ${chosen.filter((p) => p.prof === prof).map((p) => `<div class="pkm2"><span>${esc(p.name)}</span><select class="input sm" data-pacc="${esc(p.id)}" aria-label="Access for ${esc(p.name)}" style="width:auto"><option value="1">✏️ Read & edit</option><option value="0" ${readOnly.has(p.id) ? 'selected' : ''}>👁 Read only</option></select><button class="btn sm ghost" data-prm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button></div>`).join('')}</div>`).join('')
      : empty('Nobody picked yet.', '🔒');
  }
  $('[data-el="pq"]', root).addEventListener('input', drawParents);
  $('[data-el="plist"]', root).addEventListener('change', (e) => { if (e.target.checked) pick(e.target.value); else unpick(e.target.value); drawParents(); });
  $('[data-el="pchosen"]', root).addEventListener('change', (e) => { const s2 = e.target.closest('[data-pacc]'); if (!s2) return; if (s2.value === '0') readOnly.add(s2.dataset.pacc); else readOnly.delete(s2.dataset.pacc); });
  root.addEventListener('click', (e) => {
    const k = e.target.closest('[data-pk]'); if (k) { pkind = k.dataset.pk; drawParents(); return; }
    const rm = e.target.closest('[data-prm]'); if (rm) { unpick(rm.dataset.prm); drawParents(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'ptick') { pShown().forEach((p) => pick(p.id)); drawParents(); }
    if (a === 'puntick') { pShown().forEach((p) => unpick(p.id)); drawParents(); }
    if (a === 'pclear') { picked.clear(); readOnly.clear(); drawParents(); }
  });

  // ---------- objects: the same fields go on every object picked ----------
  let objNames = new Map(); // lower-case API name -> API name, from describeGlobal
  let objLabels = new Map();
  function drawChips() {
    $('[data-el="chips"]', root).innerHTML = objects.map((o) => `<span class="chip">${esc(o)} <button class="btn sm ghost" data-objrm="${esc(o)}" aria-label="Remove ${esc(o)}">✕</button></span>`).join('');
    objIn.placeholder = objects.length ? 'Add another object…' : 'Add an object: Account, Invoice__c…';
  }
  async function addObject(name) {
    name = objNames.get(String(name).trim().toLowerCase()) || String(name).trim();
    if (!name || objects.includes(name)) return;
    try { const d = await conn.describe(name); existingBy.set(name, new Set(d.fields.map((f) => f.name.toLowerCase()))); relsBy.set(name, d.fields.map((f) => f.relationshipName).filter(Boolean)); } catch { toast(`Object ${name} not found`, 'bad'); return; }
    objects.push(name); drawChips();
    drawStatus(); grid.querySelectorAll('[data-fxs]').forEach((b) => { b.innerHTML = fxLocal(rows[b.dataset.fxs]); }); // not a re-render: the user may be typing in a field card
  }
  const loadExisting = async () => { for (const o of objects) existingBy.set(o, new Set((await conn.describe(o)).fields.map((f) => f.name.toLowerCase()))); drawStatus(); };
  objIn.addEventListener('change', async () => { const v = objIn.value; objIn.value = ''; for (const n of v.split(/[,\s]+/).filter(Boolean)) await addObject(n); });
  objIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); objIn.dispatchEvent(new Event('change')); } });
  root.addEventListener('click', (e) => { const rm = e.target.closest('[data-objrm]'); if (rm) { objects = objects.filter((o) => o !== rm.dataset.objrm); existingBy.delete(rm.dataset.objrm); drawChips(); drawStatus(); } });
  const isNew = () => $('[data-el="isnew"]', root).checked;
  $('[data-el="isnew"]', root).addEventListener('change', () => { $('[data-el="newobj"]', root).hidden = !isNew(); $('[data-el="objwrap"]', root).hidden = isNew(); drawStatus(); });
  // Typing the object label fills plural, API name and record name, until the user edits one of them.
  const touched = new Set();
  ['oplural', 'oapi', 'oname'].forEach((k) => $(`[data-el="${k}"]`, root).addEventListener('input', () => touched.add(k)));
  $('[data-el="olabel"]', root).addEventListener('input', (e) => {
    const l = e.target.value.trim();
    const set = (k, v) => { if (!touched.has(k)) $(`[data-el="${k}"]`, root).value = l ? v : ''; };
    set('oplural', /s$/i.test(l) ? l : /y$/i.test(l) && !/[aeiou]y$/i.test(l) ? `${l.slice(0, -1)}ies` : `${l}s`);
    set('oapi', apiNameOf(l)); set('oname', `${l} Name`);
  });

  // ---------- field cards: each type shows only the inputs it uses; required ones are marked * ----------
  function rowErrors() {
    const targets = isNew() ? [] : objects;
    const errs = rows.map((r) => {
      if (!r.Label) return '';
      const e = checkRow(r, new Set()); if (e) return e;
      const n = (r.ApiName || apiNameOf(r.Label)).toLowerCase();
      const on = targets.filter((o) => existingBy.get(o)?.has(n));
      return on.length ? `Already exists on ${on.join(', ')}` : '';
    });
    const seen = new Map();
    rows.forEach((r, i) => { const n = (r.ApiName || apiNameOf(r.Label)).toLowerCase(); if (n && seen.has(n)) errs[i] ||= `Same API name as field ${seen.get(n) + 1}`; seen.set(n, i); });
    return errs;
  }
  // One table row per field. The Settings cell shows only what the row's type uses (required ones marked *).
  const optInput = (r, i, o) => {
    const v = r[o.key] ?? '';
    const tip = esc([o.label, o.hint].filter(Boolean).join(': '));
    const lab = `<span>${esc(o.label)}${o.req ? '<b class="req">*</b>' : ''}</span>`;
    if (o.kind === 'bool') return `<label class="fc-i chk" title="${tip}"><input type="checkbox" data-r="${i}" data-c="${o.key}" ${yes(optValue(r, o)) ? 'checked' : ''}> ${esc(o.label)}</label>`;
    if (o.kind === 'select') return `<label class="fc-i" title="${tip}">${lab}<select class="input sm" data-r="${i}" data-c="${o.key}">${o.options.map(([val, t]) => `<option value="${esc(val)}"${String(optValue(r, o)).toLowerCase() === val.toLowerCase() ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
    if (o.kind === 'area') return `<label class="fc-i wide" title="${tip}">${lab}<textarea class="input sm${o.key === 'Formula' ? ' mono' : ''}" rows="2" data-r="${i}" data-c="${o.key}" placeholder="${esc(o.key === 'Values' ? 'One per line' : o.hint || '')}">${esc(o.key === 'Values' ? String(v).split(/\s*;\s*/).join('\n') : v)}</textarea></label>${o.key === 'Formula' ? `<div class="fc-fx" data-fx="${i}"><div data-fxs="${i}">${fxLocal(r)}</div>
      <div class="fc-fxb"><button class="btn sm" data-fxcheck="${i}" title="Salesforce compiles the formula (validate only, nothing is created)">✔ Check with Salesforce</button>
      <input class="input sm" data-fxid="${i}" placeholder="Record Id (optional)" title="Leave empty to use the last modified record"><button class="btn sm" data-fxrun="${i}" title="Run the formula on a real record with Salesforce's FormulaEval">▶ Try on a record</button></div><div data-fxout="${i}"></div></div>` : ''}`;
    return `<label class="fc-i${o.kind === 'num' ? ' num' : ''}" title="${tip}">${lab}<input class="input sm" ${o.kind === 'num' ? `type="number" min="${o.min}" max="${o.max}"` : ''} ${o.kind === 'object' ? 'list="fcObjs" autocomplete="off"' : ''} data-r="${i}" data-c="${o.key}" value="${esc(v)}" placeholder="${esc(o.def ?? o.hint ?? '')}"></label>`;
  };
  // Formula checks as you type: brackets, quotes, functions and their arguments, and fields of the picked objects or new fields on this page.
  function fxLocal(r) {
    const f = String(r.Formula || '').trim();
    if (!f) return '';
    const targets = isNew() ? [] : objects;
    const fields = [...targets.flatMap((o) => [...(existingBy.get(o) || [])]), ...rows.map((x) => (x.ApiName || apiNameOf(x.Label)).toLowerCase()).filter(Boolean)];
    const problems = checkFormula(f, targets.length ? { fields, relationships: targets.flatMap((o) => relsBy.get(o) || []) } : {});
    const errs = problems.filter((p) => p.level === 'error');
    return problems.length ? `<div class="mini ${errs.length ? 'err-n' : 'muted'}">${problems.slice(0, 3).map((p) => `${p.level === 'error' ? '❌' : '⚠️'} ${esc(p.msg)}`).join('<br>')}${problems.length > 3 ? `<br>…and ${problems.length - 3} more` : ''}</div>`
      : `<div class="mini ok-n">✅ Looks right · ${f.length.toLocaleString()} of 3,900 characters</div>`;
  }
  const statusHtml = (r, err) => (!r.Label ? '<span class="muted">—</span>' : err ? `<span class="err-n" title="${esc(err)}">⚠ ${esc(err)}</span>` : '<span class="ok-n" title="Ready to create">✅</span>');
  function cardHtml(r, i, err) {
    const spec = TYPE_SPEC[r.Type] || TYPE_SPEC.Text;
    return `<tr class="fc-row${err && r.Label ? ' bad' : r.Label ? ' ok' : ''}" data-card="${i}">
      <td class="muted">${i + 1}</td>
      <td><input class="input sm" data-r="${i}" data-c="Label" value="${esc(r.Label)}" placeholder="e.g. Contract End Date" maxlength="40" aria-label="Label of field ${i + 1}"></td>
      <td><input class="input sm mono" data-r="${i}" data-c="ApiName" value="${esc(r.ApiName)}" placeholder="${esc(apiNameOf(r.Label) || 'auto')}" aria-label="API name of field ${i + 1}"></td>
      <td><select class="input sm" data-r="${i}" data-c="Type" aria-label="Type of field ${i + 1}">${TYPES.map((t) => `<option value="${t}"${t === r.Type ? ' selected' : ''}>${esc(TYPE_SPEC[t].label)}</option>`).join('')}</select>${r._guessed ? '<div class="mini muted" title="Picked from the label. Choose another type if it is wrong.">✨ suggested from the label</div>' : ''}</td>
      <td class="c">${spec.required ? `<input type="checkbox" data-r="${i}" data-c="Required" ${yes(r.Required) ? 'checked' : ''} aria-label="Required">` : '<span class="muted" title="Salesforce does not allow this type to be required">—</span>'}</td>
      <td><div class="fc-set">${spec.opts.map((o) => optInput(r, i, o)).join('') || '<span class="muted mini">No settings</span>'}</div></td>
      <td><input class="input sm" data-r="${i}" data-c="HelpText" value="${esc(r.HelpText)}" maxlength="510" placeholder="Shown on hover ⓘ" aria-label="Help text"></td>
      <td><input class="input sm" data-r="${i}" data-c="Description" value="${esc(r.Description)}" maxlength="1000" placeholder="For admins" aria-label="Description"></td>
      <td><input class="input sm" data-r="${i}" data-c="Access" value="${esc(r.Access)}" placeholder="Sales User; Support:read" title="Optional: profiles or permission sets for just this field, separated by ;. Add :read for read only. The ones picked above apply to every field." aria-label="Access for this field"></td>
      <td class="fc-st" data-st="${i}">${statusHtml(r, err)}</td>
      <td class="nowrap"><button class="btn sm ghost" data-clone="${i}" title="Copy this field">⧉</button><button class="btn sm ghost" data-del="${i}" title="Remove" aria-label="Remove field ${i + 1}">✕</button></td></tr>`;
  }
  function drawGrid() {
    const errs = rowErrors();
    grid.innerHTML = `<div class="table-wrap fc-table"><table class="grid"><thead><tr><th>#</th><th>Label <b class="req">*</b></th><th>API name</th><th>Type</th><th class="c">Required</th><th>Settings for the type</th><th>Help text</th><th>Description</th><th title="Optional, per field">Access</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((r, i) => cardHtml(r, i, errs[i])).join('')}</tbody></table></div>
      <div class="muted mini fc-tip">💡 Tab moves along a row; Enter in a Label adds the next field. The type is suggested from the label (e.g. “… Date”, “… Email”, “Is …”) until you pick one.</div>`;
    drawStatus(errs);
    return errs;
  }
  // Status only (no re-render), so typing and Tab keep their place.
  function drawStatus(errs = rowErrors()) {
    rows.forEach((r, i) => {
      const el = grid.querySelector(`[data-st="${i}"]`); const card = grid.querySelector(`[data-card="${i}"]`);
      if (!el) return;
      el.innerHTML = statusHtml(r, errs[i]);
      card.classList.toggle('bad', !!(r.Label && errs[i])); card.classList.toggle('ok', !!(r.Label && !errs[i]));
      const api = card.querySelector('[data-c="ApiName"]'); if (api) api.placeholder = apiNameOf(r.Label) || 'auto';
    });
    const ready = rows.filter((r, i) => r.Label && !errs[i]).length;
    $('[data-el="info"]', root).textContent = `${rows.filter((r) => r.Label).length} field(s) · ${ready} ready · ${errs.filter(Boolean).length} with problems`;
  }
  const store = (t) => {
    const r = rows[t.dataset.r]; const c = t.dataset.c;
    r[c] = t.type === 'checkbox' ? (t.checked ? 'yes' : 'no') : c === 'Values' ? t.value.split('\n').map((x) => x.trim()).filter(Boolean).join(';') : t.value;
  };
  const redrawRow = (i, focus) => {
    const errs = rowErrors();
    grid.querySelector(`[data-card="${i}"]`).outerHTML = cardHtml(rows[i], i, errs[i]);
    if (focus) grid.querySelector(`[data-card="${i}"] [data-c="${focus}"]`)?.focus();
  };
  grid.addEventListener('input', (e) => {
    const t = e.target.closest('[data-c]'); if (!t) return;
    store(t); drawStatus();
    if (t.dataset.c === 'Formula') { const b = grid.querySelector(`[data-fxs="${t.dataset.r}"]`); if (b) b.innerHTML = fxLocal(rows[t.dataset.r]); }
  });
  grid.addEventListener('change', (e) => {
    const t = e.target.closest('[data-c]'); if (!t) return;
    store(t);
    const i = Number(t.dataset.r); const r = rows[i];
    if (t.dataset.c === 'Type') { // a new type shows a new set of settings
      r._typeSet = true; r._guessed = false;
      if (!TYPE_SPEC[r.Type].required) r.Required = '';
      redrawRow(i, 'Type');
    } else if (t.dataset.c === 'Label' && !r._typeSet) { // suggest a type from the label until the user picks one
      const g = guessType(r.Label);
      if (g && g !== r.Type) { r.Type = g; r._guessed = true; redrawRow(i); }
    }
    drawStatus();
  });
  grid.addEventListener('keydown', (e) => {
    const t = e.target.closest('[data-c="Label"]');
    if (!t || e.key !== 'Enter') return;
    e.preventDefault();
    t.dispatchEvent(new Event('change', { bubbles: true }));
    const i = Number(t.dataset.r);
    if (i === rows.length - 1) { rows.push(blank(rows[i]._typeSet ? rows[i].Type : 'Text')); drawGrid(); }
    grid.querySelector(`[data-card="${i + 1}"] [data-c="Label"]`)?.focus();
  });
  grid.addEventListener('click', async (e) => {
    const fc = e.target.closest('[data-fxcheck], [data-fxrun]');
    if (fc) {
      const i = Number(fc.dataset.fxcheck ?? fc.dataset.fxrun); const r = rows[i];
      const out = grid.querySelector(`[data-fxout="${i}"]`);
      const o = isNew() ? '' : objects[0];
      if (!String(r.Formula || '').trim()) { out.innerHTML = '<div class="mini muted">Write the formula first.</div>'; return; }
      if (!o) { out.innerHTML = '<div class="mini muted">Add an object first (for a new object, use ✔ Check after it is created).</div>'; return; }
      fc.disabled = true;
      try {
        if (fc.dataset.fxcheck !== undefined) {
          out.innerHTML = '<div class="mini muted">⏳ Salesforce is checking…</div>';
          // Other ready fields go along, so a formula that uses another new field can compile.
          const errs = rowErrors();
          const others = rows.filter((x, k) => k !== i && x.Label && !errs[k]);
          const me = { ...r, ApiName: r.ApiName || apiNameOf(r.Label) };
          const res = await deployFiles(conn, fieldsPackage([o], [me, ...others.map((x) => ({ ...x, ApiName: x.ApiName || apiNameOf(x.Label) }))], conn.apiVersion), { checkOnly: true, name: 'formula-check.zip' });
          const p = res.failures.get(`${o}.${me.ApiName}`);
          out.innerHTML = p ? `<div class="mini err-n">❌ ${esc(p)}</div>` : /^Succeeded/.test(res.status) ? `<div class="mini ok-n">✅ Salesforce accepts this formula on ${esc(o)}.</div>`
            : `<div class="mini err-n">⚠ Check ${esc(res.status)}: ${esc([...res.failures].map(([n, m]) => `${n}: ${m}`).join('; ') || 'see Deploy history')}</div>`;
        } else {
          const id = grid.querySelector(`[data-fxid="${i}"]`).value.trim();
          out.innerHTML = '<div class="mini muted">⏳ Running on a record…</div>';
          const res = formulaEvalResult(await conn.executeAnonymous(formulaEvalApex(o, optValue(r, TYPE_SPEC.Formula.opts[0]), r.Formula, id)));
          out.innerHTML = res.ok ? `<div class="mini ok-n">✅ Result on <a href="${esc(conn.baseUrl)}/${esc(res.id)}" target="_blank" rel="noopener">${esc(res.id)}</a>: <b>${esc(res.value === 'null' ? '(blank)' : res.value)}</b></div>`
            : `<div class="mini err-n">❌ ${esc(res.error)}</div>`;
        }
      } catch (er) { out.innerHTML = `<div class="mini err-n">❌ ${esc(er.message)}</div>`; }
      finally { fc.disabled = false; }
      return;
    }
    const d = e.target.closest('[data-del]');
    if (d) { rows.splice(Number(d.dataset.del), 1); if (!rows.length) rows.push(blank()); drawGrid(); return; }
    const c = e.target.closest('[data-clone]');
    if (c) { const i = Number(c.dataset.clone); rows.splice(i + 1, 0, { ...rows[i], Label: rows[i].Label ? `${rows[i].Label} 2`.slice(0, 40) : '', ApiName: '' }); drawGrid(); grid.querySelector(`[data-card="${i + 1}"] [data-c="Label"]`)?.focus(); }
  });
  const addRows = (add) => {
    add = add.map((r) => ({ ...blank(), ...r, Type: typeOf(r.Type) }));
    rows = rows.filter((r) => r.Label).concat(add); if (!rows.length) rows.push(blank());
    drawGrid(); toast(`${add.length} field(s) added`, 'ok');
  };
  $('[data-el="file"]', root).addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { addRows(cellsToRows(/\.xlsx$/i.test(f.name) ? await readXlsx(f) : parseCSV(await f.text()))); } catch (er) { toast(er.message, 'bad'); }
  });

  // ---------- create: a modal lists every field × object and each object's page layouts, then shows the results ----------
  let layouts = null; // [{id, fullName, object, name}] from listMetadata, loaded once
  // The default layout is "<object label> Layout" (e.g. "Account Layout"): ticked first.
  const layoutLabel = (o) => objLabels.get(o) || o;
  async function create(checkOnly) {
    const v = (k) => $(`[data-el="${k}"]`, root).value.trim();
    const newObj = isNew() ? { label: v('olabel'), plural: v('oplural'), nameLabel: v('oname'), nameType: v('otype'), format: v('ofmt'), sharing: v('oshare') } : null;
    const newApi = newObj ? v('oapi') || apiNameOf(newObj.label) : '';
    if (newObj && (!newObj.label || !/^[A-Za-z][A-Za-z0-9_]*__c$/.test(newApi) || /__|_$/.test(newApi.slice(0, -3)))) { toast('Give the new object a label (and a valid API name ending in __c)', 'info'); return; }
    if (!newObj && objIn.value.trim()) await addObject(objIn.value);
    const targets = newObj ? [newApi] : objects;
    if (!targets.length) { toast('Add at least one object first', 'info'); objIn.focus(); return; }
    const errs = drawGrid();
    const ok = rows.filter((r, i) => r.Label && !errs[i]).map((r) => ({ ...r, ApiName: r.ApiName || apiNameOf(r.Label) }));
    if (!ok.length && !newObj) { toast('No fields ready to create', 'info'); return; }

    const body = modal(`${checkOnly ? '✔ Check' : '🚀 Create'} ${ok.length} field(s) on ${targets.length} object(s)`, `
      ${errs.some(Boolean) ? `<div class="note">⚠ ${errs.filter(Boolean).length} field(s) with problems are left out.</div>` : ''}
      <div class="cards"><div class="card"><div class="v">${(ok.length * targets.length).toLocaleString()}</div><div class="l">fields to create (${ok.length} × ${targets.length} object${targets.length > 1 ? 's' : ''})</div></div>
        <div class="card"><div class="v">${picked.size}</div><div class="l">profiles / permission sets get access</div></div></div>
      <div data-x="objs">${targets.map((o) => `<details class="fc-dep" open><summary><b>${esc(o)}</b> <span class="muted mini">${ok.map((r) => esc(r.ApiName)).join(', ')}</span></summary>
        <div class="fc-lay" data-lay="${esc(o)}">${newObj ? '<span class="muted mini">A new object has no page layouts yet: add the fields to its layout after it is created.</span>' : '<span class="muted mini">Loading page layouts…</span>'}</div></details>`).join('')}</div>
      <div class="toolbar"><span class="grow"></span><button class="btn" data-x="check">✔ Check only</button><button class="btn primary" data-x="go">🚀 Create</button></div>
      <div data-x="res"></div>`);
    const fill = () => targets.forEach((o) => {
      const box = body.querySelector(`[data-lay="${CSS.escape(o)}"]`); if (!box || newObj) return;
      const mine = (layouts || []).filter((l) => l.object === o);
      box.innerHTML = mine.length ? `<div class="mini muted">Add the new fields to these page layouts:</div>${mine.map((l) => `<span class="fc-lo"><label class="chk"><input type="checkbox" value="${esc(l.id)}" data-lo="${esc(o)}" ${l === (mine.find((y) => y.name === `${layoutLabel(o)} Layout`) || mine[0]) ? 'checked' : ''}> ${esc(l.name)}</label><select class="input sm" data-sec="${esc(l.id)}" hidden title="Section the new fields go into"></select></span>`).join('')}
        <div><button class="btn sm ghost" data-lall="${esc(o)}">Tick all</button><button class="btn sm ghost" data-lnone="${esc(o)}">Untick all</button></div>` : '<span class="muted mini">No page layouts found for this object.</span>';
    });
    if (!newObj) {
      if (layouts) fill();
      else conn.listMetadata(['Layout']).then((r) => { layouts = r.map((x) => ({ ...x, ...layoutName(x.fullName) })).sort((a, b) => a.name.localeCompare(b.name)); fill(); })
        .catch((e) => targets.forEach((o) => { const b = body.querySelector(`[data-lay="${CSS.escape(o)}"]`); if (b) b.innerHTML = `<span class="mini err-n">Page layouts could not be loaded: ${esc(e.message)}</span>`; }));
    }
    // Each ticked layout gets a section picker (its sections read from the org once).
    const secCache = new Map();
    const loadSections = async (cb) => {
      const sel = body.querySelector(`[data-sec="${CSS.escape(cb.value)}"]`); if (!sel) return;
      sel.hidden = !cb.checked; if (!cb.checked || sel.options.length) return;
      sel.innerHTML = '<option>Loading sections…</option>';
      try {
        if (!secCache.has(cb.value)) secCache.set(cb.value, layoutSections((await conn.tooling(`/sobjects/Layout/${cb.value}`)).Metadata));
        sel.innerHTML = secCache.get(cb.value).map((x) => `<option value="${x.index}">${esc(x.label)}</option>`).join('') || '<option value="">First section</option>';
      } catch { sel.innerHTML = '<option value="">First section</option>'; }
    };
    body.addEventListener('change', (e) => { const cb = e.target.closest('[data-lo]'); if (cb) loadSections(cb); });
    const tickedSections = () => body.querySelectorAll('[data-lo]:checked').forEach(loadSections);
    setTimeout(tickedSections, 0); new MutationObserver(tickedSections).observe(body, { childList: true, subtree: true });
    let busy = false;
    body.addEventListener('click', async (e) => {
      const la = e.target.closest('[data-lall], [data-lnone]');
      if (la) { body.querySelectorAll(`[data-lo="${CSS.escape(la.dataset.lall || la.dataset.lnone)}"]`).forEach((c) => { c.checked = !!la.dataset.lall; }); return; }
      const x = e.target.closest('[data-x="check"], [data-x="go"]')?.dataset.x;
      if (!x || busy) return;
      const only = x === 'check';
      const chosen = [...body.querySelectorAll('[data-lo]:checked')].map((c) => { const v = body.querySelector(`[data-sec="${CSS.escape(c.value)}"]`)?.value; return { id: c.value, object: c.dataset.lo, name: c.parentElement.textContent.trim(), section: v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v) }; });
      if (!only && !(await confirmWrite(conn, `Create ${ok.length * targets.length} field(s)${newObj ? ` and the object ${newApi}` : ''} on ${targets.join(', ')}${chosen.length ? `, and add them to ${chosen.length} page layout(s)` : ''}?`, { typeName: true }))) return;
      busy = true; body.querySelectorAll('[data-x="check"], [data-x="go"]').forEach((b) => { b.disabled = true; });
      try { await run(only, { newObj, newApi, targets, ok, chosen, res: body.querySelector('[data-x="res"]') }); }
      catch (er) { body.querySelector('[data-x="res"]').innerHTML = errorBox(er); }
      finally { busy = false; body.querySelectorAll('[data-x="check"], [data-x="go"]').forEach((b) => { b.disabled = false; }); }
    });
    if (checkOnly) body.querySelector('[data-x="check"]').click();
  }

  async function run(checkOnly, { newObj, newApi, targets, ok, chosen, res: box }) {
    const say = (m) => { box.innerHTML = `<div class="note">⏳ ${esc(m)}</div>`; st.textContent = m; };
    say('Deploying…');
    const files = newObj ? fieldPackage(newApi, ok, conn.apiVersion, newObj) : fieldsPackage(targets, ok, conn.apiVersion);
    const dep = await deployFiles(conn, files, { checkOnly, onStatus: say, name: 'fields.zip' });
    const passed = /^Succeeded/.test(dep.status);
    // One result row per field × object.
    const results = targets.flatMap((o) => ok.map((r) => ({ object: o, field: r.ApiName, label: r.Label, row: r, created: passed && !dep.failures.has(`${o}.${r.ApiName}`), problem: dep.failures.get(`${o}.${r.ApiName}`) || '', access: '', layouts: '' })));
    if (!passed && !results.some((x) => x.problem)) results.forEach((x) => { x.problem = [...dep.failures.values()][0] || `Deploy ${dep.status}`; });
    const objOk = newObj && passed && !dep.failures.has(newApi);
    if (!checkOnly && passed) {
      if (picked.size) {
        say('Giving access…');
        const editIds = [...picked].filter((id) => !readOnly.has(id)), readIds = [...readOnly].filter((id) => picked.has(id));
        for (const o of targets) {
          const good = results.filter((x) => x.object === o && x.created).map((x) => x.row);
          const recs = [...(objOk ? [...objectPermissionRecords(o, editIds), ...objectPermissionRecords(o, readIds, { edit: false })] : []), ...fieldPermissionRecords(o, good, editIds, { edit: true }), ...fieldPermissionRecords(o, good, readIds, { edit: false })];
          const bad = new Map();
          for (let i = 0; i < recs.length; i += 200) (await conn.insertRecords(recs.slice(i, i + 200))).forEach((y, k) => { if (!y.success) bad.set(recs[i + k].Field, (y.errors || []).map((er) => er.message).join('; ')); });
          for (const x of results.filter((y) => y.object === o && y.created)) x.access = inheritsAccess(x.row) ? 'Master-detail: access comes from the master record' : TYPE_SPEC[x.row.Type]?.required && /^(true|yes|y|1|x)$/i.test(x.row.Required || '') ? 'Required: everyone sees it' : bad.has(`${o}.${x.field}`) ? `❌ ${bad.get(`${o}.${x.field}`)}` : `✅ ${readOnlyType(x.row) ? `${picked.size} read only` : `${editIds.length} read & edit, ${readIds.length} read only`}`;
        }
      }
      // Per-field Access column: names of profiles / permission sets, ":read" for read only.
      const own = ok.filter((r) => String(r.Access || '').trim());
      if (own.length) {
        say('Giving per-field access…');
        const names = [...new Set(own.flatMap((r) => parseAccess(r.Access).map((a) => a.name.toLowerCase())))];
        const ps = (await conn.query("SELECT Id, Label, Name, IsOwnedByProfile, Profile.Name FROM PermissionSet WHERE IsCustom = true OR IsOwnedByProfile = true")).records;
        const byName = new Map(); ps.forEach((p) => [p.Label, p.Name, p.Profile?.Name].filter(Boolean).forEach((n) => byName.set(n.toLowerCase(), p.Id)));
        const missing = names.filter((n) => !byName.has(n));
        for (const o of targets) {
          for (const r of own) {
            const x = results.find((y) => y.object === o && y.row === r); if (!x?.created) continue;
            const recs = parseAccess(r.Access).filter((a) => byName.has(a.name.toLowerCase()) && !picked.has(byName.get(a.name.toLowerCase())))
              .flatMap((a) => fieldPermissionRecords(o, [r], [byName.get(a.name.toLowerCase())], { edit: a.edit }));
            let bad = 0;
            if (recs.length) (await conn.insertRecords(recs)).forEach((y) => { if (!y.success) bad++; });
            const note = `${recs.length - bad} from Access column${bad ? `, ${bad} failed` : ''}${missing.length ? ` · not found: ${missing.join(', ')}` : ''}`;
            x.access = x.access ? `${x.access}; ${note}` : note;
          }
        }
      }
      for (const l of chosen) {
        say(`Adding to page layout ${l.name}…`);
        const items = results.filter((x) => x.object === l.object && x.created).map((x) => ({ field: x.field, behavior: layoutBehavior(x.row) }));
        if (!items.length) continue;
        let note;
        try {
          const cur = await conn.tooling(`/sobjects/Layout/${l.id}`);
          const { meta, added } = addFieldsToLayout(cur.Metadata, items, l.section);
          if (added) await conn.tooling(`/sobjects/Layout/${l.id}`, { method: 'PATCH', body: { Metadata: meta } });
          note = `✅ ${l.name}`;
        } catch (er) { note = `❌ ${l.name}: ${er.message}`; }
        for (const x of results.filter((y) => y.object === l.object && y.created)) x.layouts = x.layouts ? `${x.layouts}; ${note}` : note;
      }
    }
    const nGood = results.filter((x) => x.created).length;
    st.textContent = `${checkOnly ? 'Check' : 'Deploy'}: ${dep.status}`;
    const rowsHtml = results.map((x) => `<tr><td>${esc(x.object)}</td><td><code>${esc(x.field)}</code></td><td>${x.problem ? `<span class="err-n" title="${esc(x.problem)}">❌ ${esc(x.problem)}</span>` : checkOnly ? (passed ? '✅ Can be created' : '—') : x.created ? '✅ Created' : '—'}</td>${checkOnly ? '' : `<td><span class="muted">${esc(x.access || (picked.size ? '' : 'No one picked'))}</span></td><td><span class="muted">${esc(x.layouts || (chosen.some((l) => l.object === x.object) ? '' : '—'))}</span></td>`}</tr>`).join('');
    box.innerHTML = `<div class="card ${passed ? 'ok' : 'warn'}">${checkOnly ? (passed ? `✅ All ${results.length} field(s) can be created.` : `⚠ The check found problems (${esc(dep.status)}).`) : `${objOk ? `Object <b>${esc(newApi)}</b> created. ` : ''}${passed ? `✅ ${nGood} field(s) created.` : `⚠ Nothing was created (${esc(dep.status)}): the deploy is all or nothing, fix the problems and try again.`}`}</div>
      <div class="table-wrap"><table class="grid"><thead><tr><th>Object</th><th>Field</th><th>Result</th>${checkOnly ? '' : '<th>Field access</th><th>Page layouts</th>'}</tr></thead><tbody>${rowsHtml}</tbody></table></div>
      <div class="toolbar"><span class="grow"></span><button class="btn sm" data-x="dl">⬇ Download results</button></div>`;
    box.querySelector('[data-x="dl"]').addEventListener('click', () => download(`field-results_${stamp()}.csv`, toCSV([...COLUMNS, 'Object', 'Result', 'Problem', 'FieldAccess', 'PageLayouts'], results.map((x) => ({ ...x.row, Object: x.object, Result: x.problem ? 'Error' : x.created ? 'Created' : checkOnly && passed ? 'OK' : '', Problem: x.problem, FieldAccess: x.access, PageLayouts: x.layouts })))));
    if (!checkOnly && passed) {
      if (objOk) { $('[data-el="isnew"]', root).checked = false; $('[data-el="isnew"]', root).dispatchEvent(new Event('change')); objects = [newApi]; drawChips(); }
      const done = new Set(ok.filter((r) => results.filter((x) => x.row === r).every((x) => x.created)).map((r) => r.Label));
      rows = rows.filter((r) => !done.has(r.Label)); if (!rows.length) rows.push(blank());
      await loadExisting().catch(() => {}); drawGrid();
    }
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'add') { rows.push(blank(rows[rows.length - 1]?.Type || 'Text')); drawGrid(); grid.querySelector(`[data-card="${rows.length - 1}"] [data-c="Label"]`)?.focus(); }
    if (a === 'tpl') download('field-creator-template.csv', toCSV(COLUMNS, TYPES.map((t) => ({ ...blank(t), ...EXAMPLES[t] }))));
    if (a === 'export') download(`fields_${objects[0] || 'new'}.csv`, toCSV(COLUMNS, rows.filter((r) => r.Label)));
    if (a === 'reset' && confirm('Remove every field from this page?')) { rows = [blank()]; drawGrid(); }
    if (a === 'check') create(true);
    if (a === 'create') create(false);
    if (a === 'paste') {
      const body = modal('📋 Paste from Excel', `<p>Copy the rows in Excel or Google Sheets and paste here. Include a header row with column names (see ⬇ Example template), or use the first columns in this order: <code>${COLUMNS.slice(0, 11).join(', ')}</code>.</p>
        <textarea class="code" rows="10" data-el="pt"></textarea><div class="toolbar"><span class="grow"></span><button class="btn primary" data-ok>Add rows</button></div>`);
      body.querySelector('[data-ok]').addEventListener('click', () => {
        document.querySelector('.modal')?.remove();
        addRows(parsePasted(body.querySelector('[data-el="pt"]').value));
      });
    }
  });
  drawGrid();
  return {
    receive({ object, formula, returnType }) {
      if (object) addObject(object);
      // From Formula Editor's ➕ Create as new field: a ready Formula row to name.
      if (formula) { rows = rows.filter((r) => r.Label); rows.push({ ...blank('Formula'), Formula: formula, ReturnType: returnType || 'Text', _typeSet: true }); drawGrid(); grid.querySelector(`[data-card="${rows.length - 1}"] [data-c="Label"]`)?.focus(); toast('Formula added: give the field a label', 'ok'); }
    },
  };
}
