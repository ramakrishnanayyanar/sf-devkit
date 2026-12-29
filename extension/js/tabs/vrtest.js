// 🛡 Validation Rule Tester: saves a record for real with the changes you type, then Salesforce rolls it all back,
// so you see which validation rules (and triggers, flows, required fields) would block the save. Nothing is kept.
import { $, esc, spinner, errorBox, toast } from '../util.js';
import { dryRunApex, dryRunResult } from './dataimport.js';

/** "Field = value" lines -> [{field, value}]. Blank value = clear the field. Pure. */
export function parseChanges(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const m = /^([A-Za-z]\w*)\s*[=:]\s*(.*)$/.exec(l);
    if (!m) throw new Error(`Write each change as Field = value: "${l.slice(0, 60)}"`);
    return { field: m[1], value: m[2].trim().replace(/^"(.*)"$/, '$1') };
  });
}

/** Typed value for JSON.deserialize into an SObject. Pure. */
export function typed(f, v) {
  if (v === '' || /^null$/i.test(v)) return null;
  if (f.type === 'boolean') return /^(true|1|yes|y)$/i.test(v);
  if (['int', 'double', 'currency', 'percent'].includes(f.type)) { const n = Number(v.replace(/[,\s$€£₹%]/g, '')); if (isNaN(n)) throw new Error(`${f.name} needs a number, not "${v}"`); return n; }
  return v;
}

/** Which rule each save error came from, by its message. errors: 'CODE: message (fields); …' Pure. */
export function matchRules(errorText, rules) {
  return String(errorText || '').split('; ').filter(Boolean).map((e) => {
    const m = /^(\w+): (.*?)(?: \(([^)]*)\))?$/.exec(e) || [null, '', e, ''];
    const rule = m[1] === 'FIELD_CUSTOM_VALIDATION_EXCEPTION' ? rules.find((r) => r.ErrorMessage && m[2].trim() === r.ErrorMessage.trim()) : null;
    return { code: m[1], message: m[2], fields: m[3] || '', rule: rule ? rule.ValidationName : '' };
  });
}

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🛡 Validation Rule Tester</h2>
      <p class="sub">Type a record Id and the changes you want to try. The record is saved for real and then rolled back, so you see exactly which validation rules, required fields, triggers or flows would stop the save. Nothing is kept.</p></div>
    <div class="form-grid">
      <label>Record Id <input class="input" data-el="id" placeholder="001… or paste a record URL"></label>
    </div>
    <label class="muted mini">Changes to try, one per line (leave empty to save the record as it is)</label>
    <textarea class="code" rows="4" data-el="chg" placeholder="StageName = Closed Won&#10;Amount = &#10;CloseDate = 2026-12-31"></textarea>
    <div class="toolbar"><button class="btn primary" data-a="go">▶ Try the save</button><span class="muted mini">Ctrl/⌘+Enter</span></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  async function go() {
    const out = el('out');
    const id = (el('id').value.match(/\b[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?\b/g) || []).filter((x) => /\d/.test(x)).pop(); // works for a pasted record URL too
    if (!id) { toast('Type a record Id', 'info'); return; }
    out.innerHTML = spinner('Finding the object…');
    try {
      const g = await conn.describeGlobal();
      const o = g.sobjects.find((x) => x.keyPrefix && id.startsWith(x.keyPrefix));
      if (!o) throw new Error(`No object has Ids starting with ${id.slice(0, 3)}`);
      const d = await conn.describe(o.name);
      const rec = { attributes: { type: o.name }, Id: id };
      for (const c of parseChanges(el('chg').value)) {
        const f = d.fields.find((x) => x.name.toLowerCase() === c.field.toLowerCase());
        if (!f) throw new Error(`${o.name} has no field ${c.field}`);
        if (!f.updateable) throw new Error(`${f.name} cannot be changed`);
        rec[f.name] = typed(f, c.value);
      }
      out.innerHTML = spinner('Saving and rolling back…');
      const [res, rules] = await Promise.all([
        conn.executeAnonymous(dryRunApex('update', [rec]).apex).then(dryRunResult),
        conn.query(`SELECT ValidationName, Active, ErrorMessage, ErrorDisplayField FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${o.name}'`, { tooling: true }).then((r) => r.records).catch(() => []),
      ]);
      const r = res[0];
      const active = rules.filter((x) => x.Active);
      const hits = r.ok ? [] : matchRules(r.error, rules);
      out.innerHTML = `${r.ok ? `<div class="ok-box">✅ The save would succeed. ${active.length} active validation rule(s) on ${esc(o.name)} all passed. Nothing was kept.</div>`
        : `<div class="error-box">❌ The save would fail. Nothing was kept.</div>
          <table class="tbl"><thead><tr><th>Blocked by</th><th>Message</th><th>Field</th></tr></thead><tbody>${hits.map((h) => `<tr><td>${h.rule ? `🛡 <b>${esc(h.rule)}</b>` : esc(h.code.replace(/_/g, ' ').toLowerCase())}</td><td>${esc(h.message)}</td><td>${esc(h.fields)}</td></tr>`).join('')}</tbody></table>`}
        ${active.length ? `<details class="mini"><summary>${active.length} active validation rule(s) on ${esc(o.name)}</summary><ul>${active.map((x) => `<li>${hits.some((h) => h.rule === x.ValidationName) ? '❌' : '✅'} <b>${esc(x.ValidationName)}</b>: ${esc(x.ErrorMessage || '')}${x.ErrorDisplayField ? ` <span class="muted">(${esc(x.ErrorDisplayField)})</span>` : ''}</li>`).join('')}</ul></details>` : ''}`;
    } catch (e) { out.innerHTML = errorBox(e); }
  }
  $('[data-a="go"]', root).addEventListener('click', go);
  root.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') go(); });
  return { receive({ arg } = {}) { if (arg && /^[a-zA-Z0-9]{15,18}$/.test(arg)) { el('id').value = arg; } } };
}
