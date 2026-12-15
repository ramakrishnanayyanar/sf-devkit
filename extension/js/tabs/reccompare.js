// Data → Record Compare: two records of one object, in this org or two orgs: every field side by side, plus related record counts.
import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, toast } from '../util.js';
import { confirmWrite } from '../guard.js';
import { findSessions, SFConnection } from '../sf.js';

const SYSTEM = new Set(['Id', 'IsDeleted', 'CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById', 'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate', 'attributes']);
const show = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Field-by-field rows for two records. fieldsA/B: describe fields (name, label) of each side. Pure. */
export function compareRecords(a, b, fieldsA, fieldsB) {
  const lab = new Map([...fieldsB, ...fieldsA].map((f) => [f.name, f.label]));
  const inA = new Set(fieldsA.map((f) => f.name)), inB = new Set(fieldsB.map((f) => f.name));
  return [...new Set([...inA, ...inB])].filter((n) => n !== 'attributes').map((name) => {
    const va = show(a[name]), vb = show(b[name]);
    const status = !inB.has(name) ? 'Only in A' : !inA.has(name) ? 'Only in B' : va === vb ? 'Same' : 'Different';
    return { name, label: lab.get(name) || name, a: va, b: vb, rawB: b[name], status, system: SYSTEM.has(name) };
  }).sort((x, y) => x.name.localeCompare(y.name));
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let sessions = [], other = null, rows = [], rels = [], objName = '', recA = null, recB = null, view = 'fields';
  let fieldsA = new Map(), crossOrg = false;
  const pick = new Set();
  // A field can take B's value when A's user may edit it; lookups across orgs point at Ids that don't exist in A.
  const canCopy = (r) => { const f = fieldsA.get(r.name); return r.status === 'Different' && f?.updateable && !f.calculated && !(crossOrg && f.type === 'reference'); };
  root.innerHTML = `
    <div class="pane-head"><h2>⚖️ Record Compare</h2>
      <p class="sub">Two records of one object, in this org or two orgs: every field side by side, and how many related records each has.</p></div>
    <div class="rc-in">
      <label>Record A (this org)<input class="input" data-el="a" placeholder="001… record Id"></label>
      <label>Record B<input class="input" data-el="b" placeholder="001… record Id"></label>
      <label>Record B is in<select class="input" data-el="org"><option value="">This org</option></select></label>
      <button class="btn primary" data-a="go">⚖️ Compare</button>
    </div>
    <div data-el="res"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  findSessions().then((ss) => {
    sessions = ss.filter((s) => s.orgId !== conn.orgId);
    el('org').innerHTML = '<option value="">This org</option>' + sessions.map((s) => `<option value="${esc(s.orgId)}">${esc(s.host.replace(/\.my\.salesforce\.com$/, ''))}</option>`).join('');
  }).catch(() => {});

  async function objectOf(c, id) {
    const o = (await c.describeGlobal()).sobjects.find((s) => s.keyPrefix === id.slice(0, 3));
    if (!o) throw new Error(`No object found for Id ${id}`);
    return o.name;
  }

  async function go() {
    const ia = el('a').value.trim(), ib = el('b').value.trim();
    if (!/^[a-zA-Z0-9]{15,18}$/.test(ia) || !/^[a-zA-Z0-9]{15,18}$/.test(ib)) { toast('Enter two record Ids', 'info'); return; }
    const s = sessions.find((x) => x.orgId === el('org').value);
    el('res').innerHTML = spinner('Loading both records…');
    try {
      if (s && (!other || other.orgId !== s.orgId)) { other = new SFConnection(s); await other.init(); }
      const B = s ? other : conn;
      const [oa, ob] = await Promise.all([objectOf(conn, ia), objectOf(B, ib)]);
      if (oa !== ob) throw new Error(`Record A is a ${oa} and record B is a ${ob}. Pick two records of the same object.`);
      objName = oa;
      const [da, db, ra, rb] = await Promise.all([conn.describe(oa), B.describe(oa), conn.rest(`/sobjects/${oa}/${ia}`), B.rest(`/sobjects/${oa}/${ib}`)]);
      recA = ra; recB = rb;
      rows = compareRecords(ra, rb, da.fields, db.fields);
      fieldsA = new Map(da.fields.map((f) => [f.name, f])); crossOrg = !!s; pick.clear();
      const kidsB = new Set((db.childRelationships || []).map((c) => c.relationshipName));
      rels = (da.childRelationships || []).filter((c) => c.relationshipName && kidsB.has(c.relationshipName)).map((c) => ({ rel: c.relationshipName, obj: c.childSObject, field: c.field, a: null, b: null }));
      rels.B = B;
      view = 'fields';
      draw();
    } catch (e) { el('res').innerHTML = errorBox(e); }
  }

  async function countRels() {
    const B = rels.B;
    // shortcut: one COUNT() per related list per org, 6 at a time; slow on objects with 100+ related lists.
    for (let i = 0; i < rels.length; i += 6) {
      await Promise.all(rels.slice(i, i + 6).map(async (c) => {
        const n = async (cn, id) => { try { return (await cn.query(`SELECT COUNT() FROM ${c.obj} WHERE ${c.field} = '${id}'`)).totalSize; } catch (e) { return -1; } };
        [c.a, c.b] = await Promise.all([n(conn, recA.Id), n(B, recB.Id)]);
      }));
      if (view === 'rel') draw();
    }
    rels.done = true;
    if (view === 'rel') draw();
  }

  const name = (r) => r.Name || r.CaseNumber || r.Subject || r.Id;
  function draw() {
    const q = (el('q')?.value || '').toLowerCase(), only = el('only') ? el('only').checked : true, sys = el('sys')?.checked;
    const counted = rows.filter((r) => sys || !r.system);
    const diff = counted.filter((r) => r.status !== 'Same').length;
    const list = rows.filter((r) => (!only || r.status !== 'Same') && (sys || !r.system) && (!q || `${r.name} ${r.label} ${r.a} ${r.b}`.toLowerCase().includes(q)));
    const st = (s) => (s === 'Same' ? '<span class="srch-chip">Same</span>' : `<b class="${s === 'Different' ? 'warn' : 'bad'}">${s}</b>`);
    const head = `<div class="cards"><div class="card"><div class="v">${(counted.length - diff).toLocaleString()}</div><div class="l">Same</div></div><div class="card ${diff ? 'warn' : ''}"><div class="v">${diff}</div><div class="l">Different</div></div></div>
      <p class="muted">${esc(objName)}: <b>A</b> ${esc(name(recA))} <small>(${esc(recA.Id)})</small> · <b>B</b> ${esc(name(recB))} <small>(${esc(recB.Id)})</small></p>
      <div class="dc-tabs"><button class="dc-tab${view === 'fields' ? ' on' : ''}" data-v="fields">Fields</button><button class="dc-tab${view === 'rel' ? ' on' : ''}" data-v="rel">↳ Related records</button></div>`;
    if (view === 'rel') {
      const rl = rels.filter((c) => !rels.done || c.a > 0 || c.b > 0);
      el('res').innerHTML = head + (rels.done ? '' : spinner('Counting related records…')) + (rl.length ? table([{ key: 'rel', label: 'Related list' }, { key: 'obj', label: 'Object' },
        { key: 'a', label: 'Records in A', render: (c) => (c.a == null ? '…' : c.a < 0 ? '—' : c.a.toLocaleString()) },
        { key: 'b', label: 'Records in B', render: (c) => (c.b == null ? '…' : c.b < 0 ? '—' : c.b.toLocaleString()) },
        { key: 'd', label: '', render: (c) => (c.a != null && c.b != null && c.a !== c.b ? '<b class="warn">Different</b>' : '') }], rl, { maxRows: 1000 }) : empty('Neither record has related records.'));
      return;
    }
    el('res').innerHTML = head + `<div class="toolbar"><label class="chk"><input type="checkbox" data-el="only" ${only ? 'checked' : ''}> Differences only</label>
      <label class="chk"><input type="checkbox" data-el="sys" ${sys ? 'checked' : ''}> Show system fields</label>
      <input class="input sm" data-el="q" placeholder="Filter fields or values…" value="${esc(q)}"><span class="grow"></span><span class="muted">${list.length} field(s)</span>
      <button class="btn sm primary" data-a="copy" ${pick.size ? '' : 'disabled'} title="Write the ticked fields' B values onto record A">⬅ Copy B → A (${pick.size})</button><button class="btn sm" data-a="csv">⬇ CSV</button></div>`
      + (list.length ? table([{ key: 'pick', label: '', head: `<input type="checkbox" data-pickall title="Tick every field that can be copied" ${rows.some(canCopy) && rows.filter(canCopy).every((r) => pick.has(r.name)) ? 'checked' : ''}>`, render: (r) => (canCopy(r) ? `<input type="checkbox" data-pick="${esc(r.name)}" ${pick.has(r.name) ? 'checked' : ''}>` : '') }, { key: 'name', label: 'Field API name' }, { key: 'label', label: 'Label' }, { key: 'a', label: 'A', cls: 'rc-v' }, { key: 'b', label: 'B', cls: 'rc-v' }, { key: 'status', label: '', render: (r) => st(r.status) }], list, { maxRows: 2000 }) : empty(only ? 'Every field has the same value.' : 'No fields match.'));
    const qi = el('q');
    qi.addEventListener('input', () => { const p = qi.selectionStart; draw(); el('q').focus(); el('q').setSelectionRange(p, p); });
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a, v = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'go') go();
    if (a === 'copy') copyBtoA();
    if (a === 'csv') download(`record-compare-${objName}-${stamp()}.csv`, toCSV(['name', 'label', 'a', 'b', 'status'], rows));
    if (v) { view = v; draw(); if (v === 'rel' && !rels.started) { rels.started = true; countRels(); } }
  });
  root.addEventListener('change', (e) => {
    if (e.target.dataset.pick) { e.target.checked ? pick.add(e.target.dataset.pick) : pick.delete(e.target.dataset.pick); draw(); return; }
    if (e.target.matches('[data-pickall]')) { rows.filter(canCopy).forEach((r) => (e.target.checked ? pick.add(r.name) : pick.delete(r.name))); draw(); return; }
    if (e.target.matches('[data-el="only"],[data-el="sys"]')) draw();
  });

  async function copyBtoA() {
    const list = rows.filter((r) => pick.has(r.name) && canCopy(r));
    if (!list.length) return;
    if (!(await confirmWrite(conn, `Update record A (${recA.Id}) with ${list.length} value(s) from record B?\n\n${list.map((r) => `${r.name}: ${r.a || '(blank)'} → ${r.b || '(blank)'}`).join('\n')}`))) return;
    try {
      const [res] = await conn.updateRecords([{ attributes: { type: objName }, Id: recA.Id, ...Object.fromEntries(list.map((r) => [r.name, r.rawB ?? null])) }]);
      if (!res.success) throw new Error(res.errors?.map((x) => x.message).join('; ') || 'Update failed');
      toast(`Record A updated: ${list.length} field(s)`, 'ok');
      go();
    } catch (e) { toast(e.message, 'bad'); }
  }
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-el="a"],[data-el="b"]')) go(); });

  return { receive({ id, other: idB } = {}) { if (id) el('a').value = id; if (idB) el('b').value = idB; (idB ? el('a') : el('b')).focus(); } };
}
