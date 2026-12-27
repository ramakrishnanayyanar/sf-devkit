import { $, esc, spinner, errorBox, toast, modal, table } from '../util.js';
import { highlightFormula, checkFormula, formulaSuggest, formatFormula, lineCol, FUNCTIONS, substituteRefs } from '../formula.js';
import { formulaValues } from '../fxvalues.js';
import { attachSuggest } from '../suggest.js';
import { formulaEvalApex, formulaEvalResult, fieldsPackage } from '../fieldgen.js';
import { deployFiles } from '../automation.js';

// describe() field type of a formula -> the return type Field Creator and FormulaEval use.
const RTYPE = { double: 'Number', int: 'Number', currency: 'Currency', percent: 'Percent', boolean: 'Checkbox', date: 'Date', datetime: 'DateTime', string: 'Text' };

export function mount(root, ctx) {
  const { conn } = ctx;
  let desc = null;
  let objects = [];
  let current = null; // {field, original}
  const related = {};
  root.innerHTML = `
    <div class="pane-head"><h2>🧮 Formula Editor</h2><p class="sub">Edit formula fields with colours, suggestions for fields and functions (type, or press Ctrl+Space), and checks as you type: brackets, quotes, unknown fields and functions, and the number of arguments. ▶ Run shows the real result on a record, ✔ Check asks Salesforce. Save writes the formula back to the field, or create a new formula field from the scratch pad.</p></div>
    <div class="toolbar">
      <input class="input" list="fx-objs" data-el="obj" placeholder="Object, e.g. Opportunity" style="width:220px"><datalist id="fx-objs"></datalist>
      <select class="input" data-el="field"><option value="">Choose an object first</option></select>
      <input class="input sm" data-el="rid" placeholder="Record Id to preview values…" style="width:210px" title="Shows the formula with that record's values while you type">
      <span class="grow"></span>
      <button class="btn sm" data-a="format" title="One argument per line">⇥ Format</button>
      <button class="btn sm" data-a="reset" title="Back to the saved formula">↺ Reset</button>
      <button class="btn sm" data-a="help">ƒ Functions</button>
      <button class="btn primary sm" data-a="save" disabled title="Pick a formula field to save to">💾 Save to field</button>
      <button class="btn primary sm" data-a="newfield" hidden title="Open Field Creator with this formula">➕ Create as new field…</button>
    </div>
    <div class="toolbar fx-run">
      <label class="mini">Returns <select class="input sm" data-el="rtype"><option>Text</option><option>Number</option><option>Currency</option><option>Percent</option><option>Checkbox</option><option>Date</option><option>DateTime</option></select></label>
      <button class="btn sm" data-a="run" title="Run the formula on the record above (or the last modified one) with Salesforce's FormulaEval">▶ Run on a record</button>
      <button class="btn sm" data-a="sfcheck" title="Salesforce compiles the formula (validate only, nothing changes)">✔ Check with Salesforce</button>
      <button class="btn sm" data-a="vrtest" title="Runs every validation rule of the object on the record above (or the last modified one) and says which would block a save">⛔ Test validation rules</button>
      <span data-el="runout" class="mini"></span>
    </div>
    <div class="ced fx-ed"><pre class="ced-gut" aria-hidden="true"></pre><div class="ced-area"><pre class="ced-hl" aria-hidden="true"><code></code></pre><textarea class="ced-ta" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" data-el="ta" placeholder="IF(ISBLANK(Amount), 0, Amount * 0.1)"></textarea></div></div>
    <div class="fx-status" data-el="status"></div>
    <div data-el="info" class="muted"></div>
    <div data-el="pv"></div><div data-el="vr"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // ⛔ Validation rule tester: each rule's error condition run on one record with FormulaEval. true = the rule blocks the save.
  async function testRules() {
    const box = el('vr');
    if (!desc) { toast('Pick an object first', 'info'); return; }
    const rid = el('rid').value.trim();
    box.innerHTML = spinner(`Reading the validation rules of ${desc.name}…`);
    try {
      const rules = (await conn.query(`SELECT Id, ValidationName, Active, ErrorMessage, ErrorDisplayField FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${desc.name}' ORDER BY ValidationName`, { tooling: true })).records;
      if (!rules.length) { box.innerHTML = `<div class="note">${esc(desc.name)} has no validation rules.</div>`; return; }
      const rows = []; let recId = rid;
      for (const [i, r] of rules.entries()) {
        box.innerHTML = spinner(`Testing ${i + 1} of ${rules.length}: ${r.ValidationName}`);
        const f = ((await conn.tooling(`/sobjects/ValidationRule/${r.Id}`)).Metadata || {}).errorConditionFormula || '';
        let res;
        if (/\b(ISCHANGED|PRIORVALUE|ISNEW|ISCLONE)\s*\(|\$(User|Profile|UserRole|Permission|Setup|Organization|Label|CustomMetadata)\b/i.test(f)) res = { kind: 'skip', text: 'Uses ISCHANGED / PRIORVALUE / ISNEW or $User-type values, which only exist during a real save: test it with 🧪 Test run in Data Import or by saving in a sandbox.' };
        else {
          const x = formulaEvalResult(await conn.executeAnonymous(formulaEvalApex(desc.name, 'Checkbox', f, recId)));
          if (x.ok) { recId = recId || x.id; res = String(x.value) === 'true' ? { kind: 'block', text: r.ErrorMessage } : { kind: 'pass', text: '' }; } else res = { kind: 'skip', text: x.error };
        }
        rows.push({ ...r, f, ...res });
      }
      const n = (k) => rows.filter((x) => x.kind === k).length;
      box.innerHTML = `<h3>⛔ Validation rules on ${esc(recId || 'the last modified record')}</h3>
        <div class="cards small"><div class="card ${n('block') ? 'bad' : 'ok'}"><div class="v">${n('block')}</div><div class="l">would block a save</div></div><div class="card ok"><div class="v">${n('pass')}</div><div class="l">pass</div></div><div class="card"><div class="v">${n('skip')}</div><div class="l">can't be tested here</div></div></div>
        ${table([{ key: 'kind', label: 'Result', render: (x) => ({ block: '⛔ Blocks', pass: '✅ Passes', skip: '⚪ Not tested' })[x.kind] },
          { key: 'ValidationName', label: 'Rule', render: (x) => `<b>${esc(x.ValidationName)}</b>${x.Active ? '' : ' <span class="badge muted">inactive</span>'}<details><summary class="mini">formula</summary><pre class="log mini" style="white-space:pre-wrap">${esc(x.f)}</pre></details>` },
          { key: 'text', label: 'Message / why', render: (x) => esc(x.text || '') + (x.kind === 'block' && x.ErrorDisplayField ? ` <span class="muted mini">(on ${esc(x.ErrorDisplayField)})</span>` : '') },
          { key: 'e', label: '', render: (x) => `<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(conn.lightningUrl)}/lightning/setup/ObjectManager/${esc(desc.name)}/ValidationRules/${esc(x.Id)}/view">↗</a>` }],
        rows, { rowAttrs: (x) => (x.kind === 'block' ? 'class="row-bad"' : '') })}
        <div class="note">Rules are run on the record as it is saved now (inactive ones too), with Salesforce's own formula engine; nothing is changed.</div>`;
    } catch (e) { box.innerHTML = errorBox(e); }
  }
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
      // Scratch pad first: an object without formula fields can still be used to write and test one.
      el('field').innerHTML = '<option value="__scratch">✳ Scratch pad: write and test a new formula</option>'
        + (fx.length ? `<optgroup label="${fx.length} formula field${fx.length > 1 ? 's' : ''} on ${esc(o.name)}">${fx.map((f) => `<option value="${esc(f.name)}">${esc(f.label)} (${esc(f.name)} · ${esc(f.type)})</option>`).join('')}</optgroup>` : '<option disabled>No custom formula fields on this object</option>');
      el('field').dispatchEvent(new Event('change'));
    } catch (e) { el('field').innerHTML = '<option value="">Error</option>'; el('status').innerHTML = errorBox(e); }
  });

  el('field').addEventListener('change', () => {
    const name = el('field').value;
    el('runout').innerHTML = '';
    if (name === '__scratch' || !name) {
      current = null;
      el('info').textContent = name ? 'Scratch pad: checks, suggestions, ▶ Run and ✔ Check work. To keep it, use ➕ Create as new field.' : '';
      $('[data-a="save"]', root).hidden = !!name; $('[data-a="newfield"]', root).hidden = !name; el('rtype').disabled = false;
      update(); return;
    }
    $('[data-a="save"]', root).hidden = false; $('[data-a="newfield"]', root).hidden = true;
    const f = desc.fields.find((x) => x.name === name);
    current = { field: f, original: f.calculatedFormula };
    el('rtype').value = RTYPE[f.type] || 'Text'; el('rtype').disabled = true;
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

  // ▶ Run: Salesforce's FormulaEval on one record. ✔ Check: a validate-only deploy of the formula as a throwaway field.
  async function runSf(a) {
    const out = el('runout');
    if (!desc) { toast('Pick the object first', 'info'); return; }
    if (!ta.value.trim()) { out.innerHTML = '<span class="muted">Write a formula first.</span>'; return; }
    const btn = $(`[data-a="${a}"]`, root); btn.disabled = true;
    try {
      if (a === 'run') {
        out.innerHTML = '<span class="muted">⏳ Running…</span>';
        const r = formulaEvalResult(await conn.executeAnonymous(formulaEvalApex(desc.name, el('rtype').value, ta.value, el('rid').value.trim())));
        out.innerHTML = r.ok ? `<span class="ok-n">✅ Result on <a href="${esc(conn.baseUrl)}/${esc(r.id)}" target="_blank" rel="noopener">${esc(r.id)}</a>: <b>${esc(r.value === 'null' ? '(blank)' : r.value)}</b></span>` : `<span class="err-n">❌ ${esc(r.error)}</span>`;
        if (r.ok && !el('rid').value.trim()) { el('rid').value = r.id; el('rid').dispatchEvent(new Event('change')); }
      } else {
        out.innerHTML = '<span class="muted">⏳ Salesforce is checking…</span>';
        const name = 'SFDK_Formula_Check__c';
        const res = await deployFiles(conn, fieldsPackage([desc.name], [{ Label: 'SFDK Formula Check', ApiName: name, Type: 'Formula', ReturnType: el('rtype').value, Formula: ta.value, Decimals: '2' }], conn.apiVersion), { checkOnly: true, name: 'formula-check.zip' });
        const p = res.failures.get(`${desc.name}.${name}`);
        out.innerHTML = p ? `<span class="err-n">❌ ${esc(p)}</span>` : /^Succeeded/.test(res.status) ? `<span class="ok-n">✅ Salesforce accepts this formula (returns ${esc(el('rtype').value)}).</span>` : `<span class="err-n">⚠ ${esc(res.status)}: ${esc([...res.failures.values()].join('; '))}</span>`;
      }
    } catch (e) { out.innerHTML = `<span class="err-n">❌ ${esc(e.message)}</span>`; }
    finally { btn.disabled = false; }
  }

  root.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) { e.preventDefault(); ta.focus(); ta.selectionStart = ta.selectionEnd = +g.dataset.goto; return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'format') { ta.value = formatFormula(ta.value); update(); }
    if (a === 'reset' && current) { ta.value = current.original; update(); }
    if (a === 'save') doSave();
    if (a === 'newfield') { if (!desc) { toast('Pick the object first', 'info'); return; } ctx.go('fieldcreator', { object: desc.name, formula: ta.value, returnType: el('rtype').value }); }
    if (a === 'run' || a === 'sfcheck') runSf(a);
    if (a === 'vrtest') testRules();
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
