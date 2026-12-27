import { $, esc, spinner, errorBox, table, toCSV, download, stamp } from '../util.js';

const MODEL = { Private: '🔒 Private', Read: '👁 Public Read Only', ReadWrite: '✏️ Public Read/Write', ReadWriteTransfer: '✏️ Read/Write/Transfer', ControlledByParent: '⤴ Controlled by Parent', FullAccess: '✏️ Full Access', ControlledByCampaign: '⤴ Controlled by Campaign', ControlledByLeadOrContact: '⤴ Controlled by Lead or Contact', None: '—' };
// Plain words for "who can see a record by default".
const MEANS = { Private: 'Only the owner and people above them in the role hierarchy (plus sharing rules)', Read: 'Everyone can see every record; only the owner can edit', ReadWrite: 'Everyone can see and edit every record', ReadWriteTransfer: 'Everyone can see, edit and transfer every record', FullAccess: 'Everyone can see, edit, transfer and delete every record', ControlledByParent: 'Follows the access to the parent record', ControlledByCampaign: 'Follows the access to the campaign', ControlledByLeadOrContact: 'Follows the access to the lead or contact' };
const OPEN = /ReadWrite|FullAccess/;
// Objects that usually hold customer or business data: wide-open access to them is worth a look.
const SENSITIVE = new Set(['Account', 'Contact', 'Lead', 'Opportunity', 'Case', 'Contract', 'Order', 'Quote', 'Individual', 'Asset', 'CardPaymentMethod', 'PaymentMethod', 'ContactPointAddress', 'ContactPointEmail', 'ContactPointPhone', 'WorkOrder', 'ServiceContract']);
// Platform events, big objects, change events and the like: sharing does not apply to them.
const NOISE = /__(e|b|x|mdt|ChangeEvent)$|ChangeEvent$|Event$|Share$|History$|Feed$/;

/** {Account: {criteria: 2, owner: 1, names: [...]}} from listMetadata results ("Account.Rule_Name"). */
export function countRules(list) {
  const out = {};
  for (const r of list) {
    const [o, ...rest] = String(r.fullName).split('.');
    const k = /Criteria/.test(r.type) ? 'criteria' : /Owner/.test(r.type) ? 'owner' : 'territory';
    out[o] = out[o] || { criteria: 0, owner: 0, territory: 0, names: [] };
    out[o][k]++;
    out[o].names.push({ name: rest.join('.'), kind: k });
  }
  return out;
}

/** What is worth a look about one object's sharing. Pure. -> { level: 'high'|'medium'|'info'|'', notes: [] } */
export function sharingFindings(r, hasExternalUsers) {
  const notes = []; let level = '';
  const bump = (l) => { const rank = { '': 0, info: 1, medium: 2, high: 3 }; if (rank[l] > rank[level]) level = l; };
  if (OPEN.test(r.internal) && SENSITIVE.has(r.object)) { notes.push('Every internal user can edit every record of an object that usually holds customer data.'); bump('high'); }
  else if (OPEN.test(r.internal) && r.object.endsWith('__c')) { notes.push('Every internal user can edit every record.'); bump('medium'); }
  if (hasExternalUsers && r.external && r.external !== 'Private' && !/ControlledBy/.test(r.external) && r.external !== 'None') { notes.push('External (community / portal) users see records by default.'); bump(OPEN.test(r.external) ? 'high' : 'medium'); }
  if ((r.criteria || r.owner) && OPEN.test(r.internal)) { notes.push(`${r.criteria + r.owner} sharing rule(s) add nothing: everyone already has edit access.`); bump('info'); }
  if (r.internal === 'Read' && (r.criteria || r.owner)) notes.push('Sharing rules here can only add edit access (everyone can already read).');
  return { level, notes };
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = []; let hasExternal = false; let view = 'all';
  root.innerHTML = `
    <div class="pane-head"><h2>🤝 Sharing Settings</h2>
      <p class="sub">Organization-wide defaults (who sees records by default, inside and outside the company) and the sharing rules of each object, with what is worth a look first: customer-data objects everyone can edit, records open to external users, and rules that add nothing.</p></div>
    <div data-el="sum"></div>
    <div class="toolbar"><input class="input" data-el="q" placeholder="Filter objects…">
      <span class="seg" data-el="views"></span>
      <label class="chk"><input type="checkbox" data-el="custom"> Custom objects only</label>
      <label class="chk" title="Platform events, big objects, change events, history and share objects: sharing does not apply to them"><input type="checkbox" data-el="noise"> Show events & system objects</label>
      <span class="grow"></span><button class="btn" data-a="csv">⬇ CSV</button></div>
    <div data-el="out">${spinner('Loading sharing settings…')}</div>`;
  const out = $('[data-el="out"]', root);
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function load() {
    try {
      const [ents, rules, net] = await Promise.all([
        conn.query('SELECT QualifiedApiName, Label, InternalSharingModel, ExternalSharingModel, IsCustomSetting FROM EntityDefinition WHERE IsCustomizable = true AND IsCustomSetting = false', { max: 5000 }),
        conn.listMetadata(['SharingCriteriaRule', 'SharingOwnerRule']).catch(() => []),
        conn.query("SELECT COUNT() FROM Network WHERE Status = 'Live'").catch(() => ({ totalSize: 0 })),
      ]);
      hasExternal = net.totalSize > 0;
      const n = countRules(rules);
      rows = ents.records.filter((e) => e.InternalSharingModel && e.InternalSharingModel !== 'None')
        .map((e) => {
          const r = { object: e.QualifiedApiName, label: e.Label, internal: e.InternalSharingModel, external: e.ExternalSharingModel, criteria: n[e.QualifiedApiName]?.criteria || 0, owner: n[e.QualifiedApiName]?.owner || 0, names: n[e.QualifiedApiName]?.names || [] };
          return { ...r, ...sharingFindings(r, hasExternal), noise: NOISE.test(r.object) };
        });
      const rank = { high: 0, medium: 1, info: 2, '': 3 };
      rows.sort((a, b) => rank[a.level] - rank[b.level] || a.label.localeCompare(b.label));
      draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const VIEWS = { all: 'All', look: '⚠ Worth a look', open: '✏️ Public Read/Write', read: '👁 Read only', private: '🔒 Private', parent: '⤴ Parent', rules: 'With rules' };
  const inView = (r) => ({ all: true, look: !!r.level && r.level !== 'info', open: OPEN.test(r.internal), read: r.internal === 'Read', private: r.internal === 'Private', parent: /ControlledBy/.test(r.internal), rules: r.criteria + r.owner > 0 })[view];
  const shown = () => {
    const f = el('q').value.toLowerCase();
    const c = el('custom').checked; const noise = el('noise').checked;
    return rows.filter((r) => (noise || !r.noise) && inView(r) && (!f || `${r.object} ${r.label}`.toLowerCase().includes(f)) && (!c || r.object.endsWith('__c')));
  };
  function draw() {
    const base = rows.filter((r) => !r.noise);
    const cnt = (fn) => base.filter(fn).length;
    el('sum').innerHTML = `<div class="cards">
      <div class="card"><div class="v">${base.length}</div><div class="l">objects with sharing</div></div>
      <div class="card"><div class="v ${cnt((r) => r.level === 'high') ? 'err-n' : ''}">${cnt((r) => r.level === 'high')}</div><div class="l">high: customer data open to all${hasExternal ? ' or to external users' : ''}</div></div>
      <div class="card"><div class="v">${cnt((r) => OPEN.test(r.internal))}</div><div class="l">Public Read/Write</div></div>
      <div class="card"><div class="v">${cnt((r) => r.internal === 'Private')}</div><div class="l">Private</div></div>
      <div class="card"><div class="v">${base.reduce((a, r) => a + r.criteria + r.owner, 0)}</div><div class="l">sharing rules${cnt((r) => r.level === 'info') ? ` (${cnt((r) => r.level === 'info')} object(s) with rules that add nothing)` : ''}</div></div></div>
      <p class="muted mini">${hasExternal ? '🌐 This org has a live Experience Cloud site, so the external defaults matter.' : 'No live Experience Cloud site: external defaults do not affect anyone yet.'}</p>`;
    el('views').innerHTML = Object.entries(VIEWS).map(([k, l]) => `<button class="btn sm ${view === k ? 'primary' : ''}" data-v="${k}">${l}</button>`).join('');
    const list = shown();
    out.innerHTML = table([
      { key: 'label', label: 'Object', render: (r) => `<b>${esc(r.label)}</b> <span class="muted mini">${esc(r.object)}</span>` },
      { key: 'internal', label: 'Default internal access', render: (r) => `<span title="${esc(MEANS[r.internal] || '')}">${esc(MODEL[r.internal] || r.internal)}</span>` },
      { key: 'external', label: 'Default external access', render: (r) => `<span title="${esc(MEANS[r.external] || '')}">${esc(MODEL[r.external] || r.external || '—')}</span>` },
      { key: 'rules', label: 'Sharing rules', render: (r) => (r.criteria + r.owner ? `<details><summary>${r.criteria} criteria · ${r.owner} owner</summary><div class="mini">${r.names.map((x) => `${x.kind === 'criteria' ? '🔎' : '👤'} ${esc(x.name)}`).join('<br>')}</div></details>` : '<span class="muted">none</span>') },
      { key: 'level', label: 'Worth a look', render: (r) => (r.notes.length ? `<span class="badge ${r.level === 'high' ? 'bad' : r.level === 'medium' ? 'warn' : ''}">${r.level === 'high' ? 'High' : r.level === 'medium' ? 'Check' : 'Info'}</span> <span class="mini">${r.notes.map(esc).join(' ')}</span>` : '') },
      { key: 'go', label: '', render: () => `<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(conn.baseUrl)}/lightning/setup/SecuritySharing/home">Open ↗</a>` },
    ], list, { maxRows: 5000, rowAttrs: (r) => (r.level === 'high' ? 'class="row-bad"' : '') });
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="custom"], [data-el="noise"]')) draw(); });
  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-v]'); if (v) { view = v.dataset.v; draw(); return; }
    if (e.target.closest('[data-a="csv"]')) download(`sharing-${stamp()}.csv`, toCSV(['object', 'label', 'internal', 'external', 'criteria', 'owner', 'level', 'notes'], shown().map((r) => ({ ...r, notes: r.notes.join(' ') }))));
  });
  load();
}
