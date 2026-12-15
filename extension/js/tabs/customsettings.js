import { $, esc, spinner, errorBox, empty, table, toast, modal } from '../util.js';

const SYSTEM = /^(Id|IsDeleted|CreatedDate|CreatedById|LastModifiedDate|LastModifiedById|SystemModstamp|SetupOwnerId|Name)$/;

/** Value from a form input for a field type. */
export function formValue(f, v) {
  if (f.type === 'boolean') return !!v;
  if (v === '') return null;
  if (['int', 'double', 'currency', 'percent'].includes(f.type)) { const n = Number(v); if (isNaN(n)) throw new Error(`${f.label}: "${v}" is not a number`); return n; }
  return v;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  let settings = [];
  let cur = null; // {name, label, fields, hierarchy}
  let rows = [];
  let profiles = null; // loaded once, for the owner picker

  root.innerHTML = `
    <div class="pane-head"><h2>⚙️ Custom Settings</h2>
      <p class="sub">See and change custom setting values: org defaults, profile and user values for hierarchy settings, and rows of list settings.</p></div>
    <div class="toolbar">
      <select data-el="cs" class="input"><option value="">Loading…</option></select>
      <button class="btn primary" data-a="new" disabled>+ New value</button><span class="grow"></span><span class="muted" data-el="info"></span>
    </div>
    <div data-el="out">${empty('Pick a custom setting.', '⚙️')}</div>`;
  const out = $('[data-el="out"]', root);
  const sel = $('[data-el="cs"]', root);

  conn.describeGlobal().then((g) => {
    settings = g.sobjects.filter((o) => o.customSetting);
    sel.innerHTML = settings.length ? `<option value="">Pick a custom setting (${settings.length})…</option>${settings.map((s) => `<option value="${esc(s.name)}">${esc(s.label)} (${esc(s.name)})</option>`).join('')}` : '<option value="">No custom settings in this org</option>';
  }).catch((e) => { out.innerHTML = errorBox(e); });

  // List settings have SetupOwnerId too, so ask the metadata which kind it is.
  async function settingType(name, d) {
    const m = name.match(/^(?:(\w+?)__)?(\w+)__c$/);
    try {
      const r = await conn.query(`SELECT Metadata FROM CustomObject WHERE DeveloperName = '${m[2]}' AND NamespacePrefix ${m[1] ? `= '${m[1]}'` : '= null'} LIMIT 1`, { tooling: true });
      const t = r.records[0]?.Metadata?.customSettingsType;
      if (t) return t === 'Hierarchy';
    } catch { /* fall back below */ }
    // shortcut: without metadata access, a required Name field means a List setting.
    const n = d.fields.find((f) => f.name === 'Name');
    return !(n && n.nillable === false && n.createable);
  }

  // Adds r.SetupOwner = {Name, Type} from the owner Id prefix (00D org, 00e profile, 005 user).
  async function ownerNames(list) {
    const ids = (p) => [...new Set(list.map((r) => r.SetupOwnerId).filter((id) => String(id).startsWith(p)))];
    const names = new Map();
    for (const [p, obj] of [['00e', 'Profile'], ['005', 'User']]) {
      const l = ids(p);
      for (let i = 0; i < l.length; i += 200) (await conn.query(`SELECT Id, Name FROM ${obj} WHERE Id IN ('${l.slice(i, i + 200).join("','")}')`).catch(() => ({ records: [] }))).records.forEach((x) => names.set(x.Id.slice(0, 15), x.Name));
    }
    for (const r of list) {
      const id = String(r.SetupOwnerId);
      const type = id.startsWith('00D') ? 'Organization' : id.startsWith('00e') ? 'Profile' : id.startsWith('005') ? 'User' : '';
      r.SetupOwner = { Name: type === 'Organization' ? (conn.org?.Name || 'Organization') : names.get(id.slice(0, 15)) || id, Type: type };
    }
  }

  async function open(name) {
    if (!name) return;
    out.innerHTML = spinner();
    try {
      const d = await conn.describe(name);
      const hierarchy = await settingType(name, d);
      const fields = d.fields.filter((f) => !SYSTEM.test(f.name) && f.custom);
      cur = { name, label: d.label, fields, hierarchy };
      // No SetupOwner relationship in the query: on some orgs it returned no rows. Owner names are looked up separately.
      const cols = ['Id', hierarchy ? 'SetupOwnerId' : 'Name', ...fields.map((f) => f.name)].join(', ');
      rows = (await conn.query(`SELECT ${cols} FROM ${name}`, { max: 10000 })).records;
      if (hierarchy) await ownerNames(rows);
      const rank = (r) => ({ Organization: 0, Profile: 1, User: 2 }[r.SetupOwner?.Type] ?? 3);
      // The table hides columns with no value in any row, so give the "Applies to" column real text.
      rows.forEach((r) => { r.level = hierarchy ? `${r.SetupOwner?.Type || ''} ${r.SetupOwner?.Name || r.SetupOwnerId}` : r.Name; });
      rows.sort((a, b) => (hierarchy ? rank(a) - rank(b) || String(a.SetupOwner?.Name).localeCompare(String(b.SetupOwner?.Name)) : String(a.Name).localeCompare(String(b.Name))));
      $('[data-a="new"]', root).disabled = false;
      $('[data-el="info"]', root).textContent = `${hierarchy ? 'Hierarchy' : 'List'} setting · ${rows.length} value(s)`;
      draw();
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  const level = (r) => {
    if (!cur.hierarchy) return esc(r.Name);
    const t = r.SetupOwner?.Type;
    return String(r.SetupOwnerId).startsWith('00D') ? '<b>🏢 Org default</b>' : `${t === 'User' ? '👤' : '👥'} ${esc(r.SetupOwner?.Name || r.SetupOwnerId)}`;
  };
  function draw() {
    out.innerHTML = rows.length ? table([
      { key: 'level', label: cur.hierarchy ? 'Applies to' : 'Name', render: level },
      ...cur.fields.map((f) => ({ key: f.name, label: f.label })),
      { key: 'act', label: '', render: (r) => `<span style="white-space:nowrap"><button class="btn sm" data-edit="${esc(r.Id)}">✏️ Edit</button> <button class="btn sm" data-clone="${esc(r.Id)}" title="New value with these field values">⧉ Clone</button> <a class="btn sm ghost" href="${esc(conn.baseUrl)}/${esc(r.Id)}" target="_blank" rel="noopener" title="Open this value in Salesforce">↗</a> <button class="btn sm ghost" data-del="${esc(r.Id)}" aria-label="Delete">🗑</button></span>` },
    ], rows, { host: conn.host }) : `${empty('No values yet. Click + New value.')}<p class="muted mini" style="text-align:center">If Setup shows values, the setting is probably Protected (managed package): the API does not return its rows.</p>`;
  }

  function form(r, clone = false) {
    const isNew = !r || clone;
    const input = (f) => {
      const v = r ? r[f.name] : f.defaultValue;
      if (f.type === 'boolean') return `<label class="chk"><input type="checkbox" data-f="${f.name}" ${v ? 'checked' : ''}> ${esc(f.label)}</label>`;
      if (f.type === 'picklist') return `<label>${esc(f.label)} <select class="input" data-f="${f.name}"><option value=""></option>${f.picklistValues.map((p) => `<option${p.value === v ? ' selected' : ''}>${esc(p.value)}</option>`).join('')}</select></label>`;
      return `<label>${esc(f.label)} <input class="input" data-f="${f.name}" value="${esc(v ?? '')}" ${f.length ? `maxlength="${f.length}"` : ''}></label>`;
    };
    const who = isNew ? (cur.hierarchy
      ? `<div class="cs-who"><span class="cs-lbl">Applies to</span>
          <div class="cs-seg">${[['org', '🏢 Org default'], ['profile', '👥 Profile'], ['user', '👤 User']].map(([k, l]) => `<button class="btn sm${k === 'org' ? ' on' : ''}" data-lvl="${k}">${l}</button>`).join('')}</div>
          <div class="cs-pick" data-el="pick" hidden><input class="input" data-el="owner" placeholder="Type a profile name…" autocomplete="off"><div class="cs-sug" data-el="sug"></div></div>
          <div class="muted mini" data-el="whonote">${rows.some((x) => String(x.SetupOwnerId).startsWith('00D')) ? '⚠ The org default already has a value: edit it instead.' : 'Used for everyone who has no profile or user value.'}</div></div>`
      : `<label>Name <input class="input" data-el="nm" maxlength="38" value="${clone ? esc(`${r.Name} copy`.slice(0, 38)) : ''}"></label>`) : `<p>Applies to: ${level(r)}</p>`;
    const body = modal(`${clone ? 'Clone' : isNew ? 'New' : 'Edit'}: ${cur.label}`, `<div class="form-grid">${who}${cur.fields.map(input).join('')}</div>
      <div class="toolbar"><span class="muted" data-el="st"></span><span class="grow"></span><button class="btn primary" data-ok>💾 Save</button></div>`, { wide: false });
    // Owner picker: org default, or search profiles / users as you type.
    let lvl = 'org'; let owner = null; let seq = 0;
    const has = new Set(rows.map((x) => String(x.SetupOwnerId).slice(0, 15)));
    const q = (n) => body.querySelector(`[data-el="${n}"]`);
    const sugg = async () => {
      if (lvl === 'org') return;
      const t = q('owner').value.trim().toLowerCase(); const my = ++seq;
      let list = [];
      if (lvl === 'profile') { profiles ||= (await conn.query('SELECT Id, Name, UserLicense.Name FROM Profile ORDER BY Name')).records; list = profiles.filter((p) => !t || p.Name.toLowerCase().includes(t)).slice(0, 50).map((p) => ({ Id: p.Id, Name: p.Name, sub: p.UserLicense?.Name || '' })); }
      else if (t.length >= 2) {
        const like = t.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`);
        list = (await conn.query(`SELECT Id, Name, Username, Profile.Name FROM User WHERE IsActive = true AND (Name LIKE '%${like}%' OR Username LIKE '%${like}%') ORDER BY Name LIMIT 30`)).records.map((u) => ({ Id: u.Id, Name: u.Name, sub: `${u.Username} · ${u.Profile?.Name || ''}` }));
      }
      if (my !== seq) return;
      q('sug').innerHTML = list.map((x) => { const taken = has.has(x.Id.slice(0, 15)); return `<button class="cs-opt${owner?.Id === x.Id ? ' on' : ''}" data-oid="${esc(x.Id)}" data-oname="${esc(x.Name)}" ${taken ? 'disabled title="Already has a value: edit it in the list"' : ''}><b>${esc(x.Name)}</b><small class="muted">${esc(x.sub)}${taken ? ' · already has a value' : ''}</small></button>`; }).join('')
        || `<div class="muted mini cs-none">${lvl === 'user' && t.length < 2 ? 'Type 2 or more letters of a name or username' : 'No match'}</div>`;
    };
    body.querySelector('.cs-seg')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-lvl]'); if (!b) return;
      lvl = b.dataset.lvl; owner = null;
      body.querySelectorAll('[data-lvl]').forEach((x) => x.classList.toggle('on', x === b));
      q('pick').hidden = lvl === 'org';
      q('owner').value = ''; q('owner').placeholder = lvl === 'user' ? 'Type a user name or username…' : 'Type a profile name…';
      q('whonote').textContent = lvl === 'org' ? (rows.some((x) => String(x.SetupOwnerId).startsWith('00D')) ? '⚠ The org default already has a value: edit it instead.' : 'Used for everyone who has no profile or user value.') : lvl === 'profile' ? 'Used for users with this profile (a user value wins over it).' : 'Used for this user only (wins over profile and org default).';
      if (lvl !== 'org') { q('owner').focus(); sugg(); }
    });
    let tmr;
    q('owner')?.addEventListener('input', () => { owner = null; clearTimeout(tmr); tmr = setTimeout(sugg, 200); });
    q('sug')?.addEventListener('click', (e) => {
      const o = e.target.closest('[data-oid]'); if (!o) return;
      owner = { Id: o.dataset.oid, Name: o.dataset.oname }; q('owner').value = owner.Name; sugg();
    });
    body.querySelector('[data-ok]').addEventListener('click', async () => {
      const st = body.querySelector('[data-el="st"]');
      try {
        const rec = { attributes: { type: cur.name } };
        for (const f of cur.fields) { const i = body.querySelector(`[data-f="${f.name}"]`); rec[f.name] = formValue(f, i.type === 'checkbox' ? i.checked : i.value.trim()); }
        if (isNew) {
          if (cur.hierarchy) rec.SetupOwnerId = lvl === 'org' ? conn.orgId : owner?.Id;
          else rec.Name = body.querySelector('[data-el="nm"]').value.trim();
          if (!rec.SetupOwnerId && !rec.Name) throw new Error(cur.hierarchy ? `Pick a ${lvl} from the list` : 'Name is required');
        } else rec.Id = r.Id;
        if (clone && cur.hierarchy && has.has(String(rec.SetupOwnerId).slice(0, 15))) throw new Error('That org/profile/user already has a value: pick another one');
        if (conn.isProduction && !confirm('Production org: save this custom setting value?')) return;
        const [res] = isNew ? await conn.insertRecords([rec]) : await conn.updateRecords([rec]);
        if (!res.success) throw new Error((res.errors || []).map((e) => e.message).join('; '));
        body.closest('.modal')?.remove(); toast('Saved', 'ok'); open(cur.name);
      } catch (e) { st.textContent = e.message; }
    });
  }

  sel.addEventListener('change', () => open(sel.value));
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-a="new"]')) form(null);
    const ed = e.target.closest('[data-edit]');
    if (ed) form(rows.find((r) => r.Id === ed.dataset.edit));
    const cl = e.target.closest('[data-clone]');
    if (cl) form(rows.find((r) => r.Id === cl.dataset.clone), true);
    const del = e.target.closest('[data-del]');
    if (del && confirm(`${conn.isProduction ? 'PRODUCTION org: ' : ''}Delete this value?`)) {
      try { const [r] = await conn.deleteRecords([del.dataset.del]); if (!r.success) throw new Error((r.errors || []).map((x) => x.message).join('; ')); toast('Deleted', 'ok'); open(cur.name); } catch (err) { toast(err.message, 'bad'); }
    }
  });
}
