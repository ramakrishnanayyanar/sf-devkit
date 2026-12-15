// Page Explorer: which Lightning record page a user sees for a record and why (org default, app default, or
// app + record type + profile), with the page's actions, components and Dynamic Forms fields and their filters.
// Salesforce does not report the page it chose, so it is worked out from the assignment rules, in the same order.
import { xmlToObj } from './agentforce.js';

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isView = (o) => o && o.actionName === 'View' && (o.formFactor || 'Large') === 'Large' && /flexipage/i.test(o.type || 'Flexipage') && o.content;

/** Assignments for one object from CustomObject + CustomApplication metadata (plain objects). Pure. */
export function collectAssignments(objName, objectMd, apps) {
  const out = [];
  const org = arr(objectMd && objectMd.actionOverrides).find(isView);
  if (org) out.push({ level: 'org', page: org.content });
  for (const a of apps) {
    for (const o of arr(a.actionOverrides)) if (isView(o) && o.pageOrSobjectType === objName) out.push({ level: 'app', app: a.fullName, appLabel: a.label || a.fullName, page: o.content });
    for (const o of arr(a.profileActionOverrides)) {
      if (isView(o) && o.pageOrSobjectType === objName) out.push({ level: 'rtprofile', app: a.fullName, appLabel: a.label || a.fullName, recordType: o.recordType || '', profile: o.profile || '', page: o.content });
    }
  }
  return out;
}

/** The assignment that applies. ctx: { app, recordType: 'Account.Enterprise' | '', profile }. Pure. */
export function resolvePage(assignments, ctx) {
  const rt = (r) => !r || r === ctx.recordType || (!ctx.recordType && /\.Master$/i.test(r));
  return assignments.find((a) => a.level === 'rtprofile' && a.app === ctx.app && a.profile === ctx.profile && rt(a.recordType))
    || assignments.find((a) => a.level === 'app' && a.app === ctx.app)
    || assignments.find((a) => a.level === 'org')
    || null;
}

const OPS = { EQUAL: '=', NE: '≠', NOT_EQUAL: '≠', GT: '>', GE: '≥', LT: '<', LE: '≤', CONTAINS: 'contains', STARTS_WITH: 'starts with' };
/** A visibility rule as text: "Record.Status = Closed AND User.Profile.Name = Admin". Pure. */
export function ruleText(rule) {
  if (!rule) return '';
  const crit = arr(rule.criteria).map((c) => `${String(c.leftValue || '').replace(/^\{!|\}$/g, '')} ${OPS[c.operator] || c.operator || ''} ${c.rightValue ?? ''}`.trim());
  if (!crit.length) return '';
  if (rule.booleanFilter) return String(rule.booleanFilter).replace(/\d+/g, (n) => `(${crit[n - 1] || n})`);
  return crit.join(' AND ');
}

/** FlexiPage Metadata (JSON from the Tooling API) → { components, actions, fields }. Pure.
 *  Works with itemInstances (API 47+) and the older componentInstances layout. */
export function parseFlexiPage(md) {
  const components = [];
  const actions = [];
  const fields = [];
  for (const region of arr(md && md.flexiPageRegions)) {
    const items = arr(region.itemInstances).length ? arr(region.itemInstances) : arr(region.componentInstances).map((c) => ({ componentInstance: c }));
    for (const it of items) {
      const c = it.componentInstance;
      const f = it.fieldInstance;
      if (f) fields.push({ region: region.name, field: String(f.fieldItem || '').replace(/^Record\./, ''), filter: ruleText(f.visibilityRule) });
      if (!c) continue;
      if (!/^flexipage:(column|tab|tabset|fieldSection)$/.test(c.componentName || '') || c.visibilityRule) {
        components.push({ region: region.name, component: c.componentName, label: (arr(c.componentInstanceProperties).find((p) => /^(title|label)$/i.test(p.name)) || {}).value || '', filter: ruleText(c.visibilityRule) });
      }
      // Dynamic Actions: a list property on the highlights panel (or an action-list facet in newer pages).
      for (const p of arr(c.componentInstanceProperties)) {
        if (!/^action(Names|List|s)$/i.test(p.name || '') || !p.valueList) continue;
        for (const v of arr(p.valueList.valueListItems)) if (v.value) actions.push({ action: v.value, filter: ruleText(v.visibilityRule), source: 'Dynamic Actions' });
      }
      if (/action/i.test(c.componentName || '')) {
        const n = arr(c.componentInstanceProperties).find((p) => /^(actionName|actionApiName|apiName)$/i.test(p.name || ''));
        if (n && n.value) actions.push({ action: n.value, filter: ruleText(c.visibilityRule), source: 'Dynamic Actions' });
      }
    }
  }
  return { components, actions, fields };
}

/** Live UI API actions + page/layout actions → one list. Live ones are "shown"; the rest are hidden by a filter
 *  (or not available to you). Pure. */
export function mergeActions(live, configured) {
  const key = (n) => String(n || '').replace(/^\w+\./, '').toLowerCase(); // Account.New_Case ≈ New_Case
  const conf = new Map(configured.map((a) => [key(a.action), a]));
  const out = live.map((a) => ({ action: a.apiName, label: a.label || '', type: a.type || '', filter: conf.get(key(a.apiName))?.filter || '', source: conf.get(key(a.apiName))?.source || 'Shown to you', shown: true }));
  const seen = new Set(out.map((a) => key(a.action)));
  for (const a of configured) if (!seen.has(key(a.action))) out.push({ ...a, shown: false });
  return out;
}

// ---------- reading from the org ----------
async function readMd(conn, type, names) {
  const out = [];
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  for (let i = 0; i < names.length; i += 10) {
    const doc = await conn.soap(`<met:readMetadata><met:type>${type}</met:type>${names.slice(i, i + 10).map((n) => `<met:fullNames>${esc(n)}</met:fullNames>`).join('')}</met:readMetadata>`);
    for (const r of Array.from(doc.getElementsByTagName('records'))) if (r.children.length) out.push(xmlToObj(r));
  }
  return out;
}
const lit = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Everything the Page Explorer shows for one record. */
export async function explainPage(conn, objName, recordId, onStatus = () => {}, userId = '') {
  if (!/^\w+$/.test(objName) || !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(recordId)) throw new Error('Not a record.');
  onStatus('Reading the record, your profile and app…');
  const desc = await conn.describe(objName);
  const hasRt = desc.fields.some((f) => f.name === 'RecordTypeId');
  const rec = (await conn.query(`SELECT Id${hasRt ? ', RecordTypeId, RecordType.DeveloperName, RecordType.NamespacePrefix, RecordType.Name' : ''} FROM ${objName} WHERE Id = '${recordId}'`)).records[0] || {};
  const rtName = rec.RecordType ? `${objName}.${rec.RecordType.NamespacePrefix ? rec.RecordType.NamespacePrefix + '__' : ''}${rec.RecordType.DeveloperName}` : '';
  const self = String(conn.user?.Id || '').replace(/\W/g, '');
  const uid = String(userId || self).replace(/\W/g, '');
  const user = (await conn.query(`SELECT Name, ProfileId, Profile.Name FROM User WHERE Id = '${uid}'`)).records[0] || {};
  let profileFull = user.Profile?.Name || '';
  try { profileFull = (await conn.query(`SELECT FullName FROM Profile WHERE Id = '${user.ProfileId}'`, { tooling: true })).records[0]?.FullName || profileFull; } catch (e) { /* keep the label */ }
  let app = null;
  try {
    const ua = (await conn.query(`SELECT AppDefinitionId FROM UserAppInfo WHERE UserId = '${uid}' AND FormFactor = 'Large' LIMIT 1`)).records[0];
    if (ua) app = (await conn.query(`SELECT DurableId, DeveloperName, NamespacePrefix, Label FROM AppDefinition WHERE DurableId = '${lit(ua.AppDefinitionId)}'`)).records[0] || null;
  } catch (e) { /* app unknown */ }
  const appName = app ? `${app.NamespacePrefix ? app.NamespacePrefix + '__' : ''}${app.DeveloperName}` : '';

  onStatus('Reading the org default and your app\'s assignments…');
  let objectMd = null;
  try { [objectMd] = await readMd(conn, 'CustomObject', [objName]); } catch (e) { /* object metadata unreadable: no org default */ }
  const apps = appName ? await readMd(conn, 'CustomApplication', [appName]).catch(() => []) : [];
  const assignments = collectAssignments(objName, objectMd, apps);
  const ctx = { app: appName, recordType: rtName, profile: profileFull };
  const chosen = resolvePage(assignments, ctx);

  let page = null;
  let parts = { components: [], actions: [], fields: [] };
  if (chosen) {
    onStatus(`Reading the page ${chosen.page}…`);
    // Developer names can't contain "__", so ns__Page means namespace ns.
    const [ns, dev] = chosen.page.includes('__') ? chosen.page.split('__') : ['', chosen.page];
    const fp = (await conn.query(`SELECT Id, DeveloperName, MasterLabel FROM FlexiPage WHERE DeveloperName = '${lit(dev)}' AND NamespacePrefix ${ns ? `= '${lit(ns)}'` : '= null'}`, { tooling: true })).records[0];
    if (fp) {
      const full = (await conn.query(`SELECT Metadata FROM FlexiPage WHERE Id = '${fp.Id}'`, { tooling: true })).records[0];
      page = fp;
      parts = parseFlexiPage(full && full.Metadata);
    }
  }
  // No Dynamic Actions: the actions come from the page layout assigned to this profile and record type.
  let layout = null;
  try {
    onStatus('Reading the page layout…');
    const tbl = desc.custom ? (await conn.query(`SELECT Id FROM CustomObject WHERE DeveloperName = '${lit(objName.replace(/__c$/, '').split('__').pop())}'`, { tooling: true })).records[0]?.Id : objName;
    const pl = (await conn.query(`SELECT LayoutId, Layout.Name FROM ProfileLayout WHERE ProfileId = '${user.ProfileId}' AND TableEnumOrId = '${lit(tbl)}'${rec.RecordTypeId ? ` AND RecordTypeId = '${rec.RecordTypeId}'` : ''} LIMIT 1`, { tooling: true })).records[0];
    if (pl) {
      layout = { id: pl.LayoutId, name: pl.Layout?.Name || '' };
      const lm = (await conn.query(`SELECT Metadata FROM Layout WHERE Id = '${pl.LayoutId}'`, { tooling: true })).records[0]?.Metadata;
      layout.fields = layoutFields(lm);
      if (!parts.actions.length) {
        const list = arr(lm && lm.platformActionList && lm.platformActionList.platformActionListItems).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
        parts.actions = list.map((x) => ({ action: x.actionName, filter: '', source: 'Page layout' }));
      }
    }
  } catch (e) { /* layout optional */ }
  // What Salesforce actually shows on this record (filters applied). UI API answers only for the logged-in user.
  if (uid === self) try {
    onStatus('Reading the actions Salesforce shows you…');
    const ui = await conn.rest(`/ui-api/actions/record/${recordId}?formFactor=Large&sections=Page`);
    const live = (Object.values(ui.actions || {})[0] || {}).actions || [];
    if (live.length) parts.actions = mergeActions(live, parts.actions);
  } catch (e) { /* UI API unavailable: keep the page / layout list */ }
  return { uid, userName: user.Name || '', objName, ctx, app, profileLabel: user.Profile?.Name || '', recordTypeLabel: rec.RecordType?.Name || '', assignments, chosen, page, layout, ...parts };
}

/** Lightning app names (ns__DeveloperName) other than `skip`. Classic apps can't assign record pages. */
export async function lightningApps(conn, skip) {
  const r = await conn.query("SELECT DeveloperName, NamespacePrefix FROM AppDefinition WHERE UiType = 'Lightning'");
  return r.records.map((a) => `${a.NamespacePrefix ? a.NamespacePrefix + '__' : ''}${a.DeveloperName}`).filter((n) => n !== skip);
}

/** Reads the other apps' assignments for one object, 4 batches of 10 at a time.
 *  onProgress(done, total, secondsLeft) — secondsLeft is estimated from the batches finished so far. */
export async function otherAppAssignments(conn, objName, appNames, onProgress = () => {}) {
  const batches = [];
  for (let i = 0; i < appNames.length; i += 10) batches.push(appNames.slice(i, i + 10));
  const apps = [];
  const t0 = Date.now();
  let next = 0;
  let done = 0;
  onProgress(0, appNames.length, null);
  const worker = async () => {
    while (next < batches.length) {
      const b = batches[next++];
      try { apps.push(...await readMd(conn, 'CustomApplication', b)); } catch (e) { /* skip an unreadable batch */ }
      done += b.length;
      const perApp = (Date.now() - t0) / done;
      onProgress(done, appNames.length, Math.ceil((perApp * (appNames.length - done)) / 1000));
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return collectAssignments(objName, null, apps);
}

/** Lightning record pages built for one object (Tooling). */
export async function recordPages(conn, objName) {
  if (!/^\w+$/.test(objName)) throw new Error('Pick an object.');
  const r = await conn.query(`SELECT Id, DeveloperName, NamespacePrefix, MasterLabel FROM FlexiPage WHERE Type = 'RecordPage' AND EntityDefinition.QualifiedApiName = '${lit(objName)}' ORDER BY MasterLabel`, { tooling: true });
  return r.records.map((f) => ({ ...f, fullName: `${f.NamespacePrefix ? f.NamespacePrefix + '__' : ''}${f.DeveloperName}` }));
}

/** One chosen Lightning page (no record): its parts and the object's org default. */
export async function explainFlexiPage(conn, objName, fp, onStatus = () => {}) {
  onStatus(`Reading the page ${fp.MasterLabel}…`);
  const full = (await conn.query(`SELECT Metadata FROM FlexiPage WHERE Id = '${lit(fp.Id)}'`, { tooling: true })).records[0];
  onStatus('Reading the org default…');
  let objectMd = null;
  try { [objectMd] = await readMd(conn, 'CustomObject', [objName]); } catch (e) { /* no org default */ }
  return { byPage: true, page: fp, assignments: collectAssignments(objName, objectMd, []), ...parseFlexiPage(full && full.Metadata) };
}

/** Fields placed on a page layout (Layout Metadata). Pure. */
export function layoutFields(md) {
  const out = [];
  for (const sec of arr(md && md.layoutSections)) for (const col of arr(sec.layoutColumns)) for (const it of arr(col.layoutItems)) if (it.field) out.push(it.field);
  return out;
}

/** Assignments as App → Profile → [record type: page], plus each app's and the org's fallback. Pure. */
export function assignmentMatrix(assignments) {
  const orgPage = assignments.find((a) => a.level === 'org')?.page || '';
  const apps = new Map();
  const profiles = new Set();
  for (const a of assignments) {
    if (a.level === 'org') continue;
    if (!apps.has(a.app)) apps.set(a.app, { app: a.app, label: a.appLabel || a.app, def: '', cells: {} });
    const row = apps.get(a.app);
    if (a.level === 'app') row.def = a.page;
    else { profiles.add(a.profile); (row.cells[a.profile] ||= []).push({ recordType: a.recordType, page: a.page }); }
  }
  return { orgPage, profiles: [...profiles].sort(), apps: [...apps.values()].sort((x, y) => x.label.localeCompare(y.label)) };
}

/** Record pages of the object that no assignment uses. Pure. */
export function unusedPages(pages, assignments) {
  const used = new Set(assignments.map((a) => a.page));
  return pages.filter((p) => !used.has(p.fullName));
}

/** Two parsed pages side by side: every action, component and field with its filter in each. Pure. */
export function comparePages(a, b) {
  const rows = [];
  const add = (kind, list, side) => {
    for (const x of list) {
      const item = kind === 'Action' ? x.action : kind === 'Field' ? x.field : x.component + (x.label ? ` (${x.label})` : '');
      let r = rows.find((y) => y.kind === kind && y.item === item);
      if (!r) rows.push(r = { kind, item, a: null, b: null });
      r[side] = x.filter || 'always';
    }
  };
  for (const [side, p] of [['a', a], ['b', b]]) { add('Action', p.actions, side); add('Component', p.components, side); add('Field', p.fields, side); }
  for (const r of rows) r.same = r.a === r.b;
  return rows.sort((x, y) => x.same - y.same || x.kind.localeCompare(y.kind) || x.item.localeCompare(y.item));
}

/** Why a field is or isn't on the record page for the user. Pure.
 *  f: describe field or null; fls: true/false/null (null = not permission-controlled); r: explainPage result. */
export function whyField(name, f, fls, r) {
  const out = [];
  if (!f) return [{ ok: false, text: `${name} is not a field on ${r.objName}, or you can't see it yourself.` }];
  if (fls === false) out.push({ ok: false, text: 'Field-level security: none of the user\'s profile or permission sets give Read access.' });
  else out.push({ ok: true, text: fls == null ? 'Field-level security: always readable (not permission-controlled).' : 'Field-level security: readable.' });
  const df = r.fields.filter((x) => x.field === f.name);
  if (r.fields.length) {
    if (!df.length) out.push({ ok: false, text: `The page ${r.chosen?.page || ''} uses Dynamic Forms and this field is not placed on it.` });
    for (const x of df) out.push({ ok: !x.filter, text: x.filter ? `On the page in ${x.region}, shown only when ${x.filter}.` : `On the page in ${x.region}, always shown.` });
  } else if (r.layout) {
    const on = (r.layout.fields || []).includes(f.name);
    out.push({ ok: on, text: on ? `On the page layout ${r.layout.name}.` : `Not on the page layout ${r.layout.name} (the page shows layout fields).` });
  } else out.push({ ok: null, text: 'The page layout for this profile and record type could not be read.' });
  const comp = r.components.filter((c) => c.filter && /record(Detail|Fields)|fieldSection/i.test(c.component));
  for (const c of comp) out.push({ ok: null, text: `The ${c.component} component is shown only when ${c.filter}.` });
  return out;
}

/** Reads what whyField needs for one field. */
export async function checkField(conn, r, name) {
  const desc = await conn.describe(r.objName);
  const f = desc.fields.find((x) => x.name.toLowerCase() === String(name).trim().toLowerCase()) || null;
  let fls = null;
  if (f && f.permissionable) {
    const q = `SELECT PermissionsRead FROM FieldPermissions WHERE Field = '${lit(r.objName + '.' + f.name)}' AND PermissionsRead = true AND ParentId IN (SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${lit(r.uid)}') LIMIT 1`;
    fls = (await conn.query(q)).records.length > 0;
  }
  return whyField(f ? f.name : name, f, fls, r);
}
