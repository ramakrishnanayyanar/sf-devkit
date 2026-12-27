// 📧 Template & Callout Tester: preview an email template for a record (nothing is sent), and try a callout
// through a Named Credential, both through anonymous Apex in the connected org.
import { $, esc, spinner, errorBox, empty, toast, debounce } from '../util.js';
import { confirmWrite } from '../guard.js';
import { readPieces } from '../flowdebug.js';
import { templateApex, calloutApex } from '../tester.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📧 Template & Callout Tester</h2>
      <p class="sub">See how an email template looks for a real record, without sending it. Try a REST call through a Named Credential and see the status, headers and body. Both run as anonymous Apex, as you.</p></div>
    <div class="dc-tabs"><button class="dc-tab on" data-v="tpl">📧 Email template</button><button class="dc-tab" data-v="call">🔌 Named Credential callout</button></div>
    <div data-p="tpl">
      <div class="form-grid">
        <label>Template <input class="input" data-el="tpl" list="tsTpl" placeholder="Type a template name…" autocomplete="off"><datalist id="tsTpl"></datalist></label>
        <label>Recipient type <select class="input" data-el="whoObj"><option>Contact</option><option>Lead</option><option>User</option></select></label>
        <label>Recipient <input class="input" data-el="who" list="tsWho" autocomplete="off" placeholder="Type a name, or paste an Id"><datalist id="tsWho"></datalist></label>
        <label>Related object (for {!Account.Name}…) <select class="input" data-el="whatObj"><option value="">— none —</option><option>Account</option></select></label>
        <label>Related record <input class="input" data-el="what" list="tsWhat" autocomplete="off" placeholder="Type a name, or paste an Id"><datalist id="tsWhat"></datalist></label>
      </div>
      <div class="toolbar"><span class="grow"></span><button class="btn primary" data-a="render">👁 Preview</button></div>
      <div data-el="tplout"></div>
    </div>
    <div data-p="call" hidden>
      <div class="form-grid">
        <label>Named Credential <input class="input" data-el="nc" list="tsNc" placeholder="Type its name…" autocomplete="off"><datalist id="tsNc"></datalist></label>
        <label>Method <select class="input" data-el="m">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((x) => `<option>${x}</option>`).join('')}</select></label>
        <label>Path <input class="input" data-el="path" placeholder="/v1/items?limit=5"></label>
      </div>
      <label>Headers (one per line, Name: value) <textarea class="code" rows="3" data-el="hdr" placeholder="Content-Type: application/json"></textarea></label>
      <label>Body <textarea class="code" rows="5" data-el="body" placeholder='{"name": "test"}'></textarea></label>
      <div class="toolbar"><span class="muted mini">The Named Credential adds the authentication. POST, PUT, PATCH and DELETE change data in the other system.</span><span class="grow"></span><button class="btn primary" data-a="call">▶ Send</button></div>
      <div data-el="callout"></div>
    </div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let tpls = []; let ncs = [];
  conn.query('SELECT Id, Name, DeveloperName, TemplateType, Folder.Name FROM EmailTemplate ORDER BY Name', { max: 5000 }).then((r) => {
    tpls = r.records; $('#tsTpl', root).innerHTML = tpls.map((t) => `<option value="${esc(t.Name)}">${esc(t.TemplateType)}${t.Folder?.Name ? ` · ${esc(t.Folder.Name)}` : ''}</option>`).join('');
  }).catch(() => {});
  conn.query('SELECT DeveloperName, MasterLabel, Endpoint FROM NamedCredential ORDER BY DeveloperName').then((r) => {
    ncs = r.records; $('#tsNc', root).innerHTML = ncs.map((n) => `<option value="${esc(n.DeveloperName)}">${esc(n.MasterLabel)}${n.Endpoint ? ` · ${esc(n.Endpoint)}` : ''}</option>`).join('');
  }).catch(() => {});

  // Record lookups: pick the object, then a record of it (recently viewed when empty, else a name search).
  const nameField = new Map();
  async function nameOf(obj) {
    if (!nameField.has(obj)) nameField.set(obj, conn.describe(obj).then((d) => (d.fields.find((f) => f.nameField) || { name: 'Id' }).name).catch(() => 'Id'));
    return nameField.get(obj);
  }
  async function lookup(objSel, input, list) {
    const obj = objSel.value; const q = input.value.trim();
    if (!obj) { $(list, root).innerHTML = ''; return; }
    if (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(q)) return;
    let recs = [];
    try {
      const nf = await nameOf(obj);
      if (q.length < 2) {
        recs = (await conn.query(`SELECT Id, Name FROM RecentlyViewed WHERE Type = '${obj.replace(/\W/g, '')}' ORDER BY LastViewedDate DESC LIMIT 15`)).records;
        if (!recs.length) recs = (await conn.query(`SELECT Id, ${nf === 'Id' ? '' : `${nf}, `}LastModifiedDate FROM ${obj} ORDER BY LastModifiedDate DESC LIMIT 15`)).records.map((r) => ({ Id: r.Id, Name: r[nf] }));
      } else {
        const like = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (m) => `\\${m}`);
        recs = (await conn.query(`SELECT Id, ${nf === 'Id' ? '' : `${nf}, `}LastModifiedDate FROM ${obj} WHERE ${nf} LIKE '%${like}%'${obj === 'User' ? ' AND IsActive = true' : ''} ORDER BY LastModifiedDate DESC LIMIT 25`)).records.map((r) => ({ Id: r.Id, Name: r[nf] }));
      }
    } catch { return; }
    $(list, root).innerHTML = recs.map((r) => `<option value="${esc(r.Id)}">${esc(r.Name || r.Id)} · ${esc(obj)}</option>`).join('');
  }
  const who = el('who'); const what = el('what'); const whoObj = el('whoObj'); const whatObj = el('whatObj');
  who.addEventListener('input', debounce(() => lookup(whoObj, who, '#tsWho'), 300));
  what.addEventListener('input', debounce(() => lookup(whatObj, what, '#tsWhat'), 300));
  who.addEventListener('focus', () => { if (!who.value) lookup(whoObj, who, '#tsWho'); });
  what.addEventListener('focus', () => { if (!what.value) lookup(whatObj, what, '#tsWhat'); });
  whoObj.addEventListener('change', () => { who.value = ''; lookup(whoObj, who, '#tsWho'); who.focus(); });
  whatObj.addEventListener('change', () => { what.value = ''; what.disabled = !whatObj.value; lookup(whatObj, what, '#tsWhat'); if (whatObj.value) what.focus(); });
  what.disabled = true;
  // Every object you can query, for the related record.
  conn.describeGlobal().then((g) => {
    const objs = g.sobjects.filter((o) => o.queryable && o.searchable && !o.customSetting && !/(History|Share|Feed|ChangeEvent|__mdt)$/.test(o.name)).map((o) => o.name).sort();
    whatObj.innerHTML = `<option value="">— none —</option>${objs.map((o) => `<option${o === 'Account' ? ' selected' : ''}>${esc(o)}</option>`).join('')}`;
    what.disabled = !whatObj.value;
  }).catch(() => {});

  async function runApex(code, tag, out) {
    const r = await conn.executeAnonymousWithLog(code, [['Apex_code', 'DEBUG'], ['Callout', 'INFO']]);
    if (!r.compiled) throw new Error(r.compileProblem);
    if (!r.success) throw new Error(r.exceptionMessage);
    const json = readPieces(r.debugLog, tag);
    if (!json) throw new Error('The answer did not come back in the debug log (it may be too large).');
    return JSON.parse(json);
  }

  async function render() {
    const out = el('tplout');
    try {
      const name = el('tpl').value.trim();
      const t = tpls.find((x) => x.Name === name || x.DeveloperName === name || x.Id === name);
      if (!t) { toast('Pick a template from the list', 'info'); return; }
      out.innerHTML = spinner('Rendering…');
      const res = await runApex(templateApex(t.Id, el('who').value.trim(), el('what').value.trim()), 'TPL_OUT', out);
      out.innerHTML = `<div class="card"><div><b>Subject:</b> ${esc(res.subject || '')}</div></div>
        ${res.html ? `<h4>HTML</h4><iframe sandbox="" title="Email preview" style="width:100%;height:55vh;border:1px solid var(--line);border-radius:8px;background:#fff"></iframe>` : ''}
        ${res.text ? `<h4>Plain text</h4><pre class="log">${esc(res.text)}</pre>` : ''}`;
      const fr = out.querySelector('iframe'); if (fr) fr.srcdoc = res.html; // sandboxed: no scripts, no access to this page
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  async function call() {
    const out = el('callout');
    try {
      const m = el('m').value;
      const headers = el('hdr').value.split('\n').map((l) => l.split(':')).filter((p) => p.length > 1 && p[0].trim()).map(([k, ...v]) => [k.trim(), v.join(':').trim()]);
      const code = calloutApex(el('nc').value.trim(), { method: m, path: el('path').value.trim(), headers, body: el('body').value });
      if (m !== 'GET' && !(await confirmWrite(conn, `Send a ${m} to ${el('nc').value.trim()}? It can change data in that system.${conn.isProduction ? '\n\nThis is PRODUCTION: the call goes to the live system behind this Named Credential.' : ''}`, { typeName: true }))) return;
      out.innerHTML = spinner('Calling…');
      const res = await runApex(code, 'CALL_OUT', out);
      let pretty = res.body;
      try { pretty = JSON.stringify(JSON.parse(res.body), null, 2); } catch { /* not JSON */ }
      out.innerHTML = `<div class="card ${res.code >= 400 ? 'warn' : ''}"><b>${esc(res.code)} ${esc(res.status)}</b> <span class="muted mini">${esc(res.ms)} ms</span>
        <details><summary>Headers (${Object.keys(res.headers || {}).length})</summary><pre class="log mini">${esc(Object.entries(res.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'))}</pre></details></div>
        ${pretty ? `<pre class="log" style="max-height:55vh;overflow:auto">${esc(pretty)}</pre>` : empty('No body.')}`;
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', (e) => {
    const v = e.target.closest('[data-v]');
    if (v) { root.querySelectorAll('[data-v]').forEach((b) => b.classList.toggle('on', b === v)); root.querySelectorAll('[data-p]').forEach((p) => { p.hidden = p.dataset.p !== v.dataset.v; }); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'render') render();
    if (a === 'call') call();
  });
  return {};
}
