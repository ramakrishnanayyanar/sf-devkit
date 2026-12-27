import { $, esc, spinner, errorBox, empty, table, toCSV, download, stamp, debounce } from '../util.js';

const OBJ_PERMS = [['PermissionsRead', 'Read'], ['PermissionsCreate', 'Create'], ['PermissionsEdit', 'Edit'], ['PermissionsDelete', 'Delete'], ['PermissionsViewAllRecords', 'View All'], ['PermissionsModifyAllRecords', 'Modify All']];
const SHARING = { Private: 'Private', Read: 'Public Read Only', ReadWrite: 'Public Read/Write', ReadWriteTransfer: 'Public Read/Write/Transfer', ControlledByParent: 'Controlled by Parent', FullAccess: 'Public Full Access', ReadSelect: 'Read Only (select)' };

/** Pure helper: what a user is missing and what would grant it. Exported for tests. */
export function explainObjectAccess(eff, granters) {
  const tips = [];
  for (const [k, l] of OBJ_PERMS) {
    if (eff[k]) continue;
    const who = (granters[k] || []).slice(0, 5);
    tips.push({ perm: l, fix: who.length ? `Assign one of: ${who.join(', ')}` : 'No permission set in the org grants this yet. Create one, or add it to a custom profile.' });
  }
  return tips;
}

/** Pure helper: why a user can see one record. ctx: {owd, ownsIt, aboveOwner, viewAll, modifyAll, shares:[{RowCause, via}]}. Exported for tests. */
export function explainRecordAccess(c) {
  const why = [];
  if (c.modifyAll || c.viewAll) why.push(`${c.modifyAll ? 'Modify All' : 'View All'} on the object (or View/Modify All Data) opens every record.`);
  if (c.ownsIt) why.push('The user owns this record.');
  if (c.aboveOwner) why.push("The user's role is above the owner's role (role hierarchy).");
  if (c.owd && c.owd !== 'Private' && !/^ControlledBy/.test(c.owd)) why.push(`Org-wide default is ${SHARING[c.owd] || c.owd}: everyone inside the org can read it.`);
  if (/^ControlledBy/.test(c.owd || '')) why.push('Access comes from the parent record (Controlled by Parent).');
  const CAUSE = { Manual: 'Manual share', Rule: 'Sharing rule', Team: 'Team member', TerritoryRule: 'Territory rule', Territory: 'Territory', ImplicitChild: 'Access to a child record', ImplicitParent: 'Access to a related parent', Owner: 'Owner row' };
  for (const sh of c.shares || []) if (sh.RowCause !== 'Owner' || !c.ownsIt) why.push(`${CAUSE[sh.RowCause] || sh.RowCause}${sh.via ? ` (through ${sh.via})` : ''}.`);
  return why;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let user = null;
  let fieldRows = [];
  let found = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🛡 Access Checker</h2><p class="sub">Can this user see or change it? Object, field and record access, sharing settings, tab and Apex access, with what grants it and how to fix it.</p></div>
    <div class="form-grid">
      <label>User <input class="input" data-el="uq" placeholder="Type a name…" list="permUsers" autocomplete="off"><datalist id="permUsers"></datalist></label>
      <label>Object <select data-el="obj"><option value="">Loading…</option></select></label>
      <label>Record Id (optional) <input class="input" data-el="rid" placeholder="001… — checks this exact record"></label>
      <label>Apex class / VF page / custom permission (optional) <input class="input" data-el="ent" placeholder="e.g. MyController"></label>
      <label><span>&nbsp;</span><button class="btn primary" data-a="check">Check access</button></label>
    </div>
    <div data-el="out">${empty('Pick a user and an object.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // The list must be filled before the object is picked from a record Id, or refilling it clears the choice.
  const objsReady = conn.describeGlobal().then((g) => {
    el('obj').innerHTML = '<option value="">— choose object —</option>' + g.sobjects.filter((o) => o.queryable).sort((a, b) => a.label.localeCompare(b.label))
      .map((o) => `<option value="${esc(o.name)}">${esc(o.label)} (${esc(o.name)})</option>`).join('');
    return g;
  });

  el('uq').addEventListener('input', debounce(async () => {
    const q = el('uq').value.trim();
    const pick = found.find((u) => `${u.Name} (${u.Username})` === q);
    if (pick) { user = pick; return; }
    if (q.length < 2) return;
    const like = `'%${q.replace(/['\\%_]/g, (c) => '\\' + c)}%'`;
    try {
      found = (await conn.query(`SELECT Id, Name, Username, Profile.Name, UserRole.Name, IsActive FROM User WHERE (Name LIKE ${like} OR Username LIKE ${like}) ORDER BY IsActive DESC, Name LIMIT 20`)).records;
      $('#permUsers').innerHTML = found.map((u) => `<option value="${esc(u.Name)} (${esc(u.Username)})">`).join('');
    } catch (e) { /* ignore */ }
  }, 300));

  // Record Id typed first: pick the object for the user.
  async function pickObject(force = false) {
    const id = el('rid').value.trim();
    if (!/^[a-zA-Z0-9]{15,18}$/.test(id) || (el('obj').value && !force)) return;
    try {
      const g = await objsReady;
      const o = g.sobjects.find((x) => x.keyPrefix && id.startsWith(x.keyPrefix));
      if (!o) return;
      if (![...el('obj').options].some((x) => x.value === o.name)) el('obj').add(new Option(`${o.label} (${o.name})`, o.name));
      el('obj').value = o.name;
    } catch (e) { /* ignore */ }
  }
  el('rid').addEventListener('change', () => pickObject());

  async function check() {
    const obj = el('obj').value;
    const q = el('uq').value.trim();
    const rid = el('rid').value.trim();
    const ent = el('ent').value.trim();
    user = found.find((u) => `${u.Name} (${u.Username})` === q) || user;
    if (!user || !obj) { el('out').innerHTML = errorBox('Pick a user from the list and an object.'); return; }
    if (rid && !/^[a-zA-Z0-9]{15,18}$/.test(rid)) { el('out').innerHTML = errorBox('Record Id must be 15 or 18 letters and digits.'); return; }
    el('out').innerHTML = spinner('Checking access…');
    const sub = `SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${user.Id}'`;
    try {
      const [op, fp, d, psa, tabs, ownerInfo] = await Promise.all([
        conn.query(`SELECT Parent.Label, Parent.Name, Parent.IsOwnedByProfile, Parent.Profile.Name, ${OBJ_PERMS.map((p) => p[0]).join(', ')} FROM ObjectPermissions WHERE SobjectType = '${obj}' AND ParentId IN (${sub})`),
        conn.query(`SELECT Field, Parent.Label, Parent.IsOwnedByProfile, Parent.Profile.Name, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE SobjectType = '${obj}' AND ParentId IN (${sub})`),
        conn.describe(obj),
        conn.query(`SELECT PermissionSetId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE AssigneeId = '${user.Id}'`),
        conn.query(`SELECT Name, Visibility, Parent.Label, Parent.IsOwnedByProfile, Parent.Profile.Name FROM PermissionSetTabSetting WHERE ParentId IN (${sub})`).catch(() => ({ records: [] })),
        conn.query(`SELECT InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = '${obj}'`).catch(() => ({ records: [] })),
      ]);
      const src = (p) => (!p.Parent ? 'Permission set (hidden from you)' : p.Parent.IsOwnedByProfile ? `Profile: ${p.Parent.Profile?.Name || p.Parent.Label}` : `Perm set: ${p.Parent.Label}`); // Parent can be null
      const eff = Object.fromEntries(OBJ_PERMS.map(([k]) => [k, op.records.some((r) => r[k])]));

      // How to fix: permission sets in the org that grant what is missing.
      const missing = OBJ_PERMS.filter(([k]) => !eff[k]);
      const granters = {};
      await Promise.all(missing.map(async ([k]) => {
        try {
          const r = await conn.query(`SELECT Parent.Label, Parent.PermissionSetGroupId FROM ObjectPermissions WHERE SobjectType = '${obj}' AND ${k} = true AND Parent.IsOwnedByProfile = false LIMIT 8`);
          granters[k] = r.records.map((x) => x.Parent?.Label).filter(Boolean);
        } catch (e) { granters[k] = []; }
      }));
      const tips = explainObjectAccess(eff, granters);

      // Record access: why. Reads only: role tree, the user's groups, the record's share rows.
      const whyRecord = async (ownerId, eff) => {
        const q = (x) => conn.query(x).then((r) => r.records);
        const me = (await q(`SELECT UserRoleId, Profile.PermissionsViewAllData, Profile.PermissionsModifyAllData FROM User WHERE Id = '${user.Id}'`))[0] || {};
        const ps = await q(`SELECT PermissionSet.PermissionsViewAllData, PermissionSet.PermissionsModifyAllData FROM PermissionSetAssignment WHERE AssigneeId = '${user.Id}'`).catch(() => []);
        const allData = (k) => (me.Profile && me.Profile[k]) || ps.some((p) => p.PermissionSet && p.PermissionSet[k]);
        let aboveOwner = false;
        if (me.UserRoleId && ownerId && ownerId.startsWith('005') && ownerId !== user.Id) {
          const ow = (await q(`SELECT UserRoleId FROM User WHERE Id = '${ownerId}'`))[0];
          const parent = Object.fromEntries((await q('SELECT Id, ParentRoleId FROM UserRole LIMIT 5000')).map((x) => [x.Id, x.ParentRoleId]));
          for (let r = ow && parent[ow.UserRoleId], n = 0; r && n < 50; r = parent[r], n++) if (r === me.UserRoleId) { aboveOwner = true; break; }
        }
        // shortcut: only direct groups and the user's role groups, not nested groups; enough for most orgs.
        const groups = await q(`SELECT GroupId, Group.Name, Group.Type FROM GroupMember WHERE UserOrGroupId = '${user.Id}'`).catch(() => []);
        const roleGroups = me.UserRoleId ? await q(`SELECT Id, Type FROM Group WHERE RelatedId = '${me.UserRoleId}'`).catch(() => []) : [];
        const via = { [user.Id]: '' };
        groups.forEach((g) => { via[g.GroupId] = `${g.Group?.Type === 'Queue' ? 'queue' : 'group'} ${g.Group?.Name || g.GroupId}`; });
        roleGroups.forEach((g) => { via[g.Id] = `role group (${g.Type})`; });
        const shareObj = /__c$/.test(obj) ? obj.replace(/__c$/, '__Share') : `${obj}Share`;
        const idField = /__c$/.test(obj) ? 'ParentId' : `${obj}Id`;
        const ids = Object.keys(via).map((x) => `'${x}'`).join(',');
        const shares = await q(`SELECT UserOrGroupId, RowCause FROM ${shareObj} WHERE ${idField} = '${rid}' AND UserOrGroupId IN (${ids})`).catch(() => []);
        return explainRecordAccess({ owd: ownerInfo.records[0] && ownerInfo.records[0].InternalSharingModel, ownsIt: ownerId === user.Id, aboveOwner,
          viewAll: eff.PermissionsViewAllRecords || allData('PermissionsViewAllData'), modifyAll: eff.PermissionsModifyAllRecords || allData('PermissionsModifyAllData'),
          shares: shares.map((x) => ({ RowCause: x.RowCause, via: via[x.UserOrGroupId] })) });
      };
      let rec = null;
      if (rid) {
        try {
          const r = await conn.query(`SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess, MaxAccessLevel FROM UserRecordAccess WHERE UserId = '${user.Id}' AND RecordId = '${rid}'`);
          rec = r.records[0] || null;
          try {
            const o = await conn.query(`SELECT Id, OwnerId, Owner.Name FROM ${obj} WHERE Id = '${rid}'`);
            if (rec && o.records[0]) rec.owner = o.records[0].Owner ? o.records[0].Owner.Name : o.records[0].OwnerId;
            if (rec && o.records[0]) rec.why = await whyRecord(o.records[0].OwnerId, eff).catch(() => null);
          } catch (e) { /* object without owner */ }
        } catch (e) { rec = { error: e.message }; }
      }

      // Setup entity (Apex class, VF page, custom permission)
      let entRes = null;
      if (ent) {
        const safe = ent.replace(/[^\w]/g, '');
        const lookups = [
          ['Apex class', `SELECT Id, Name FROM ApexClass WHERE Name = '${safe}' LIMIT 1`],
          ['Visualforce page', `SELECT Id, Name FROM ApexPage WHERE Name = '${safe}' LIMIT 1`],
          ['Custom permission', `SELECT Id, DeveloperName Name FROM CustomPermission WHERE DeveloperName = '${safe}' LIMIT 1`],
        ];
        for (const [kind, soql] of lookups) {
          try {
            const r = await conn.query(soql);
            if (r.records[0]) {
              const acc = await conn.query(`SELECT Parent.Label, Parent.IsOwnedByProfile, Parent.Profile.Name FROM SetupEntityAccess WHERE SetupEntityId = '${r.records[0].Id}' AND ParentId IN (${sub})`);
              entRes = { kind, name: r.records[0].Name, from: acc.records.map(src) };
              break;
            }
          } catch (e) { /* try next kind */ }
        }
        if (!entRes) entRes = { kind: 'Not found', name: ent, from: [] };
      }

      const byField = {};
      for (const r of fp.records) {
        const f = r.Field.split('.').slice(1).join('.');
        const x = byField[f] || (byField[f] = { read: false, edit: false, from: [] });
        if (r.PermissionsRead) x.read = true;
        if (r.PermissionsEdit) x.edit = true;
        if (r.PermissionsRead || r.PermissionsEdit) x.from.push(`${src(r)}${r.PermissionsEdit ? ' (edit)' : ' (read)'}`);
      }
      fieldRows = d.fields.filter((f) => f.permissionable).map((f) => ({ label: f.label, name: f.name, type: f.type, read: byField[f.name]?.read || false, edit: byField[f.name]?.edit || false, from: (byField[f.name]?.from || []).join('; ') }))
        .concat(d.fields.filter((f) => !f.permissionable).map((f) => ({ label: f.label, name: f.name, type: f.type, read: eff.PermissionsRead, edit: f.updateable && eff.PermissionsEdit, from: 'Always visible with object access (not controlled by FLS)' })));

      const tabRows = tabs.records.filter((t) => t.Name === obj || t.Name === `standard-${obj}` || t.Name === `${obj}`);
      const tabVis = tabRows.length ? [...new Set(tabRows.map((t) => t.Visibility))].join(', ') : '';
      const share = ownerInfo.records[0];
      const yes = (v) => (v ? '<span class="badge ok">Yes</span>' : '<span class="badge bad">No</span>');
      const noRead = fieldRows.filter((r) => !r.read).length;
      el('out').innerHTML = `
        <h3>${esc(user.Name)} → ${esc(d.label)}${user.IsActive === false ? ' <span class="badge bad">inactive user</span>' : ''}</h3>
        <div class="note">Profile: ${esc(user.Profile?.Name || '')} · Role: ${esc(user.UserRole?.Name || 'none')} · Assigned: ${psa.records.filter((r) => !r.PermissionSet?.IsOwnedByProfile).map((r) => esc(r.PermissionSetGroup ? 'Group: ' + r.PermissionSetGroup.MasterLabel : r.PermissionSet?.Label || r.PermissionSetId)).join(' · ') || 'no permission sets'}</div>
        <h4>Object access (effective)</h4>
        <div class="cards small">${OBJ_PERMS.map(([k, l]) => `<div class="card ${eff[k] ? 'ok' : 'bad'}"><div class="v">${eff[k] ? '✔' : '✖'}</div><div class="l">${l}</div></div>`).join('')}</div>
        ${op.records.length ? table([{ key: 's', label: 'Granted by', render: (r) => esc(src(r)) }, ...OBJ_PERMS.map(([k, l]) => ({ key: k, label: l, render: (r) => (r[k] ? '✔' : '') }))], op.records) : '<div class="error-box">No profile or permission set gives access to this object.</div>'}
        ${tips.length ? `<h4>How to give missing access</h4>${table([{ key: 'perm', label: 'Missing' }, { key: 'fix', label: 'How to fix', render: (r) => `<small>${esc(r.fix)}</small>` }], tips)}` : ''}
        <h4>Sharing &amp; record access</h4>
        <div class="kv">
          <div><b>Org-wide default</b> ${share ? `${esc(SHARING[share.InternalSharingModel] || share.InternalSharingModel || '—')} (internal) · ${esc(SHARING[share.ExternalSharingModel] || share.ExternalSharingModel || '—')} (external)` : '<span class="muted">not available for this object</span>'}</div>
          <div><b>Tab</b> ${tabVis ? esc(tabVis) : '<span class="muted">no tab setting found (hidden or no tab)</span>'}</div>
          ${eff.PermissionsViewAllRecords || eff.PermissionsModifyAllRecords ? `<div><b>Note</b> ${eff.PermissionsModifyAllRecords ? 'Modify All' : 'View All'} ignores sharing: this user sees every ${esc(d.label)} record.</div>` : ''}
        </div>
        ${rid ? (rec && !rec.error ? `<div class="cards small">
            <div class="card ${rec.HasReadAccess ? 'ok' : 'bad'}"><div class="v">${rec.HasReadAccess ? '✔' : '✖'}</div><div class="l">Read this record</div></div>
            <div class="card ${rec.HasEditAccess ? 'ok' : 'bad'}"><div class="v">${rec.HasEditAccess ? '✔' : '✖'}</div><div class="l">Edit</div></div>
            <div class="card ${rec.HasDeleteAccess ? 'ok' : 'bad'}"><div class="v">${rec.HasDeleteAccess ? '✔' : '✖'}</div><div class="l">Delete</div></div>
            <div class="card ${rec.HasTransferAccess ? 'ok' : 'bad'}"><div class="v">${rec.HasTransferAccess ? '✔' : '✖'}</div><div class="l">Transfer</div></div>
            <div class="card"><div class="v sm">${esc(rec.MaxAccessLevel || '')}</div><div class="l">Max access level</div></div>
          </div>${rec.owner ? `<div class="note">Record owner: ${esc(rec.owner)}.${rec.why ? (rec.why.length ? `<br><b>Why the user has access:</b><ul>${rec.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ' No owner, role, sharing-rule, manual or team access found for this user: check nested public groups and territories.') : " If access is missing, check the owner's role, sharing rules and teams."}</div>` : ''}`
          : errorBox(rec && rec.error ? rec.error : 'No access information returned for this record (wrong Id, or the record does not exist).')) : '<div class="note">Add a record Id to check one exact record (sharing, role hierarchy, teams).</div>'}
        ${entRes ? `<h4>${esc(entRes.kind)}: ${esc(entRes.name)}</h4>${entRes.kind === 'Not found' ? errorBox('No Apex class, Visualforce page or custom permission with that name.') : entRes.from.length ? `<div class="ok-box">✔ Enabled through ${esc(entRes.from.join(', '))}</div>` : '<div class="error-box">✖ Not enabled on the profile or any assigned permission set.</div>'}` : ''}
        <h4>Field access <input class="input sm" placeholder="Filter fields…" data-el="ff"> <label class="chk"><input type="checkbox" data-el="fno"> only fields without Read (${noRead})</label> <button class="btn sm" data-a="csv">⬇ CSV</button></h4>
        <div data-el="ft"></div>`;
      const drawF = () => {
        const q2 = el('ff').value.toLowerCase();
        const only = el('fno').checked;
        el('ft').innerHTML = table([
          { key: 'label', label: 'Field' }, { key: 'name', label: 'API name', render: (r) => `<code>${esc(r.name)}</code>` }, { key: 'type', label: 'Type' },
          { key: 'read', label: 'Read', render: (r) => yes(r.read) }, { key: 'edit', label: 'Edit', render: (r) => yes(r.edit) },
          { key: 'from', label: 'Granted by', render: (r) => `<small>${esc(r.from)}</small>` },
        ], fieldRows.filter((r) => (!q2 || `${r.label} ${r.name}`.toLowerCase().includes(q2)) && (!only || !r.read)));
      };
      el('ff').addEventListener('input', drawF);
      el('fno').addEventListener('change', drawF);
      drawF();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'check') check();
    if (a.dataset.a === 'csv') download(`field_access_${el('obj').value}_${stamp()}.csv`, toCSV([{ key: 'label', label: 'Field' }, { key: 'name', label: 'API Name' }, { key: 'type', label: 'Type' }, { key: 'read', label: 'Read' }, { key: 'edit', label: 'Edit' }, { key: 'from', label: 'Granted By' }], fieldRows));
  });
  return {
    async receive({ userId, recordId, autorun }) {
      if (recordId) { el('rid').value = recordId; await pickObject(true); }
      if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(userId || '')) return;
      const r = await conn.query(`SELECT Id, Name, Username, Profile.Name, UserRole.Name, IsActive FROM User WHERE Id = '${userId}'`);
      if (r.records[0]) { user = r.records[0]; found = [user]; el('uq').value = `${user.Name} (${user.Username})`; }
      if (autorun && user && el('obj').value) check();
    },
  };
}

