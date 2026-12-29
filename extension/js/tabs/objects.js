import { $, esc, spinner, errorBox, empty, table, toCSV, download, copyText, stamp, debounce } from '../util.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let objects = [];
  let fields = [];
  let current = null;

  root.innerHTML = `
    <div class="pane-head"><h2>🗂️ Object & Field Explorer</h2><p class="sub">Find API names, types, picklist values and relationships. Export a field list for documentation.</p></div>
    <div class="split">
      <div class="side">
        <input class="input" placeholder="Search objects…" data-el="osearch">
        <label class="chk"><input type="checkbox" data-el="custom"> Custom only</label>
        <div class="olist" data-el="olist">${spinner()}</div>
      </div>
      <div class="main-col" data-el="detail">${empty('Pick an object on the left.')}</div>
    </div>`;
  const olist = $('[data-el="olist"]', root);
  const osearch = $('[data-el="osearch"]', root);
  const custom = $('[data-el="custom"]', root);
  const detail = $('[data-el="detail"]', root);

  async function loadObjects() {
    try {
      const g = await conn.describeGlobal();
      objects = g.sobjects.filter((o) => o.queryable).sort((a, b) => a.label.localeCompare(b.label));
      drawObjects();
    } catch (e) { olist.innerHTML = errorBox(e); }
  }

  function drawObjects() {
    const q = osearch.value.toLowerCase();
    const list = objects.filter((o) => (!custom.checked || o.custom) && (!q || o.name.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)));
    olist.innerHTML = list.slice(0, 500).map((o) => `<div class="oitem ${current === o.name ? 'sel' : ''}" data-obj="${esc(o.name)}"><b>${esc(o.label)}</b><small>${esc(o.name)}${o.keyPrefix ? ' · ' + esc(o.keyPrefix) : ''}</small></div>`).join('') || empty('No match');
  }

  function typeText(f) {
    if (f.type === 'reference') return `Lookup(${(f.referenceTo || []).join(', ')})${f.relationshipName ? ' · ' + f.relationshipName : ''}`;
    if (['string', 'textarea', 'url', 'email', 'phone', 'encryptedstring'].includes(f.type)) return `${f.type}(${f.length})`;
    if (['double', 'currency', 'percent'].includes(f.type)) return `${f.type}(${f.precision}, ${f.scale})`;
    if (f.calculated) return `${f.type} (formula)`;
    return f.type;
  }
  const required = (f) => !f.nillable && f.createable && !f.defaultedOnCreate && f.type !== 'boolean';
  const picks = (f) => (f.picklistValues || []).filter((p) => p.active).map((p) => p.value);

  async function openObject(name) {
    current = name;
    drawObjects();
    detail.innerHTML = spinner(`Describing ${name}…`);
    try {
      const d = await conn.describe(name);
      fields = d.fields.slice().sort((a, b) => a.label.localeCompare(b.label));
      const rts = (d.recordTypeInfos || []).filter((r) => !r.master);
      detail.innerHTML = `
        <div class="detail-head"><div><h3>${esc(d.label)} <code>${esc(d.name)}</code></h3>
          <div class="meta">${fields.length} fields · key prefix ${esc(d.keyPrefix || '—')} · ${d.custom ? 'Custom' : 'Standard'} object${rts.length ? ' · ' + rts.length + ' record types' : ''}</div></div>
          <div class="actions">
            <button class="btn sm" data-a="soql">🔍 Query in SOQL</button>
            <button class="btn sm" data-a="copy">Copy API names</button>
            <button class="btn sm" data-a="csv">⬇ Fields CSV</button>
            <a class="btn sm" target="_blank" rel="noopener" href="${esc(conn.lightningUrl)}/lightning/setup/ObjectManager/${esc(d.name)}/FieldsAndRelationships/view">Object Manager ↗</a>
          </div></div>
        <input class="input" placeholder="Filter fields…" data-el="fsearch">
        <div data-el="ftable"></div>
        ${rts.length ? `<h4>Record types</h4>${table([{ key: 'name', label: 'Name' }, { key: 'developerName', label: 'API Name' }, { key: 'recordTypeId', label: 'Id' }, { key: 'active', label: 'Active' }], rts)}` : ''}
        ${(d.childRelationships || []).filter((c) => c.relationshipName).length ? `<h4>Child relationships</h4>${table([{ key: 'relationshipName', label: 'Relationship (subquery)' }, { key: 'childSObject', label: 'Child object' }, { key: 'field', label: 'Field' }, { key: 'cascadeDelete', label: 'Cascade delete' }], d.childRelationships.filter((c) => c.relationshipName), { maxRows: 300 })}` : ''}`;
      const fs = $('[data-el="fsearch"]', detail);
      const drawFields = () => {
        const q = fs.value.toLowerCase();
        const list = fields.filter((f) => !q || f.name.toLowerCase().includes(q) || f.label.toLowerCase().includes(q) || f.type.includes(q));
        $('[data-el="ftable"]', detail).innerHTML = table([
          { key: 'label', label: 'Label', cls: 'nowrap' },
          { key: 'name', label: 'API Name', cls: 'nowrap', render: (f) => `<code class="copyable" title="Click to copy">${esc(f.name)}</code>${f.custom ? ` <button class="btn sm ghost" data-wu="${esc(f.name)}" title="Where is this field used?">🔗</button>` : ''}` },
          { key: 'type', label: 'Type', cls: 'nowrap', render: (f) => esc(typeText(f)) },
          { key: 'r', label: 'Req', render: (f) => (required(f) ? '✔' : '') },
          { key: 'custom', label: 'Custom', render: (f) => (f.custom ? '✔' : '') },
          { key: 'x', label: 'Unique / Ext Id', render: (f) => [f.unique ? 'Unique' : '', f.externalId ? 'ExtId' : ''].filter(Boolean).join(', ') },
          { key: 'p', label: 'Picklist values', render: (f) => { const p = picks(f); return p.length ? `<span title="${esc(p.join('\n'))}">${esc(p.slice(0, 5).join(', '))}${p.length > 5 ? ` … (+${p.length - 5})` : ''}</span>` : ''; } },
          { key: 'inlineHelpText', label: 'Help text', render: (f) => esc(f.inlineHelpText || '') },
        ], list, { maxRows: 1500 });
      };
      fs.addEventListener('input', debounce(drawFields, 150));
      drawFields();
    } catch (e) { detail.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => {
    const o = e.target.closest('[data-obj]');
    if (o) { openObject(o.dataset.obj); return; }
    const wu = e.target.closest('[data-wu]');
    if (wu) { ctx.go('whereused', { kind: 'field', name: `${current}.${wu.dataset.wu}` }); return; }
    const c = e.target.closest('code.copyable');
    if (c) { copyText(c.textContent); return; }
    const a = e.target.closest('[data-a]');
    if (!a || !current) return;
    if (a.dataset.a === 'soql') {
      const names = fields.filter((f) => !['address', 'location'].includes(f.type)).map((f) => f.name).slice(0, 150);
      ctx.go('soql', { query: `SELECT ${names.join(', ')}\nFROM ${current}\nORDER BY CreatedDate DESC\nLIMIT 50`.replace('ORDER BY CreatedDate DESC\n', names.includes('CreatedDate') ? 'ORDER BY CreatedDate DESC\n' : ''), isTooling: false });
    }
    if (a.dataset.a === 'copy') copyText(fields.map((f) => f.name).join('\n'));
    if (a.dataset.a === 'csv') {
      download(`${current}_fields_${stamp()}.csv`, toCSV([
        { key: 'label', label: 'Label' }, { key: 'name', label: 'API Name' }, { label: 'Type', csv: typeText },
        { label: 'Required', csv: (f) => (required(f) ? 'Yes' : '') }, { label: 'Custom', csv: (f) => (f.custom ? 'Yes' : '') },
        { label: 'Unique', csv: (f) => (f.unique ? 'Yes' : '') }, { label: 'External Id', csv: (f) => (f.externalId ? 'Yes' : '') },
        { label: 'Picklist Values', csv: (f) => picks(f).join('; ') }, { key: 'inlineHelpText', label: 'Help Text' },
        { label: 'Formula', csv: (f) => f.calculatedFormula || '' },
      ], fields));
    }
  });
  osearch.addEventListener('input', debounce(drawObjects, 150));
  custom.addEventListener('change', drawObjects);
  loadObjects();
  return { receive({ arg, object } = {}) { const o = object || (/^obj:[A-Za-z]\w*$/.test(arg || '') ? arg.slice(4) : ''); if (o) openObject(o); } };
}
