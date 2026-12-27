// Apex Size: where the org's Apex character limit goes, and which classes look unused, so space can be freed.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp } from '../util.js';
import { apexUsageFromSetup } from './limits.js';

/**
 * Rows with the share of the limit and a hint. Pure.
 * refs: Map id -> number of components that reference it. cov: Map id -> pct. limit: Apex characters allowed.
 */
export function sizeRows(items, refs, cov, limit) {
  return items.map((x) => {
    const test = x.type === 'Class' && /test/i.test(x.name);
    const n = refs.get(x.id) || 0;
    const hint = test ? 'Test class: does not count toward the limit'
      : x.type === 'Trigger' ? (x.status === 'Inactive' ? 'Inactive trigger: still counts; delete if not needed' : '')
        : !n && cov.get(x.id) == null ? 'No references and no coverage: probably unused'
          : !n ? 'No references found (check dynamic use, schedules, REST)' : '';
    return { ...x, refs: n, cov: cov.get(x.id) ?? null, test, share: limit && !test ? Math.round((x.chars / limit) * 10000) / 100 : null, hint };
  }).sort((a, b) => b.chars - a.chars);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  root.innerHTML = `
    <div class="pane-head"><h2>📏 Apex Size</h2><p class="sub">Which classes and triggers use the Apex character limit, how much each takes, and which look unused (no references in the dependency API and no test coverage). Sizes are without comments, as Salesforce counts them; test classes do not count.</p></div>
    <div class="toolbar"><input class="input" data-el="q" placeholder="Filter…"><label class="chk"><input type="checkbox" data-el="unused"> Only probably unused</label><span class="grow"></span><button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="go">⟳ Refresh</button></div>
    <div data-el="sum"></div><div data-el="out">${spinner('Reading classes, triggers, references and coverage…')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const ns = 'NamespacePrefix = null';

  async function go() {
    el('out').innerHTML = spinner('Reading classes, triggers, references and coverage…');
    try {
      const [cls, trg, agg, apex] = await Promise.all([
        conn.query(`SELECT Id, Name, LengthWithoutComments, LastModifiedDate, LastModifiedBy.Name FROM ApexClass WHERE ${ns}`, { tooling: true, max: 20000 }),
        conn.query(`SELECT Id, Name, LengthWithoutComments, Status, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger WHERE ${ns}`, { tooling: true, max: 5000 }),
        conn.query('SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate', { tooling: true, max: 25000 }).catch(() => ({ records: [] })),
        apexUsageFromSetup(conn).catch(() => null),
      ]);
      const items = [...cls.records.map((x) => ({ id: x.Id, name: x.Name, type: 'Class', chars: x.LengthWithoutComments || 0, modified: x.LastModifiedDate, by: x.LastModifiedBy?.Name || '' })),
        ...trg.records.map((x) => ({ id: x.Id, name: x.Name, type: 'Trigger', status: x.Status, chars: x.LengthWithoutComments || 0, modified: x.LastModifiedDate, by: x.LastModifiedBy?.Name || '' }))];
      const cov = new Map(agg.records.map((a) => { const t = a.NumLinesCovered + a.NumLinesUncovered; return [a.ApexClassOrTriggerId, t ? Math.floor((a.NumLinesCovered / t) * 100) : 0]; }));
      // References: other components that point at each class (the dependency API; dynamic use is not seen).
      const refs = new Map();
      const ids = items.filter((x) => x.type === 'Class' && !/test/i.test(x.name)).map((x) => x.id);
      for (let i = 0; i < ids.length; i += 100) {
        el('out').innerHTML = spinner(`Reading references… ${Math.min(i + 100, ids.length)} of ${ids.length}`);
        const r = await conn.query(`SELECT RefMetadataComponentId, MetadataComponentName FROM MetadataComponentDependency WHERE RefMetadataComponentId IN ('${ids.slice(i, i + 100).join("','")}')`, { tooling: true, max: 2000 }).catch(() => ({ records: [] }));
        for (const d of r.records) if (d.MetadataComponentName && !/test/i.test(d.MetadataComponentName)) refs.set(d.RefMetadataComponentId, (refs.get(d.RefMetadataComponentId) || 0) + 1);
      }
      rows = sizeRows(items, refs, cov, apex?.max);
      const counted = rows.filter((r) => !r.test).reduce((a, r) => a + r.chars, 0);
      const unused = rows.filter((r) => /probably unused/.test(r.hint));
      const free = unused.reduce((a, r) => a + r.chars, 0);
      el('sum').innerHTML = `<div class="cards">
        ${apex ? `<div class="card"><div class="v">${Math.round((apex.used / apex.max) * 1000) / 10}%</div><div class="l">of ${apex.max.toLocaleString()} characters used (Setup)</div></div>` : ''}
        <div class="card"><div class="v">${counted.toLocaleString()}</div><div class="l">characters in your classes and triggers (non-test)</div></div>
        <div class="card"><div class="v">${rows.slice(0, 10).filter((r) => !r.test).reduce((a, r) => a + r.chars, 0).toLocaleString()}</div><div class="l">in the 10 biggest</div></div>
        <div class="card"><div class="v">${unused.length}</div><div class="l">probably unused: ${free.toLocaleString()} characters (${apex ? Math.round((free / apex.max) * 1000) / 10 : '?'}% of the limit)</div></div></div>
        <p class="muted mini">“Probably unused” means no other component references it and no test covers it. Check before deleting: classes called by name (Type.forName), REST/SOAP services, schedules, email services and managed packages are not seen by the dependency API.</p>`;
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }
  function draw() {
    const q = el('q').value.toLowerCase(); const only = el('unused').checked;
    const list = rows.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!only || /unused/.test(r.hint)));
    el('out').innerHTML = list.length ? table([
      { key: 'name', label: 'Name', render: (r) => `<a href="#" data-open="${r.type === 'Class' ? 'apex' : 'trigger'}:${esc(r.name)}">${esc(r.name)}</a>` },
      { key: 'type', label: 'Type' }, { key: 'chars', label: 'Characters', render: (r) => r.chars.toLocaleString() },
      { key: 'share', label: '% of limit', render: (r) => (r.share == null ? '<span class="muted">—</span>' : `${r.share}%`) },
      { key: 'cov', label: 'Coverage', render: (r) => (r.test ? '<span class="muted">test</span>' : r.cov == null ? '<span class="muted">none</span>' : `<span class="badge ${r.cov >= 75 ? 'ok' : 'bad'}">${r.cov}%</span>`) },
      { key: 'refs', label: 'Used by', render: (r) => (r.test ? '' : r.refs) },
      { key: 'modified', label: 'Last modified', render: (r) => esc(`${String(r.modified || '').slice(0, 10)} ${r.by}`) },
      { key: 'hint', label: 'Note', render: (r) => (r.hint ? `<span class="mini ${/unused/.test(r.hint) ? 'err-n' : 'muted'}">${esc(r.hint)}</span>` : '') },
    ], list, { maxRows: 5000 }) : empty('Nothing matches.');
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="unused"]')) draw(); });
  root.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'); if (o) { e.preventDefault(); ctx.go('codeedit', { arg: o.dataset.open }); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'go') go();
    if (a === 'csv') download(`apex-size_${stamp()}.csv`, toCSV([{ key: 'name', label: 'Name' }, { key: 'type', label: 'Type' }, { key: 'chars', label: 'Characters' }, { key: 'share', label: '% of limit' }, { key: 'cov', label: 'Coverage %' }, { key: 'refs', label: 'Used by' }, { key: 'modified', label: 'Last modified' }, { key: 'hint', label: 'Note' }], rows));
  });
  go();
  return {};
}
