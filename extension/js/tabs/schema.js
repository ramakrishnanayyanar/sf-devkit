import { $, esc, spinner, errorBox, empty, toCSV, download, stamp, debounce, toast } from '../util.js';

const MAX_OBJECTS = 15;

/** Pure: builds ERD layout + SVG from describe results. Exported for tests. */
/** Master-detail fields carry a relationship order (0/1) or cascade delete; everything else is a lookup. */
export const isMaster = (f) => f.relationshipOrder != null || f.cascadeDelete === true;

export function buildErd(describes, { allFields = false } = {}) {
  const names = new Set(describes.map((d) => d.name));
  const esc2 = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Relationships between the picked objects only; lookups to objects you did not pick are not drawn.
  // MasterRecordId only points at the record a merge kept: system noise, not a relationship to model.
  const linksTo = (f) => (f.type === 'reference' && f.name !== 'MasterRecordId' ? (f.referenceTo || []).filter((t) => names.has(t)) : []);
  const boxes = describes.map((d) => {
    const rel = d.fields.filter((f) => linksTo(f).length);
    const nameF = d.fields.filter((f) => f.nameField);
    const show = allFields ? d.fields : [...nameF, ...rel.filter((f) => !f.nameField)];
    const cap = allFields ? 60 : 30;
    return { name: d.name, label: d.label, custom: d.custom, fields: show.slice(0, cap), more: Math.max(0, show.length - cap), rel };
  });
  const edges = [];
  for (const b of boxes) for (const f of b.rel) for (const target of linksTo(f)) edges.push({ from: b.name, to: target, field: f.name, master: isMaster(f), self: target === b.name });

  // Layout like Schema Builder: parents on the left, their children in the next column to the right.
  const parents = {};
  for (const e of edges) if (!e.self) (parents[e.from] = parents[e.from] || new Set()).add(e.to);
  const depth = {};
  const depthOf = (n, seen = new Set()) => {
    if (depth[n] != null) return depth[n];
    if (seen.has(n)) return 0; // relationship loop: stop here
    seen.add(n);
    const ps = [...(parents[n] || [])];
    return (depth[n] = ps.length ? 1 + Math.max(...ps.map((p) => depthOf(p, seen))) : 0);
  };
  boxes.forEach((b) => depthOf(b.name));
  const longEdges = edges.filter((e) => !e.self && Math.abs((depth[e.from] ?? 0) - (depth[e.to] ?? 0)) > 1).length;
  const MIN_W = 240, MAX_W = 520, ROW = 18, HEAD = 34, GAPX = 150, GAPY = 40, TOP = 24 + Math.min(longEdges, 8) * 8;
  const CW = { field: 6.6, type: 5.8, label: 7.6, api: 5.8 };
  // A lookup to its own object (ParentId, ReportsToId) is labelled in the row instead of drawn as a loop.
  const typeOf = (f, owner) => (f.type !== 'reference' ? String(f.type) : (f.referenceTo || []).length === 1 && f.referenceTo[0] === owner ? `↺ self (${owner})` : '→ ' + (f.referenceTo || []).join(', '));
  for (const b of boxes) {
    const head = b.label.length * CW.label + b.name.length * CW.api;
    const rows = b.fields.map((f) => f.name.length * CW.field + typeOf(f, b.name).length * CW.type);
    b.w = Math.round(Math.min(MAX_W, Math.max(MIN_W, 40 + Math.max(head, ...rows, 0))));
    b.h = HEAD + (b.fields.length + (b.more ? 1 : 0)) * ROW + 10;
  }
  const ncol = Math.max(1, ...boxes.map((b) => depth[b.name] + 1));
  const cols = Array.from({ length: ncol }, () => []);
  boxes.forEach((b) => cols[depth[b.name]].push(b));
  const colW = cols.map((c) => Math.max(MIN_W, ...c.map((b) => b.w)));
  const colX = colW.map((_, i) => 24 + colW.slice(0, i).reduce((a, w) => a + w + GAPX, 0));
  const colH = cols.map((c) => c.reduce((a, b) => a + b.h + GAPY, 0) - GAPY);
  const tallest = Math.max(...colH, 0);
  const pos = {};
  cols.forEach((c, i) => {
    let y = TOP + (tallest - colH[i]) / 2; // centre each column
    for (const b of c) { pos[b.name] = { x: colX[i], y, w: colW[i], h: b.h }; y += b.h + GAPY; }
  });
  const width = colX[ncol - 1] + colW[ncol - 1] + 24;
  let maxY = TOP + tallest + 24;

  const rowY = (b, field) => { const i = b.fields.findIndex((f) => f.name === field); return pos[b.name].y + (i >= 0 ? HEAD + i * ROW + ROW / 2 : HEAD / 2); };
  const boxOf = Object.fromEntries(boxes.map((b) => [b.name, b]));
  const mk = (e) => `marker-start="url(#many${e.master ? 'M' : 'L'})" marker-end="url(#${e.master ? 'oneM' : 'zeroL'})"`;
  const tip = (e) => `<title>${esc2(e.from)}.${esc2(e.field)} → ${esc2(e.to)}: ${e.master ? 'master-detail (each child must have a parent; deleting the parent deletes its children)' : 'lookup (optional link)'}. One ${esc2(e.to)} has many ${esc2(e.from)}.</title>`;
  // Curved lines from the child's relationship field to the parent's header.
  let lane = 0;
  const edgeSvg = edges.map((e) => {
    const a = pos[e.from]; const b = pos[e.to];
    const cls = `e${e.master ? ' m' : ' l'}`;
    const y1 = rowY(boxOf[e.from], e.field);
    if (e.self) return ''; // shown as "↺ self" in the field row
    const y2 = b.y + HEAD / 2;
    const childLeft = a.x >= b.x + b.w; // child sits to the right of its parent
    const x1 = childLeft ? a.x : a.x + a.w;
    const x2 = childLeft ? b.x + b.w : b.x;
    // A line that skips a column goes over the top, so it never crosses the boxes in between.
    if (Math.abs((depth[e.from] ?? 0) - (depth[e.to] ?? 0)) > 1) {
      const ly2 = 14 + (lane++ % 8) * 8;
      const s1 = childLeft ? -1 : 1;
      const p = `M${x1} ${y1.toFixed(1)} C${x1 + s1 * 30} ${y1.toFixed(1)} ${x1 + s1 * 30} ${ly2} ${x1 + s1 * 60} ${ly2} H${x2 - s1 * 60} C${x2 - s1 * 30} ${ly2} ${x2 - s1 * 30} ${y2.toFixed(1)} ${x2} ${y2.toFixed(1)}`;
      return `<g><path d="${p}" class="${cls}" ${mk(e)}/><text x="${((x1 + x2) / 2).toFixed(1)}" y="${ly2 - 3}" class="el${e.master ? ' m' : ''}">${esc2(`${e.from}.${e.field}`)}</text>${tip(e)}</g>`;
    }
    const d = Math.max(40, Math.abs(x2 - x1) / 2);
    const c1 = childLeft ? x1 - d : x1 + d; const c2 = childLeft ? x2 + d : x2 - d;
    const lx = (x1 + x2) / 2; const ly = (y1 + y2) / 2 - 5;
    return `<g><path d="M${x1} ${y1.toFixed(1)} C${c1} ${y1.toFixed(1)} ${c2} ${y2.toFixed(1)} ${x2} ${y2.toFixed(1)}" class="${cls}" ${mk(e)}/><text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="el${e.master ? ' m' : ''}">${esc2(e.master ? 'master-detail' : 'lookup')}</text>${tip(e)}</g>`;
  }).join('');

  const boxSvg = boxes.map((b) => {
    const p = pos[b.name];
    const fit = (str, chars) => (str.length > chars ? `${esc2(str.slice(0, Math.max(1, chars - 1)))}…<title>${esc2(str)}</title>` : esc2(str));
    const room = p.w - 40;
    const rows = b.fields.map((f, i) => {
      const t = typeOf(f, b.name);
      let nameChars = f.name.length; let typeChars = t.length;
      if (nameChars * CW.field + typeChars * CW.type > room) {
        typeChars = Math.max(8, Math.floor((room - nameChars * CW.field) / CW.type));
        if (nameChars * CW.field + typeChars * CW.type > room) nameChars = Math.max(8, Math.floor((room - typeChars * CW.type) / CW.field));
      }
      const y = p.y + HEAD + i * ROW;
      const kind = f.type === 'reference' && linksTo(f).length ? (isMaster(f) ? ' r md' : ' r') : '';
      const icon = f.nameField ? '★' : kind ? (isMaster(f) ? '◆' : '◇') : '·';
      return `${i % 2 ? `<rect x="${p.x + 1}" y="${y}" width="${p.w - 2}" height="${ROW}" class="alt"/>` : ''}<text x="${p.x + 10}" y="${y + 13}" class="ic${kind}">${icon}</text><text x="${p.x + 24}" y="${y + 13}" class="f${kind}">${fit(f.name, nameChars)}</text><text x="${p.x + p.w - 10}" y="${y + 13}" class="t" text-anchor="end">${fit(t, typeChars)}</text>`;
    }).join('');
    let labChars = b.label.length; let apiChars = b.name.length;
    if (labChars * CW.label + apiChars * CW.api > room) {
      apiChars = Math.max(10, Math.floor((room - labChars * CW.label) / CW.api));
      if (labChars * CW.label + apiChars * CW.api > room) labChars = Math.max(8, Math.floor((room - apiChars * CW.api) / CW.label));
    }
    const more = b.more ? `<text x="${p.x + 24}" y="${p.y + HEAD + b.fields.length * ROW + 13}" class="t">+${b.more} more fields</text>` : '';
    return `<g><rect x="${p.x + 2}" y="${p.y + 3}" width="${p.w}" height="${p.h}" rx="10" class="sh"/><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="10" class="b${b.custom ? ' c' : ''}"/>
      <path d="M${p.x} ${p.y + HEAD}V${p.y + 10}a10 10 0 0 1 10 -10H${p.x + p.w - 10}a10 10 0 0 1 10 10V${p.y + HEAD}Z" class="hd${b.custom ? ' c' : ''}"/>
      <text x="${p.x + 12}" y="${p.y + 21}" class="n">${fit(b.label, labChars)}</text><text x="${p.x + p.w - 10}" y="${p.y + 21}" class="api" text-anchor="end">${fit(b.name, apiChars)}</text>${rows}${more}</g>`;
  }).join('');

  const LY = maxY;
  const legend = `<g transform="translate(24 ${LY})"><rect width="${Math.max(600, Math.min(width - 48, 820))}" height="62" rx="10" fill="#fff" stroke="#d8dde6"/>
    <path d="M14 21 H74" class="e m" marker-start="url(#manyM)" marker-end="url(#oneM)"/><text x="86" y="25" class="f">Master-detail (◆): every child needs a parent; deleting the parent deletes its children</text>
    <path d="M14 43 H74" class="e l" marker-start="url(#manyL)" marker-end="url(#zeroL)"/><text x="86" y="47" class="f">Lookup (◇): optional link. Crow's foot = many (child) side, bar = one (parent) side. ★ = name field</text></g>`;
  maxY = LY + 74;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${maxY}" width="${width}" height="${maxY}" font-family="-apple-system,Segoe UI,Roboto,sans-serif">
  <defs>
    <marker id="manyM" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M2 7L14 1M2 7L14 7M2 7L14 13" stroke="#ba0517" stroke-width="1.6" fill="none"/></marker>
    <marker id="manyL" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M2 7L14 1M2 7L14 7M2 7L14 13" stroke="#0176d3" stroke-width="1.4" fill="none"/></marker>
    <marker id="oneM" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto"><path d="M6 1L6 13M10 1L10 13" stroke="#ba0517" stroke-width="1.8"/></marker>
    <marker id="zeroL" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto"><circle cx="4.5" cy="7" r="3" fill="#fff" stroke="#0176d3" stroke-width="1.4"/><path d="M11 1L11 13" stroke="#0176d3" stroke-width="1.6"/></marker>
  </defs>
  <style>.sh{fill:#000;opacity:.06}.b{fill:#fff;stroke:#d8dde6}.b.c{stroke:#b78de3}.hd{fill:#0176d3}.hd.c{fill:#7f3fbf}.n{fill:#fff;font-weight:700;font-size:13px}.api{fill:#e6f0fb;font-size:10.5px}.alt{fill:#f7f9fb}
  .f{font-size:11.5px;fill:#181818}.f.r{fill:#0176d3;font-weight:600}.f.r.md{fill:#ba0517}.ic{font-size:10px;fill:#939ba5}.ic.r{fill:#0176d3}.ic.r.md{fill:#ba0517}.t{font-size:10.5px;fill:#5c6670}
  .e{fill:none}.e.l{stroke:#0176d3;stroke-width:1.6;stroke-dasharray:6 4}.e.m{stroke:#ba0517;stroke-width:2.4}.el{font-size:9.5px;fill:#0176d3;text-anchor:middle;paint-order:stroke;stroke:#f3f5f8;stroke-width:4px}.el.m{fill:#ba0517;font-weight:600}g:hover>.e{stroke-width:3.6}</style>
  <rect width="100%" height="100%" fill="#f3f5f8"/>${edgeSvg}${boxSvg}${legend}</svg>`;
  return { svg, edges, boxes };
}

/** Pure: field definition rows for export. */
export function definitionRows(describes) {
  const rows = [];
  for (const d of describes) {
    for (const f of d.fields) {
      rows.push({
        object: d.name, objectLabel: d.label, label: f.label, name: f.name, type: f.calculated ? `Formula (${f.type})` : f.type,
        length: f.length || f.precision || '', required: !f.nillable && f.createable && !f.defaultedOnCreate ? 'Yes' : '',
        unique: f.unique ? 'Yes' : '', externalId: f.externalId ? 'Yes' : '', custom: f.custom ? 'Yes' : '',
        references: (f.referenceTo || []).join(', '), relationship: f.relationshipName || '',
        picklist: (f.picklistValues || []).filter((p) => p.active).map((p) => p.value).join('; '),
        help: f.inlineHelpText || '', formula: f.calculatedFormula || '', defaultValue: f.defaultValue == null ? '' : String(f.defaultValue),
      });
    }
  }
  return rows;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  const picked = new Set();
  let all = [];
  let last = null;
  root.innerHTML = `
    <div class="pane-head"><h2>🗺 Schema Studio</h2><p class="sub">Draw an ER diagram of the objects you pick, and export their field definitions (types, required, picklists, formulas, help text).</p></div>
    <div class="split-2">
      <div>
        <h4>Objects (up to ${MAX_OBJECTS})</h4>
        <input class="input wide" data-el="q" placeholder="Filter objects…">
        <label class="chk"><input type="checkbox" data-el="conly"> Custom objects only</label>
        <div class="picklist" data-el="list">${spinner('Loading objects…')}</div>
        <div class="tags" data-el="sel"></div>
      </div>
      <div>
        <h4>Options</h4>
        <label class="chk"><input type="checkbox" data-el="relrel"> Also add the objects they look up to</label>
        <label class="chk"><input type="checkbox" data-el="allf"> Show all fields (default: the name field and the fields that link the picked objects)</label>
        <div class="toolbar"><button class="btn primary" data-a="erd">Draw diagram</button> <button class="btn" data-a="defs">⬇ Field definitions (CSV)</button></div>
        <div class="toolbar"><button class="btn" data-a="svg" disabled data-el="svgb">⬇ Diagram (SVG)</button></div>
        <div class="note">Only the objects you pick are drawn, with the relationships between them. Parents are on the left, children to their right. Red lines are master-detail, blue dashed lines are lookups; blue headers are standard objects, purple are custom.</div>
      </div>
    </div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const drawList = () => {
    const q = el('q').value.toLowerCase();
    const rows = all.filter((o) => (!el('conly').checked || o.custom) && (!q || `${o.label} ${o.name}`.toLowerCase().includes(q))).slice(0, 400);
    el('list').innerHTML = rows.length ? rows.map((o) => `<label class="pick"><input type="checkbox" value="${esc(o.name)}" ${picked.has(o.name) ? 'checked' : ''}> ${esc(o.label)} <small class="muted">${esc(o.name)}</small></label>`).join('') : empty('Nothing matches.');
    el('sel').innerHTML = [...picked].map((n) => `<span class="tag">${esc(n)}</span>`).join(' ');
  };
  conn.describeGlobal().then((g) => {
    all = g.sobjects.filter((o) => o.queryable && o.layoutable !== false && !/(History|Share|Feed|ChangeEvent|Tag)$/.test(o.name)).sort((a, b) => a.label.localeCompare(b.label));
    drawList();
  }).catch((e) => { el('list').innerHTML = errorBox(e); });
  el('q').addEventListener('input', debounce(drawList, 150));
  el('conly').addEventListener('change', drawList);
  el('list').addEventListener('change', (e) => {
    const cb = e.target;
    if (cb.type !== 'checkbox') return;
    if (cb.checked) { if (picked.size >= MAX_OBJECTS) { cb.checked = false; toast(`Up to ${MAX_OBJECTS} objects.`, 'warn'); return; } picked.add(cb.value); } else picked.delete(cb.value);
    el('sel').innerHTML = [...picked].map((n) => `<span class="tag">${esc(n)}</span>`).join(' ');
  });

  async function describes(expand) {
    const names = [...picked];
    const out = [];
    for (const n of names) out.push(await conn.describe(n));
    if (expand) {
      const extra = new Set();
      for (const d of out) for (const f of d.fields) if (f.type === 'reference') for (const t of f.referenceTo || []) if (!picked.has(t) && !['User', 'Group', 'RecordType'].includes(t)) extra.add(t);
      for (const t of [...extra].slice(0, Math.max(0, MAX_OBJECTS - names.length))) {
        try { out.push(await conn.describe(t)); } catch (e) { /* not describable */ }
      }
    }
    return out;
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (!picked.size && a.dataset.a !== 'svg') { el('out').innerHTML = errorBox('Pick at least one object.'); return; }
    try {
      if (a.dataset.a === 'erd') {
        el('out').innerHTML = spinner('Reading objects…');
        const ds = await describes(el('relrel').checked);
        last = buildErd(ds, { allFields: el('allf').checked });
        const selfN = last.edges.filter((x) => x.self).length;
        el('out').innerHTML = `<div class="note">${last.boxes.length} objects · ${last.edges.length - selfN} relationships between them${selfN ? ` · ${selfN} self lookups (↺)` : ''}</div><div class="erd-wrap">${last.svg}</div>`;
        el('svgb').disabled = false;
      }
      if (a.dataset.a === 'svg' && last) download(`erd_${stamp()}.svg`, last.svg, 'image/svg+xml');
      if (a.dataset.a === 'defs') {
        el('out').innerHTML = spinner('Reading field definitions…');
        const ds = await describes(false);
        const rows = definitionRows(ds);
        download(`field_definitions_${stamp()}.csv`, toCSV([
          { key: 'object', label: 'Object' }, { key: 'objectLabel', label: 'Object Label' }, { key: 'label', label: 'Field Label' }, { key: 'name', label: 'API Name' },
          { key: 'type', label: 'Type' }, { key: 'length', label: 'Length' }, { key: 'required', label: 'Required' }, { key: 'unique', label: 'Unique' },
          { key: 'externalId', label: 'External Id' }, { key: 'custom', label: 'Custom' }, { key: 'references', label: 'References' }, { key: 'relationship', label: 'Relationship Name' },
          { key: 'picklist', label: 'Picklist Values' }, { key: 'formula', label: 'Formula' }, { key: 'defaultValue', label: 'Default' }, { key: 'help', label: 'Help Text' },
        ], rows));
        el('out').innerHTML = `<div class="ok-box">✔ Exported ${rows.length} fields from ${ds.length} object(s). Opens in Excel.</div>`;
      }
    } catch (err) { el('out').innerHTML = errorBox(err); }
  });
  return {};
}
