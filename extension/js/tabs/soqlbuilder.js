import { esc, modal, errorBox, copyText } from '../util.js';
import { buildSoql, parseSimple, opsFor, DATE_LITERALS, DATE_N } from '../qbuild.js';

const TYPE_TAG = { id: 'ID', reference: 'Lookup', string: 'Text', textarea: 'Long text', picklist: 'Picklist', multipicklist: 'Multi-pick', boolean: 'Checkbox', date: 'Date', datetime: 'Date/time', double: 'Number', int: 'Number', currency: 'Currency', percent: 'Percent', email: 'Email', phone: 'Phone', url: 'URL', address: 'Address', location: 'Geo' };
const KW = /\b(SELECT|FROM|WHERE|AND|OR|NOT|IN|LIKE|INCLUDES|ORDER BY|ASC|DESC|NULLS FIRST|NULLS LAST|LIMIT|COUNT)\b/g;
const color = (soql) => esc(soql).replace(KW, '<b class="qb-kw">$1</b>').replace(/(&#39;[^&]*?&#39;|'[^']*')/g, '<span class="qb-str">$1</span>');

/** Point-and-click query builder in a modal. onUse(soql, run) gets the query. start: the editor's query or an object name. */
export function openBuilder(conn, onUse, { object: start = '', query = '' } = {}) {
  const pre = parseSimple(query);
  const st = { object: '', fields: [], picked: [], conds: [], parents: new Map(), children: [], subs: new Map(), openSub: '', tab: 'fields', kind: 'all' };
  const body = modal('🧱 Query Builder', `
    <div class="qb3">
      <div class="pkc"><div class="pkh">1 · Object &amp; fields</div>
        <input class="input sm" data-q="obj" list="qbObjs" placeholder="Object: Account, Case…" autocomplete="off" value="${esc(pre?.object || start)}"><datalist id="qbObjs"></datalist>
        <div class="qb-tabs" data-q="tabs"></div>
        <input class="input sm" data-q="fq" placeholder="Search fields…">
        <div class="pkf qb-only"><label class="chk mini"><input type="checkbox" data-q="selonly"> Selected only</label><span class="grow"></span><button class="btn sm ghost" data-q="all">Tick shown</button><button class="btn sm ghost" data-q="none">Untick</button></div>
        <div class="qb-fields" data-q="fields"><span class="muted mini">Pick an object</span></div>
        <div data-q="kids"></div>
      </div>
      <div class="pkc"><div class="pkh">2 · Selected <span class="muted" data-q="pcount"></span></div>
        <div data-q="picked"></div>
        <label class="chk mini"><input type="checkbox" data-q="count"> Count rows only (SELECT COUNT())</label>
      </div>
      <div class="pkc qb-right"><div class="pkh">3 · Filters &amp; order</div>
        <div data-q="conds"></div>
        <div class="pkf"><button class="btn sm" data-q="addc">+ Condition</button><input class="input sm" data-q="logic" placeholder="Logic, e.g. 1 AND (2 OR 3)" style="flex:1"></div>
        <div class="muted mini">Operators and values change with the field type.</div>
        <div class="pkf"><select class="input sm" data-q="ob"><option value="">Order by…</option></select>
          <select class="input sm" data-q="dir"><option>ASC</option><option>DESC</option></select>
          <select class="input sm" data-q="nulls"><option value="">Nulls: default</option><option value="FIRST">Nulls first</option><option value="LAST">Nulls last</option></select>
          <label class="mini">Limit <input class="input sm" data-q="lim" value="200" style="width:80px"></label></div>
        <div class="pkh">Query</div>
        <pre class="code qb-pv" data-q="pv"></pre><div data-q="err"></div>
        <div class="pkf"><button class="btn sm ghost" data-q="copy">📋 Copy</button><span class="grow"></span><button class="btn" data-q="use">Use query</button><button class="btn primary" data-q="run">▶ Use &amp; run</button></div>
      </div>
    </div>`, { wide: true });
  const g = (k) => body.querySelector(`[data-q="${k}"]`);
  conn.describeGlobal().then((d) => { body.querySelector('#qbObjs').innerHTML = d.sobjects.filter((o) => o.queryable).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); }).catch(() => {});

  const fieldInfo = (f) => ({ name: f.name, label: f.label, type: f.type, sortable: f.sortable, filterable: f.filterable, pick: (f.picklistValues || []).filter((p) => p.active !== false).map((p) => p.value) });
  async function setObject(o, keep = null) {
    if (!o || o === st.object) return;
    try {
      const d = await conn.describe(o);
      Object.assign(st, { object: d.name, fields: d.fields.map((f) => ({ ...fieldInfo(f), rel: f.type === 'reference' && f.relationshipName ? { name: f.relationshipName, to: f.referenceTo[0] } : null })), conds: [], parents: new Map(), subs: new Map(), openSub: '' });
      st.children = (d.childRelationships || []).filter((c) => c.relationshipName).map((c) => ({ rel: c.relationshipName, obj: c.childSObject })).sort((a, b) => a.rel.localeCompare(b.rel));
      const want = keep?.length ? keep : ['Id', 'Name', 'CreatedDate'];
      st.picked = want.filter((n) => n.includes('.') || st.fields.some((f) => f.name.toLowerCase() === n.toLowerCase())).map((n) => st.fields.find((f) => f.name.toLowerCase() === n.toLowerCase())?.name || n);
      for (const rel of new Set(st.picked.filter((n) => n.includes('.')).map((n) => n.split('.')[0]))) { const f = st.fields.find((x) => x.rel?.name === rel); if (f) await expand(f.rel, false); }
      g('err').innerHTML = '';
      draw();
    } catch (e) { g('err').innerHTML = errorBox(e); }
  }
  async function expand(rel, redraw = true) {
    if (st.parents.has(rel.name)) { st.parents.delete(rel.name); if (redraw) draw(); return; }
    const d = await conn.describe(rel.to);
    st.parents.set(rel.name, d.fields.filter((f) => f.type !== 'reference' && f.type !== 'address').map((f) => ({ ...fieldInfo(f), name: `${rel.name}.${f.name}`, label: `${rel.name} › ${f.label}` })));
    if (redraw) draw();
  }
  async function openChild(rel) {
    if (st.openSub === rel) { st.openSub = ''; drawFields(); return; }
    st.openSub = rel;
    const c = st.children.find((x) => x.rel === rel);
    if (!c.fields) { const d = await conn.describe(c.obj); c.fields = d.fields.map((f) => ({ name: f.name, label: f.label, type: f.type })); }
    if (!st.subs.has(rel)) st.subs.set(rel, ['Id']);
    drawFields(); preview();
  }
  const allFields = () => [...st.fields, ...[...st.parents.values()].flat()];
  const byName = (n) => allFields().find((f) => f.name === n);

  const tag = (t) => `<span class="qb-tag">${esc(TYPE_TAG[t] || t || '')}</span>`;
  // Column 1 is split into tabs (fields / parent records / related lists) so long lists never mix.
  function drawTabs() {
    const own = st.picked.filter((n) => !n.includes('.')).length, par = st.picked.length - own;
    const subs = [...st.subs.values()].filter((l) => l.length).length;
    const refs = st.fields.filter((f) => f.rel).length;
    const t = (id, label, n, k) => `<button class="qb-tab${st.tab === id ? ' on' : ''}" data-qtab="${id}">${label} <span class="muted">${n}</span>${k ? ` <b class="qb-k">${k}✓</b>` : ''}</button>`;
    g('tabs').innerHTML = t('fields', 'Fields', st.fields.length, own) + t('parent', '↑ Parent records', refs, par) + t('kids', '↳ Related lists', st.children.length, subs);
    g('fq').placeholder = { fields: 'Search fields…', parent: 'Search lookups or their fields…', kids: 'Search related lists…' }[st.tab];
    body.querySelector('.qb-only').hidden = st.tab === 'kids';
    g('fields').hidden = st.tab === 'kids';
    g('kids').hidden = st.tab !== 'kids';
  }
  function drawFields() {
    drawTabs();
    if (st.tab === 'kids') return drawKids();
    const fq = g('fq').value.toLowerCase();
    const only = g('selonly').checked;
    const ok = (f) => (!fq || `${f.label} ${f.name}`.toLowerCase().includes(fq)) && (!only || st.picked.includes(f.name));
    const row = (f) => `<label class="qb-row"><input type="checkbox" value="${esc(f.name)}" ${st.picked.includes(f.name) ? 'checked' : ''}><span class="qb-l">${esc(f.label)}<small class="muted">${esc(f.name)}</small></span>${tag(f.type)}</label>`;
    if (st.tab === 'fields') { g('fields').innerHTML = st.fields.filter(ok).map(row).join('') || '<span class="muted mini">No field matches</span>'; return; }
    g('fields').innerHTML = st.fields.filter((f) => f.rel).map((f) => {
      const hit = !fq || `${f.label} ${f.name} ${f.rel.name} ${f.rel.to}`.toLowerCase().includes(fq);
      const open = st.parents.has(f.rel.name);
      const kids = open ? st.parents.get(f.rel.name).filter((x) => hit || ok(x)).filter((x) => !only || st.picked.includes(x.name)) : [];
      const n = st.picked.filter((x) => x.startsWith(`${f.rel.name}.`)).length;
      if (!hit && !kids.length) return '';
      return `<button class="qb-parent${open ? ' on' : ''}" data-rel="${esc(f.name)}"><span><b>${open ? '▾' : '▸'} ${esc(f.rel.name)}</b><small class="muted">${esc(f.rel.to)} via ${esc(f.name)}</small></span>${n ? `<b class="qb-k">${n}✓</b>` : ''}</button>`
        + (kids.length ? `<div class="qb-sub">${kids.map((x) => row({ ...x, label: x.label.slice(f.rel.name.length + 3) })).join('')}</div>` : '');
    }).join('') || '<span class="muted mini">No lookup matches</span>';
  }
  function drawKids() {
    if (st.tab !== 'kids') return;
    const fq = g('fq').value.toLowerCase();
    const custom = (c) => /__r$/i.test(c.rel);
    const n = { all: st.children.length, custom: st.children.filter(custom).length };
    n.std = n.all - n.custom;
    const list = st.children.filter((c) => (st.kind === 'all' || (st.kind === 'custom') === custom(c)) && (!fq || `${c.rel} ${c.obj}`.toLowerCase().includes(fq) || st.openSub === c.rel));
    g('kids').innerHTML = `<div class="pkf qb-kinds">${[['all', 'All'], ['custom', 'Custom'], ['std', 'Standard']].map(([k, l]) => `<button class="qb-kind${st.kind === k ? ' on' : ''}" data-kind="${k}">${l} <span class="muted">${n[k]}</span></button>`).join('')}</div>
      ${list.length ? '' : '<span class="muted mini">No related list matches</span>'}${list.map((c) => `<div><button class="qb-rel${st.subs.has(c.rel) ? ' on' : ''}" data-child="${esc(c.rel)}">${st.openSub === c.rel ? '▾' : '▸'} ${esc(c.rel)} <small class="muted">${esc(c.obj)}${st.subs.get(c.rel)?.length ? ` · ${st.subs.get(c.rel).length} field(s)` : ''}</small></button>
      ${st.openSub === c.rel && c.fields ? `<div class="qb-sub">${c.fields.map((f) => `<label class="qb-row"><input type="checkbox" data-subf="${esc(c.rel)}" value="${esc(f.name)}" ${st.subs.get(c.rel)?.includes(f.name) ? 'checked' : ''}><span class="qb-l">${esc(f.label)}<small class="muted">${esc(f.name)}</small></span>${tag(f.type)}</label>`).join('')}</div>` : ''}</div>`).join('')}`;
  }
  function drawPicked() {
    drawTabs();
    g('pcount').textContent = st.picked.length ? String(st.picked.length) : '';
    g('picked').innerHTML = (st.picked.map((n, i) => `<div class="qb-pick"><span>${esc(byName(n)?.label || n)}<small class="muted">${esc(n)}</small></span>
        <button class="btn sm ghost" data-mv="${i}|-1" ${i ? '' : 'disabled'} aria-label="Move up">↑</button><button class="btn sm ghost" data-mv="${i}|1" ${i < st.picked.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button><button class="btn sm ghost" data-rm="${esc(n)}" aria-label="Remove ${esc(n)}">✕</button></div>`).join('')
      + [...st.subs].filter(([, f]) => f.length).map(([rel, f]) => `<div class="qb-pick qb-subpick"><span>↳ ${esc(rel)}<small class="muted">${esc(f.join(', '))}</small></span><button class="btn sm ghost" data-rmsub="${esc(rel)}" aria-label="Remove ${esc(rel)}">✕</button></div>`).join(''))
      || '<span class="muted mini">Tick fields on the left</span>';
  }
  // One value control per field type: picklist values, True/False, numbers, dates with quick picks.
  function valueControl(c, i, f) {
    const t = f?.type || 'string';
    if (/null/.test(c.op) || !c.field) return '';
    const attr = `data-ci="${i}" data-k="value"`;
    const multi = /^(in|nin|includes|excludes)$/.test(c.op);
    if (t === 'boolean') return `<select class="input sm" ${attr}>${['true', 'false'].map((v) => `<option value="${v}"${c.value === v ? ' selected' : ''}>${v === 'true' ? 'True' : 'False'}</option>`).join('')}</select>`;
    if (f?.pick?.length) {
      if (!multi) return `<select class="input sm" ${attr}><option value="">Pick a value…</option>${f.pick.map((v) => `<option${c.value === v ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
      const on = new Set(String(c.value || '').split(',').map((x) => x.trim()));
      return `<div class="qb-multi">${f.pick.map((v) => `<label class="chk mini"><input type="checkbox" data-mval="${i}" value="${esc(v)}" ${on.has(v) ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div>`;
    }
    if (t === 'date' || t === 'datetime') {
      const sel = c.dsel || 'DATE';
      return `<select class="input sm" data-ci="${i}" data-k="dsel"><option value="DATE"${sel === 'DATE' ? ' selected' : ''}>📅 A date…</option>
        <optgroup label="Relative">${DATE_LITERALS.map((d) => `<option value="${d}"${sel === d ? ' selected' : ''}>${d.replace(/_/g, ' ').toLowerCase()}</option>`).join('')}</optgroup>
        <optgroup label="Last / next N">${DATE_N.map((d) => `<option value="${d}"${sel === d ? ' selected' : ''}>${d.replace(/_N_/, ' N ').replace(/_/g, ' ').toLowerCase()}</option>`).join('')}</optgroup></select>
        ${sel === 'DATE' ? `<input class="input sm" type="date" data-ci="${i}" data-k="dval" value="${esc(c.dval || '')}">` : DATE_N.includes(sel) ? `<input class="input sm" type="number" min="1" data-ci="${i}" data-k="n" value="${esc(c.n || 30)}" style="width:70px" title="N">` : ''}`;
    }
    if (/^(int|double|currency|percent|long)$/.test(t) && !multi) return `<input class="input sm" type="number" step="any" ${attr} value="${esc(c.value)}" placeholder="Number">`;
    const ph = t === 'id' || t === 'reference' ? (multi ? 'Ids: 001…, 001…' : 'Record Id 001…') : multi ? 'a, b, c' : 'Value';
    return `<input class="input sm" ${attr} value="${esc(c.value)}" placeholder="${ph}">`;
  }
  // Date controls -> the condition's value (a date, a literal, or LAST_N_DAYS:30).
  const dateValue = (c) => (c.dsel && c.dsel !== 'DATE' ? (DATE_N.includes(c.dsel) ? `${c.dsel}:${c.n || 30}` : c.dsel) : c.dval || '');

  function drawConds() {
    const opts = (sel) => allFields().filter((f) => f.filterable !== false).map((f) => `<option value="${esc(f.name)}"${f.name === sel ? ' selected' : ''}>${esc(f.label)}</option>`).join('');
    g('conds').innerHTML = st.conds.map((c, i) => {
      const f = byName(c.field);
      return `<div class="qb-cond"><b class="muted">${i + 1}</b>
      <select class="input sm" data-ci="${i}" data-k="field"><option value="">Field…</option>${opts(c.field)}</select>
      <select class="input sm" data-ci="${i}" data-k="op">${opsFor(f?.type).map(([k, v]) => `<option value="${k}"${k === c.op ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>
      <span class="qb-val">${valueControl(c, i, f)}</span>
      <button class="btn sm ghost" data-cdel="${i}" aria-label="Remove condition ${i + 1}">✕</button></div>`;
    }).join('');
    const ob = g('ob').value;
    g('ob').innerHTML = `<option value="">Order by…</option>${allFields().filter((f) => f.sortable !== false).map((f) => `<option value="${esc(f.name)}"${f.name === ob ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}`;
  }
  function draw() { drawFields(); drawKids(); drawPicked(); drawConds(); preview(); }

  function soql() {
    const conds = st.conds.map((c) => ({ ...c, type: byName(c.field)?.type || 'string' }));
    return buildSoql({ object: st.object, fields: st.picked, subs: [...st.subs].map(([rel, fields]) => ({ rel, fields })), count: g('count').checked, conds, logic: g('logic').value, orderBy: g('ob').value, dir: g('dir').value, nulls: g('nulls').value, limit: g('count').checked ? '' : g('lim').value });
  }
  function preview() {
    try { const q = soql(); g('pv').innerHTML = color(q); g('pv').dataset.soql = q; g('err').innerHTML = ''; return true; } catch (e) { g('pv').innerHTML = ''; g('pv').dataset.soql = ''; g('err').innerHTML = `<div class="card warn">${esc(e.message)}</div>`; return false; }
  }

  g('obj').addEventListener('change', () => setObject(g('obj').value.trim()));
  g('fq').addEventListener('input', drawFields);
  body.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.subf) { const l = st.subs.get(t.dataset.subf) || []; st.subs.set(t.dataset.subf, t.checked ? [...l, t.value] : l.filter((x) => x !== t.value)); drawFields(); drawPicked(); preview(); return; }
    if (t.closest('[data-q="fields"]') && t.type === 'checkbox') { st.picked = t.checked ? [...st.picked, t.value] : st.picked.filter((x) => x !== t.value); drawPicked(); drawConds(); preview(); return; }
    if (t.dataset.q === 'selonly') drawFields();
    if (t.dataset.mval) { const c = st.conds[t.dataset.mval]; const on = body.querySelectorAll(`[data-mval="${t.dataset.mval}"]:checked`); c.value = [...on].map((x) => x.value).join(', '); preview(); return; }
    if (t.dataset.ci) {
      const c = st.conds[t.dataset.ci];
      c[t.dataset.k] = t.value;
      if (t.dataset.k === 'field') { const f = byName(t.value); c.op = opsFor(f?.type)[0][0]; c.value = f?.type === 'boolean' ? 'true' : ''; c.dsel = 'DATE'; c.dval = ''; }
      if (['dsel', 'dval', 'n'].includes(t.dataset.k)) c.value = dateValue(c);
      if (t.dataset.k === 'op' && /^(in|nin|includes|excludes)$/.test(t.value) !== /,/.test(c.value)) { /* keep what was typed */ }
      if (t.dataset.k !== 'value' && t.dataset.k !== 'dval' && t.dataset.k !== 'n') drawConds();
      preview();
    }
    if (['ob', 'dir', 'nulls', 'lim', 'logic', 'count'].includes(t.dataset.q)) preview();
  });
  body.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (k === 'value') { st.conds[e.target.dataset.ci].value = e.target.value; preview(); }
    if (k === 'n' || k === 'dval') { const c = st.conds[e.target.dataset.ci]; c[k] = e.target.value; c.value = dateValue(c); preview(); }
    if (['lim', 'logic'].includes(e.target.dataset.q)) preview();
  });
  body.addEventListener('click', async (e) => {
    const tb = e.target.closest('[data-qtab],[data-kind]');
    if (tb) { if (tb.dataset.qtab) { st.tab = tb.dataset.qtab; g('fq').value = ''; } else st.kind = tb.dataset.kind; drawFields(); return; }
    const t = e.target.closest('button'); if (!t) return;
    try {
      if (t.dataset.rel) await expand(st.fields.find((f) => f.name === t.dataset.rel).rel);
      if (t.dataset.child) await openChild(t.dataset.child);
    } catch (er) { g('err').innerHTML = errorBox(er); }
    if (t.dataset.cdel) { st.conds.splice(Number(t.dataset.cdel), 1); drawConds(); preview(); }
    if (t.dataset.rm) { st.picked = st.picked.filter((x) => x !== t.dataset.rm); drawFields(); drawPicked(); preview(); }
    if (t.dataset.rmsub) { st.subs.delete(t.dataset.rmsub); drawFields(); drawPicked(); preview(); }
    if (t.dataset.mv) { const [i, d] = t.dataset.mv.split('|').map(Number); [st.picked[i], st.picked[i + d]] = [st.picked[i + d], st.picked[i]]; drawPicked(); preview(); }
    const q = t.dataset.q;
    if (q === 'addc') { st.conds.push({ field: '', op: 'eq', value: '', dsel: 'DATE' }); drawConds(); preview(); }
    if (q === 'all' || q === 'none') { body.querySelectorAll('[data-q="fields"] input[type=checkbox]').forEach((i) => { const on = st.picked.includes(i.value); if (q === 'all' && !on) st.picked.push(i.value); if (q === 'none' && on) st.picked = st.picked.filter((x) => x !== i.value); }); draw(); }
    if (q === 'copy' && preview()) copyText(g('pv').dataset.soql);
    if ((q === 'use' || q === 'run') && preview()) { onUse(g('pv').dataset.soql, q === 'run'); body.closest('.modal')?.remove(); }
  });
  if (pre?.object || start) setObject(pre?.object || start, pre?.fields);
}
