import { $, esc, spinner, errorBox, empty, table, toast, fmtDate, debounce, mdLite, load, save, download, toCSV, stamp } from '../util.js';
import { confirmWrite } from '../guard.js';
import { AI_TYPES, inventory, runPromptTemplate, promptTemplate, listActions, describeAction, actionValue, runAction, listAgents, askAgent, parseTests, checkAnswer, recordInput } from '../agentforce.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let inv = null;
  let actions = [];
  let current = null; // {action, desc}

  root.innerHTML = `
    <div class="pane-head"><h2>🤖 Agentforce Tester</h2><p class="sub">Chat with your agents, run a list of test questions with expected answers, see agents, topics, actions and prompt templates, run a prompt template with test inputs, and test the Flow / Apex actions your agents call, without opening Agent Builder.</p></div>
    <div class="subtabs"><button class="subtab sel" data-sub="chat">💬 Chat</button><button class="subtab" data-sub="tests">🧪 Test cases</button><button class="subtab" data-sub="inv">📋 Inventory</button><button class="subtab" data-sub="pt">💬 Prompt templates</button><button class="subtab" data-sub="act">⚙️ Actions</button></div>
    <section data-pane="chat">
      <div class="toolbar"><label>Agent <select class="input" data-el="agent"><option>Loading agents…</option></select></label>
        <button class="btn sm" data-a="newchat" title="Start a fresh conversation (new session)">🆕 New conversation</button><span class="grow"></span>
        <button class="btn sm" data-a="totest" title="Add your questions in this chat to the Test cases">🧪 Save as test cases</button>
        <button class="btn sm" data-a="transcript">⬇ Transcript</button></div>
      <div class="af-chat" data-el="log"></div>
      <div class="af-send"><textarea class="input" rows="2" data-el="msg" placeholder="Message the agent… (Enter to send, Shift+Enter for a new line)"></textarea><button class="btn primary" data-a="send">Send ➤</button></div>
      <div class="note">Runs the real agent in this org${conn.isProduction ? ' (PRODUCTION)' : ''} as you: its actions can change real records. Each message uses the org's Einstein requests. Needs the agent to be active (Spring '25 or later).</div>
    </section>
    <section data-pane="tests" hidden>
      <p class="muted">One test per line: <code>question | must contain ; !must not contain</code>. Each test starts a fresh conversation unless you tick the box. Checks ignore upper / lower case. Saved per org and agent on this computer.</p>
      <textarea class="input code" rows="7" data-el="tests" placeholder="# Examples&#10;Hi | help&#10;What is the status of case 00001001? | case ; !error&#10;Cancel my order | !I can't"></textarea>
      <div class="toolbar"><label class="chk"><input type="checkbox" data-el="oneSession"> One conversation for all (each test sees the earlier answers)</label><span class="grow"></span>
        <button class="btn sm" data-a="tcsv">⬇ CSV</button><button class="btn primary" data-a="runtests">▶ Run all tests</button></div>
      <div data-el="tout"></div>
    </section>
    <section data-pane="inv" hidden><div class="toolbar"><button class="btn" data-a="inv">⟳ Load</button><span class="grow"></span><a class="btn sm" target="_blank" rel="noopener" href="${esc(conn.lightningUrl || '')}/lightning/setup/EinsteinCopilot/home">↗ Agent Builder</a></div><div data-el="inv">${empty('Click Load.')}</div></section>
    <section data-pane="pt" hidden>
      <div class="form-grid"><label>Prompt template <input class="input" list="af-pt" data-el="ptName" placeholder="API name"><datalist id="af-pt"></datalist></label></div>
      <div class="toolbar"><button class="btn sm" data-a="loadIn">⟳ Reload template</button></div>
      <div data-el="ptInfo"></div>
      <div data-el="ptRows"></div>
      <div class="toolbar"><button class="btn sm" data-a="addRow">＋ Input</button><span class="grow"></span>
        <button class="btn" data-a="preview" title="Fills in the prompt without calling the AI">👁 Preview prompt</button><button class="btn primary" data-a="generate">✨ Generate</button></div>
      <div data-el="ptOut"></div>
    </section>
    <section data-pane="act" hidden>
      <div class="toolbar"><input class="input" data-el="aq" placeholder="Filter actions…"><button class="btn" data-a="actions">⟳ Load actions</button></div>
      <div class="split-2"><div data-el="alist" class="picklist" style="max-height:420px;overflow:auto">${empty('Click "Load actions".')}</div><div data-el="aform"></div></div>
    </section>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const rows = [{ name: '', value: '' }];
  let loadedFor = '';

  // Loads the template like Prompt Builder shows it: details, text and inputs (object inputs get a record search).
  async function loadInputs() {
    const name = el('ptName').value.trim();
    if (!name || name === loadedFor) return;
    el('ptInfo').innerHTML = spinner('Reading the template…');
    el('ptOut').innerHTML = '';
    try {
      const t = await promptTemplate(conn, name);
      loadedFor = name;
      rows.length = 0;
      t.inputs.forEach((p) => rows.push({ name: p.name, label: p.label, type: p.type, sobject: p.sobject, required: p.required, kind: p.sobject ? 'sobject' : 'text', value: '', display: '' }));
      if (!rows.length) rows.push({ name: '', value: '' });
      drawRows();
      rows.forEach((x, i) => { if (x.kind === 'sobject') fillRecords(i); });
      el('ptInfo').innerHTML = `<div class="card"><b>${esc(t.label || name)}</b> <span class="muted mini">${esc(name)}</span>
        <div class="muted mini">${[t.type && `Type: ${t.type}`, t.relatedEntity && `Object: ${t.relatedEntity}`, t.status && `Version: ${t.status}`, t.model && `Model: ${t.model}`].filter(Boolean).map(esc).join(' · ')}</div>
        ${t.content ? `<details><summary>Template text</summary><pre class="log" style="white-space:pre-wrap">${esc(t.content)}</pre></details>` : ''}
        <div class="muted mini">${t.inputs.length ? `${t.inputs.length} input(s). Fill them in, then Preview (no AI call) or Generate.` : 'This template has no inputs. Add one by hand if it needs any.'}</div></div>`;
    } catch (e) { el('ptInfo').innerHTML = errorBox(e) + '<div class="note">Could not read the template metadata. You can still add inputs by hand.</div>'; }
  }
  // Object inputs: a list of records to choose from (latest first), filtered by the search box.
  // The object's own name field is used (Title for ContentDocument, CaseNumber for Case…).
  async function fillRecords(i, q = '') {
    const r = rows[i];
    if (!r || !/^\w+$/.test(r.sobject || '')) return;
    try {
      if (!r.nf) { const d = await conn.describe(r.sobject); r.nf = (d.fields.find((f) => f.nameField) || { name: 'Id' }).name; }
      const lit = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, '\\$&');
      const where = q && r.nf !== 'Id' ? ` WHERE ${r.nf} LIKE '%${lit}%'` : '';
      const soql = `SELECT Id, ${r.nf === 'Id' ? 'Id' : r.nf} FROM ${r.sobject}${where}`;
      let recs;
      try { recs = (await conn.query(`${soql} ORDER BY LastModifiedDate DESC LIMIT 25`)).records; } catch (e) { recs = (await conn.query(`${soql} LIMIT 25`)).records; }
      r.opts = recs.map((x) => ({ id: x.Id, label: x[r.nf] || x.Id }));
      r.err = '';
    } catch (e) { r.opts = []; r.err = e.message; }
    const sel = root.querySelector(`select[data-row="${i}"]`);
    if (sel) sel.innerHTML = recOptions(r);
    const note = root.querySelector(`[data-rnote="${i}"]`);
    if (note) note.textContent = r.err ? `Could not list ${r.sobject} records: ${r.err}` : r.opts.length ? '' : `No ${r.sobject} records${q ? ` match "${q}"` : ''}.`;
  }
  const recOptions = (r) => `<option value="">— choose a ${esc(r.sobject)} —</option>`
    + (r.value && !(r.opts || []).some((o) => o.id === r.value) ? `<option value="${esc(r.value)}" selected>${esc(r.value)}</option>` : '')
    + (r.opts || []).map((o) => `<option value="${esc(o.id)}" ${o.id === r.value ? 'selected' : ''}>${esc(o.label)} · ${esc(o.id)}</option>`).join('');
  const searchRecords = debounce((i, q) => {
    const note = root.querySelector(`[data-rnote="${i}"]`);
    if (/^[a-zA-Z0-9]{12,20}$/.test(q) && /\d/.test(q) && /[a-z]/i.test(q) && !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(q)) {
      if (note) note.textContent = `"${q}" looks like an Id but has ${q.length} characters; a Salesforce Id has 15 or 18. Check for a missing or extra character.`;
      return;
    }
    if (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(q)) { rows[i].value = q; const sel = root.querySelector(`select[data-row="${i}"]`); if (sel) sel.innerHTML = recOptions(rows[i]); return; }
    fillRecords(i, q);
  }, 300);

  // ---------- inventory ----------
  async function loadInventory() {
    el('inv').innerHTML = spinner('Reading Agentforce metadata…');
    try {
      inv = await inventory(conn);
      const missing = AI_TYPES.filter(([t]) => inv[t] === null).map(([, l]) => l);
      el('inv').innerHTML = `<div class="cards small">${AI_TYPES.map(([t, l]) => `<div class="card"><div class="v">${inv[t] ? inv[t].length : '—'}</div><div class="l">${l}</div></div>`).join('')}</div>
        ${missing.length === AI_TYPES.length ? '<div class="note">No Agentforce metadata found. Agentforce may not be turned on in this org.</div>' : ''}
        ${AI_TYPES.filter(([t]) => inv[t] && inv[t].length).map(([t, l]) => `<details ${t === 'Bot' ? 'open' : ''}><summary><b>${l}</b> (${inv[t].length})</summary>${table([{ key: 'fullName', label: 'API name', render: (x) => `<code>${esc(x.fullName)}</code>` }, { key: 'lastModifiedByName', label: 'Changed by' }, { key: 'lastModifiedDate', label: 'Changed', render: (x) => esc(fmtDate(x.lastModifiedDate)) }], inv[t])}</details>`).join('')}`;
      $('#af-pt', root).innerHTML = (inv.GenAiPromptTemplate || []).map((x) => `<option value="${esc(x.fullName)}">`).join('');
    } catch (e) { el('inv').innerHTML = errorBox(e); }
  }

  // ---------- prompt templates ----------
  function drawRows() {
    el('ptRows').innerHTML = rows.map((r, i) => (r.type ? `<div class="card" style="margin:6px 0"><label><b>${esc(r.label)}</b>${r.required ? ' <span style="color:var(--bad)">*</span>' : ''} <span class="muted mini">${esc(r.name)} · ${esc(r.type)}</span>
        ${r.kind === 'sobject'
    ? `<div class="toolbar" style="margin-top:4px"><select class="input" data-row="${i}" data-k="value" style="flex:2">${recOptions(r)}</select><input class="input" data-srch="${i}" placeholder="🔍 Search ${esc(r.sobject)} or paste an Id" autocomplete="off" style="flex:1"></div><div class="muted mini" data-rnote="${i}"></div>`
    : `<textarea class="input" rows="2" data-row="${i}" data-k="value" placeholder="Text value" style="width:100%;display:block;margin-top:4px">${esc(r.value)}</textarea>`}</label></div>`
      : `<div class="toolbar"><input class="input" data-row="${i}" data-k="name" value="${esc(r.name)}" placeholder="Input name, e.g. Account" style="width:240px"><input class="input" data-row="${i}" data-k="value" value="${esc(r.value)}" placeholder="Record Id or text" style="flex:1"><button class="btn sm" data-del="${i}">✕</button></div>`)).join('');
  }
  async function runPt(preview) {
    const name = el('ptName').value.trim();
    if (!name) { toast('Type the prompt template API name', 'info'); return; }
    const miss = rows.filter((r) => r.required && !String(r.value || '').trim()).map((r) => r.label);
    if (miss.length) { toast(`Fill in: ${miss.join(', ')}`, 'info'); return; }
    const badId = rows.find((r) => r.kind === 'sobject' && r.value && !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(r.value).trim()));
    if (badId) { toast(`${badId.label}: choose a record from the list`, 'info'); return; }
    el('ptOut').innerHTML = spinner(preview ? 'Filling in the prompt…' : 'Generating…');
    try {
      const r = await runPromptTemplate(conn, name, rows, { preview });
      el('ptOut').innerHTML = `<div class="muted mini">${preview ? 'Preview' : 'Generated'} in ${(r.ms / 1000).toFixed(1)} s</div>
        ${r.generations.length && !preview ? `<h3>Response</h3>${r.generations.map((g) => `<div class="card"><pre style="white-space:pre-wrap;margin:0">${esc(g)}</pre></div>`).join('')}` : ''}
        <details ${preview ? 'open' : ''}><summary><b>Resolved prompt</b> (what is sent to the model)</summary><pre class="log" style="white-space:pre-wrap">${esc(r.prompt || '(empty)')}</pre></details>
        ${r.safety ? `<details><summary>Trust Layer safety scores</summary><pre class="log mini">${esc(JSON.stringify(r.safety, null, 2))}</pre></details>` : ''}`;
    } catch (e) { el('ptOut').innerHTML = errorBox(e) + '<div class="note">Check the template API name and the input names. Generating uses Einstein requests from your org\'s allowance; Preview does not.</div>'; }
  }

  // ---------- actions ----------
  async function loadActions() {
    el('alist').innerHTML = spinner('Loading Flow and Apex actions…');
    try { actions = await listActions(conn); drawActions(); } catch (e) { el('alist').innerHTML = errorBox(e); }
  }
  function drawActions() {
    const q = el('aq').value.trim().toLowerCase();
    const list = actions.filter((a) => !q || `${a.label} ${a.name}`.toLowerCase().includes(q));
    el('alist').innerHTML = list.length ? list.map((a) => `<a href="#" class="ced-item" data-act="${esc(a.kind + ':' + a.name)}">${a.kind === 'flow' ? '🌊' : '⚡'} ${esc(a.label)} <span class="muted mini">${esc(a.name)}</span></a>`).join('') : empty('No invocable actions found.');
  }
  async function openAction(key) {
    const [kind, ...n] = key.split(':');
    const a = actions.find((x) => x.kind === kind && x.name === n.join(':'));
    el('aform').innerHTML = spinner('Reading inputs…');
    try {
      const desc = await describeAction(conn, a);
      current = { a, desc };
      el('aform').innerHTML = `<div class="card"><b>${a.kind === 'flow' ? '🌊 Flow' : '⚡ Apex'}: ${esc(desc.label || a.label)}</b>${desc.description ? `<div class="muted">${esc(desc.description)}</div>` : ''}
        ${desc.inputs.length ? `<div class="fd-grid" style="margin-top:10px">${desc.inputs.map((p, i) => {
    const obj = sobjOf(p);
    return `<label title="${esc(p.description || '')}"><span><b>${esc(p.label || p.name)}</b>${p.required ? ' <span style="color:var(--bad)">*</span>' : ''} <span class="muted mini">${esc(obj || String(p.type || '').toLowerCase())}${p.maxOccurs > 1 ? ' · list' : ''}${p.label && p.label !== p.name ? ` · ${esc(p.name)}` : ''}</span></span>
      ${String(p.type).toUpperCase() === 'BOOLEAN' ? `<select class="input" data-in="${esc(p.name)}"><option value="">(not set)</option><option>true</option><option>false</option></select>`
    : obj ? `<input class="input" data-in="${esc(p.name)}" list="aa-r${i}" data-obj="${esc(obj)}" placeholder="Search ${esc(obj)} or paste an Id" autocomplete="off"><datalist id="aa-r${i}"></datalist>`
      : `<input class="input" data-in="${esc(p.name)}" placeholder="${esc(p.description || '')}">`}</label>`;
  }).join('')}</div>` : '<div class="muted">No inputs.</div>'}
        <div class="toolbar"><span class="grow"></span><button class="btn primary" data-a="runAct">▶ Run action</button></div>
        <div class="note">⚠️ This runs the real action in this org${conn.isProduction ? ' (PRODUCTION)' : ''}. If it creates or changes records, those changes are real.</div>
        <div data-el="aout"></div></div>`;
      el('aform').querySelectorAll('[data-obj]').forEach((inp) => {
        const fill = () => recPick(inp.dataset.obj, inp.value.trim()).then((opts) => { inp.list.innerHTML = opts; });
        fill(); inp.addEventListener('input', debounce(fill, 300));
      });
    } catch (e) { el('aform').innerHTML = errorBox(e); }
  }
  // The object of an SObject input ("SOBJECT" with sobjectType, or a type like "SOBJECT_Case").
  const sobjOf = (p) => (String(p.type || '').toUpperCase().startsWith('SOBJECT') ? (p.sobjectType || String(p.type).split(/[_:]/).slice(1).join('_') || 'SObject') : '');
  const nameFields = {};
  async function recPick(obj, q) {
    try {
      if (!/^\w+$/.test(obj)) return '';
      if (!nameFields[obj]) nameFields[obj] = ((await conn.describe(obj)).fields.find((f) => f.nameField) || { name: 'Id' }).name;
      const nf = nameFields[obj]; const lit = q.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const r = await conn.query(`SELECT Id${nf !== 'Id' ? `, ${nf}` : ''} FROM ${obj}${q && nf !== 'Id' && !/^[a-zA-Z0-9]{15,18}$/.test(q) ? ` WHERE ${nf} LIKE '%${lit}%'` : ''} ORDER BY LastModifiedDate DESC LIMIT 20`);
      return r.records.map((x) => `<option value="${esc(x.Id)}">${esc(x[nf] || x.Id)}</option>`).join('');
    } catch { return ''; }
  }
  async function runCurrent() {
    const { a, desc } = current;
    const inputs = {};
    for (const p of desc.inputs) {
      const raw = root.querySelector(`[data-in="${CSS.escape(p.name)}"]`).value.trim();
      const obj = sobjOf(p);
      if (obj && raw) {
        // An SObject input takes the record itself: read it, so the action sees its fields as in Agent Builder.
        if (!/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(raw)) { toast(`${p.label || p.name}: choose a ${obj} record from the list or paste its Id`, 'info'); return; }
        try { inputs[p.name] = recordInput(await conn.rest(`/sobjects/${obj}/${raw}`), obj); } catch (e) { toast(`${p.label || p.name}: ${e.message}`, 'bad'); return; }
        continue;
      }
      const v = actionValue(raw, p); if (v !== undefined) inputs[p.name] = v;
    }
    const miss = desc.inputs.filter((p) => p.required && inputs[p.name] === undefined).map((p) => p.label || p.name);
    if (miss.length) { toast(`Fill in: ${miss.join(', ')}`, 'info'); return; }
    if (conn.isProduction && !(await confirmWrite(conn, 'Run this action in PRODUCTION? Any records it changes are changed for real.'))) return;
    const out = el('aout');
    out.innerHTML = spinner('Running…');
    try {
      const r = await runAction(conn, a, inputs);
      out.innerHTML = `<div class="${r.ok ? '' : 'card warn'}"><b>${r.ok ? '✅ Success' : '❌ Failed'}</b> <span class="muted mini">${(r.ms / 1000).toFixed(1)} s</span>
        ${r.errors.length ? `<div>${r.errors.map((x) => esc(x)).join('<br>')}</div>` : ''}
        <pre class="log mini">${esc(JSON.stringify(r.outputs, null, 2))}</pre></div>`;
    } catch (e) { out.innerHTML = errorBox(e); }
  }

  // ---------- chat ----------
  let agents = [];
  let chat = { sessionId: '', turns: [], prodOk: false };
  const agentName = () => el('agent').value;
  async function loadAgents() {
    try {
      agents = await listAgents(conn);
      el('agent').innerHTML = agents.length ? agents.map((a) => `<option value="${esc(a.name)}">${esc(a.label)}</option>`).join('') : '<option value="">No active agents</option>';
      const last = await load(`afAgent:${conn.orgId}`, '');
      if (agents.some((a) => a.name === last)) el('agent').value = last;
      if (!agents.length) el('log').innerHTML = '<div class="note">No active agent found. Activate an agent in Agent Builder, then reopen this tab.</div>';
    } catch (e) {
      el('agent').innerHTML = '<option value="">Not available</option>';
      el('log').innerHTML = `${errorBox(e)}<div class="note">Chatting needs an active Agentforce agent and Spring '25 or later (the "generateAiAgentResponse" action).</div>`;
    }
    drawChat(); loadTests();
  }
  function drawChat() {
    if (!agents.length) return;
    el('log').innerHTML = chat.turns.length ? chat.turns.map((t) => `<div class="af-msg ${t.who}">${t.who === 'me' ? esc(t.text) : t.err ? `<span class="err-n">⚠ ${esc(t.err)}</span>` : mdLite(t.text || '(empty answer)')}
        ${t.ms ? `<div class="af-meta">${(t.ms / 1000).toFixed(1)} s${t.raw ? ` · <details><summary>raw</summary><pre class="log mini">${esc(JSON.stringify(t.raw, null, 2))}</pre></details>` : ''}</div>` : ''}</div>`).join('')
      : `<div class="af-empty">Say hello to <b>${esc(agents.find((a) => a.name === agentName())?.label || 'the agent')}</b>. Try: ${['Hi', 'What can you help me with?'].map((x) => `<button class="btn sm ghost" data-say="${esc(x)}">${esc(x)}</button>`).join(' ')}</div>`;
    el('log').scrollTop = el('log').scrollHeight;
  }
  async function send(text) {
    text = (text || '').trim();
    if (!text || !agentName()) return;
    if (conn.isProduction && !chat.prodOk) {
      if (!(await confirmWrite(conn, 'Chat with this agent in PRODUCTION? Its actions run for real as you.'))) return;
      chat.prodOk = true;
    }
    el('msg').value = '';
    chat.turns.push({ who: 'me', text });
    const wait = { who: 'bot', text: '…thinking' };
    chat.turns.push(wait); drawChat();
    el('log').lastElementChild.innerHTML = spinner('The agent is thinking…');
    try {
      const r = await askAgent(conn, agentName(), text, chat.sessionId);
      chat.sessionId = r.sessionId;
      Object.assign(wait, { text: r.text, ms: r.ms, raw: r.raw });
    } catch (e) { Object.assign(wait, { text: '', err: e.message }); }
    drawChat();
  }
  const newChat = () => { chat = { sessionId: '', turns: [], prodOk: chat.prodOk }; drawChat(); };

  // ---------- test cases ----------
  let results = [];
  const testsKey = () => `afTests:${conn.orgId}:${agentName()}`;
  async function loadTests() { if (agentName()) el('tests').value = await load(testsKey(), ''); }
  async function runTests() {
    const list = parseTests(el('tests').value);
    if (!list.length) { toast('Add at least one test line', 'info'); return; }
    if (!agentName()) { toast('Pick an agent first', 'info'); return; }
    await save(testsKey(), el('tests').value);
    if (!confirm(`Run ${list.length} test(s) against ${agentName()}? Each one is a real agent call and uses Einstein requests.`)) return;
    if (conn.isProduction && !(await confirmWrite(conn, 'Run these tests in PRODUCTION? The agent\'s actions run for real.'))) return;
    const one = el('oneSession').checked;
    let sid = '';
    results = [];
    const out = el('tout');
    for (const [i, t] of list.entries()) {
      out.innerHTML = spinner(`Test ${i + 1} of ${list.length}: ${t.q}`);
      try {
        const r = await askAgent(conn, agentName(), t.q, one ? sid : '');
        sid = r.sessionId;
        const c = checkAnswer(r.text, t);
        results.push({ n: i + 1, q: t.q, pass: c.pass, ms: r.ms, answer: r.text, why: [c.missing.length && `missing: ${c.missing.join(', ')}`, c.found.length && `should not say: ${c.found.join(', ')}`].filter(Boolean).join(' · ') });
      } catch (e) { results.push({ n: i + 1, q: t.q, pass: false, ms: 0, answer: '', why: `error: ${e.message}` }); }
    }
    const ok = results.filter((r) => r.pass).length;
    const avg = results.reduce((a, r) => a + r.ms, 0) / results.length / 1000;
    out.innerHTML = `<div class="cards small"><div class="card ${ok === results.length ? 'ok' : 'bad'}"><div class="v">${ok} / ${results.length}</div><div class="l">passed</div></div><div class="card"><div class="v">${avg.toFixed(1)} s</div><div class="l">average answer time</div></div></div>
      ${table([{ key: 'n', label: '#' }, { key: 'pass', label: 'Result', render: (r) => (r.pass ? '✅ Pass' : '❌ Fail') }, { key: 'q', label: 'Question' }, { key: 'answer', label: 'Answer', render: (r) => `<div class="af-ans">${esc(r.answer)}</div>` }, { key: 'why', label: 'Why it failed' }, { key: 'ms', label: 'Time', render: (r) => (r.ms ? `${(r.ms / 1000).toFixed(1)} s` : '') }], results, { rowAttrs: (r) => (r.pass ? '' : 'class="row-bad"') })}`;
  }

  root.addEventListener('keydown', (e) => {
    if (e.target === el('msg') && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(el('msg').value); }
  });
  el('agent').addEventListener('change', () => { save(`afAgent:${conn.orgId}`, agentName()); newChat(); loadTests(); });
  el('tests').addEventListener('change', () => { if (agentName()) save(testsKey(), el('tests').value); });

  root.addEventListener('input', (e) => {
    const r = e.target.closest('[data-row]');
    const sr = e.target.closest('[data-srch]');
    if (sr) { searchRecords(+sr.dataset.srch, sr.value.trim()); return; }
    if (r) { rows[+r.dataset.row][r.dataset.k] = r.value; return; }
    if (e.target === el('aq')) drawActions();
  });
  el('ptName').addEventListener('change', loadInputs);
  root.addEventListener('click', (e) => {
    const sub = e.target.closest('[data-sub]');
    if (sub) {
      root.querySelectorAll('[data-sub]').forEach((b) => b.classList.toggle('sel', b === sub));
      root.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== sub.dataset.sub; });
      if (sub.dataset.sub === 'pt' && !inv) loadInventory();
      return;
    }
    const say = e.target.closest('[data-say]');
    if (say) { send(say.dataset.say); return; }
    const d = e.target.closest('[data-del]');
    if (d) { rows.splice(+d.dataset.del, 1); if (!rows.length) rows.push({ name: '', value: '' }); drawRows(); return; }
    const act = e.target.closest('[data-act]');
    if (act) { e.preventDefault(); openAction(act.dataset.act); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const k = a.dataset.a;
    if (k === 'inv') loadInventory();
    if (k === 'send') send(el('msg').value);
    if (k === 'newchat') newChat();
    if (k === 'runtests') runTests();
    if (k === 'tcsv') { if (!results.length) { toast('Run the tests first', 'info'); return; } download(`agent-tests_${agentName()}_${stamp()}.csv`, toCSV(['n', 'q', 'pass', 'answer', 'why', 'ms'], results)); }
    if (k === 'transcript') {
      if (!chat.turns.length) { toast('Nothing to save yet', 'info'); return; }
      download(`agent-chat_${agentName()}_${stamp()}.md`, `# Chat with ${agentName()}\n\n${chat.turns.map((t) => `**${t.who === 'me' ? 'You' : 'Agent'}:** ${t.err ? `⚠ ${t.err}` : t.text}`).join('\n\n')}\n`, 'text/markdown');
    }
    if (k === 'totest') {
      const qs = chat.turns.filter((t) => t.who === 'me').map((t) => t.text.replace(/\s+/g, ' '));
      if (!qs.length) { toast('Ask something first', 'info'); return; }
      el('tests').value = `${el('tests').value.trim()}\n${qs.join('\n')}`.trim(); save(testsKey(), el('tests').value);
      toast(`${qs.length} question(s) added to Test cases: add the expected words after |`, 'ok');
    }
    if (k === 'addRow') { rows.push({ name: '', value: '' }); drawRows(); }
    if (k === 'loadIn') { loadedFor = ''; loadInputs(); }
    if (k === 'preview') runPt(true);
    if (k === 'generate') runPt(false);
    if (k === 'actions') loadActions();
    if (k === 'runAct') runCurrent();
  });
  drawRows();
  loadAgents();
  return {};
}
