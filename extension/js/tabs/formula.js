import { $, esc, spinner, errorBox, toast, modal } from '../util.js';
import { highlightFormula, checkFormula, formulaSuggest, formatFormula, lineCol, FUNCTIONS, substituteRefs } from '../formula.js';
import { formulaValues } from '../fxvalues.js';
import { attachSuggest } from '../suggest.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let desc = null;
  let objects = [];
  let current = null; // {field, original}
  const related = {};
  root.innerHTML = `
    <div class="pane-head"><h2>🧮 Formula Editor</h2><p class="sub">Edit formula fields with colours, suggestions for fields and functions (type, or press Ctrl+Space), and checks as you type: brackets, quotes, unknown fields and functions, and the number of arguments. Save writes the formula back to the field.</p></div>
    <div class="toolbar">
      <input class="input" list="fx-objs" data-el="obj" placeholder="Object, e.g. Opportunity" style="width:220px"><datalist id="fx-objs"></datalist>
      <select class="input" data-el="field"><option value="">Choose an object first</option></select>
      <input class="input sm" data-el="rid" placeholder="Record Id to preview values…" style="width:210px" title="Shows the formula with that record's values while you type">
      <span class="grow"></span>
      <button class="btn sm" data-a="format" title="One argument per line">⇥ Format</button>
      <button class="btn sm" data-a="reset" title="Back to the saved formula">↺ Reset</button>
      <button class="btn sm" data-a="help">ƒ Functions</button>
      <button class="btn primary sm" data-a="save" disabled>💾 Save to field</button>
    </div>
    <div class="ced fx-ed"><pre class="ced-gut" aria-hidden="true"></pre><div class="ced-area"><pre class="ced-hl" aria-hidden="true"><code></code></pre><textarea class="ced-ta" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" data-el="ta" placeholder="IF(ISBLANK(Amount), 0, Amount * 0.1)"></textarea></div></div>
    <div class="fx-status" data-el="status"></div>
    <div data-el="info" class="muted"></div>
    <div data-el="pv"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const ta = el('ta');
  const hl = $('.ced-hl code', root);
  const gut = $('.ced-gut', root);

  conn.describeGlobal().then((g) => {
    objects = (g.sobjects || []).filter((o) => o.queryable && o.layoutable !== false && !o.deprecatedAndHidden);
    $('#fx-objs', root).innerHTML = objects.map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch(() => {});

  async function loadRelated(relName) {
    if (related[relName] || !desc) return related[relName] || [];
    const f = desc.fields.find((x) => x.relationshipName === relName);
    const to = f && (f.referenceTo || [])[0];
    if (!to) return [];
    try { related[relName] = (await conn.describe(to)).fields.map((x) => ({ name: x.name, label: x.label, relationshipName: x.relationshipName })); } catch (e) { related[relName] = []; }
    return related[relName];
  }

  const sg = attachSuggest(ta, {
    conn: () => conn,
    provider: async (text, pos) => {
      const m = /([A-Za-z_]\w*)\.\w*$/.exec(text.slice(0, pos));
      if (m && desc && !m[1].startsWith('$')) await loadRelated(m[1]);
      return formulaSuggest(text, pos, { fields: desc ? desc.fields : [], related, globalFields: { $User: ['Id', 'FirstName', 'LastName', 'Email', 'Username', 'ProfileId', 'UserRoleId', 'Department', 'Title'] } });
    },
  });

  el('obj').addEventListener('change', async () => {
    const k = el('obj').value.trim().toLowerCase();
    const o = objects.find((x) => x.name.toLowerCase() === k) || objects.find((x) => x.label.toLowerCase() === k);
    if (!o) { toast('Pick an object from the list', 'info'); return; }
    el('obj').value = o.name;
    if (desc && desc.name === o.name) return;
    el('field').innerHTML = '<option>Loading…</option>';
    try {
      desc = await conn.describe(o.name);
      Object.keys(related).forEach((k2) => delete related[k2]);
      const fx = desc.fields.filter((f) => f.calculated && f.calculatedFormula && f.custom);
      el('field').innerHTML = `<option value="">${fx.length ? `— ${fx.length} formula fields —` : 'No custom formula fields'}</option>`
        + fx.map((f) => `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)} · ${esc(f.type)})</option>`).join('')
        + '<option value="__scratch">✳ Scratch pad (write a new formula, no save)</option>';
      check();
    } catch (e) { el('field').innerHTML = '<option value="">Error</option>'; el('status').innerHTML = errorBox(e); }
  });

  el('field').addEventListener('change', () => {
    const name = el('field').value;
    if (name === '__scratch' || !name) { current = null; el('info').textContent = name ? 'Scratch pad: checks and suggestions work, nothing is saved.' : ''; update(); return; }
    const f = desc.fields.find((x) => x.name === name);
    current = { field: f, original: f.calculatedFormula };
    ta.value = f.calculatedFormula;
    el('info').textContent = `${f.label} · returns ${f.type}${f.type === 'double' || f.type === 'currency' || f.type === 'percent' ? ` (${f.precision}, ${f.scale})` : ''}${f.inlineHelpText ? ` · Help: ${f.inlineHelpText}` : ''}`;
    update();
  });

  function check() {
    const text = ta.value;
    const problems = desc ? checkFormula(text, {
      fields: desc.fields.map((f) => f.name),
      relationships: desc.fields.filter((f) => f.relationshipName).map((f) => f.relationshipName),
    }) : checkFormula(text);
    const lines = text.split('\n').length;
    const errLines = new Set(problems.filter((p) => p.level === 'error').map((p) => lineCol(text, p.i).line));
    gut.innerHTML = Array.from({ length: lines }, (_, i) => (errLines.has(i + 1) ? `<span class="err">${i + 1}</span>` : `${i + 1}`)).join('\n');
    const errs = problems.filter((p) => p.level === 'error');
    el('status').innerHTML = !text.trim() ? '' : problems.length
      ? `<div class="${errs.length ? 'error-box' : 'warn-box'}">${problems.slice(0, 8).map((p) => { const lc = lineCol(text, p.i); return `<div>${p.level === 'error' ? '❌' : '⚠️'} Line ${lc.line}, col ${lc.col}: ${esc(p.msg)} <a href="#" data-goto="${p.i}">go</a></div>`; }).join('')}${problems.length > 8 ? `<div>…and ${problems.length - 8} more</div>` : ''}</div>`
      : `<div class="ok-box">✅ No problems found · ${text.length.toLocaleString()} of 3,900 characters${text.length > 3900 ? ' ⚠️ too long' : ''}</div>`;
    $('[data-a="save"]', root).disabled = !current || !!errs.length || ta.value === current.original;
    return problems;
  }
  function update() {
    hl.innerHTML = highlightFormula(ta.value) + '\n';
    sync(); check();
    clearTimeout(pvT); pvT = setTimeout(preview, 600);
  }
  // Live preview: the formula being edited, with one record's values swapped in.
  let pvRec = null, pvT, pvSeq = 0;
  async function preview() {
    if (!pvRec || !desc || !ta.value.trim()) { el('pv').innerHTML = ''; return; }
    const seq = ++pvSeq;
    const { values, used, unresolved } = await formulaValues(conn, desc.name, pvRec, desc, ta.value);
    if (seq !== pvSeq) return;
    const saved = current && current.field.name in pvRec ? pvRec[current.field.name] : undefined;
    el('pv').innerHTML = `<div class="fx-res"><b>Preview with ${esc(pvRec.Name || pvRec.Id)}</b>${saved !== undefined ? ` · <span class="muted mini">saved formula's result for this record:</span> <b>${esc(saved == null ? '(blank)' : String(saved))}</b>` : ''}
      <pre class="code fx-code">${substituteRefs(ta.value, values).html}</pre>
      <div class="muted mini">${used.map((u) => `<code>${esc(u.ref)}</code> = ${esc(u.value)}`).join(' · ') || 'No field references.'}${unresolved.length ? ` · left as written: ${unresolved.map((x) => `<code>${esc(x)}</code>`).join(' ')}` : ''}</div></div>`;
  }
  el('rid').addEventListener('change', async () => {
    const id = el('rid').value.trim();
    pvRec = null;
    if (!id) { preview(); return; }
    if (!desc) { toast('Pick the object first', 'info'); return; }
    try { pvRec = await conn.rest(`/sobjects/${desc.name}/${id}`); preview(); } catch (e) { el('pv').innerHTML = errorBox(e); }
  });
  function sync() { $('.ced-hl', root).style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`; gut.style.transform = `translateY(${-ta.scrollTop}px)`; }
  ta.addEventListener('input', update);
  ta.addEventListener('scroll', sync);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.defaultPrevented) { e.preventDefault(); ta.setRangeText('    ', ta.selectionStart, ta.selectionEnd, 'end'); update(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (!$('[data-a="save"]', root).disabled) doSave(); }
  });

  async function doSave() {
    if (!current) return;
    const f = current.field;
    const name = conn.org?.Name || conn.host;
    const body = modal('Save formula?', `<p>Update <b>${esc(desc.name)}.${esc(f.name)}</b> in <b>${esc(name)}</b>${conn.isProduction ? ' (<b>PRODUCTION</b>)' : ''}?</p>
      <p class="muted">Salesforce checks the formula when it saves. If there is an error you will see it here and nothing changes.</p>
      <div class="toolbar"><button class="btn primary" data-ok>Save</button><button class="btn" data-close>Cancel</button></div>`, { wide: false });
    body.querySelector('[data-ok]').onclick = async () => {
      body.closest('.modal').remove();
      el('status').innerHTML = spinner('Saving…');
      try {
        const parts = f.name.replace(/__c$/, '').split('__');
        const devName = parts[parts.length - 1];
        const ns = parts.length > 1 ? parts[0] : null;
        const q = await conn.query(`SELECT Id, Metadata FROM CustomField WHERE EntityDefinition.QualifiedApiName = '${desc.name}' AND DeveloperName = '${devName}'${ns ? ` AND NamespacePrefix = '${ns}'` : ''}`, { tooling: true });
        const rec = (q.records || [])[0];
        if (!rec) throw new Error(`Could not find ${f.name} with the Tooling API.`);
        const md = { ...rec.Metadata, formula: ta.value };
        delete md.fullName;
        await conn.tooling(`/sobjects/CustomField/${rec.Id}`, { method: 'PATCH', body: { Metadata: md } });
        current.original = ta.value;
        f.calculatedFormula = ta.value;
        toast('Formula saved', 'ok');
        update();
      } catch (e) { el('status').innerHTML = errorBox(e); }
    };
  }

  root.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) { e.preventDefault(); ta.focus(); ta.selectionStart = ta.selectionEnd = +g.dataset.goto; return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'format') { ta.value = formatFormula(ta.value); update(); }
    if (a === 'reset' && current) { ta.value = current.original; update(); }
    if (a === 'save') doSave();
    if (a === 'help') {
      const list = Object.entries(FUNCTIONS).filter(([, v]) => v[2]).sort((x, y) => x[0].localeCompare(y[0]));
      const b = modal('Formula functions', `<input class="input" placeholder="Filter…" data-el="fq" style="width:100%"><div data-el="fl" class="fx-help">${list.map(([k, v]) => `<div data-k="${esc(k)}"><code>${esc(v[2])}</code></div>`).join('')}</div>`);
      b.querySelector('[data-el="fq"]').addEventListener('input', (ev) => { const q = ev.target.value.toUpperCase(); b.querySelectorAll('[data-k]').forEach((d) => { d.hidden = !d.dataset.k.includes(q); }); });
      b.addEventListener('click', (ev) => { const d = ev.target.closest('[data-k]'); if (!d) return; ta.focus(); ta.setRangeText(`${d.dataset.k}(`, ta.selectionStart, ta.selectionEnd, 'end'); update(); b.closest('.modal').remove(); });
    }
  });
  update();
  return { destroy() { sg.detach(); } };
}
