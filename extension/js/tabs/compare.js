import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, modal, toast, copyText } from '../util.js';
import { readZip, base64ToBlob, buildPackageXml, writeZip } from '../zip.js';
import { deployRecordMd } from '../more.js';
import { openGitPush } from '../gitpush.js';
import { downloadXlsx } from '../xlsx.js';
import { findSessions, SFConnection } from '../sf.js';
import { diffHtml, diffLines } from '../diff.js';
import { confirmWrite } from '../guard.js';
import { buildFlowGraph, diffFlows } from '../flowviz.js';

const norm = (s) => String(s ?? '').replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim();

// Each type returns Map(name -> body|null). body null = compare presence only.
const TYPES = {
  ApexClass: async (c) => map((await c.query('SELECT Name, Body FROM ApexClass WHERE NamespacePrefix = null', { tooling: true })).records, (r) => r.Name, (r) => r.Body),
  ApexTrigger: async (c) => map((await c.query('SELECT Name, Body FROM ApexTrigger WHERE NamespacePrefix = null', { tooling: true })).records, (r) => r.Name, (r) => r.Body),
  ApexPage: async (c) => map((await c.query('SELECT Name, Markup FROM ApexPage WHERE NamespacePrefix = null', { tooling: true })).records, (r) => r.Name, (r) => r.Markup),
  ApexComponent: async (c) => map((await c.query('SELECT Name, Markup FROM ApexComponent WHERE NamespacePrefix = null', { tooling: true })).records, (r) => r.Name, (r) => r.Markup),
  'LWC files': async (c) => map((await c.query('SELECT FilePath, Source FROM LightningComponentResource WHERE LightningComponentBundle.NamespacePrefix = null', { tooling: true })).records, (r) => r.FilePath, (r) => r.Source),
  'Aura files': async (c) => map((await c.query('SELECT AuraDefinitionBundle.DeveloperName, DefType, Source FROM AuraDefinition WHERE AuraDefinitionBundle.NamespacePrefix = null', { tooling: true })).records, (r) => `${r.AuraDefinitionBundle?.DeveloperName}/${r.DefType}`, (r) => r.Source),
  'Validation rules': async (c) => map((await c.query('SELECT ValidationName, EntityDefinition.QualifiedApiName, Active, ErrorMessage FROM ValidationRule WHERE NamespacePrefix = null', { tooling: true })).records, (r) => `${r.EntityDefinition?.QualifiedApiName}.${r.ValidationName}`, (r) => `Active: ${r.Active}\nError: ${r.ErrorMessage}`),
  Flows: async (c) => map((await c.query("SELECT ApiName, Label, ProcessType, ActiveVersionId FROM FlowDefinitionView WHERE NamespacePrefix = null")).records, (r) => r.ApiName, (r) => `Label: ${r.Label}\nType: ${r.ProcessType}\nActive: ${r.ActiveVersionId ? 'yes' : 'no'}`),
  'Custom objects': async (c) => map((await c.describeGlobal()).sobjects.filter((o) => o.custom), (o) => o.name, () => null),
  'Custom fields': async (c) => map((await c.query('SELECT DeveloperName, TableEnumOrId, NamespacePrefix FROM CustomField WHERE NamespacePrefix = null', { tooling: true })).records, (r) => `${/^[a-zA-Z0-9]{15,18}$/.test(r.TableEnumOrId) ? '(custom obj)' : r.TableEnumOrId}.${r.DeveloperName}__c`, () => null),
  // Field definitions (type, length, required, picklist values, formula…) from describe: shows fields that differ, not only missing ones.
  'Custom field details': async (c) => {
    const g = await c.describeGlobal();
    const std = new Set((await c.query('SELECT TableEnumOrId FROM CustomField WHERE NamespacePrefix = null', { tooling: true, max: 50000 })).records.map((r) => r.TableEnumOrId).filter((t) => !/^[a-zA-Z0-9]{15,18}$/.test(t)));
    // shortcut: at most 150 objects are described per org; raise it if orgs need more.
    const objs = g.sobjects.filter((o) => (o.custom && /__c$/.test(o.name)) || std.has(o.name)).map((o) => o.name).slice(0, 150);
    const out = new Map(); let k = 0;
    const next = async () => { while (k < objs.length) { const o = objs[k++]; try { for (const f of (await c.describe(o)).fields) if (f.custom) out.set(`${o}.${f.name}`, fieldText(f)); } catch { /* not describable */ } } };
    await Promise.all([next(), next(), next(), next(), next()]);
    return out;
  },
  'Permission sets': async (c) => map((await c.query('SELECT Name, Label FROM PermissionSet WHERE IsOwnedByProfile = false AND NamespacePrefix = null')).records, (r) => r.Name, (r) => r.Label),
  'Custom labels': async (c) => map((await c.query('SELECT Name, Value FROM ExternalString WHERE NamespacePrefix = null', { tooling: true })).records, (r) => r.Name, (r) => r.Value),
  'Lightning pages': (c) => mdMap(c, 'FlexiPage', 'flexipages'),
  'Page layouts': (c) => mdMap(c, 'Layout', 'layouts'),
  'Custom metadata records': (c) => mdMap(c, 'CustomMetadata', 'customMetadata'),
  'Static resources': (c) => mdMap(c, 'StaticResource', 'staticresources'),
};
const GROUPS = {
  Code: ['ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'LWC files', 'Aura files', 'Static resources'],
  'Pages & config': ['Lightning pages', 'Page layouts', 'Validation rules', 'Flows', 'Custom labels', 'Custom metadata records'],
  'Schema & access': ['Custom objects', 'Custom fields', 'Custom field details', 'Permission sets'],
};
const PRESETS = { code: ['ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'LWC files', 'Aura files'], config: GROUPS['Pages & config'], all: Object.keys(TYPES) };
// Metadata API type and member name for a compare row, for package.xml. null = can't be deployed by name.
const MDTYPE = { ApexClass: 'ApexClass', ApexTrigger: 'ApexTrigger', ApexPage: 'ApexPage', ApexComponent: 'ApexComponent', 'Validation rules': 'ValidationRule', Flows: 'Flow', 'Custom objects': 'CustomObject', 'Custom fields': 'CustomField', 'Custom field details': 'CustomField', 'Permission sets': 'PermissionSet', 'Custom labels': 'CustomLabel', 'Lightning pages': 'FlexiPage', 'Page layouts': 'Layout', 'Custom metadata records': 'CustomMetadata', 'Static resources': 'StaticResource' };

/** {MetadataType: [members]} for the selected compare rows. Pure. */
export function packageMembers(rows) {
  const out = {};
  const add = (t, n) => { (out[t] ||= new Set()).add(n); };
  for (const r of rows) { const k = mdKey(r); if (k) add(...k); }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].filter(Boolean).sort()]));
}

/** [Metadata API type, fullName] that holds a compare row's "last modified", or null. Pure. */
export function mdKey(r) {
  if (r.type === 'LWC files') return ['LightningComponentBundle', String(r.name).split('/')[1]];
  if (r.type === 'Aura files') return ['AuraDefinitionBundle', String(r.name).split('/')[0]];
  return MDTYPE[r.type] && !String(r.name).startsWith('(') ? [MDTYPE[r.type], r.name] : null;
}

/** Copy lastModifiedByName / lastModifiedDate from listMetadata results onto rows as by<side> / at<side>. Pure (mutates rows). */
export function attachModified(rows, side, list) {
  const m = new Map(list.map((x) => [`${x.type}|${x.fullName}`, x]));
  for (const r of rows) {
    const k = mdKey(r), x = k && m.get(k.join('|'));
    if (x && x.lastModifiedDate && !x.lastModifiedDate.startsWith('1970')) { r[`by${side}`] = x.lastModifiedByName; r[`at${side}`] = x.lastModifiedDate; }
  }
  return rows;
}

/** Modified-by / date-range filter over org A, B or either side. since/until are yyyy-mm-dd. Pure. */
export function modMatch(r, { by = '', since = '', until = '', side = '' } = {}) {
  if (!by && !since && !until) return true;
  return (side === 'B' ? ['B'] : side === 'A' ? ['A'] : ['A', 'B']).some((s) => {
    const at = (r[`at${s}`] || '').slice(0, 10);
    return (!by || r[`by${s}`] === by) && (!since || (at && at >= since)) && (!until || (at && at <= until));
  });
}
const lastMod = (r) => [r.atA || '', r.atB || ''].sort().pop();

/** Same text when whitespace and comments are ignored. Pure. */
export const loose = (s) => String(s ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1').replace(/\s+/g, '');

async function mdMap(c, type, folder) {
  const r = await c.retrievePackage({ [type]: ['*'] }, () => {});
  const z = await readZip(new File([base64ToBlob(r.zipBase64)], 'm.zip'));
  const m = new Map();
  for (const e of z.entries.filter((x) => x.name.startsWith(`${folder}/`) && !x.name.endsWith('/') && !x.name.endsWith('-meta.xml'))) {
    const name = decodeURIComponent(e.name.slice(folder.length + 1).replace(/\.[a-z-]+$/i, ''));
    const t = await z.text(e);
    m.set(name, /\u0000/.test(t) ? `binary, ${e.size || t.length} bytes` : norm(t));
  }
  return m;
}
/** One line saying what differs between two bodies. Pure. */
export function diffSummary(a, b) {
  if (a == null || b == null) return '';
  const kv = (s) => { const lines = s.split('\n'); const m = new Map(); for (const l of lines) { const x = l.match(/^([\w .]{1,40}): (.*)$/); if (!x) return null; m.set(x[1], x[2]); } return m; };
  const ka = kv(a); const kb = kv(b);
  if (ka && kb && ka.size && kb.size) {
    const keys = [...new Set([...ka.keys(), ...kb.keys()])].filter((k) => ka.get(k) !== kb.get(k));
    return keys.map((k) => `${k}: ${short(ka.get(k) ?? '—')} → ${short(kb.get(k) ?? '—')}`).join(' · ');
  }
  const d = diffLines(a, b);
  if (!d) return 'Large difference: open the diff';
  const plus = d.filter((x) => x.t === '+').length;
  const minus = d.filter((x) => x.t === '-').length;
  const first = d.find((x) => x.t !== ' ');
  return `${minus} line(s) only in A, ${plus} only in B${first ? ` · first change at line ${first.a || first.b}` : ''}`;
}
const short = (v) => { const s = String(v); return s.length > 40 ? `${s.slice(0, 39)}…` : s; };

/** Flow metadata without canvas positions, keys sorted, so moving an element is not a difference. */
export function flowText(md) {
  const clean = (v) => {
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) if (k !== 'locationX' && k !== 'locationY' && v[k] != null) o[k] = clean(v[k]); return o; }
    return v;
  };
  return JSON.stringify(clean(md || {}), null, 2);
}

/** "2 changed (Get Forms: filters), 1 added" from diffFlows output. Pure. */
export function flowSummary(changes) {
  if (!changes.length) return 'Only layout or settings differ: open the diff';
  const by = (c) => changes.filter((x) => x.change === c);
  const part = (c, list) => (list.length ? `${list.length} ${c} (${list.slice(0, 3).map((x) => `${x.label}${x.details ? `: ${x.details}` : ''}`).join('; ')}${list.length > 3 ? '…' : ''})` : '');
  return [part('changed', by('changed')), part('added in B', by('added')), part('only in A', by('removed'))].filter(Boolean).join(' · ');
}

/** What matters about a field, as text for the diff. Pure. */
export function fieldText(f) {
  const l = [`Type: ${f.type}${f.calculated ? ' (formula)' : ''}`, `Label: ${f.label}`];
  if (f.length) l.push(`Length: ${f.length}`);
  if (f.precision) l.push(`Precision: ${f.precision}, scale: ${f.scale}`);
  l.push(`Required: ${f.nillable === false && f.createable && !f.defaultedOnCreate ? 'yes' : 'no'}`, `Unique: ${f.unique ? 'yes' : 'no'}`, `External ID: ${f.externalId ? 'yes' : 'no'}`);
  if (f.referenceTo?.length) l.push(`Related to: ${f.referenceTo.join(', ')}`);
  if (f.calculatedFormula) l.push(`Formula: ${f.calculatedFormula}`);
  if (f.defaultValueFormula) l.push(`Default: ${f.defaultValueFormula}`);
  if (f.inlineHelpText) l.push(`Help: ${f.inlineHelpText}`);
  if (f.picklistValues?.length) l.push(`Picklist${f.restrictedPicklist ? ' (restricted)' : ''}:`, ...f.picklistValues.map((p) => `  ${p.value}${p.active ? '' : ' (inactive)'}`));
  return norm(l.join('\n'));
}
function map(list, key, body) { const m = new Map(); for (const r of list) m.set(key(r), body(r) == null ? null : norm(body(r))); return m; }

/** How far two orgs have drifted apart: % of compared items not the same. Pure. */
export function driftScore(rows) {
  const n = rows.filter((r) => r.status !== 'Error').length;
  const off = rows.filter((r) => ['Different', 'Only in A', 'Only in B'].includes(r.status)).length;
  const pct = n ? Math.round((off / n) * 100) : 0;
  return { pct, off, label: pct === 0 ? 'in sync' : pct < 5 ? 'nearly in sync' : pct < 20 ? 'drifting' : 'far apart' };
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let other = null;
  let swapped = false;   // true: Org B is compared as A
  let rows = [];
  let typeOnly = '';
  const mf = { by: '', since: '', until: '', side: '', sort: 'name' }; // modified-by / date filters
  const sel = new Set();
  const A = () => (swapped ? other : conn);
  const B = () => (swapped ? conn : other);
  const ENV = { prod: ['🔴', 'Production'], sbx: ['🔵', 'Sandbox'], dev: ['🟢', 'Developer'] };
  const orgCard = (label, name, kind) => `<div class="oc-org"><small class="muted">${label}</small><b>${esc(name || '—')}</b>${kind ? `<span class="oc-env oc-${kind}">${ENV[kind]?.[0] || ''} ${ENV[kind]?.[1] || ''}</span>` : ''}</div>`;

  root.innerHTML = `
    <div class="pane-head"><h2>⚖️ Org Compare</h2><p class="sub">Compare metadata between two orgs you are logged in to: what is missing, extra, or different. Tick rows to build a package.xml or a deploy zip from Org A.</p></div>
    <div class="oc-top">
      <div data-el="ca"></div>
      <button class="btn oc-swap" data-a="swap" title="Swap Org A and Org B">⇄</button>
      <div class="oc-org"><small class="muted">Org B</small><select class="input" data-el="b"><option>Detecting…</option></select><span data-el="benv"></span></div>
    </div>
    <div class="br-card">
      <div class="br-h">What to compare <span class="grow"></span>
        <button class="btn sm ghost" data-preset="code">Code</button><button class="btn sm ghost" data-preset="config">Pages &amp; config</button><button class="btn sm ghost" data-preset="all">Everything</button><button class="btn sm ghost" data-preset="none">None</button></div>
      <div class="srch-src" data-el="types">${Object.entries(GROUPS).map(([g, list]) => `<div class="srch-grp"><span class="srch-gh">${g}</span>${list.map((t) => `<label class="srch-chip"><input type="checkbox" value="${esc(t)}" ${PRESETS.code.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div>`).join('')}</div>
      <div class="pkf">
        <label class="chk mini"><input type="checkbox" data-el="deep" checked> Compare flow contents (active version of every flow)</label>
        <label class="chk mini"><input type="checkbox" data-el="loose"> Ignore whitespace and comments</label>
        <span class="grow"></span><button class="btn primary" data-a="go">⚖️ Compare</button>
      </div>
    </div>
    <div class="cards" data-el="cards"></div>
    <div data-el="res"><div data-el="out">${empty('Log in to both orgs in this browser, pick Org B and click Compare.', '⚖️')}</div></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let sessions = [];
  const drawOrgs = () => {
    const s = sessions.find((x) => x.orgId === el('b').value);
    const bName = s ? s.host.replace(/\.my\.salesforce\.com$/, '') : '';
    const bKind = s ? (/--|sandbox/i.test(s.host) ? 'sbx' : /develop/i.test(s.host) ? 'dev' : 'prod') : '';
    el('ca').innerHTML = swapped ? orgCard('Org A', bName, bKind) : orgCard('Org A (this org)', conn.org?.Name || conn.host, conn.envKind);
    el('benv').innerHTML = swapped ? `<small class="muted">This org: ${esc(conn.org?.Name || conn.host)}</small>` : bKind ? `<span class="oc-env oc-${bKind}">${ENV[bKind][0]} ${ENV[bKind][1]}</span>` : '';
  };

  findSessions().then((ss) => {
    sessions = ss.filter((s) => s.orgId !== conn.orgId);
    el('b').innerHTML = sessions.length ? sessions.map((s) => `<option value="${esc(s.orgId)}">${esc(s.host.replace(/\.my\.salesforce\.com$/, ''))}</option>`).join('') : '<option value="">Log in to another org in this browser first</option>';
    drawOrgs();
  });

  async function go() {
    const s = sessions.find((x) => x.orgId === el('b').value);
    if (!s) { toast('Log in to a second org in this browser first', 'info'); return; }
    const types = [...root.querySelectorAll('[data-el="types"] input:checked')].map((i) => i.value);
    if (!types.length) { toast('Pick at least one type', 'info'); return; }
    el('out').innerHTML = spinner('Connecting to Org B…');
    try {
      if (!other || other.orgId !== s.orgId) { other = new SFConnection(s); await other.init(); }
      rows = []; sel.clear(); typeOnly = '';
      const same = el('loose').checked ? (x, y) => loose(x) === loose(y) : (x, y) => x === y;
      for (const t of types) {
        el('out').innerHTML = spinner(`Comparing ${t}…`);
        let MA; let MB;
        try { [MA, MB] = await Promise.all([TYPES[t](A()), TYPES[t](B())]); } catch (e) { rows.push({ type: t, name: '(error)', status: 'Error', note: e.message }); continue; }
        for (const name of new Set([...MA.keys(), ...MB.keys()])) {
          const inA = MA.has(name); const inB = MB.has(name);
          const status = !inB ? 'Only in A' : !inA ? 'Only in B' : (MA.get(name) === null || same(MA.get(name), MB.get(name))) ? 'Same' : 'Different';
          rows.push({ type: t, name, status, a: MA.get(name), b: MB.get(name) });
        }
        if (t === 'Flows' && el('deep').checked) await deepFlows(rows.filter((r) => r.type === 'Flows' && r.a != null && r.b != null));
        else if (t === 'Flows') rows.filter((r) => r.type === 'Flows' && r.status === 'Same').forEach((r) => { r.note = 'label, type and active status only'; });
      }
      for (const r of rows) if (r.status === 'Different' && r.what == null) r.what = diffSummary(r.a, r.b);
      el('out').innerHTML = spinner('Reading who changed what and when…');
      const mdTypes = [...new Set(rows.map((r) => mdKey(r)?.[0]).filter(Boolean))];
      // listMetadata gives last modified by / date for every component; a failure only hides those columns.
      await Promise.all([['A', A()], ['B', B()]].map(([side, c]) => c.listMetadata(mdTypes).then((l) => attachModified(rows, side, l)).catch(() => {})));
      draw();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  // Reads each flow's active (or latest) version in both orgs and compares the elements.
  async function deepFlows(list) {
    const vers = async (c) => {
      const r = await c.query('SELECT ApiName, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE NamespacePrefix = null');
      return new Map(r.records.map((x) => [x.ApiName, x.ActiveVersionId || x.LatestVersionId]));
    };
    const read = async (c, id) => {
      if (!/^301\w{12,15}$/.test(String(id || ''))) return null;
      const r = await c.query(`SELECT Metadata FROM Flow WHERE Id = '${id}'`, { tooling: true });
      return r.records[0]?.Metadata || null;
    };
    const MAX = 300;
    let va; let vb;
    try { [va, vb] = await Promise.all([vers(A()), vers(B())]); } catch (e) { list.forEach((r) => { r.note = `Could not read flow versions: ${e.message}`; }); return; }
    const todo = list.slice(0, MAX);
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const r = todo[next++];
        try {
          const [ma, mb] = await Promise.all([read(A(), va.get(r.name)), read(B(), vb.get(r.name))]);
          if (ma && mb) {
            r.a = flowText(ma); r.b = flowText(mb); r.flow = true;
            r.status = r.a === r.b ? 'Same' : 'Different';
            if (r.status === 'Different') { r.changes = diffFlows(buildFlowGraph(ma), buildFlowGraph(mb)); r.what = flowSummary(r.changes); }
          }
        } catch (e) { r.note = `Contents not compared: ${e.message}`; }
        done++;
        el('out').innerHTML = spinner(`Comparing flow contents… ${done} of ${todo.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (list.length > MAX) toast(`Compared the contents of the first ${MAX} flows only`, 'info');
  }

  function visible() {
    const show = el('show')?.value || 'diff';
    const q = (el('q')?.value || '').toLowerCase();
    return rows.filter((r) => (!typeOnly || r.type === typeOnly) && (show === 'all' || (show === 'diff' ? r.status !== 'Same' : r.status === show)) && (!q || r.name.toLowerCase().includes(q)) && modMatch(r, mf))
      .sort(mf.sort === 'recent' ? (x, y) => lastMod(y).localeCompare(lastMod(x)) || x.name.localeCompare(y.name) : (x, y) => x.type.localeCompare(y.type) || x.name.localeCompare(y.name));
  }

  function noRows() {
    const q = (el('q')?.value || '').trim().toLowerCase();
    const hits = q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : [];
    if (hits.length) {
      return `<div class="note">Nothing matches "${esc(q)}" with these filters. In all results it is:</div>`
        + table([{ key: 'type', label: 'Type' }, { key: 'name', label: 'Name', render: (r) => `<code>${esc(r.name)}</code>` }, { key: 'status', label: 'Status', render: (r) => `${esc(r.status === 'Same' ? 'Same in both orgs' : r.status)}${r.note ? ` <small class="muted">(${esc(r.note)})</small>` : ''}` }], hits)
        + '<div class="toolbar"><button class="btn sm" data-showall>Show everything</button></div>';
    }
    if (q) return empty(`No component named like "${q}" in the types you compared. Tick its type above and click Compare again.`);
    return empty(rows.every((r) => r.status === 'Same') ? 'Everything you compared is the same in both orgs. 🎉' : 'No rows for this filter.');
  }

  function draw() {
    const c = (st, t) => rows.filter((r) => r.status === st && (!t || r.type === t)).length;
    const show = el('show')?.value || 'diff';
    el('cards').innerHTML = [['Same', 'Same', c('Same'), 'ok'], ['Different', 'Different', c('Different'), 'warn'], ['Only in A', 'Only in A', c('Only in A'), 'info'], ['Only in B', 'Only in B', c('Only in B'), 'info'], ['Errors', 'Error', c('Error'), c('Error') ? 'bad' : '']]
      .map(([l, st, v, k]) => `<button class="card ${k}${show === st ? ' sel' : ''}" data-show="${esc(st)}" title="Show ${esc(l)}"><div class="v">${v}</div><div class="l">${l}</div></button>`).join('')
      + (rows.length ? (() => { const d = driftScore(rows); return `<div class="card ${d.pct >= 20 ? 'bad' : d.pct >= 5 ? 'warn' : 'ok'}" title="Share of compared components that are different or only in one org"><div class="v">${d.pct}%</div><div class="l">drift · ${esc(d.label)}</div></div>`; })() : '');
    const types = [...new Set(rows.map((r) => r.type))];
    const nav = types.map((t) => { const d = rows.filter((r) => r.type === t && r.status !== 'Same').length; return `<button class="pkrow${typeOnly === t ? ' on' : ''}" data-type="${esc(t)}"><span>${esc(t)}</span><span>${d ? `<span class="pkb">${d}</span>` : '<span class="muted">✓</span>'}</span></button>`; }).join('');
    const list = visible();
    const pickable = list.filter((r) => r.status !== 'Only in B' && r.status !== 'Error');
    const users = [...new Set(rows.flatMap((r) => [r.byA, r.byB]).filter(Boolean))].sort();
    const hasMod = users.length > 0;
    const modBar = hasMod ? `<div class="toolbar oc-mod"><b>Modified</b>
      <label>by <select data-mf="by"><option value="">anyone</option>${users.map((u) => `<option${mf.by === u ? ' selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
      <label>since <input class="input sm" type="date" data-mf="since" value="${esc(mf.since)}"></label>
      <label>to <input class="input sm" type="date" data-mf="until" value="${esc(mf.until)}"></label>
      <label>in <select data-mf="side"><option value="">either org</option><option value="A"${mf.side === 'A' ? ' selected' : ''}>Org A</option><option value="B"${mf.side === 'B' ? ' selected' : ''}>Org B</option></select></label>
      <span class="oc-quick">${[[1, 'Today'], [7, '7 days'], [30, '30 days']].map(([d, l]) => `<button class="btn sm ghost" data-since="${d}">${l}</button>`).join('')}</span>
      ${mf.by || mf.since || mf.until ? '<button class="btn sm ghost" data-mfclear>✕ Clear</button>' : ''}</div>` : '';
    const who = (by, at) => (at ? `<span title="${esc(new Date(at).toLocaleString())}">${esc(at.slice(0, 10))}</span><br><small class="muted">${esc(by || '')}</small>` : '<span class="muted">—</span>');
    el('res').innerHTML = `<div class="srch-res">
      <div class="pkc srch-nav"><div class="pkh">By type <small class="muted">differences</small></div><button class="pkrow${typeOnly ? '' : ' on'}" data-type=""><span>All types</span><span class="pkb">${rows.filter((r) => r.status !== 'Same').length}</span></button>${nav}</div>
      <div class="srch-main">
        <div class="toolbar">
          <select data-el="show"><option value="diff">Differences only</option><option value="all">Everything</option><option value="Different">Different</option><option value="Only in A">Only in A</option><option value="Only in B">Only in B</option><option value="Same">Same</option><option value="Error">Errors</option></select>
          <input class="input sm" placeholder="Filter by name…" data-el="q" value="${esc(el('q')?.value || '')}"><span class="grow"></span>
          <select data-el="sort" title="Order"><option value="name">Sort: type &amp; name</option><option value="recent"${mf.sort === 'recent' ? ' selected' : ''}>Sort: recently modified</option></select>
          <span class="muted mini">${sel.size} selected</span>
          <button class="btn sm" data-a="pkg" ${sel.size ? '' : 'disabled'} title="package.xml of the ticked rows">📄 package.xml</button>
          <button class="btn sm" data-a="zip" ${sel.size ? '' : 'disabled'} title="Retrieve the ticked components from Org A as a zip you can deploy to Org B">📦 Retrieve from A</button>
          <button class="btn sm" data-a="todeploy" ${sel.size ? '' : 'disabled'} title="Retrieve the ticked components from Org A and validate or deploy them straight to Org B">🚀 Deploy A → B</button>
          <button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="xlsx">⬇ Excel</button>
        </div>
        ${modBar}
        <div data-el="out">${list.length ? table([
          { key: 'pick', label: '', head: pickable.length ? `<input type="checkbox" data-all ${pickable.every((r) => sel.has(r)) ? 'checked' : ''} aria-label="Select all">` : '', render: (r) => (r.status === 'Only in B' || r.status === 'Error' ? '' : `<input type="checkbox" data-sel="${rows.indexOf(r)}" ${sel.has(r) ? 'checked' : ''} aria-label="Select ${esc(r.name)}">`) },
          { key: 'type', label: 'Type' },
          { key: 'name', label: 'Name', render: (r) => `<code>${esc(r.name)}</code>` },
          { key: 'status', label: 'Status', cls: 'nowrap', render: (r) => (r.status === 'Different' && r.a != null ? `<button class="btn sm" data-diff="${rows.indexOf(r)}">🔍 Different</button>` : `<span class="badge ${r.status === 'Same' ? 'ok' : r.status === 'Error' ? 'bad' : r.status === 'Different' ? 'warn' : 'info'}">${esc(r.status)}</span>`) },
          ...(hasMod ? [{ key: 'atA', label: 'Modified in A', cls: 'nowrap', render: (r) => who(r.byA, r.atA) }, { key: 'atB', label: 'Modified in B', cls: 'nowrap', render: (r) => who(r.byB, r.atB) }] : []),
          { key: 'what', label: "What's different", render: (r) => esc(r.status === 'Only in A' ? 'Missing in Org B' : r.status === 'Only in B' ? 'Missing in Org A' : r.status === 'Different' ? (r.what || (r.a == null ? 'Presence only (contents not compared)' : '')) : '') + (r.note ? ` <small class="muted">${esc(r.note)}</small>` : '') },
        ], list, { maxRows: 3000 }) : noRows()}</div>
      </div></div>`;
    el('show').value = show;
  }

  const exportCols = ['type', 'name', 'status', 'what', 'byA', 'atA', 'byB', 'atB'];
  root.addEventListener('click', async (e) => {
    const d = e.target.closest('[data-diff]');
    if (d) {
      const r = rows[Number(d.dataset.diff)];
      const changes = r.changes && r.changes.length ? `<h4>Elements</h4>${table([{ key: 'change', label: 'Change', render: (x) => esc(x.change === 'added' ? 'Only in B' : x.change === 'removed' ? 'Only in A' : 'Changed') }, { key: 'label', label: 'Element' }, { key: 'kind', label: 'Type' }, { key: 'details', label: 'Changed settings' }], r.changes)}<h4>Full diff</h4>` : '';
      const body = modal(`${r.type}: ${r.name}`, `${r.what ? `<p><b>What's different:</b> ${esc(r.what)}</p>` : ''}<div class="toolbar"><button class="btn sm" data-copy="a">📋 Copy Org A version</button><button class="btn sm" data-copy="b">📋 Copy Org B version</button></div>${changes}<div style="max-height:60vh;overflow:auto">${diffHtml(r.a, r.b, A()?.org?.Name || 'A', B()?.org?.Name || 'B')}</div>`, { wide: true });
      body.addEventListener('click', (ev) => { const cp = ev.target.closest('[data-copy]'); if (cp) copyText(cp.dataset.copy === 'a' ? r.a : r.b); });
      return;
    }
    const qs = e.target.closest('[data-since]');
    if (qs) { mf.since = new Date(Date.now() - (Number(qs.dataset.since) - 1) * 86400000).toISOString().slice(0, 10); mf.until = ''; draw(); return; }
    if (e.target.closest('[data-mfclear]')) { Object.assign(mf, { by: '', since: '', until: '', side: '' }); draw(); return; }
    if (e.target.closest('[data-showall]')) { el('show').value = 'all'; typeOnly = ''; draw(); return; }
    const ty = e.target.closest('[data-type]');
    if (ty) { typeOnly = ty.dataset.type; draw(); return; }
    const card = e.target.closest('[data-show]');
    if (card && rows.length) { el('show').value = card.dataset.show; draw(); return; }
    const pr = e.target.closest('[data-preset]');
    if (pr) { const want = pr.dataset.preset === 'none' ? [] : PRESETS[pr.dataset.preset]; root.querySelectorAll('[data-el="types"] input').forEach((i) => { i.checked = want.includes(i.value); }); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'go') go();
    if (a === 'swap') { swapped = !swapped; drawOrgs(); if (rows.length) toast('Swapped: click Compare to run again', 'info'); }
    if (a === 'csv') download(`org_compare_${stamp()}.csv`, toCSV(exportCols.map((k) => ({ key: k, label: k })), visible()));
    if (a === 'xlsx') downloadXlsx(`org_compare_${stamp()}.xlsx`, exportCols, visible(), 'Compare');
    const members = packageMembers([...sel]);
    if (a === 'pkg') download('package.xml', buildPackageXml(members, A().apiVersion), 'text/xml');
    if (a === 'todeploy') {
      const target = B(); if (!target) { toast('Pick Org B first', 'info'); return; }
      const body = modal('🚀 Deploy from Org A to Org B', `<p>${sel.size} component(s) from <b>${esc(A().host)}</b> to <b>${esc(target.host)}</b>.</p>
        <label>Tests <select class="input" data-n="tl"><option value="NoTestRun">No tests (sandbox / dev only)</option><option value="RunLocalTests" ${target.isProduction ? 'selected' : ''}>Run local tests</option><option value="RunSpecifiedTests">Run specified tests</option></select></label>
        <label data-n="tbox" hidden>Test classes (comma separated) <input class="input" data-n="tests"></label>
        <div class="toolbar"><span class="grow"></span><button class="btn" data-n="val">✔ Validate only</button><button class="btn primary" data-n="dep" ${target.isProduction ? 'disabled title="Production: validate first"' : ''}>🚀 Deploy</button></div>${target.isProduction ? '<p class="muted" style="font-size:12px">Org B is production: ✔ Validate only must succeed here before 🚀 Deploy unlocks.</p>' : ''}<div data-n="res"></div>`, { wide: false });
      let validated = false; // production: Deploy unlocks only after a successful validation of this same selection
      const g = (n) => body.querySelector(`[data-n="${n}"]`);
      g('tl').onchange = () => { g('tbox').hidden = g('tl').value !== 'RunSpecifiedTests'; validated = false; g('dep').disabled = target.isProduction; };
      g('tests').oninput = () => { validated = false; g('dep').disabled = target.isProduction; };
      const run = async (checkOnly) => {
        if (!checkOnly && !(await confirmWrite(target, `Deploy ${sel.size} component(s) to ${target.host}? This changes that org.`, { typeName: target.isProduction }))) return;
        g('val').disabled = g('dep').disabled = true;
        try {
          g('res').innerHTML = spinner('Retrieving from Org A…');
          const r = await A().retrievePackage(members, (m) => { g('res').innerHTML = spinner(`Retrieving… ${esc(m)}`); });
          const file = new File([base64ToBlob(r.zipBase64)], 'compare.zip', { type: 'application/zip' });
          const tests = g('tests').value.split(',').map((x) => x.trim()).filter(Boolean);
          const { id } = await target.deployZip(file, { checkOnly, testLevel: g('tl').value, runTests: tests, rollbackOnError: true, singlePackage: true });
          let d = {};
          for (let t = 0; t < 1800; t++) {
            d = (await target.deployDetail(id)).deployResult || {};
            g('res').innerHTML = spinner(`${checkOnly ? 'Validating' : 'Deploying'} in Org B: ${esc(d.status || 'Pending')} ${d.numberComponentsDeployed ?? 0}/${d.numberComponentsTotal ?? '?'}`);
            if (/^(Succeeded|SucceededPartial|Failed|Canceled)$/.test(d.status || '')) break;
            await new Promise((ok) => setTimeout(ok, 2000));
          }
          const fails = [].concat(d.details?.componentFailures || []); const tf = [].concat(d.details?.runTestResult?.failures || []);
          g('res').innerHTML = `<div class="${/^Succeeded$/.test(d.status) ? 'ok-box' : 'warn-box'}"><b>${esc(d.status || 'Timed out')}</b> ${checkOnly ? '(validation)' : ''}${fails.map((f) => `<div>❌ ${esc(f.componentType)} ${esc(f.fullName)}: ${esc(f.problem)}</div>`).join('')}${tf.map((f) => `<div>🧪 ${esc(f.name)}.${esc(f.methodName)}: ${esc(f.message)}</div>`).join('')}<div class="muted mini">See it in 📋 Deployments of Org B.</div></div>`;
          if (checkOnly && d.status === 'Succeeded') validated = true;
          if (!checkOnly && d.status === 'Succeeded') {
            g('res').insertAdjacentHTML('beforeend', '<button class="btn sm" data-n="pkg">📦 Deployed package</button> <button class="btn sm" data-n="git">🐙 Push to Git</button>');
            const pkgFiles = async () => {
              const z = await readZip(file); const files = [];
              for (const e of z.entries) if (!e.name.endsWith('/')) files.push({ name: e.name, data: await z.bytes(e) });
              const full = (await target.deployDetail(id)).deployResult || d;
              files.push({ name: 'DEPLOYMENT.md', data: deployRecordMd(full, { org: target.host, user: target.user?.Username || '', zipName: `from ${A().host}` }) });
              return files;
            };
            g('pkg').onclick = async () => download(`deployed_${target.host.split('.')[0]}_${stamp()}.zip`, writeZip(await pkgFiles()), 'application/zip');
            g('git').onclick = async () => openGitPush(target, { files: await pkgFiles(), zipName: `from ${A().host}`, message: `Deploy ${id} from ${A().host} to ${target.host}: ${sel.size} component(s)` });
          }
        } catch (er) { g('res').innerHTML = errorBox(er); }
        g('val').disabled = false; g('dep').disabled = target.isProduction && !validated;
      };
      g('val').onclick = () => run(true); g('dep').onclick = () => run(false);
      return;
    }
    if (a === 'zip') {
      const btn = e.target.closest('button'); btn.disabled = true;
      try {
        const r = await A().retrievePackage(members, (m) => { btn.textContent = `Retrieving… ${m}`; });
        const u = URL.createObjectURL(base64ToBlob(r.zipBase64)); const l = document.createElement('a'); l.href = u; l.download = `compare-${stamp()}.zip`; l.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
        toast('Zip downloaded: open it in Validate & Deploy, connected to Org B', 'ok');
      } catch (er) { toast(er.message, 'bad'); }
      btn.disabled = false; btn.textContent = '📦 Retrieve from A';
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="b"]')) { other = null; drawOrgs(); }
    if (e.target.matches('[data-el="show"]') && rows.length) draw();
    if (e.target.matches('[data-el="sort"]')) { mf.sort = e.target.value; draw(); }
    if (e.target.dataset.mf) { mf[e.target.dataset.mf] = e.target.value; draw(); }
    if (e.target.matches('[data-sel]')) { const r = rows[+e.target.dataset.sel]; if (e.target.checked) sel.add(r); else sel.delete(r); draw(); }
    if (e.target.matches('[data-all]')) { visible().filter((r) => r.status !== 'Only in B' && r.status !== 'Error').forEach((r) => (e.target.checked ? sel.add(r) : sel.delete(r))); draw(); }
  });
  root.addEventListener('input', (e) => { if (e.target.matches('[data-el="q"]') && rows.length) { draw(); const q = el('q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); } });
  return {};
}
