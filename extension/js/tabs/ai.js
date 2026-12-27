import { $, esc, spinner, errorBox, load, save, toast, mdLite } from '../util.js';
import { getPolicy } from '../policy.js';
import { orgAiAvailable, ORG_MODELS } from '../orgai.js';
import { askClaude, modelFor, SF_SYSTEM } from '../ai.js';

const QUICK = [
  ['✍️ Write a SOQL', 'Write a SOQL query that '],
  ['⚡ Write a trigger', 'Write a bulkified Apex trigger with a handler class that '],
  ['🔢 Formula help', 'Write a Salesforce formula field that '],
  ['🌊 Flow or Apex?', 'Should I build this with a Flow or Apex, and why: '],
  ['🛡️ Best practice', 'What is the Salesforce best practice for '],
  ['🧩 LWC', 'Write a Lightning Web Component that '],
];

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🤖 AI Assistant</h2>
      <p class="sub">Answered by <b>this org's own Agentforce AI</b>, through Salesforce's Einstein Trust Layer: no API key, and your code never leaves Salesforce. Nothing is sent unless you click an AI button. Each question uses the org's Einstein requests (see 📈 Agentforce Usage).</p></div>
    <div class="detail" data-el="setup">
      <h3>Setup</h3>
      <div class="form-grid">
        <label>Model <input class="input" list="aiModels" data-el="model" placeholder="sfdc_ai__DefaultGPT41"><datalist id="aiModels">${ORG_MODELS.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</datalist></label>
        <label><span>&nbsp;</span><button class="btn primary" data-a="enable">Save & check this org</button></label>
      </div>
      <div class="note" data-el="status"></div>
      <div class="note">⚡ Uses Salesforce's Models API inside the connected org. Needs Einstein Generative AI / Agentforce turned on and your user allowed to run anonymous Apex. Model: a <code>sfdc_ai__…</code> API name from Setup → Einstein Studio, or your own configured model. <a href="#" data-a="usage">📈 See this org's AI usage</a></div>
      <label class="mini"><input type="checkbox" data-el="preview"> Show me exactly what will be sent before every AI request</label>
    </div>

    <h3>🧪 Generate a test class</h3>
    <div class="toolbar">
      <input class="input wide" list="aiClasses" data-el="cls" placeholder="Apex class name (e.g. AccountService)">
      <datalist id="aiClasses"></datalist>
      <button class="btn primary" data-a="gentest">Generate test class</button>
      <button class="btn" data-a="explain">Explain this class</button>
    </div>
    <div data-el="testOut"></div>

    <h3>💬 Ask AI anything</h3>
    <p class="muted mini">Any Salesforce question: Apex, LWC, flows, SOQL, formulas, admin and setup, best practice, errors. Follow-up questions remember this chat.</p>
    <div class="seg" style="flex-wrap:wrap;margin-bottom:6px">${QUICK.map(([l, q]) => `<button class="btn sm ghost" data-quick="${esc(q)}">${esc(l)}</button>`).join('')}</div>
    <div data-el="chat"></div>
    <textarea class="code" rows="5" data-el="ask" placeholder="Ask anything, or paste an error, SOQL or code… (Ctrl/⌘ + Enter to send)"></textarea>
    <div class="toolbar"><button class="btn primary" data-a="ask">Ask AI</button><button class="btn ghost sm" data-a="newchat">🧹 New chat</button></div>
    <div data-el="askOut"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // Model and whether this org can answer (compile-only check: uses no Einstein request).
  async function refresh() {
    el('model').value = await modelFor();
    el('status').innerHTML = spinner('Checking this org…');
    const a = await orgAiAvailable(conn).catch((e) => ({ ok: false, why: e.message }));
    el('status').innerHTML = a.ok ? `<span class="badge ok">✅ Available in ${esc(conn.host.replace(/\.my\.salesforce\.com$/, ''))}</span> Ask anything below; the answer comes from the org's model <code>${esc(el('model').value)}</code>.` : `<span class="badge warn">Not available</span> ${esc(a.why)}`;
  }

  conn.query('SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name LIMIT 2000').then((r) => {
    $('#aiClasses').innerHTML = r.records.map((c) => `<option value="${esc(c.Name)}">`).join('');
  }).catch(() => {});

  async function classBody(name) {
    const r = await conn.query(`SELECT Name, Body FROM ApexClass WHERE Name = '${name.replace(/'/g, '')}'`, { tooling: true });
    if (!r.records[0]) throw new Error(`Class ${name} not found.`);
    return r.records[0].Body;
  }

  // The chat: each question goes with the last few turns, so a follow-up has its context.
  const chat = [];
  const drawChat = () => {
    el('chat').innerHTML = chat.map((m) => (m.q ? `<div class="ai-q"><b>You:</b> ${esc(m.q)}</div>` : `<div class="detail ai-answer">${mdLite(m.a)}</div>`)).join('');
  };
  async function ask(q) {
    const env = ({ sbx: 'sandbox', dev: 'developer edition', prod: 'production' })[conn.envKind];
    const past = chat.slice(-6).map((m) => (m.q ? `User: ${m.q}` : `Assistant: ${m.a.slice(0, 3000)}`)).join('\n\n');
    chat.push({ q }); drawChat(); el('ask').value = '';
    el('askOut').innerHTML = spinner('Asking the AI… (this can take 10–40 seconds)');
    try {
      const a = await askClaude(SF_SYSTEM, `Org: ${env} (API v${conn.apiVersion}).\n\n${past ? `Conversation so far:\n${past}\n\nNew question:\n` : ''}${q}`);
      chat.push({ a }); el('askOut').innerHTML = ''; drawChat();
    } catch (e) { chat.pop(); drawChat(); el('ask').value = q; el('askOut').innerHTML = errorBox(e); }
  }

  async function run(outEl, fn) {
    outEl.innerHTML = spinner('Asking the AI… (this can take 10–40 seconds)');
    try { outEl.innerHTML = `<div class="detail ai-answer">${mdLite(await fn())}</div>`; } catch (e) { outEl.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', async (e) => {
    const qk = e.target.closest('[data-quick]');
    if (qk) { el('ask').value = qk.dataset.quick; el('ask').focus(); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'enable') { await save('aiModel:sforg', el('model').value.trim() || ORG_MODELS[0][0]); toast('Saved', 'ok'); refresh(); }
    if (act === 'usage') { e.preventDefault(); ctx.go('aiusage'); }
    if (act === 'gentest' || act === 'explain') {
      const name = el('cls').value.trim();
      if (!name) { toast('Enter a class name', 'info'); return; }
      run(el('testOut'), async () => {
        const body = await classBody(name);
        if (act === 'explain') return askClaude(SF_SYSTEM, `Explain what this Apex class does, list risks (governor limits, security/sharing, null handling) and suggest improvements.\n\n\`\`\`apex\n${body}\n\`\`\``);
        return askClaude(SF_SYSTEM, `Write a complete Apex test class for the class below.\nRules: @isTest, no SeeAllData, create all test data inside the test (use a @TestSetup method), cover positive, negative and bulk (200 records) cases, use Test.startTest/stopTest, use System.assertEquals with clear messages, mock callouts with HttpCalloutMock if the class makes callouts. Aim for 90%+ coverage. Name it ${name}Test. Return the test class in one apex code block, then 3-5 bullet notes on anything that needs org-specific data.\n\n\`\`\`apex\n${body}\n\`\`\``, { maxTokens: 8000 });
      });
    }
    if (act === 'ask') { const q = el('ask').value.trim(); if (q) ask(q); }
    if (act === 'newchat') { chat.length = 0; drawChat(); el('askOut').innerHTML = ''; }
  });
  el('ask').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); const q = el('ask').value.trim(); if (q) ask(q); } });
  refresh();
  Promise.all([load('aiPreview', true), getPolicy()]).then(([v, pol]) => {
    el('preview').checked = pol.requireAIPreview || v !== false;
    if (pol.requireAIPreview) { el('preview').disabled = true; el('preview').title = 'Required by your company policy'; }
  });
  el('preview').addEventListener('change', async () => {
    await save('aiPreview', el('preview').checked);
    toast(el('preview').checked ? 'You will see each AI request before it is sent' : 'AI requests are sent without a preview (except when they look like they hold a secret)', 'ok');
  });
  return {};
}
