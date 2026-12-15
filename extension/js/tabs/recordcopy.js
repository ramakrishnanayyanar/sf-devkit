import { $, esc, spinner, errorBox, table, toast, modal } from '../util.js';
import { findSessions, SFConnection } from '../sf.js';
import { preparePlan, executePlan, deleteAll } from '../recordcopy.js';
import { isCmdt, readCmdt, deployCmdt } from '../cmdt.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let tgt = null;
  let plan = null;
  let last = null; // {tgt, created}
  root.innerHTML = `
    <div class="pane-head"><h2>📤 Copy Records</h2><p class="sub">Copy records from this org into another org you are logged in to, with their child records (for example Accounts with their Contacts). Lookups to the copied parent are pointed at the new records. Custom Metadata types (__mdt) are migrated too: records are created or updated by DeveloperName. Nothing is written until you confirm.</p></div>
    <div class="form-grid">
      <label>From (this org)<input class="input" disabled value="${esc(conn.org?.Name || conn.host)}"></label>
      <label>To org <select data-el="tgt"><option>Detecting…</option></select></label>
      <label>Object <input class="input" list="rc-objs" data-el="obj" placeholder="e.g. Account"><datalist id="rc-objs"></datalist></label>
      <label>WHERE (optional) <input class="input" data-el="where" placeholder="Industry = 'Banking'"></label>
      <label>Max records (up to 200) <input class="input" type="number" data-el="limit" value="20" min="1" max="200"></label>
      <label>Owner <select data-el="owner"><option value="me">Me in the target org</option><option value="drop">Target org default</option></select></label>
    </div>
    <div data-el="kids" class="tags"></div>
    <div class="toolbar"><button class="btn primary" data-a="plan">🔍 Preview</button><span class="grow"></span><button class="btn" data-a="undo" hidden>↩ Delete copied records</button></div>
    <div data-el="out"><div class="empty">Log in to the target org in this browser, pick an object, then click Preview.</div></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  findSessions().then((ss) => {
    const others = ss.filter((s) => s.orgId !== conn.orgId);
    el('tgt').innerHTML = others.length ? others.map((s) => `<option value="${esc(s.orgId)}">${esc(s.host.replace(/\.my\.salesforce\.com$/, ''))}</option>`).join('') : '<option value="">Log in to another org in this browser first</option>';
    el('tgt')._sessions = others;
  });
  conn.describeGlobal().then((g) => {
    $('#rc-objs', root).innerHTML = (g.sobjects || []).filter((o) => (o.createable || isCmdt(o.name)) && o.queryable && !o.deprecatedAndHidden).map((o) => `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join('');
  }).catch(() => {});

  let kidsFor = '';
  el('obj').addEventListener('change', async () => {
    const o = el('obj').value.trim();
    if (o === kidsFor) return;
    kidsFor = o;
    el('kids').innerHTML = '';
    if (!/^\w+$/.test(o) || isCmdt(o)) return;
    try {
      const d = await conn.describe(o);
      const kids = (d.childRelationships || []).filter((c) => c.relationshipName && !/History$|Share$|Feed$|ChangeEvent$|Tag$/.test(c.childSObject) && !['ProcessInstance', 'AttachedContentDocument', 'CombinedAttachment', 'ContentDocumentLink', 'NoteAndAttachment', 'OpenActivity', 'ActivityHistory', 'EmailMessage', 'TopicAssignment', 'RecordAction', 'FlowRecordRelation', 'DuplicateRecordItem', 'CollaborationGroupRecord'].includes(c.childSObject));
      el('kids').innerHTML = kids.length ? `<span class="muted">Also copy child records:</span> ${kids.slice(0, 40).map((c) => `<label class="chk tag"><input type="checkbox" value="${esc(c.relationshipName)}" data-child="${esc(c.childSObject)}" data-field="${esc(c.field)}"> ${esc(c.relationshipName)}</label>`).join('')}` : '';
    } catch (e) { toast(e.message, 'error'); }
  });

  async function connectTarget() {
    const s = (el('tgt')._sessions || []).find((x) => x.orgId === el('tgt').value);
    if (!s) throw new Error('Log in to the target org in this browser first.');
    if (!tgt || tgt.orgId !== s.orgId) { tgt = new SFConnection(s); await tgt.init(); }
    return tgt;
  }

  async function doPlan() {
    const object = el('obj').value.trim();
    if (!/^\w+$/.test(object)) { toast('Type an object API name', 'info'); return; }
    const children = [...root.querySelectorAll('[data-el="kids"] input:checked')].map((i) => ({ relationshipName: i.value, childSObject: i.dataset.child, field: i.dataset.field }));
    const set = (s) => { el('out').innerHTML = spinner(`${s}…`); };
    set('Connecting to the target org');
    try {
      await connectTarget();
      if (isCmdt(object)) { await planCmdt(object, set); return; }
      plan = await preparePlan(conn, tgt, { object, where: el('where').value.trim(), limit: el('limit').value, children, ownerMode: el('owner').value }, set);
      showPlan();
    } catch (e) { el('out').innerHTML = errorBox(e); }
  }

  function showPlan() {
    const p = plan;
    const total = p.parents.length + p.children.reduce((n, c) => n + c.records.length, 0);
    const skipped = [{ object: p.spec.object, list: p.parentPlan.skipped }, ...p.children.filter((c) => c.plan).map((c) => ({ object: c.childSObject, list: c.plan.skipped }))].filter((x) => x.list.length);
    const prod = tgt.isProduction;
    el('out').innerHTML = `
      <div class="cards">
        <div class="card"><div class="k">${esc(p.spec.object)}</div><div class="v">${p.parents.length}</div></div>
        ${p.children.map((c) => `<div class="card"><div class="k">${esc(c.childSObject)}</div><div class="v">${c.error ? '—' : c.records.length}</div>${c.error ? `<div class="muted">${esc(c.error)}</div>` : ''}</div>`).join('')}
        <div class="card"><div class="k">Target</div><div class="v sm">${esc(tgt.org?.Name || tgt.host)}</div><div class="muted">${prod ? '⚠️ PRODUCTION' : tgt.envKind === 'dev' ? 'Developer org' : 'Sandbox'}</div></div>
      </div>
      <p>Fields copied for ${esc(p.spec.object)}: <code>${esc(p.parentPlan.copy.join(', ') || '(none)')}</code></p>
      ${skipped.length ? `<details><summary>${skipped.reduce((n, x) => n + x.list.length, 0)} fields will not be copied</summary>${skipped.map((x) => `<h4>${esc(x.object)}</h4>${table([{ key: 'name', label: 'Field' }, { key: 'reason', label: 'Why' }], x.list)}`).join('')}</details>` : ''}
      <div data-el="sample"></div>
      <div class="toolbar"><button class="btn primary" data-a="go" ${total ? '' : 'disabled'}>📤 Copy ${total} records to ${esc(tgt.org?.Name || tgt.host)}</button></div>`;
    if (p.parents.length) {
      const cols = ['Id', ...p.parentPlan.copy.slice(0, 5)].map((k) => ({ key: k, label: k, render: (r) => esc(r[k] ?? '') }));
      el('sample').innerHTML = `<h4>First records</h4>${table(cols, p.parents.slice(0, 10))}`;
    }
  }

  // ---------- Custom Metadata ----------
  let cmdt = null;
  async function planCmdt(object, set) {
    set(`Reading ${object} records`);
    const [sd, td] = await Promise.all([conn.describe(object), tgt.describe(object).catch(() => null)]);
    if (!td) throw new Error(`${object} does not exist in the target org. Deploy the type and its fields first (package.xml Builder → CustomObject).`);
    const where = el('where').value.trim();
    const { fields, records } = await readCmdt(conn, object, sd, where);
    const tgtNames = new Set((td.fields || []).map((f) => f.name));
    const missing = fields.filter((f) => !tgtNames.has(f.name)).map((f) => f.name);
    const existing = new Set(((await tgt.query(`SELECT DeveloperName FROM ${object}`)).records || []).map((r) => r.DeveloperName));
    const list = records.slice(0, Math.min(+el('limit').value || 200, 2000));
    cmdt = { object, fields: fields.filter((f) => tgtNames.has(f.name)), records: list };
    plan = null;
    const name = tgt.org?.Name || tgt.host;
    const isNew = list.filter((r) => !existing.has(r.DeveloperName)).length;
    el('out').innerHTML = `
      <div class="cards">
        <div class="card"><div class="k">${esc(object)}</div><div class="v">${list.length}</div><div class="muted">records</div></div>
        <div class="card"><div class="k">New in target</div><div class="v">${isNew}</div></div>
        <div class="card"><div class="k">Will be updated</div><div class="v">${list.length - isNew}</div></div>
        <div class="card"><div class="k">Target</div><div class="v sm">${esc(name)}</div><div class="muted">${tgt.isProduction ? '⚠️ PRODUCTION' : tgt.envKind === 'dev' ? 'Developer org' : 'Sandbox'}</div></div>
      </div>
      ${missing.length ? `<div class="warn-box">⚠️ These fields are not in the target org and will be skipped: <code>${esc(missing.join(', '))}</code></div>` : ''}
      <p class="muted">Custom Metadata is deployed as metadata (like a change set). Records with the same DeveloperName are updated. Undo is not available for Custom Metadata.</p>
      ${table([{ key: 'DeveloperName', label: 'DeveloperName' }, { key: 'MasterLabel', label: 'Label' }, ...cmdt.fields.slice(0, 5).map((f) => ({ key: f.name, label: f.name, render: (r) => esc(r[f.name] ?? '') })), { key: 's', label: 'In target', render: (r) => (existing.has(r.DeveloperName) ? 'Update' : 'New') }], list.slice(0, 50))}
      <div class="toolbar"><button class="btn primary" data-a="gocmdt" ${list.length ? '' : 'disabled'}>📤 Deploy ${list.length} records to ${esc(name)}</button></div>`;
  }
  async function doCmdt() {
    const name = tgt.org?.Name || tgt.host;
    const body = modal('Deploy Custom Metadata?', `<p>This deploys <b>${cmdt.records.length}</b> ${esc(cmdt.object)} records to <b>${esc(name)}</b>. Existing records with the same DeveloperName are overwritten.</p>
      ${tgt.isProduction ? '<p class="warn">⚠️ The target is a <b>production</b> org. Type the org name to continue:</p><input class="input" data-el="confirm" placeholder="' + esc(name) + '">' : ''}
      <div class="toolbar"><button class="btn primary" data-ok>Deploy</button><button class="btn" data-close>Cancel</button></div>`, { wide: false });
    body.querySelector('[data-ok]').onclick = async () => {
      const c = body.querySelector('[data-el="confirm"]');
      if (c && c.value.trim() !== name) { toast('The org name does not match', 'info'); return; }
      body.closest('.modal').remove();
      try {
        const r = await deployCmdt(tgt, cmdt.object, cmdt.records, cmdt.fields, { onStatus: (s) => { el('out').innerHTML = spinner(`${s}…`); } });
        el('out').innerHTML = `<div class="cards"><div class="card ${r.errors.length ? 'warn' : 'ok'}"><div class="k">${esc(cmdt.object)}</div><div class="v">${r.deployed} / ${cmdt.records.length}</div><div class="muted">${esc(r.status)}</div></div></div>
          ${r.errors.length ? `<h4>⚠️ ${r.errors.length} not deployed</h4>${table([{ key: 'name', label: 'Record' }, { key: 'error', label: 'Error' }], r.errors)}` : '<p>✅ All records deployed.</p>'}
          ${r.id ? `<p class="muted">Deploy Id ${esc(r.id)} (see it in the Deployments tab of the target org)</p>` : ''}`;
      } catch (e) { el('out').innerHTML = errorBox(e); }
    };
  }

  async function doCopy() {
    const total = plan.parents.length + plan.children.reduce((n, c) => n + c.records.length, 0);
    const name = tgt.org?.Name || tgt.host;
    const body = modal('Copy records?', `<p>This creates <b>${total}</b> new records in <b>${esc(name)}</b>.</p>
      ${tgt.isProduction ? '<p class="warn">⚠️ The target is a <b>production</b> org. Type the org name to continue:</p><input class="input" data-el="confirm" placeholder="' + esc(name) + '">' : ''}
      <p class="muted">You can delete the copied records afterwards with "Delete copied records".</p>
      <div class="toolbar"><button class="btn primary" data-ok>Copy</button><button class="btn" data-close>Cancel</button></div>`, { wide: false });
    body.querySelector('[data-ok]').onclick = async () => {
      const c = body.querySelector('[data-el="confirm"]');
      if (c && c.value.trim() !== name) { toast('The org name does not match', 'info'); return; }
      body.closest('.modal').remove();
      el('out').innerHTML = spinner('Copying…');
      try {
        const res = await executePlan(conn, tgt, plan, (s) => { el('out').innerHTML = spinner(`${s}…`); });
        last = { tgt, created: res.created };
        $('[data-a="undo"]', root).hidden = !res.created.length;
        showResult(res);
      } catch (e) { el('out').innerHTML = errorBox(e); }
    };
  }

  function showResult(res) {
    const groups = [{ object: plan.spec.object, results: res.parents }, ...res.children.map((c) => ({ object: c.childSObject, results: c.results }))];
    const fails = groups.flatMap((g) => g.results.filter((r) => !r.ok).map((r) => ({ object: g.object, source: r.srcId, error: r.errors.join('; ') })));
    const link = (id) => `<a href="https://${esc(tgt.host)}/${esc(id)}" target="_blank" rel="noopener">${esc(id)}</a>`;
    el('out').innerHTML = `
      <div class="cards">${groups.map((g) => `<div class="card"><div class="k">${esc(g.object)}</div><div class="v">${g.results.filter((r) => r.ok).length} / ${g.results.length}</div><div class="muted">copied</div></div>`).join('')}</div>
      ${fails.length ? `<h4>⚠️ ${fails.length} not copied</h4>${table([{ key: 'object', label: 'Object' }, { key: 'source', label: 'Source Id' }, { key: 'error', label: 'Error' }], fails)}` : '<p>✅ All records copied.</p>'}
      ${res.created.length ? `<details><summary>New record Ids</summary><p>${res.created.slice(0, 200).map((c) => `${esc(c.type)} ${link(c.id)}`).join('<br>')}</p></details>` : ''}`;
  }

  async function undo() {
    if (!last || !last.created.length) return;
    const body = modal('Delete copied records?', `<p>This deletes the <b>${last.created.length}</b> records created by the last copy in <b>${esc(last.tgt.org?.Name || last.tgt.host)}</b>. They go to that org's Recycle Bin.</p>
      <div class="toolbar"><button class="btn danger" data-ok>Delete</button><button class="btn" data-close>Cancel</button></div>`, { wide: false });
    body.querySelector('[data-ok]').onclick = async () => {
      body.closest('.modal').remove();
      el('out').innerHTML = spinner('Deleting…');
      try {
        // children first, then parents
        const ids = [...last.created].reverse().map((c) => c.id);
        const n = await deleteAll(last.tgt, ids);
        el('out').innerHTML = `<p>🗑 Deleted ${n} of ${ids.length} records.</p>`;
        last = null; $('[data-a="undo"]', root).hidden = true;
      } catch (e) { el('out').innerHTML = errorBox(e); }
    };
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'plan') doPlan();
    else if (a === 'go') doCopy();
    else if (a === 'gocmdt') doCmdt();
    else if (a === 'undo') undo();
  });
}
