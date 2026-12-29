import { $, esc, spinner, errorBox, table, toCSV, download, stamp, toast, modal } from '../util.js';
import { confirmWrite } from '../guard.js';
import { deployFiles } from '../automation.js';
import { buildPackageXml, readZip, base64ToBlob } from '../zip.js';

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

// ---------- ✏️ Editing the defaults ----------
const LADDER = ['Private', 'Read', 'ReadWrite', 'ReadWriteTransfer', 'FullAccess'];
/** The defaults an object can take (internal), or null when it follows a parent/campaign and can't be set here. Pure. */
export function owdChoices(object, current) {
  if (!LADDER.includes(current)) return null;
  const base = ['Private', 'Read', 'ReadWrite'];
  if (['Lead', 'Case'].includes(object)) base.push('ReadWriteTransfer');
  if (object === 'Campaign') base.push('FullAccess');
  if (!base.includes(current)) base.push(current);
  return LADDER.filter((x) => base.includes(x));
}
/** External default can't be wider than the internal one. Pure. */
export const externalChoices = (internal, choices) => choices.filter((x) => LADDER.indexOf(x) <= LADDER.indexOf(internal));
/** The objects/X.object file that sets only the defaults (standard objects deploy this partial file). Pure. */
export const owdXml = (internal, external) => `<?xml version="1.0" encoding="UTF-8"?>\n<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">\n${external ? `    <externalSharingModel>${external}</externalSharingModel>\n` : ''}    <sharingModel>${internal}</sharingModel>\n</CustomObject>\n`;

/** Saves the changed defaults: standard objects by a small deploy, custom objects through the Tooling API. -> [{object, ok, error}] */
async function saveOwd(conn, changes, version, onStatus) {
  const out = [];
  const std = changes.filter((c) => !c.object.endsWith('__c'));
  if (std.length) {
    onStatus('Deploying the standard objects…');
    const files = [{ name: 'package.xml', data: buildPackageXml({ CustomObject: std.map((c) => c.object) }, version) }, ...std.map((c) => ({ name: `objects/${c.object}.object`, data: owdXml(c.internal, c.external) }))];
    try {
      const r = await deployFiles(conn, files, { name: 'sharing-defaults.zip', onStatus });
      for (const c of std) out.push({ object: c.object, ok: r.status === 'Succeeded' && !r.failures.has(c.object), error: r.failures.get(c.object) || (r.status === 'Succeeded' ? '' : `Deploy ${r.status}`) });
    } catch (e) { std.forEach((c) => out.push({ object: c.object, ok: false, error: e.message })); }
  }
  for (const c of changes.filter((x) => x.object.endsWith('__c'))) {
    onStatus(`Saving ${c.object}…`);
    try {
      const parts = c.object.replace(/__c$/, '').split('__');
      const dev = parts.pop(); const ns = parts[0] ? `'${parts[0]}'` : 'null';
      const rec = (await conn.query(`SELECT Id, Metadata FROM CustomObject WHERE DeveloperName = '${dev}' AND NamespacePrefix = ${ns} LIMIT 1`, { tooling: true })).records[0];
      if (!rec) throw new Error('Object not found in the Tooling API.');
      await conn.tooling(`/sobjects/CustomObject/${rec.Id}`, { method: 'PATCH', body: { Metadata: { ...rec.Metadata, sharingModel: c.internal, ...(c.external ? { externalSharingModel: c.external } : {}) } } });
      out.push({ object: c.object, ok: true });
    } catch (e) { out.push({ object: c.object, ok: false, error: e.message }); }
  }
  return out;
}

// ---------- Sharing rules: create, edit (as XML), delete ----------
const RULE_TYPE = { criteria: 'SharingCriteriaRule', owner: 'SharingOwnerRule' };
const RULE_TAG = { criteria: 'sharingCriteriaRules', owner: 'sharingOwnerRules' };
export const SHARE_TO = { group: 'Public group', role: 'Role', roleAndSubordinates: 'Role and subordinates', roleAndSubordinatesInternal: 'Role and internal subordinates' };
export const CRIT_OPS = ['equals', 'notEqual', 'contains', 'startsWith', 'greaterThan', 'lessThan'];

/** SOQL WHERE for one sharing-rule condition, to count the records it would share. Comma = any of these values. Pure. */
export function critWhere(field, op, value, type = 'string') {
  if (!/^\w+(\.\w+)?$/.test(field || '')) throw new Error('Type the field API name, e.g. Type');
  const bare = ['int', 'double', 'currency', 'percent', 'boolean', 'date', 'datetime'].includes(type);
  const lit = (v) => (bare ? (type === 'boolean' ? String(/^(true|1|yes)$/i.test(v)) : v) : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
  const likeEsc = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, '\\$&');
  const vals = String(value ?? '').split(',').map((v) => v.trim());
  const any = (f) => (vals.length > 1 ? `(${vals.map(f).join(' OR ')})` : f(vals[0]));
  switch (op) {
    case 'equals': return vals.length > 1 ? `${field} IN (${vals.map(lit).join(', ')})` : vals[0] === '' ? `${field} = null` : `${field} = ${lit(vals[0])}`;
    case 'notEqual': return vals.length > 1 ? `${field} NOT IN (${vals.map(lit).join(', ')})` : vals[0] === '' ? `${field} != null` : `${field} != ${lit(vals[0])}`;
    case 'contains': return any((v) => `${field} LIKE '%${likeEsc(v)}%'`);
    case 'startsWith': return any((v) => `${field} LIKE '${likeEsc(v)}%'`);
    case 'greaterThan': return `${field} > ${lit(vals[0])}`;
    case 'lessThan': return `${field} < ${lit(vals[0])}`;
    default: throw new Error(`Unknown operator ${op}`);
  }
}
const xe = (v) => String(v ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const API = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The .sharingRules file for one new rule. f: {object, kind, name, label, access, toType, toName, field, op, value, fromType, fromName}. Pure. */
export function ruleFile(f) {
  for (const k of ['object', 'name', 'toName', ...(f.kind === 'criteria' ? ['field'] : ['fromName'])]) if (!API.test(f[k] || '')) throw new Error(`${k}: use an API name (letters, digits, _).`);
  if (!SHARE_TO[f.toType] || (f.kind === 'owner' && !SHARE_TO[f.fromType])) throw new Error('Pick who to share with.');
  if (!['Read', 'Edit'].includes(f.access)) throw new Error('Access must be Read or Edit.');
  const acct = f.object === 'Account' ? '\n        <accountSettings><caseAccessLevel>None</caseAccessLevel><contactAccessLevel>None</contactAccessLevel><opportunityAccessLevel>None</opportunityAccessLevel></accountSettings>' : '';
  const body = f.kind === 'criteria'
    ? `\n        <criteriaItems><field>${f.field}</field><operation>${CRIT_OPS.includes(f.op) ? f.op : 'equals'}</operation><value>${xe(f.value)}</value></criteriaItems>\n        <includeRecordsOwnedByAll>true</includeRecordsOwnedByAll>`
    : `\n        <sharedFrom><${f.fromType}>${f.fromName}</${f.fromType}></sharedFrom>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<SharingRules xmlns="http://soap.sforce.com/2006/04/metadata">\n    <${RULE_TAG[f.kind]}>\n        <fullName>${f.name}</fullName>\n        <accessLevel>${f.access}</accessLevel>${acct}\n        <label>${xe(f.label || f.name)}</label>\n        <sharedTo><${f.toType}>${f.toName}</${f.toType}></sharedTo>${body}\n    </${RULE_TAG[f.kind]}>\n</SharingRules>\n`;
}

/** Which rule names a .sharingRules file holds: { criteria: [..], owner: [..] }. Pure. */
export function rulesInFile(xml) {
  const out = { criteria: [], owner: [] };
  for (const k of ['criteria', 'owner']) for (const m of xml.matchAll(new RegExp(`<${RULE_TAG[k]}>[\\s\\S]*?<fullName>([^<]+)</fullName>`, 'g'))) out[k].push(m[1].trim());
  return out;
}

async function deployRule(conn, object, xml, onStatus) {
  const names = rulesInFile(xml);
  const types = {}; for (const k of ['criteria', 'owner']) if (names[k].length) types[RULE_TYPE[k]] = names[k].map((n) => `${object}.${n}`);
  if (!Object.keys(types).length) throw new Error('The XML holds no sharing rule.');
  const r = await deployFiles(conn, [{ name: 'package.xml', data: buildPackageXml(types, conn.apiVersion) }, { name: `sharingRules/${object}.sharingRules`, data: xml }], { name: 'sharing-rule.zip', onStatus });
  if (r.status !== 'Succeeded') throw new Error([...r.failures.values()].join(' · ') || `Deploy ${r.status}`);
}
async function deleteRule(conn, object, kind, name, onStatus) {
  const r = await deployFiles(conn, [{ name: 'package.xml', data: buildPackageXml({}, conn.apiVersion) }, { name: 'destructiveChanges.xml', data: buildPackageXml({ [RULE_TYPE[kind]]: [`${object}.${name}`] }, conn.apiVersion) }], { name: 'sharing-rule-delete.zip', onStatus });
  if (r.status !== 'Succeeded') throw new Error([...r.failures.values()].join(' · ') || `Delete ${r.status}`);
}
async function readRule(conn, object, kind, name) {
  const r = await conn.retrievePackage({ [RULE_TYPE[kind]]: [`${object}.${name}`] });
  const z = await readZip(base64ToBlob(r.zipBase64));
  const f = z.entries.find((e) => /\.sharingRules$/.test(e.name));
  if (!f) throw new Error('The rule was not returned by the retrieve.');
  return z.text(f);
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let rows = []; let hasExternal = false; let view = 'all';
  let editing = false; const pending = {}; // object -> { internal, external }
  let saved = {}; // object -> { internal, external } saved here, until Salesforce shows them (it recalculates sharing first)
  root.innerHTML = `
    <div class="pane-head"><h2>🤝 Sharing Settings</h2>
      <p class="sub">Organization-wide defaults (who sees records by default, inside and outside the company) and the sharing rules of each object, with what is worth a look first: customer-data objects everyone can edit, records open to external users, and rules that add nothing.</p></div>
    <div data-el="sum"></div>
    <div class="toolbar"><input class="input" data-el="q" placeholder="Filter objects…">
      <span class="seg" data-el="views"></span>
      <label class="chk"><input type="checkbox" data-el="custom"> Custom objects only</label>
      <label class="chk" title="Platform events, big objects, change events, history and share objects: sharing does not apply to them"><input type="checkbox" data-el="noise"> Show events & system objects</label>
      <span class="grow"></span><button class="btn" data-a="csv">⬇ CSV</button><span data-el="editbar"></span></div>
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
    const nPend = Object.keys(pending).length;
    el('editbar').innerHTML = editing ? `<button class="btn" data-a="cancel">✕ Stop editing</button> <button class="btn primary" data-a="save" ${nPend ? '' : 'disabled'}>💾 Save ${nPend ? `(${nPend})` : ''}</button>` : '<button class="btn" data-a="edit">✏️ Edit defaults</button>';
    const pick = (r, kind) => {
      const ch = owdChoices(r.object, r.internal);
      const cur = pending[r.object]?.[kind] ?? r[kind];
      if (!editing || !ch || (kind === 'external' && (!r.external || r.external === 'None'))) return null;
      const opts = kind === 'internal' ? ch : externalChoices(pending[r.object]?.internal ?? r.internal, ch);
      return `<select class="input sm${pending[r.object]?.[kind] && pending[r.object][kind] !== r[kind] ? ' pending' : ''}" data-owd="${esc(r.object)}|${kind}" style="${pending[r.object]?.[kind] && pending[r.object][kind] !== r[kind] ? 'outline:2px solid var(--brand)' : ''}">${opts.map((o) => `<option value="${o}" ${o === cur ? 'selected' : ''}>${esc(MODEL[o] || o)}</option>`).join('')}</select>`;
    };
    out.innerHTML = (editing ? '<p class="muted mini">Editing: changes stay pending (outlined) until you click Save. The external default can\'t be wider than the internal one. Objects that follow a parent can\'t be changed here. Saving starts Salesforce\'s sharing recalculation, which can take a while on big objects.</p>' : '') + table([
      { key: 'label', label: 'Object', render: (r) => `<b>${esc(r.label)}</b> <span class="muted mini">${esc(r.object)}</span>` },
      { key: 'internal', label: 'Default internal access', render: (r) => pick(r, 'internal') || shownVal(r, 'internal') },
      { key: 'external', label: 'Default external access', render: (r) => pick(r, 'external') || shownVal(r, 'external') },
      { key: 'rules', label: 'Sharing rules', render: (r) => `${r.criteria + r.owner ? `<details><summary>${r.criteria} criteria · ${r.owner} owner</summary><div class="sh-tree">${['criteria', 'owner'].map((k) => { const list = r.names.filter((x) => x.kind === k); return list.length ? `<div class="sh-grp">${k === 'criteria' ? '🔎 Based on criteria' : '👤 Based on record owner'} <span class="muted">(${list.length})</span></div><ul class="sh-rules">${list.map((x) => `<li><span class="sh-rn" title="${esc(x.name)}">${esc(x.name)}</span><a href="#" class="sh-ic" data-rule="edit|${esc(r.object)}|${x.kind}|${esc(x.name)}" title="Edit">✏️</a><a href="#" class="sh-ic" data-rule="del|${esc(r.object)}|${x.kind}|${esc(x.name)}" title="Delete">🗑</a></li>`).join('')}</ul>` : ''; }).join('')}</div></details>` : '<span class="muted">none</span>'} ${/ControlledBy/.test(r.internal) || r.noise ? '' : `<a href="#" class="mini" data-rule="new|${esc(r.object)}">➕ rule</a>`}` },
      { key: 'level', label: 'Worth a look', render: (r) => (r.notes.length ? `<span class="badge ${r.level === 'high' ? 'bad' : r.level === 'medium' ? 'warn' : ''}">${r.level === 'high' ? 'High' : r.level === 'medium' ? 'Check' : 'Info'}</span> <span class="mini">${r.notes.map(esc).join(' ')}</span>` : '') },
      { key: 'go', label: '', render: () => `<a class="btn sm ghost" target="_blank" rel="noopener" href="${esc(conn.baseUrl)}/lightning/setup/SecuritySharing/home">Open ↗</a>` },
    ], list, { maxRows: 5000, rowAttrs: (r) => (r.level === 'high' ? 'class="row-bad"' : '') });
  }
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]')) draw(); });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="custom"], [data-el="noise"]')) draw();
    const o = e.target.closest('[data-owd]');
    if (o) {
      const [obj, kind] = o.dataset.owd.split('|'); const r = rows.find((x) => x.object === obj);
      const p = { internal: r.internal, external: r.external, ...pending[obj], [kind]: o.value };
      const ext = externalChoices(p.internal, owdChoices(obj, r.internal));
      if (p.external && p.external !== 'None' && !ext.includes(p.external)) p.external = ext[ext.length - 1]; // narrow external with internal
      if (p.internal === r.internal && p.external === r.external) delete pending[obj]; else pending[obj] = p;
      draw();
    }
  });
  root.addEventListener('click', (e) => {
    const rl = e.target.closest('[data-rule]');
    if (rl) { e.preventDefault(); ruleAction(...rl.dataset.rule.split('|')); return; }
    const v = e.target.closest('[data-v]'); if (v) { view = v.dataset.v; draw(); return; }
    if (e.target.closest('[data-a="edit"]')) { editing = true; draw(); return; }
    if (e.target.closest('[data-a="cancel"]')) { editing = false; Object.keys(pending).forEach((k) => delete pending[k]); draw(); return; }
    if (e.target.closest('[data-a="save"]')) { save(); return; }
    if (e.target.closest('[data-a="csv"]')) download(`sharing-${stamp()}.csv`, toCSV(['object', 'label', 'internal', 'external', 'criteria', 'owner', 'level', 'notes'], shown().map((r) => ({ ...r, notes: r.notes.join(' ') }))));
  });
  // A value saved here but not yet shown by Salesforce: show the new one, marked as waiting for the recalculation.
  function shownVal(r, kind) {
    const s2 = saved[r.object]?.[kind];
    if (s2 && s2 !== r[kind]) return `<span title="Saved. Salesforce shows it after the sharing recalculation">${esc(MODEL[s2] || s2)} <span class="badge warn">⏳ recalculating</span></span>`;
    return `<span title="${esc(MEANS[r[kind]] || '')}">${esc(MODEL[r[kind]] || r[kind] || '—')}</span>`;
  }
  const waiting = () => Object.entries(saved).some(([o, v]) => { const r = rows.find((x) => x.object === o); return r && ((v.internal && v.internal !== r.internal) || (v.external && v.external !== r.external)); });
  async function follow() { // read again every 5 s (up to 2 minutes) until Salesforce shows what was saved
    for (let i = 0; i < 24 && waiting(); i++) { await new Promise((res) => setTimeout(res, 5000)); if (!root.isConnected) return; await load(); }
    if (!waiting()) saved = {};
    draw();
  }

  async function ruleAction(act, object, kind, name) {
    if (act === 'del') {
      if (!(await confirmWrite(conn, `Delete the ${kind} sharing rule ${object}.${name}?\n\nUsers who saw records only through this rule lose that access after Salesforce recalculates sharing.`, { typeName: true }))) return;
      out.innerHTML = spinner('Deleting the rule…');
      try { await deleteRule(conn, object, kind, name, (m) => { out.innerHTML = spinner(m); }); toast('Rule deleted', 'ok'); } catch (err) { toast('Delete failed', 'bad'); await load(); out.insertAdjacentHTML('afterbegin', errorBox(err)); return; }
      return load();
    }
    const body = modal(act === 'new' ? `New sharing rule on ${object}` : `Edit ${object}.${name}`, spinner('Loading…'));
    let xml = '';
    if (act === 'edit') { try { xml = await readRule(conn, object, kind, name); } catch (err) { body.innerHTML = errorBox(err); return; } }
    const opt = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
    body.innerHTML = `${act === 'new' ? `<div class="grid2" data-f>
        <label>Type <select class="input" name="kind"><option value="criteria">🔎 Based on criteria</option><option value="owner">👤 Based on record owner</option></select></label>
        <label>Access <select class="input" name="access"><option>Read</option><option>Edit</option></select></label>
        <label>Label <input class="input" name="label" placeholder="Share customers with Support"></label>
        <label>API name <input class="input" name="name" placeholder="Share_customers_with_Support"></label>
        <label data-k="criteria">Field (API name) <input class="input" name="field" placeholder="Type"></label>
        <label data-k="criteria">Operator <select class="input" name="op">${CRIT_OPS.map((o) => `<option>${o}</option>`).join('')}</select></label>
        <label data-k="criteria">Value <input class="input" name="value" placeholder="Customer"></label>
        <label data-k="owner" hidden>Records owned by <select class="input" name="fromType">${opt(SHARE_TO, 'role')}</select></label>
        <label data-k="owner" hidden>Owner group/role API name <input class="input" name="fromName" placeholder="Sales_Rep"></label>
        <label>Share with <select class="input" name="toType">${opt(SHARE_TO, 'group')}</select></label>
        <label>Group/role API name <input class="input" name="toName" placeholder="Support_Team"></label>
      </div><p class="muted mini">Fill the form for a simple rule (one condition). For more conditions or a filter formula, click 📝 Show XML and change it there.</p>` : '<p class="muted mini">The rule as Salesforce stores it. Change it here and deploy. Changing &lt;fullName&gt; creates a new rule instead.</p>'}
      <details ${act === 'edit' ? 'open' : ''} data-x><summary>📝 Show XML</summary><textarea class="code" rows="16" data-xml>${esc(xml)}</textarea></details>
      <div class="toolbar">${act === 'new' ? '<button class="btn" data-count title="Counts the records this condition matches, before you deploy">🔢 How many records match?</button><span data-cnt class="muted"></span>' : ''}<span class="grow"></span><button class="btn primary" data-go>🚀 Deploy rule</button></div><div data-msg></div>`;
    const f = body.querySelector('[data-f]'); const ta = body.querySelector('[data-xml]'); const msg = body.querySelector('[data-msg]');
    let typed = act === 'edit';
    ta.oninput = () => { typed = true; };
    const vals = () => Object.fromEntries([...f.querySelectorAll('[name]')].map((i) => [i.name, i.value.trim()]));
    const fromForm = () => { if (!f || typed) return; try { ta.value = ruleFile({ object, ...vals() }); msg.innerHTML = ''; } catch (err) { ta.value = ''; } };
    if (f) {
      f.addEventListener('input', () => { const k = f.querySelector('[name="kind"]').value; f.querySelectorAll('[data-k]').forEach((l) => { l.hidden = l.dataset.k !== k; }); fromForm(); });
      body.querySelector('[data-x] summary').addEventListener('click', fromForm);
    }
    const cb = body.querySelector('[data-count]');
    if (cb) cb.onclick = async () => {
      const v = vals(); const out = body.querySelector('[data-cnt]');
      if (v.kind !== 'criteria') { out.textContent = 'Owner rules share by who owns the record; there is no condition to count.'; return; }
      try {
        out.innerHTML = spinner('Counting…');
        const fd = (await conn.describe(object)).fields.find((x) => x.name.toLowerCase() === v.field.toLowerCase());
        if (!fd) throw new Error(`${object} has no field ${v.field}`);
        const where = critWhere(fd.name, v.op, v.value, fd.type);
        const [hit, all] = await Promise.all([conn.query(`SELECT COUNT() FROM ${object} WHERE ${where}`), conn.query(`SELECT COUNT() FROM ${object}`)]);
        out.innerHTML = `<b>${hit.totalSize.toLocaleString()}</b> of ${all.totalSize.toLocaleString()} ${esc(object)} records match, and would get <b>${esc(v.access || 'Read')}</b> access for ${esc(v.toName || 'the chosen group')}. <span class="mini">(${esc(where)})</span>`;
      } catch (err) { out.innerHTML = `<span class="bad-t">${esc(err.message)}</span>`; }
    };
    body.querySelector('[data-go]').onclick = async () => {
      try { if (f && !typed) ta.value = ruleFile({ object, ...vals() }); } catch (err) { msg.innerHTML = errorBox(err); return; }
      const x = ta.value;
      const names = rulesInFile(x);
      if (!names.criteria.length && !names.owner.length) { msg.innerHTML = errorBox(new Error('The XML holds no sharing rule.')); return; }
      if (!(await confirmWrite(conn, `Deploy sharing rule ${[...names.criteria, ...names.owner].map((n) => `${object}.${n}`).join(', ')}?\n\nSalesforce then recalculates sharing for ${object}; users can gain access to records.`, { typeName: true }))) return;
      msg.innerHTML = spinner('Deploying…');
      try { await deployRule(conn, object, x, (m) => { msg.innerHTML = spinner(m); }); } catch (err) { msg.innerHTML = errorBox(err); return; }
      body.closest('.modal').remove(); toast('Sharing rule saved', 'ok'); load();
    };
  }

  async function save() {
    const changes = Object.entries(pending).map(([object, p]) => ({ object, internal: p.internal, external: p.external && p.external !== 'None' ? p.external : '' }));
    const was = (c) => rows.find((x) => x.object === c.object);
    const list = changes.map((c) => `${c.object}: ${MODEL[was(c).internal] || was(c).internal} → ${MODEL[c.internal] || c.internal}${c.external && c.external !== was(c).external ? ` · external ${MODEL[was(c).external] || was(c).external} → ${MODEL[c.external] || c.external}` : ''}`).join('\n');
    if (!(await confirmWrite(conn, `Change the organization-wide defaults?\n\n${list}\n\nSalesforce then recalculates sharing for these objects; on big objects this can take a while and some changes are locked until it finishes.`, { typeName: true }))) return;
    out.innerHTML = spinner('Saving…');
    const res = await saveOwd(conn, changes, conn.apiVersion, (m) => { out.innerHTML = spinner(m); });
    const bad = res.filter((x) => !x.ok);
    bad.length ? toast(`${res.length - bad.length} saved, ${bad.length} failed`, 'bad') : toast(`${res.length} default(s) saved`, 'ok');
    for (const c of changes) if (res.find((x) => x.object === c.object)?.ok) saved[c.object] = { internal: c.internal, external: c.external };
    Object.keys(pending).forEach((k) => delete pending[k]); editing = false;
    await load();
    follow();
    if (bad.length) out.insertAdjacentHTML('afterbegin', errorBox(new Error(bad.map((b) => `${b.object}: ${b.error}`).join(' · '))));
  }
  load();
}
