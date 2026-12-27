// Apex Dependencies: what calls a class and what it uses, drawn as a 3-column graph. Click a box to move to it.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp } from '../util.js';

const COLORS = { ApexClass: '#0b5cab', ApexTrigger: '#7526e3', Flow: '#2e844a', LightningComponentBundle: '#dd7a01', AuraDefinitionBundle: '#dd7a01', ApexPage: '#ba0517', CustomField: '#5c5c5c', CustomObject: '#5c5c5c' };
const CODE = new Set(['ApexClass', 'ApexTrigger']);

/** SVG: callers | center | callees. Pure. */
export function depSvg(center, callers, callees) {
  const W = 250, H = 30, GAP = 8, X = [10, 380, 750];
  const rows = Math.max(callers.length, callees.length, 1);
  const height = rows * (H + GAP) + 50;
  const cy = height / 2 - H / 2;
  const y = (i, n) => 40 + i * (H + GAP) + ((rows - n) * (H + GAP)) / 2;
  const box = (d, x, yy, main) => {
    const c = COLORS[d.type] || '#5c5c5c';
    const click = CODE.has(d.type) && !main ? ` data-dep="${esc(d.type)}|${esc(d.id)}|${esc(d.name)}" style="cursor:pointer"` : '';
    return `<g${click}><title>${esc(d.type)}: ${esc(d.name)}</title><rect x="${x}" y="${yy}" width="${W}" height="${H}" rx="6" fill="${main ? c : '#fff'}" stroke="${c}" stroke-width="${main ? 0 : 1.5}"/><rect x="${x}" y="${yy}" width="5" height="${H}" rx="2" fill="${c}"/>
      <text x="${x + 12}" y="${yy + 19}" font-size="12" fill="${main ? '#fff' : '#181818'}" font-family="system-ui,sans-serif">${esc(d.name.length > 26 ? '…' + d.name.slice(-25) : d.name)}</text><text x="${x + W - 6}" y="${yy + 19}" font-size="9" text-anchor="end" fill="${main ? '#fff' : '#747474'}" font-family="system-ui,sans-serif">${esc((d.type || '').replace(/^Apex|Bundle$|Definition/g, ''))}</text></g>`;
  };
  const lines = [
    ...callers.map((d, i) => `<path d="M${X[0] + W},${y(i, callers.length) + H / 2} C${X[0] + W + 60},${y(i, callers.length) + H / 2} ${X[1] - 60},${cy + H / 2} ${X[1]},${cy + H / 2}" fill="none" stroke="#b0adab" stroke-width="1.3" marker-end="url(#dar)"/>`),
    ...callees.map((d, i) => `<path d="M${X[1] + W},${cy + H / 2} C${X[1] + W + 60},${cy + H / 2} ${X[2] - 60},${y(i, callees.length) + H / 2} ${X[2]},${y(i, callees.length) + H / 2}" fill="none" stroke="#b0adab" stroke-width="1.3" marker-end="url(#dar)"/>`),
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${X[2] + W + 10}" height="${height}" style="background:#f8f8f8;border-radius:8px">
    <defs><marker id="dar" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#b0adab"/></marker></defs>
    <text x="${X[0]}" y="22" font-size="12" font-weight="600" fill="#444" font-family="system-ui,sans-serif">Used by (${callers.length})</text>
    <text x="${X[2]}" y="22" font-size="12" font-weight="600" fill="#444" font-family="system-ui,sans-serif">Uses (${callees.length})</text>
    ${lines.join('')}${callers.map((d, i) => box(d, X[0], y(i, callers.length))).join('')}${box(center, X[1], cy, true)}${callees.map((d, i) => box(d, X[2], y(i, callees.length))).join('')}</svg>`;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let classes = []; let rows = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🕸 Apex Dependencies</h2><p class="sub">Pick an Apex class or trigger to see what uses it (classes, triggers, flows, pages, components) and what it uses. Click a box to move to that class. Uses the Salesforce dependency API, which skips dynamic references (Type.forName, dynamic SOQL).</p></div>
    <div class="toolbar"><input class="input" list="ad-list" data-el="q" placeholder="Class or trigger name" style="min-width:320px"><datalist id="ad-list"></datalist><button class="btn primary" data-a="go">Show</button><span class="grow"></span><button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="svg">⬇ SVG</button></div>
    <div data-el="out">${empty('Type a class name and click Show.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const ns = conn.namespace ? `(NamespacePrefix = null OR NamespacePrefix = '${conn.namespace.replace(/\W/g, '')}')` : 'NamespacePrefix = null';
  Promise.all([conn.query(`SELECT Id, Name FROM ApexClass WHERE ${ns} ORDER BY Name`, { max: 20000 }), conn.query(`SELECT Id, Name FROM ApexTrigger WHERE ${ns} ORDER BY Name`, { max: 5000 })])
    .then(([c, t]) => { classes = [...c.records.map((r) => ({ id: r.Id, name: r.Name, type: 'ApexClass' })), ...t.records.map((r) => ({ id: r.Id, name: r.Name, type: 'ApexTrigger' }))]; $('#ad-list', root).innerHTML = classes.map((c) => `<option value="${esc(c.name)}">${c.type === 'ApexTrigger' ? 'trigger' : ''}</option>`).join(''); })
    .catch(() => {});

  async function show(center) {
    el('q').value = center.name;
    el('out').innerHTML = spinner(`Reading dependencies of ${center.name}…`);
    try {
      const [uses, usedBy] = await Promise.all([
        conn.query(`SELECT RefMetadataComponentId, RefMetadataComponentName, RefMetadataComponentType FROM MetadataComponentDependency WHERE MetadataComponentId = '${center.id}'`, { tooling: true }),
        conn.query(`SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType FROM MetadataComponentDependency WHERE RefMetadataComponentId = '${center.id}'`, { tooling: true }),
      ]);
      const callees = uses.records.map((r) => ({ id: r.RefMetadataComponentId, name: r.RefMetadataComponentName, type: r.RefMetadataComponentType })).filter((d) => d.id !== center.id);
      const callers = usedBy.records.map((r) => ({ id: r.MetadataComponentId, name: r.MetadataComponentName, type: r.MetadataComponentType })).filter((d) => d.id !== center.id);
      const byType = (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name);
      callers.sort(byType); callees.sort(byType);
      // Fields and objects as Object.Field__c, so you know which object they are on.
      await nameFields(callees);
      rows = [...callers.map((d) => ({ direction: 'Used by', ...d })), ...callees.map((d) => ({ direction: 'Uses', ...d }))];
      const isTest = /test/i.test(center.name);
      el('out').innerHTML = `<div class="cards small" data-el="facts">
          <div class="card ${callers.length || isTest ? '' : 'warn'}"><div class="v">${callers.length}</div><div class="l">used by${callers.length || isTest ? '' : ' · nothing references it: check dynamic use (🔦), it may be unused'}</div></div>
          <div class="card"><div class="v">${callees.length}</div><div class="l">uses</div></div>
          <div class="card" data-el="cov"><div class="v">…</div><div class="l">coverage</div></div>
          <div class="card" data-el="tests"><div class="v">…</div><div class="l">tests that cover it</div></div></div>
        <div style="overflow:auto" data-el="svgbox">${depSvg(center, callers, callees)}</div>
        ${rows.length ? '' : '<div class="note">No dependencies found. Dynamic references are not tracked.</div>'}
        <div class="toolbar"><button class="btn sm" data-a="edit">✏️ Open ${esc(center.name)} in the Code Editor</button>
          <button class="btn sm" data-a="impact" title="Everything that uses it, and what uses those, up to 4 levels: what a change can break">🎯 Impact of a change</button>
          <button class="btn sm" data-a="dyn" title="The dependency API misses Type.forName, dynamic SOQL and names in strings: search the code for the name">🔦 Search code for its name</button></div>
        <div data-el="impact"></div>
        ${table([{ key: 'direction', label: '' }, { key: 'type', label: 'Type' }, { key: 'name', label: 'Name', render: (d) => (CODE.has(d.type) ? `<a href="#" data-dep="${esc(d.type)}|${esc(d.id)}|${esc(d.name)}">${esc(d.name)}</a>` : d.setup ? `<a href="${esc(conn.lightningUrl + d.setup)}" target="_blank" rel="noopener">${esc(d.name)} ↗</a>` : esc(d.name)) }], rows, { maxRows: 2000 })}`;
      el('out').center = center;
      coverage(center);
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  async function nameFields(list) {
    const f = list.filter((d) => d.type === 'CustomField'); const o = list.filter((d) => d.type === 'CustomObject');
    if (!f.length && !o.length) return;
    try {
      const fr = f.length ? (await conn.query(`SELECT Id, DeveloperName, TableEnumOrId FROM CustomField WHERE Id IN ('${f.map((d) => d.id).join("','")}')`, { tooling: true })).records : [];
      const objIds = [...new Set([...fr.map((r) => r.TableEnumOrId).filter((t) => /^01I/.test(t)), ...o.map((d) => d.id)])];
      const objs = objIds.length ? (await conn.query(`SELECT Id, DeveloperName, NamespacePrefix FROM CustomObject WHERE Id IN ('${objIds.join("','")}')`, { tooling: true })).records : [];
      const objName = (t) => { const x = objs.find((r) => r.Id === t || r.Id.slice(0, 15) === String(t).slice(0, 15)); return x ? `${x.NamespacePrefix ? `${x.NamespacePrefix}__` : ''}${x.DeveloperName}__c` : t; };
      for (const d of f) { const r = fr.find((x) => x.Id.slice(0, 15) === d.id.slice(0, 15)); if (r) { const ob = objName(r.TableEnumOrId); d.name = `${ob}.${r.DeveloperName}__c`; d.setup = `/lightning/setup/ObjectManager/${ob}/FieldsAndRelationships/view`; } }
      for (const d of o) { d.name = objName(d.id); d.setup = `/lightning/setup/ObjectManager/${d.name}/Details/view`; }
    } catch { /* names stay as the API gives them */ }
  }
  // Coverage of this class and the test classes that cover it.
  async function coverage(center) {
    const c = el('cov'); const t = el('tests'); if (!c) return;
    try {
      const [agg, by] = await Promise.all([
        conn.query(`SELECT NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${center.id}'`, { tooling: true }),
        conn.query(`SELECT ApexTestClass.Name FROM ApexCodeCoverage WHERE ApexClassOrTriggerId = '${center.id}'`, { tooling: true, max: 2000 }),
      ]);
      const a = agg.records[0]; const tot = a ? a.NumLinesCovered + a.NumLinesUncovered : 0; const pct = tot ? Math.round((a.NumLinesCovered / tot) * 100) : null;
      c.className = `card ${pct == null ? '' : pct < 75 ? 'bad' : 'ok'}`;
      c.innerHTML = `<div class="v">${pct == null ? '—' : `${pct}%`}</div><div class="l">coverage${pct == null ? ' · run tests to see it' : ` · ${a.NumLinesCovered} of ${tot} lines`}</div>`;
      const names = [...new Set(by.records.map((r) => r.ApexTestClass && r.ApexTestClass.Name).filter(Boolean))].sort();
      t.innerHTML = `<div class="v">${names.length}</div><div class="l">tests that cover it${names.length ? `: ${names.slice(0, 4).map(esc).join(', ')}${names.length > 4 ? '…' : ''}` : ''}</div>`;
      t.title = names.join(', ');
    } catch (e) { c.innerHTML = `<div class="v">—</div><div class="l">coverage: ${esc(e.message)}</div>`; }
  }
  // 🎯 Impact: callers of callers (code only), up to 4 levels, so you see everything a change can reach.
  async function impact(center) {
    const box = el('impact');
    box.innerHTML = spinner('Following the callers…');
    const seen = new Map([[center.id, 0]]); let level = [center]; const found = [];
    try {
      for (let depth = 1; depth <= 4 && level.length && found.length < 300; depth++) {
        const ids = level.map((x) => x.id);
        const r = await conn.query(`SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, RefMetadataComponentId FROM MetadataComponentDependency WHERE RefMetadataComponentId IN ('${ids.join("','")}')`, { tooling: true, max: 2000 });
        const next = [];
        for (const x of r.records) {
          if (seen.has(x.MetadataComponentId)) continue;
          seen.set(x.MetadataComponentId, depth);
          const d = { id: x.MetadataComponentId, name: x.MetadataComponentName, type: x.MetadataComponentType, depth, via: (level.find((l) => l.id === x.RefMetadataComponentId) || {}).name };
          found.push(d); if (CODE.has(d.type)) next.push(d);
        }
        level = next;
      }
      const tests = found.filter((d) => /test/i.test(d.name)).length;
      box.innerHTML = found.length ? `<div class="warn-box">🎯 A change to <b>${esc(center.name)}</b> can reach <b>${found.length}</b> component(s) up to ${Math.max(...found.map((d) => d.depth))} level(s) away${tests ? `, ${tests} of them tests` : ''}. Run those tests before you deploy.</div>
        ${table([{ key: 'depth', label: 'Level' }, { key: 'type', label: 'Type' }, { key: 'name', label: 'Name', render: (d) => (CODE.has(d.type) ? `<a href="#" data-dep="${esc(d.type)}|${esc(d.id)}|${esc(d.name)}">${esc(d.name)}</a>` : esc(d.name)) }, { key: 'via', label: 'Through' }], found, { maxRows: 300 })}`
        : '<div class="ok-box">Nothing else uses it, as far as the dependency API knows.</div>';
    } catch (e) { box.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => {
    const d = e.target.closest('[data-dep]');
    if (d) { e.preventDefault(); const [type, id, name] = d.dataset.dep.split('|'); show({ type, id, name }); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'go') {
      const q = el('q').value.trim().toLowerCase();
      const c = classes.find((x) => x.name.toLowerCase() === q);
      if (c) show(c); else el('out').innerHTML = errorBox(new Error(`No Apex class or trigger named "${el('q').value.trim()}".`));
    }
    if (a === 'csv' && rows.length) download(`apex_deps_${stamp()}.csv`, toCSV(['direction', 'type', 'name', 'id'], rows));
    if (a === 'svg' && el('svgbox')) download(`apex_deps_${el('out').center.name}.svg`, el('svgbox').innerHTML, 'image/svg+xml');
    if (a === 'impact') { impact(el('out').center); return; }
    if (a === 'dyn') { ctx.go('search', { q: el('out').center.name }); return; }
    if (a === 'edit') { const c = el('out').center; ctx.go('codeedit', { arg: `${c.type === 'ApexTrigger' ? 'trigger' : 'apex'}:${c.name}` }); }
  });
  el('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') root.querySelector('[data-a="go"]').click(); });
  return { receive({ name } = {}) { if (!name) return; el('q').value = name; const t = setInterval(() => { const c = classes.find((x) => x.name === name); if (c) { clearInterval(t); show(c); } }, 200); setTimeout(() => clearInterval(t), 8000); } };
}
