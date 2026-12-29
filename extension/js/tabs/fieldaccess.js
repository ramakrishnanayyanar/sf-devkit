// 🔐 Field access helper: give or take away field access for profiles and permission sets without building FieldPermissions rows by hand.
import { modal, esc, spinner, errorBox, toast } from '../util.js';
import { confirmWrite } from '../guard.js';

/**
 * What to send so each (permission set, field) pair ends with the chosen access. Pure.
 * access: 'read' | 'edit' | 'none'. existing: FieldPermissions rows {Id, ParentId, Field, PermissionsRead, PermissionsEdit}.
 * readOnly: Set of Object.Field that cannot be edited (formula, auto number…): they get Read even when Edit is asked.
 * -> { insert: [rec], update: [rec], remove: [id], same: n }
 */
export function fieldAccessPlan(object, fieldNames, parentIds, access, existing, readOnly = new Set()) {
  const out = { insert: [], update: [], remove: [], same: 0 };
  const have = new Map(existing.map((r) => [`${r.ParentId}|${r.Field}`, r]));
  for (const pid of parentIds) {
    for (const f of fieldNames) {
      const full = `${object}.${f}`;
      const cur = have.get(`${pid}|${full}`);
      const edit = access === 'edit' && !readOnly.has(full);
      if (access === 'none') { if (cur) out.remove.push(cur.Id); else out.same++; continue; }
      if (cur) {
        if (!!cur.PermissionsRead && !!cur.PermissionsEdit === edit) out.same++;
        else out.update.push({ attributes: { type: 'FieldPermissions' }, Id: cur.Id, PermissionsRead: true, PermissionsEdit: edit });
      } else out.insert.push({ attributes: { type: 'FieldPermissions' }, ParentId: pid, SobjectType: object, Field: full, PermissionsRead: true, PermissionsEdit: edit });
    }
  }
  return out;
}

export async function openFieldAccess(conn, object = '') {
  const body = modal('🔐 Field access helper', `
    <p class="muted">Pick an object, its fields and the profiles or permission sets, then the access they should have. Existing access is updated, missing access is added, and "No access" removes it.</p>
    <div class="form-grid">
      <label>Object <input class="input" data-f="obj" list="fa-objs" value="${esc(object)}" placeholder="e.g. Account"><datalist id="fa-objs"></datalist></label>
      <label>Access <select data-f="acc"><option value="read">Read only</option><option value="edit" selected>Read & Edit</option><option value="none">No access (remove)</option></select></label>
    </div>
    <div class="fa-cols">
      <div><b>Fields</b> <input class="input sm" data-f="fq" placeholder="Filter fields…"><div class="fa-list" data-f="fields"><span class="muted">Choose an object first.</span></div></div>
      <div><b>Profiles & permission sets</b> <input class="input sm" data-f="pq" placeholder="Filter…"><div class="fa-list" data-f="ps">${spinner('Loading…')}</div></div>
    </div>
    <div class="toolbar"><span class="muted" data-f="count"></span><span class="grow"></span><button class="btn primary" data-f="apply">Apply</button></div>
    <div data-f="out"></div>`);
  const $f = (n) => body.querySelector(`[data-f="${n}"]`);
  let fields = [];
  conn.describeGlobal().then((g) => { body.querySelector('#fa-objs').innerHTML = g.sobjects.filter((o) => o.layoutable || o.custom).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join(''); }).catch(() => {});
  conn.query('SELECT Id, Label, IsOwnedByProfile, Profile.Name FROM PermissionSet WHERE IsOwnedByProfile = true OR (IsCustom = true AND Type != \'Group\') ORDER BY IsOwnedByProfile DESC, Label')
    .then((r) => { $f('ps').innerHTML = r.records.map((p) => `<label class="chk" data-n="${esc((p.IsOwnedByProfile ? p.Profile?.Name : p.Label || '').toLowerCase())}"><input type="checkbox" value="${esc(p.Id)}"> ${p.IsOwnedByProfile ? '👤' : '🧩'} ${esc(p.IsOwnedByProfile ? p.Profile?.Name || p.Label : p.Label)}</label>`).join('') || '<span class="muted">None found.</span>'; count(); })
    .catch((e) => { $f('ps').innerHTML = errorBox(e); });
  async function loadFields() {
    const name = $f('obj').value.trim();
    if (!name) return;
    $f('fields').innerHTML = spinner('Loading fields…');
    try {
      fields = (await conn.describe(name)).fields.filter((f) => f.permissionable);
      $f('fields').innerHTML = fields.length ? fields.map((f) => `<label class="chk" data-n="${esc(`${f.name} ${f.label}`.toLowerCase())}"><input type="checkbox" value="${esc(f.name)}"> ${esc(f.label)} <span class="muted">${f.name === f.label ? "" : esc(f.name)}${f.updateable ? '' : ' · read only'}</span></label>`).join('') : '<span class="muted">This object has no fields that take field access.</span>';
    } catch (e) { fields = []; $f('fields').innerHTML = errorBox(e); }
    count();
  }
  const picked = (n) => [...$f(n).querySelectorAll('input:checked')].map((i) => i.value);
  const count = () => { $f('count').textContent = `${picked('fields').length} field(s) × ${picked('ps').length} profile/permission set(s)`; };
  const filter = (list, q) => list.querySelectorAll('[data-n]').forEach((l) => { l.style.display = l.dataset.n.includes(q.toLowerCase()) ? '' : 'none'; });
  $f('obj').addEventListener('change', loadFields);
  $f('fq').addEventListener('input', () => filter($f('fields'), $f('fq').value));
  $f('pq').addEventListener('input', () => filter($f('ps'), $f('pq').value));
  body.addEventListener('change', (e) => { if (e.target.type === 'checkbox') count(); });
  if (object) loadFields();

  $f('apply').addEventListener('click', async () => {
    const obj = $f('obj').value.trim(); const fs = picked('fields'); const ps = picked('ps'); const acc = $f('acc').value;
    if (!obj || !fs.length || !ps.length) { toast('Pick at least one field and one profile or permission set', 'info'); return; }
    const out = $f('out');
    try {
      out.innerHTML = spinner('Reading the current access…');
      const existing = [];
      const lit = (v) => `'${String(v).replace(/'/g, "\\'")}'`;
      for (let i = 0; i < ps.length; i += 100) existing.push(...(await conn.query(`SELECT Id, ParentId, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE SobjectType = ${lit(obj)} AND ParentId IN (${ps.slice(i, i + 100).map(lit).join(',')}) AND Field IN (${fs.map((f) => lit(`${obj}.${f}`)).join(',')})`)).records);
      const readOnly = new Set(fields.filter((f) => !f.updateable).map((f) => `${obj}.${f.name}`));
      const plan = fieldAccessPlan(obj, fs, ps, acc, existing, readOnly);
      const n = plan.insert.length + plan.update.length + plan.remove.length;
      if (!n) { out.innerHTML = `<div class="ok-box">✅ Nothing to change: all ${plan.same} already have this access.</div>`; return; }
      if (!(await confirmWrite(conn, `Field access on ${obj}: add ${plan.insert.length}, change ${plan.update.length}, remove ${plan.remove.length} (${fs.length} field(s), ${ps.length} profile/permission set(s)) in ${conn.org?.Name || conn.host}?`))) { out.innerHTML = ''; return; }
      const errs = []; let ok = 0;
      const tally = (r) => r.forEach((x) => (x.success ? ok++ : errs.push((x.errors || []).map((e) => e.message).join('; '))));
      for (let i = 0; i < plan.insert.length; i += 200) { out.innerHTML = spinner('Adding access…'); tally(await conn.insertRecords(plan.insert.slice(i, i + 200))); }
      for (let i = 0; i < plan.update.length; i += 200) { out.innerHTML = spinner('Changing access…'); tally(await conn.updateRecords(plan.update.slice(i, i + 200))); }
      for (let i = 0; i < plan.remove.length; i += 200) { out.innerHTML = spinner('Removing access…'); tally(await conn.deleteRecords(plan.remove.slice(i, i + 200))); }
      out.innerHTML = `<div class="${errs.length ? 'error-box' : 'ok-box'}">${errs.length ? '⚠️' : '✅'} ${ok} done${plan.same ? `, ${plan.same} already right` : ''}${errs.length ? `, ${errs.length} failed:<ul>${[...new Set(errs)].slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : '.'}${acc === 'edit' && readOnly.size && fs.some((f) => readOnly.has(`${obj}.${f}`)) ? '<br>Read-only fields (formula, auto number…) got Read only.' : ''}</div>`;
    } catch (e) { out.innerHTML = errorBox(e); }
  });
}
