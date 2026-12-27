import { $, esc, spinner, errorBox, table, toCSV, download, stamp, pct, empty } from '../util.js';

/** Reads the Apex Classes Setup page (/01p): "using 11,945,137 characters … limit of 12,000,000 characters". Pure. */
export function parseApexUsage(html) {
  const t = String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const m = t.match(/using\s+([\d,.\s]+?)\s+characters of Apex Code.*?limit of\s+([\d,.\s]+?)\s+characters/i);
  if (!m) return null;
  const num = (x) => Number(x.replace(/[^\d]/g, ''));
  const used = num(m[1]); const max = num(m[2]);
  return used >= 0 && max > 0 ? { used, max } : null;
}

// Exact numbers come from Setup's own page; it counts only what Salesforce counts (no comments, no @isTest classes, no managed packages) and shows a raised limit.
export async function apexUsageFromSetup(conn) {
  try {
    const r = await fetch(`${conn.baseUrl}/01p`, { credentials: 'include', redirect: 'error' });
    return r.ok ? parseApexUsage(await r.text()) : null;
  } catch { return null; }
}

/** Custom fields per object, most first. tableIds maps a custom object Id (01I…) to its API name. Pure. */
export function fieldCounts(fields, tableIds) {
  const n = new Map();
  for (const f of fields) { const t = tableIds.get(String(f.TableEnumOrId).slice(0, 15)) || f.TableEnumOrId; n.set(t, (n.get(t) || 0) + 1); }
  return [...n.entries()].map(([object, count]) => ({ object, count })).sort((a, b) => b.count - a.count);
}

// Only numbers Salesforce itself shows in Setup: Apex usage from Setup → Apex Classes, and custom fields per object from
// EntityLimit (Object Manager → Object Limits). Anything we could only guess is left out.
async function schemaRows(conn) {
  const row = (key, name, used, max, src) => ({ key, name, used, max, remaining: max - used, pct: pct(used, max) ?? 0, src });
  const out = [];
  const [apex, flds] = await Promise.all([
    apexUsageFromSetup(conn),
    conn.query('SELECT TableEnumOrId FROM CustomField', { tooling: true, max: 200000 }).then((r) => r.records).catch(() => []),
  ]);
  if (apex) out.push(row('ApexCharacters', 'Apex code (characters)', apex.used, apex.max, 'From Setup → Apex Classes (the same number Salesforce shows).'));
  // Field counts only pick which objects to ask about; the numbers shown come from EntityLimit.
  // Custom objects are named by Id; send both the 15- and 18-character form so the match works either way.
  const keys = fieldCounts(flds, new Map()).map((c) => String(c.object)).filter((k) => /^\w+$/.test(k))
    .flatMap((k) => (/^01I\w{15}$/.test(k) ? [k, k.slice(0, 15)] : [k]));
  // Every object that has custom fields, 100 ids a query, 4 queries at a time.
  const lim = [];
  const batches = [];
  for (let i = 0; i < keys.length; i += 100) batches.push(keys.slice(i, i + 100));
  const next = async () => {
    for (let b; (b = batches.shift());) {
      const r = await conn.query(`SELECT EntityDefinition.QualifiedApiName, Max, Remaining FROM EntityLimit WHERE Type = 'CustomFields' AND EntityDefinitionId IN ('${b.join("','")}')`, { tooling: true }).catch(() => ({ records: [] }));
      lim.push(...r.records);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  const seen = new Set();
  for (const l of lim) {
    const name = l.EntityDefinition?.QualifiedApiName;
    if (!name || !l.Max || seen.has(name)) continue;
    seen.add(name);
    out.push(row(`CustomFields.${name}`, `Custom fields: ${name}`, l.Max - l.Remaining, l.Max, 'From Object Manager → Object Limits (EntityLimit).'));
  }
  return out.sort((a, b) => b.pct - a.pct);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];      // from the /limits API
  let setup = null;   // from Setup (Apex code, custom fields per object); null while loading
  let seq = 0;        // ignores answers from an older Refresh, so rows are never added twice
  root.innerHTML = `
    <div class="pane-head"><h2>📊 Org Limits</h2><p class="sub">API calls, storage, async Apex and other limits, plus Apex code size and custom fields per object as Setup shows them — highest usage first.</p></div>
    <div class="toolbar"><input class="input" placeholder="Filter…" data-el="q"><span class="grow"></span>
      <button class="btn" data-a="refresh">⟳ Refresh</button><button class="btn" data-a="csv">⬇ CSV</button></div>
    <h3>From Setup <span class="muted mini">Apex code (Setup → Apex Classes) and custom fields per object (Object Manager → Object Limits)</span></h3>
    <div data-el="setup">${spinner()}</div>
    <h3>Org limits <span class="muted mini">Salesforce /limits API</span></h3>
    <div data-el="out">${spinner()}</div>`;
  const out = $('[data-el="out"]', root);
  const setupOut = $('[data-el="setup"]', root);

  const human = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/M B$/, 'MB');

  async function refresh() {
    const my = ++seq;
    out.innerHTML = spinner('Loading limits…');
    setup = null; setupOut.innerHTML = spinner('Reading Setup…');
    schemaRows(conn).then((r) => { if (my === seq) { setup = r; draw(); } }).catch(() => { if (my === seq) { setup = []; draw(); } });
    try {
      const l = await conn.rest('/limits/');
      if (my !== seq) return;
      rows = Object.entries(l).map(([k, v]) => {
        const used = (v.Max ?? 0) - (v.Remaining ?? 0);
        return { key: k, name: human(k), max: v.Max, remaining: v.Remaining, used, pct: pct(used, v.Max) ?? 0 };
      });
      rows.sort((a, b) => b.pct - a.pct);
      draw();
    } catch (e) { if (my === seq) out.innerHTML = errorBox(e); }
  }

  const cols = [
    { key: 'name', label: 'Limit', render: (r) => (r.src ? `<span title="${esc(r.src)}">${esc(r.name)}</span>` : esc(r.name)) },
    { key: 'pct', label: 'Usage', render: (r) => `<div class="bar ${r.pct >= 90 ? 'bad' : r.pct >= 70 ? 'warn' : 'ok'}"><span style="width:${Math.min(100, r.pct)}%"></span></div> <b>${r.pct}%</b>` },
    { key: 'used', label: 'Used', render: (r) => esc(r.used.toLocaleString()) },
    { key: 'remaining', label: 'Remaining', render: (r) => esc((r.remaining ?? 0).toLocaleString()) },
    { key: 'max', label: 'Max', render: (r) => esc((r.max ?? 0).toLocaleString()) },
  ];
  function draw() {
    const q = $('[data-el="q"]', root).value.toLowerCase();
    const keep = (r) => !q || r.name.toLowerCase().includes(q);
    if (setup) setupOut.innerHTML = setup.length ? table(cols, setup.filter(keep)) : empty('Setup could not be read (sign in to Salesforce in this browser, then Refresh).');
    if (rows.length) out.innerHTML = table(cols, rows.filter(keep));
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'refresh') refresh();
    if (a.dataset.a === 'csv') download(`limits_${stamp()}.csv`, toCSV([{ key: 'key', label: 'Limit' }, { key: 'used', label: 'Used' }, { key: 'remaining', label: 'Remaining' }, { key: 'max', label: 'Max' }, { key: 'pct', label: 'Used %' }], [...(setup || []), ...rows]));
  });
  refresh();
  return {};
}
