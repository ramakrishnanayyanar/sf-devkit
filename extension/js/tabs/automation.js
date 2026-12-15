import { $, esc, spinner, errorBox, empty, table, load, save, toast, modal, toCSV, download, stamp } from '../util.js';
import { loadAutomation, planChanges, reverseChanges, applyChanges, loadSaveRules, saveOrder } from '../automation.js';

const KIND = { vr: '✅ Validation rule', flow: '🔀 Record-triggered flow', trigger: '⚡ Apex trigger' };

export function mount(root, ctx) {
  const { conn } = ctx;
  const prod = conn.isProduction;
  const histKey = `autoHistory:${conn.orgId}`;
  let objects = [];
  let items = [];
  let wanted = new Map(); // id -> wanted active state

  root.innerHTML = `
    <div class="pane-head"><h2>🎛️ Automation Control</h2>
      <p class="sub">Turn validation rules, record-triggered flows and Apex triggers on or off for one or more objects, for example before a data load. Every save is kept so you can roll it back with one click.${prod ? ' <b>Production org:</b> Apex triggers can be changed only in sandboxes and developer orgs.' : ''}</p></div>
    <div class="toolbar">
      <input class="input" data-el="obj" list="autoObjs" placeholder="Add an object (Account, Invoice__c…)" autocomplete="off"><datalist id="autoObjs"></datalist>
      <button class="btn primary" data-a="load">Load automation</button>
      <span data-el="chips" class="fchips"></span>
      <span class="grow"></span>
      <button class="btn" data-a="history">↺ History &amp; rollback</button>
    </div>
    <div class="toolbar" data-el="bulk" hidden>
      <input class="input" data-el="q" placeholder="Filter…">
      <button class="btn sm" data-a="alloff">All off</button><button class="btn sm" data-a="allon">All on</button><button class="btn sm ghost" data-a="reset">Reset</button>
      <span class="grow"></span><span class="muted" data-el="count"></span>
      <button class="btn sm" data-a="order" title="What runs, in which order, when a record is saved">📋 Save order</button>
      <button class="btn sm" data-a="csv">⬇ CSV</button>
      <button class="btn sm primary" data-a="saveall">💾 Review &amp; save</button>
    </div>
    <div data-el="out">${empty('Add one or more objects, then Load automation.', '🎛️')}</div>`;
  const out = $('[data-el="out"]', root);
  const objIn = $('[data-el="obj"]', root);

  conn.describeGlobal().then((g) => {
    $('#autoObjs', root).innerHTML = g.sobjects.filter((o) => o.triggerable).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch(() => {});

  const drawChips = () => {
    $('[data-el="chips"]', root).innerHTML = objects.map((o) => `<span class="fchip">${esc(o)}<button class="x" data-rm="${esc(o)}" aria-label="Remove ${esc(o)}">✕</button></span>`).join('');
  };
  const addObj = () => {
    const v = objIn.value.trim();
    if (v && !objects.some((o) => o.toLowerCase() === v.toLowerCase())) objects.push(v);
    objIn.value = ''; drawChips();
  };
  objIn.addEventListener('change', addObj);
  objIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { addObj(); refresh(); } });

  const locked = (i) => (i.kind === 'trigger' && (prod || i.managed));
  const visible = () => {
    const f = $('[data-el="q"]', root).value.toLowerCase();
    return items.filter((i) => !f || `${i.object} ${i.name} ${i.note} ${KIND[i.kind]}`.toLowerCase().includes(f));
  };

  function draw() {
    const pending = planChanges(items, wanted).length;
    $('[data-el="count"]', root).textContent = `${items.length} items · ${items.filter((i) => i.active).length} active${pending ? ` · ${pending} to change` : ''}`;
    const rows = visible();
    out.innerHTML = rows.length ? table([
      { key: 'object', label: 'Object' },
      { key: 'kind', label: 'Type', render: (i) => KIND[i.kind] },
      { key: 'name', label: 'Name', render: (i) => `<b>${esc(i.name)}</b>${i.note ? `<div class="muted mini">${esc(i.note.slice(0, 140))}</div>` : ''}` },
      { key: 'active', label: 'Active', render: (i) => {
        const w = wanted.has(i.id) ? wanted.get(i.id) : i.active;
        const why = i.managed ? 'Managed package trigger: cannot be changed' : locked(i) ? 'Triggers can be changed only in sandboxes and developer orgs' : '';
        return `<label class="chk" title="${esc(why)}"><input type="checkbox" data-t="${esc(i.id)}" ${w ? 'checked' : ''} ${why ? 'disabled' : ''}> ${w ? 'On' : 'Off'}${w !== i.active ? ' <b class="chg">• changed</b>' : ''}</label>`;
      } },
    ], rows) : empty('No validation rules, record-triggered flows or triggers on these objects.');
  }

  async function refresh() {
    if (!objects.length) { toast('Add at least one object', 'info'); return; }
    out.innerHTML = spinner('Loading automation…');
    try {
      items = await loadAutomation(conn, objects);
      wanted = new Map();
      $('[data-el="bulk"]', root).hidden = false;
      draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const setAll = (on) => { for (const i of visible()) if (!locked(i)) wanted.set(i.id, on); draw(); };

  async function run(changes, title) {
    if (!changes.length) { toast('Nothing to change', 'info'); return; }
    const body = modal(title, `${prod ? '<div class="card warn">🔴 This is a production org. These changes take effect for every user straight away.</div>' : ''}
      ${table([{ key: 'object', label: 'Object' }, { key: 'kind', label: 'Type', render: (c) => KIND[c.kind] }, { key: 'name', label: 'Name' },
        { key: 'to', label: 'Change', render: (c) => (c.to ? '🟢 Turn on' : '⚪ Turn off') }], changes)}
      <div class="toolbar"><span class="muted" data-el="st"></span><span class="grow"></span><button class="btn primary" data-go>Save ${changes.length} change(s)</button></div>`);
    body.querySelector('[data-go]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const st = body.querySelector('[data-el="st"]');
      const res = await applyChanges(conn, changes, { onStatus: (m) => { st.textContent = m; } });
      const done = res.filter((r) => r.ok);
      if (done.length) {
        const hist = await load(histKey, []);
        hist.unshift({ at: new Date().toISOString(), objects: [...new Set(done.map((d) => d.object))], changes: done.map(({ ok, error, ...c }) => c) });
        await save(histKey, hist.slice(0, 30));
      }
      const bad = res.filter((r) => !r.ok);
      st.innerHTML = bad.length ? `<span class="err-n">${bad.length} failed:</span> ${bad.map((b) => `${esc(b.name)}: ${esc(b.error)}`).join(' · ')}` : `✅ ${done.length} saved`;
      toast(bad.length ? `${done.length} saved, ${bad.length} failed` : `${done.length} change(s) saved`, bad.length ? 'bad' : 'ok');
      if (items.length) { items = await loadAutomation(conn, objects).catch(() => items); wanted = new Map(); draw(); }
    });
  }

  async function showOrder() {
    const rules = await loadSaveRules(conn, objects).catch(() => []);
    const objs = [...new Set(items.map((i) => i.object).concat(objects))];
    const badge = (i) => `<span class="fchip">${i.active ? '🟢' : '⚪'} ${esc(i.name)}${i.events ? ` <span class="muted mini">${esc(i.events)}</span>` : ''}</span>`;
    modal('📋 Save order', objs.map((o) => `<h3>${esc(o)}</h3><ol class="saveorder">${saveOrder(o, items, rules).map((s) => `<li><b>${esc(s.title)}</b>${s.note ? ` <span class="muted mini">${esc(s.note)}</span>` : ''}${s.items.length ? `<div class="fchips">${s.items.map(badge).join('')}</div>` : ''}</li>`).join('')}</ol>`).join('')
      + '<p class="note">Salesforce runs these steps on every insert, update or upsert. ⚪ = turned off. Several flows or triggers in one step run in the order Salesforce picks (set Trigger Order on flows to control it).</p>');
  }

  async function history() {
    const hist = await load(histKey, []);
    const body = modal('↺ History & rollback', hist.length ? hist.map((h, n) => `<div class="card"><b>${esc(new Date(h.at).toLocaleString())}</b> · ${esc(h.objects.join(', '))} · ${h.changes.length} change(s)
      <div class="muted mini">${h.changes.map((c) => `${c.to ? '🟢' : '⚪'} ${esc(c.name)}`).join(' · ')}</div>
      <button class="btn sm" data-rb="${n}">↺ Roll back</button></div>`).join('') : empty('No saved changes yet in this org.'));
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-rb]');
      if (b) run(reverseChanges(hist[Number(b.dataset.rb)].changes), '↺ Roll back these changes');
    });
  }

  root.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { objects = objects.filter((o) => o !== rm.dataset.rm); drawChips(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'load') { addObj(); refresh(); }
    if (a === 'alloff') setAll(false);
    if (a === 'allon') setAll(true);
    if (a === 'reset') { wanted = new Map(); draw(); }
    if (a === 'saveall') run(planChanges(items, wanted), '💾 Review & save');
    if (a === 'history') history();
    if (a === 'order') showOrder();
    if (a === 'csv') download(`automation-${stamp()}.csv`, toCSV(['object', 'kind', 'name', 'active', 'note'], items.map((i) => ({ ...i, kind: KIND[i.kind] }))));
  });
  out.addEventListener('change', (e) => {
    const t = e.target.closest('[data-t]');
    if (t) { wanted.set(t.dataset.t, t.checked); draw(); }
  });
  $('[data-el="q"]', root).addEventListener('input', draw);

  return {
    receive({ object }) { if (object) { objects = [object]; drawChips(); refresh(); } },
  };
}
