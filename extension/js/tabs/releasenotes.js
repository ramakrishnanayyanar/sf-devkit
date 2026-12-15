// Release Notes: what changed in the org between two dates (code, flows, fields, objects, rules, components), as a document.
import { $, esc, spinner, errorBox, table, toast, copyText, download, mdLite } from '../util.js';
import { releaseNotes } from '../orgtools.js';
import { downloadXlsx } from '../xlsx.js';
import { askClaude, SF_SYSTEM } from '../ai.js';

const day = (d) => d.toISOString().slice(0, 10);

export function mount(root, ctx) {
  const { conn } = ctx;
  let items = []; let md = ''; let ai = '';
  const today = new Date();
  root.innerHTML = `
    <div class="pane-head"><h2>📝 Release Notes</h2><p class="sub">Lists every Apex class, trigger, flow, Lightning component, Visualforce page, custom object, custom field, validation rule and permission set changed between two dates, with who changed it, and writes release notes you can copy or download. Managed-package components are left out.</p></div>
    <div class="toolbar"><b>From</b><input type="date" class="input sm" data-el="from" value="${day(new Date(today - 14 * 86400000))}"><b>to</b><input type="date" class="input sm" data-el="to" value="${day(today)}">
      <input class="input sm" data-el="title" value="Release notes" style="width:200px" title="Title"><button class="btn primary" data-a="run">▶ Build</button><span class="grow"></span>
      <button class="btn sm" data-a="copy">📋 Copy Markdown</button><button class="btn sm" data-a="md">⬇ .md</button><button class="btn sm" data-a="xlsx">⬇ Excel</button><button class="btn sm ai-btn" data-a="ai" title="Sends the list of changed component names to the AI you set up">✨ AI summary</button></div>
    <div data-el="out"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function run() {
    const from = el('from').value; const to = el('to').value;
    if (!from || !to || from > to) { toast('Pick a valid date range', 'info'); return; }
    el('out').innerHTML = spinner('Reading changes…');
    const range = `LastModifiedDate >= ${from}T00:00:00Z AND LastModifiedDate <= ${to}T23:59:59Z`;
    const mine = conn.namespace ? `(NamespacePrefix = null OR NamespacePrefix = '${conn.namespace.replace(/\W/g, '')}')` : 'NamespacePrefix = null';
    const um = "ManageableState IN ('unmanaged', 'installedEditable')";
    // [type label, query, tooling?, name(record)]
    const sources = [
      ['Apex class', `SELECT Name, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM ApexClass WHERE ${mine} AND ${range}`, false, (r) => r.Name],
      ['Apex trigger', `SELECT Name, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger WHERE ${mine} AND ${range}`, false, (r) => r.Name],
      ['Flow', `SELECT DeveloperName, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM FlowDefinition WHERE ${um} AND ${range}`, true, (r) => r.DeveloperName],
      ['Lightning component', `SELECT DeveloperName, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM LightningComponentBundle WHERE ${um} AND ${range}`, true, (r) => r.DeveloperName],
      ['Visualforce page', `SELECT Name, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM ApexPage WHERE ${mine} AND ${range}`, false, (r) => r.Name],
      ['Custom object', `SELECT Id, DeveloperName, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM CustomObject WHERE ${um} AND ${range}`, true, (r) => `${r.DeveloperName}__c`],
      ['Custom field', `SELECT DeveloperName, TableEnumOrId, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM CustomField WHERE ${um} AND ${range}`, true, (r) => `${r.TableEnumOrId}.${r.DeveloperName}__c`],
      ['Validation rule', `SELECT ValidationName, EntityDefinition.QualifiedApiName, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM ValidationRule WHERE ${um} AND ${range}`, true, (r) => `${r.EntityDefinition ? r.EntityDefinition.QualifiedApiName : ''}.${r.ValidationName}`],
      ['Permission set', `SELECT Label, CreatedDate, LastModifiedDate, LastModifiedBy.Name FROM PermissionSet WHERE IsOwnedByProfile = false AND ${mine} AND ${range}`, false, (r) => r.Label],
    ];
    const notes = [];
    const got = await Promise.all(sources.map(async ([type, q, tooling, name]) => {
      try { return (await conn.query(q, { tooling, max: 10000 })).records.map((r) => ({ type, name: name(r), by: r.LastModifiedBy ? r.LastModifiedBy.Name : '', created: r.CreatedDate, modified: r.LastModifiedDate, raw: r })); } catch (e) { notes.push(`${type}: ${e.message}`); return []; }
    }));
    items = got.flat();
    // custom fields on custom objects report the object Id (01I…): swap in the object name
    const objIds = new Map((got[5] || []).map((o) => [o.raw.Id && o.raw.Id.slice(0, 15), o.name]));
    const missing = [...new Set(items.filter((i) => i.type === 'Custom field' && /^01I/.test(i.name)).map((i) => i.name.split('.')[0]))].filter((id) => !objIds.has(id.slice(0, 15)));
    if (missing.length) { try { (await conn.query(`SELECT Id, DeveloperName FROM CustomObject WHERE Id IN ('${missing.join("','")}')`, { tooling: true })).records.forEach((o) => objIds.set(o.Id.slice(0, 15), `${o.DeveloperName}__c`)); } catch { /* keep Ids */ } }
    for (const i of items) if (i.type === 'Custom field' && /^01I/.test(i.name)) { const [id, f] = i.name.split('.'); i.name = `${objIds.get(id.slice(0, 15)) || id}.${f}`; }
    items.forEach((i) => delete i.raw);
    ai = '';
    build(notes);
  }
  function build(notes = []) {
    md = releaseNotes(items, el('from').value, el('to').value, el('title').value || 'Release notes');
    if (ai) md = md.replace(/\n\n/, `\n\n${ai}\n\n`);
    el('out').innerHTML = `${notes.length ? `<div class="note">Some types could not be read: ${notes.map(esc).join('; ')}</div>` : ''}
      ${items.length ? `<div class="card md">${mdLite(md)}</div>${table([{ key: 'type', label: 'Type' }, { key: 'name', label: 'Component' }, { key: 'c', label: 'New?', render: (i) => (String(i.created).slice(0, 10) >= el('from').value ? '🆕' : '') }, { key: 'm', label: 'Changed', render: (i) => esc(String(i.modified).slice(0, 10)) }, { key: 'by', label: 'By' }], items, { maxRows: 5000 })}` : '<div class="empty">Nothing changed in this period.</div>'}`;
  }
  async function summary(btn) {
    if (!items.length) { toast('Build the notes first', 'info'); return; }
    btn.disabled = true;
    try { ai = (await askClaude(SF_SYSTEM, `Write a 3-5 sentence summary for business users of this Salesforce release, based only on these changed components (type: name). Group by likely feature. No markdown headings.\n\n${items.slice(0, 400).map((i) => `${i.type}: ${i.name}`).join('\n')}`, { maxTokens: 800 })).trim(); build(); } catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false;
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]'); const a = b?.dataset.a;
    if (a === 'run') run().catch((er) => { el('out').innerHTML = errorBox(er); });
    if (a === 'copy' && md) copyText(md).then(() => toast('Copied', 'ok'));
    if (a === 'md' && md) download(`release_notes_${el('from').value}_${el('to').value}.md`, md, 'text/markdown');
    if (a === 'xlsx' && items.length) downloadXlsx(`release_notes_${el('from').value}_${el('to').value}.xlsx`, ['type', 'name', 'created', 'modified', 'by'], items, 'Changes');
    if (a === 'ai') summary(b);
  });
  return {};
}
