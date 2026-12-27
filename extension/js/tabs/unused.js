// 🧹 Unused code: Apex classes, Visualforce pages and components, LWC and Aura that nothing else references
// (MetadataComponentDependency), as candidates to review and delete.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp } from '../util.js';
import { unusedOf } from '../unused.js';

const TYPES = {
  ApexClass: { q: 'SELECT Id, Name, LastModifiedDate, Body FROM ApexClass WHERE NamespacePrefix = null', name: 'Name' },
  ApexPage: { q: 'SELECT Id, Name, LastModifiedDate FROM ApexPage WHERE NamespacePrefix = null', name: 'Name' },
  ApexComponent: { q: 'SELECT Id, Name, LastModifiedDate FROM ApexComponent WHERE NamespacePrefix = null', name: 'Name' },
  LightningComponentBundle: { q: 'SELECT Id, DeveloperName, LastModifiedDate FROM LightningComponentBundle WHERE NamespacePrefix = null', tooling: true, name: 'DeveloperName' },
  AuraDefinitionBundle: { q: 'SELECT Id, DeveloperName, LastModifiedDate FROM AuraDefinitionBundle WHERE NamespacePrefix = null', tooling: true, name: 'DeveloperName' },
};

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🧹 Unused Code</h2>
      <p class="sub">Apex classes, Visualforce, LWC and Aura that no other component references, by Salesforce's dependency data. These are candidates: before deleting, check 🔦 Org-wide Search for dynamic use (Type.forName, names in strings, URLs), and remember tests, schedulers, REST resources and pages opened by URL have no "caller".</p></div>
    <div class="toolbar">${Object.keys(TYPES).map((t) => `<label class="chk"><input type="checkbox" data-t="${t}" checked> ${esc(t.replace('DefinitionBundle', '').replace('ComponentBundle', ' (LWC)'))}</label>`).join('')}
      <button class="btn primary" data-a="scan">🔍 Find unused</button><span class="grow"></span><span class="muted" data-el="st"></span></div>
    <div data-el="out">${empty('Click "Find unused". It reads the dependency data of the whole org, so it can take a minute.', '🧹')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let rows = [];

  async function scan() {
    const types = [...root.querySelectorAll('[data-t]:checked')].map((c) => c.dataset.t);
    if (!types.length) return;
    el('out').innerHTML = spinner('Reading components and their references…');
    try {
      const comps = [];
      for (const t of types) {
        el('st').textContent = `Reading ${t}…`;
        const r = await conn.query(TYPES[t].q, { tooling: !!TYPES[t].tooling, max: 20000 });
        r.records.forEach((x) => comps.push({ type: t, id: x.Id, name: x[TYPES[t].name], modified: x.LastModifiedDate, body: x.Body }));
      }
      el('st').textContent = 'Reading references…';
      // Every reference to these types; the API caps one query, so read by type.
      const refs = [];
      for (const t of types) {
        const r = await conn.query(`SELECT RefMetadataComponentId, MetadataComponentType FROM MetadataComponentDependency WHERE RefMetadataComponentType = '${t}'`, { tooling: true, max: 100000 }).catch(() => ({ records: [] }));
        refs.push(...r.records);
      }
      rows = unusedOf(comps, refs);
      el('st').textContent = '';
      el('out').innerHTML = rows.length ? `<div class="toolbar"><b>${rows.length} of ${comps.length}</b>&nbsp;have no references<span class="grow"></span><button class="btn sm" data-a="csv">⬇ CSV</button></div>${table([
        { key: 'type', label: 'Type' }, { key: 'name', label: 'Name', render: (x) => `<a href="#" data-open="${esc(x.type)}|${esc(x.name)}">${esc(x.name)}</a>` },
        { key: 'note', label: 'Note' }, { key: 'modified', label: 'Last changed', render: (x) => esc(String(x.modified || '').slice(0, 10)) },
        { key: 'x', label: '', render: (x) => `<button class="btn sm ghost" data-find="${esc(x.name)}" title="Search all code for this name (dynamic use)">🔦 Search</button>` },
      ], rows, { maxRows: 5000 })}` : empty('Everything is referenced by something.');
    } catch (e) { el('out').innerHTML = errorBox(e); el('st').textContent = ''; }
  }

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-a="scan"]')) scan();
    if (e.target.closest('[data-a="csv"]')) download(`unused-code_${stamp()}.csv`, toCSV(['type', 'name', 'note', 'modified'], rows));
    const f = e.target.closest('[data-find]'); if (f) ctx.go('search', { q: f.dataset.find });
    const o = e.target.closest('[data-open]');
    if (o) { e.preventDefault(); const [t, n] = o.dataset.open.split('|'); const k = { ApexClass: 'apex', LightningComponentBundle: 'lwc' }[t]; if (k) ctx.go('codeedit', { arg: `${k}:${n}` }); }
  });
  return {};
}
