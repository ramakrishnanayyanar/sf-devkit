import { $, esc, spinner, errorBox, table, toCSV, download, stamp } from '../util.js';

const MODEL = { Private: '🔒 Private', Read: '👁 Public Read Only', ReadWrite: '✏️ Public Read/Write', ReadWriteTransfer: '✏️ Read/Write/Transfer', ControlledByParent: '⤴ Controlled by Parent', FullAccess: '✏️ Full Access', ControlledByCampaign: '⤴ Controlled by Campaign', ControlledByLeadOrContact: '⤴ Controlled by Lead or Contact', None: '—' };

/** {Account: {criteria: 2, owner: 1}} from listMetadata results ("Account.Rule_Name"). */
export function countRules(list) {
  const out = {};
  for (const r of list) {
    const o = String(r.fullName).split('.')[0];
    const k = /Criteria/.test(r.type) ? 'criteria' : /Owner/.test(r.type) ? 'owner' : 'territory';
    out[o] = out[o] || { criteria: 0, owner: 0, territory: 0 };
    out[o][k]++;
  }
  return out;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🤝 Sharing Settings</h2>
      <p class="sub">Organization-wide defaults (who sees records by default, inside and outside the company) and how many sharing rules each object has. Objects that are wide open to everyone are listed first.</p></div>
    <div class="toolbar"><input class="input" data-el="q" placeholder="Filter objects…"><label class="chk"><input type="checkbox" data-el="custom"> Custom objects only</label>
      <span class="grow"></span><button class="btn" data-a="csv">⬇ CSV</button></div>
    <div data-el="out">${spinner('Loading sharing settings…')}</div>`;
  const out = $('[data-el="out"]', root);

  async function load() {
    try {
      const [ents, rules] = await Promise.all([
        conn.query('SELECT QualifiedApiName, Label, InternalSharingModel, ExternalSharingModel, IsCustomSetting FROM EntityDefinition WHERE IsCustomizable = true AND IsCustomSetting = false', { max: 5000 }),
        conn.listMetadata(['SharingCriteriaRule', 'SharingOwnerRule']).catch(() => []),
      ]);
      const n = countRules(rules);
      const open = (m) => /ReadWrite|FullAccess/.test(m) ? 0 : m === 'Read' ? 1 : 2;
      rows = ents.records.filter((e) => e.InternalSharingModel && e.InternalSharingModel !== 'None')
        .map((e) => ({ object: e.QualifiedApiName, label: e.Label, internal: e.InternalSharingModel, external: e.ExternalSharingModel, criteria: n[e.QualifiedApiName]?.criteria || 0, owner: n[e.QualifiedApiName]?.owner || 0 }))
        .sort((a, b) => open(a.internal) - open(b.internal) || a.label.localeCompare(b.label));
      draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const shown = () => {
    const f = $('[data-el="q"]', root).value.toLowerCase();
    const c = $('[data-el="custom"]', root).checked;
    return rows.filter((r) => (!f || `${r.object} ${r.label}`.toLowerCase().includes(f)) && (!c || r.object.endsWith('__c')));
  };
  function draw() {
    out.innerHTML = table([
      { key: 'label', label: 'Object', render: (r) => `<b>${esc(r.label)}</b> <span class="muted mini">${esc(r.object)}</span>` },
      { key: 'internal', label: 'Default internal access', render: (r) => esc(MODEL[r.internal] || r.internal) },
      { key: 'external', label: 'Default external access', render: (r) => esc(MODEL[r.external] || r.external || '—') },
      { key: 'criteria', label: 'Criteria rules' }, { key: 'owner', label: 'Owner rules' },
      { key: 'go', label: '', render: (r) => `<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(conn.baseUrl)}/lightning/setup/SecuritySharing/home">Open ↗</a>` },
    ], shown(), { maxRows: 5000 });
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="custom"]')) draw(); });
  root.addEventListener('click', (e) => { if (e.target.closest('[data-a="csv"]')) download(`sharing-${stamp()}.csv`, toCSV(['object', 'label', 'internal', 'external', 'criteria', 'owner'], shown())); });
  load();
}
