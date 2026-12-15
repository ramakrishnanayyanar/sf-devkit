import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, debounce } from '../util.js';
import { openArgFor } from '../errors.js';

// What can be searched, and how each kind is found in the Tooling API.
export const KINDS = {
  field: { label: 'Custom field (Object.Field__c)', ph: 'Account.Region__c' },
  object: { label: 'Custom object', ph: 'Invoice__c' },
  class: { label: 'Apex class', ph: 'AccountService', sobject: 'ApexClass', col: 'Name' },
  trigger: { label: 'Apex trigger', ph: 'AccountTrigger', sobject: 'ApexTrigger', col: 'Name' },
  lwc: { label: 'Lightning web component', ph: 'accountCard', sobject: 'LightningComponentBundle', col: 'DeveloperName' },
  aura: { label: 'Aura component', ph: 'AccountPanel', sobject: 'AuraDefinitionBundle', col: 'DeveloperName' },
  flow: { label: 'Flow', ph: 'Account_After_Save', sobject: 'FlowDefinition', col: 'DeveloperName' },
  page: { label: 'Visualforce page', ph: 'AccountPdf', sobject: 'ApexPage', col: 'Name' },
  vfcomp: { label: 'Visualforce component', ph: 'Header', sobject: 'ApexComponent', col: 'Name' },
  resource: { label: 'Static resource', ph: 'jsLibs', sobject: 'StaticResource', col: 'Name' },
  label: { label: 'Custom label', ph: 'Error_Message', sobject: 'ExternalString', col: 'Name' },
  id: { label: 'Metadata Id', ph: '00N…' },
};
const SUFFIX = /__(c|mdt|e|x|b)$/i;

/** 'ns__Region__c' → { ns: 'ns', dev: 'Region' }; 'Region__c' → { ns: '', dev: 'Region' }. Pure. */
export function splitName(n) {
  const parts = String(n).replace(SUFFIX, '').split('__');
  return parts.length > 1 ? { ns: parts[0], dev: parts.slice(1).join('__') } : { ns: '', dev: parts[0] };
}

/** A message for things the dependency API cannot track, or '' when the input can be looked up. Pure. */
export function untracked(kind, name) {
  if (kind === 'field') {
    const [obj, field] = String(name).split('.');
    if (!field) return 'Use Object.Field__c, for example Account.Region__c. Start typing the object name to pick from the list.';
    if (!SUFFIX.test(field)) return `${obj}.${field} is a standard field. Salesforce's dependency API only tracks custom fields, so use "Search code text" below to find it in Apex, flows, validation rules and more.`;
  }
  if (kind === 'object' && !SUFFIX.test(name)) return `${name} is a standard object. Salesforce's dependency API only tracks custom objects, so use "Search code text" below to find where it is used.`;
  return '';
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let results = { used: [], uses: [] };
  let typeFilter = '';
  let current = '';
  root.innerHTML = `
    <div class="pane-head"><h2>🔗 Where Is This Used?</h2><p class="sub">Find every Apex class, trigger, flow, layout, LWC, Aura and Visualforce component, and more that references a field, object, class, component, flow, page, static resource or custom label, before you change or delete it. Switch the direction to see what it depends on, or choose Both. Start typing and pick from the list. Click a name to open it; 🔗 follows the chain.</p></div>
    <div class="toolbar">
      <select class="input" data-el="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>
      <select class="input" data-el="dir" title="Direction"><option value="used">Where is it used? (used by)</option><option value="uses">What does it use? (depends on)</option><option value="both">Both directions</option></select>
      <input class="input wide" data-el="name" list="wu-list" placeholder="Account.Region__c" autocomplete="off"><datalist id="wu-list"></datalist>
      <button class="btn primary" data-a="go">Search</button>
      <button class="btn" data-a="csv">⬇ CSV</button>
    </div>
    <div data-el="out">${empty('Uses the Salesforce dependency API (MetadataComponentDependency).')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const lit = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q1 = async (soql) => (await conn.query(soql, { tooling: true })).records[0];

  // ---------- autocomplete ----------
  const cache = {};
  let objects = null;
  async function names(kind) {
    const k = KINDS[kind];
    if (!k.sobject) return [];
    if (!cache[kind]) cache[kind] = conn.query(`SELECT ${k.col} FROM ${k.sobject} WHERE NamespacePrefix = null ORDER BY ${k.col} LIMIT 2000`, { tooling: true }).then((r) => r.records.map((x) => x[k.col])).catch(() => { delete cache[kind]; return []; });
    return cache[kind];
  }
  async function suggest() {
    const kind = el('kind').value;
    const v = el('name').value.trim();
    let list = [];
    try {
      if (kind === 'field' || kind === 'object') {
        if (!objects) objects = (await conn.describeGlobal()).sobjects.filter((o) => o.queryable).map((o) => o.name).sort();
        if (kind === 'object') list = objects.filter((o) => SUFFIX.test(o));
        else if (v.includes('.')) {
          const obj = objects.find((o) => o.toLowerCase() === v.split('.')[0].toLowerCase());
          if (obj) list = (await conn.describe(obj)).fields.filter((f) => f.custom).map((f) => `${obj}.${f.name}`);
        } else list = objects.map((o) => `${o}.`);
      } else list = await names(kind);
    } catch (e) { return; }
    const low = v.toLowerCase();
    $('#wu-list', root).innerHTML = list.filter((x) => !low || x.toLowerCase().includes(low)).slice(0, 200).map((x) => `<option value="${esc(x)}">`).join('');
  }
  el('name').addEventListener('input', debounce(suggest, 200));
  el('name').addEventListener('focus', suggest);
  el('kind').addEventListener('change', () => { el('name').placeholder = KINDS[el('kind').value].ph; el('name').value = ''; $('#wu-list', root).innerHTML = ''; suggest(); });

  // ---------- lookup ----------
  async function resolve(kind, name) {
    if (kind === 'id') return name;
    const k = KINDS[kind];
    if (kind === 'flow') { const f = await q1(`SELECT ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE DeveloperName = '${lit(name)}'`); return f && (f.ActiveVersionId || f.LatestVersionId); }
    if (k.sobject) return (await q1(`SELECT Id FROM ${k.sobject} WHERE ${k.col} = '${lit(name)}'`))?.Id;
    const nsCond = (ns) => (ns ? ` AND NamespacePrefix = '${lit(ns)}'` : '');
    if (kind === 'object') { const o = splitName(name); return (await q1(`SELECT Id FROM CustomObject WHERE DeveloperName = '${lit(o.dev)}'${nsCond(o.ns)}`))?.Id; }
    const [obj, field] = name.split('.');
    let tableId = obj;
    if (SUFFIX.test(obj)) {
      const o = splitName(obj);
      const co = await q1(`SELECT Id FROM CustomObject WHERE DeveloperName = '${lit(o.dev)}'${nsCond(o.ns)}`);
      if (!co) throw new Error(`Custom object ${obj} was not found.`);
      tableId = co.Id;
    }
    const f = splitName(field);
    return (await q1(`SELECT Id FROM CustomField WHERE DeveloperName = '${lit(f.dev)}' AND TableEnumOrId = '${lit(tableId)}'${nsCond(f.ns)}`))?.Id;
  }

  async function deps(id, dir) {
    const recs = dir === 'uses'
      ? (await conn.query(`SELECT RefMetadataComponentId, RefMetadataComponentName, RefMetadataComponentType, RefMetadataComponentNamespace FROM MetadataComponentDependency WHERE MetadataComponentId = '${id}'`, { tooling: true })).records
        .map((r) => ({ id: r.RefMetadataComponentId, name: r.RefMetadataComponentName, type: r.RefMetadataComponentType, ns: r.RefMetadataComponentNamespace }))
      : (await conn.query(`SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace FROM MetadataComponentDependency WHERE RefMetadataComponentId = '${id}'`, { tooling: true })).records
        .map((r) => ({ id: r.MetadataComponentId, name: r.MetadataComponentName, type: r.MetadataComponentType, ns: r.MetadataComponentNamespace }));
    return recs.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }

  const textSearchBtn = (name) => `<button class="btn" data-text="${esc(String(name).split('.').pop())}" title="Finds the name inside Apex, triggers, Visualforce, LWC, Aura, validation rules, flows and labels, including dynamic references">🔍 Search code text for "${esc(String(name).split('.').pop())}"</button>`;

  async function go() {
    const kind = el('kind').value;
    const name = el('name').value.trim().replace(/\.$/, '');
    const dir = el('dir').value;
    if (!name) return;
    current = name;
    typeFilter = '';
    const why = untracked(kind, name);
    if (why) { el('out').innerHTML = `<div class="note">ℹ️ ${esc(why)}</div><div class="toolbar">${textSearchBtn(name)}</div>`; return; }
    if (!/^[\w.]+$/.test(name)) { el('out').innerHTML = errorBox('Use API names only: letters, digits, _ and a dot between object and field.'); return; }
    el('out').innerHTML = spinner('Searching dependencies…');
    try {
      const id = await resolve(kind, name);
      if (!id) throw new Error(`${name} was not found in this org. Pick it from the list as you type.`);
      if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id)) throw new Error('That is not a valid metadata Id.');
      results = { used: dir === 'uses' ? [] : await deps(id, 'used'), uses: dir === 'used' ? [] : await deps(id, 'uses') };
      draw(dir);
    } catch (e) { el('out').innerHTML = errorBox(e) + `<div class="toolbar">${textSearchBtn(name)}</div>`; }
  }

  function section(title, rows) {
    const types = {};
    rows.forEach((r) => { types[r.type] = (types[r.type] || 0) + 1; });
    const shown = typeFilter ? rows.filter((r) => r.type === typeFilter) : rows;
    return `<h3>${esc(title)} <span class="cnt">${rows.length}</span></h3>${rows.length ? `
      <div class="cards">${Object.entries(types).map(([t, n]) => `<button class="card ${typeFilter === t ? 'ok' : ''}" data-ftype="${esc(t)}" title="Show only ${esc(t)}"><div class="v">${n}</div><div class="l">${esc(t)}</div></button>`).join('')}</div>
      ${rows.length >= 2000 ? '<div class="error-box">Salesforce returns at most 2,000 dependencies per search; there may be more.</div>' : ''}
      ${table([
    { key: 'type', label: 'Type' },
    { key: 'name', label: 'Name', render: (r) => {
      const arg = openArgFor(r.type, r.name);
      const sfUrl = r.type === 'Flow' ? `${conn.lightningUrl}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(r.id)}` : conn.recordUrl(r.id);
      return `${arg ? `<a href="#" data-open="${esc(arg)}" title="Open in the Code Editor">${esc(r.name)}</a>` : `<a target="_blank" rel="noopener" href="${esc(sfUrl)}" title="Open in Salesforce">${esc(r.name)}</a>`}`
        + (arg ? ` <a class="muted mini" target="_blank" rel="noopener" href="${esc(sfUrl)}" title="Open in Salesforce">↗</a>` : '');
    } },
    { key: 'ns', label: 'Namespace' },
    { key: 'd', label: '', render: (r) => `<button class="btn sm ghost" data-drill="${esc(r.id)}" title="Where this component is used">🔗 Used by</button><button class="btn sm ghost" data-drill="${esc(r.id)}" data-ddir="uses" title="What this component uses">Uses ▸</button>` },
  ], shown)}` : `<div class="ok-box">None found.</div>`}`;
  }

  function draw(dir) {
    el('out').innerHTML = `${typeFilter ? `<div class="toolbar"><span>Showing only <b>${esc(typeFilter)}</b></span><button class="btn sm" data-ftype="">Show all types</button></div>` : ''}
      ${dir !== 'uses' ? section(`Where ${current} is used`, results.used) : ''}
      ${dir !== 'used' ? section(`What ${current} uses`, results.uses) : ''}
      <div class="note">Salesforce does not track reports, list views, dynamic SOQL or names inside strings, and some metadata types. Before deleting, also run a text search.</div>
      <div class="toolbar">${textSearchBtn(current)}</div>`;
  }

  root.addEventListener('click', (e) => {
    const op = e.target.closest('[data-open]');
    if (op) { e.preventDefault(); ctx.go('codeedit', { arg: op.dataset.open }); return; }
    const tx = e.target.closest('[data-text]');
    if (tx) { ctx.go('search', { q: tx.dataset.text }); return; }
    const ft = e.target.closest('[data-ftype]');
    if (ft) { typeFilter = typeFilter === ft.dataset.ftype ? '' : ft.dataset.ftype; draw(el('dir').value); return; }
    const dr = e.target.closest('[data-drill]');
    if (dr) { el('kind').value = 'id'; el('name').value = dr.dataset.drill; el('dir').value = dr.dataset.ddir || 'used'; go(); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'go') go();
    const all = [...results.used.map((r) => ({ ...r, direction: 'Used by' })), ...results.uses.map((r) => ({ ...r, direction: 'Uses' }))];
    if (a.dataset.a === 'csv' && all.length) download(`where_used_${stamp()}.csv`, toCSV([{ key: 'direction', label: 'Direction' }, { key: 'type', label: 'Type' }, { key: 'name', label: 'Name' }, { key: 'id', label: 'Id' }, { key: 'ns', label: 'Namespace' }], all));
  });
  el('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return {
    receive({ kind, name, dir }) { if (kind && KINDS[kind]) el('kind').value = kind; if (dir) el('dir').value = dir; if (name) { el('name').value = name; go(); } },
  };
}
