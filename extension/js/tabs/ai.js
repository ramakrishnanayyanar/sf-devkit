import { $, esc, spinner, errorBox, load, save, toast, mdLite } from '../util.js';
import { getPolicy } from '../policy.js';
import { aiStatus, askClaude, getProvider, modelFor, PROVIDERS, PROVIDER_IDS, SF_SYSTEM, saveKey, forgetKey } from '../ai.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🤖 AI Assistant</h2>
      <p class="sub">Optional. Uses <b>your own</b> API key from ChatGPT, Claude or Gemini. Nothing is sent unless you click an AI button — then the error text and related Apex code go to the provider you chose.</p></div>
    <div class="detail" data-el="setup">
      <h3>Setup</h3>
      <div class="form-grid">
        <label>Provider <select data-el="provider">${PROVIDER_IDS.map((id) => `<option value="${id}">${esc(PROVIDERS[id].label)}</option>`).join('')}</select></label>
        <label>Model <input class="input" list="aiModels" data-el="model" placeholder="model name"><datalist id="aiModels"></datalist></label>
        <label class="wide"><span data-el="keylabel">API key</span> <input class="input" type="password" data-el="key" autocomplete="off"></label>
        <label><span>&nbsp;</span><button class="btn primary" data-a="enable">Save & Enable</button></label>
      </div>
      <div class="note" data-el="status"></div>
      <div class="note"><span data-el="sitehint"></span> The key is kept in temporary browser-session storage and cleared when the browser session ends. Each provider keeps its own key. <a href="#" data-a="forget">Remove this provider's key</a></div>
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

    <h3>💬 Ask about an error or code</h3>
    <textarea class="code" rows="6" data-el="ask" placeholder="Paste a deployment error, stack trace, SOQL or Apex code and ask a question…"></textarea>
    <div class="toolbar"><button class="btn primary" data-a="ask">Ask AI</button></div>
    <div data-el="askOut"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  // Shows the chosen provider's model list, key hint and status.
  async function refresh() {
    const p = await getProvider();
    const cfg = PROVIDERS[p];
    el('provider').value = p;
    el('model').value = await modelFor(p);
    $('#aiModels', root).innerHTML = cfg.models.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    el('keylabel').textContent = `${cfg.label} API key`;
    el('key').value = '';
    const st = await aiStatus(p);
    el('key').placeholder = st.hasKey ? '•••••••• (saved, paste a new key to replace)' : cfg.keyHint;
    el('sitehint').innerHTML = `Get a key at ${esc(cfg.site)}.`;
    el('status').innerHTML = st.ready ? `<span class="badge ok">${esc(cfg.label)} ready</span>` : `<span class="badge warn">Not enabled</span> ${!st.hasKey ? 'Add your API key.' : ''} ${!st.perm ? `Click Save & Enable to allow access to ${esc(new URL(cfg.origin.replace('*', 'x')).host)}.` : ''}`;
  }
  el('provider').addEventListener('change', async () => { await save('aiProvider', el('provider').value); refresh(); });

  conn.query('SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name LIMIT 2000').then((r) => {
    $('#aiClasses').innerHTML = r.records.map((c) => `<option value="${esc(c.Name)}">`).join('');
  }).catch(() => {});

  async function classBody(name) {
    const r = await conn.query(`SELECT Name, Body FROM ApexClass WHERE Name = '${name.replace(/'/g, '')}'`, { tooling: true });
    if (!r.records[0]) throw new Error(`Class ${name} not found.`);
    return r.records[0].Body;
  }

  async function run(outEl, fn) {
    outEl.innerHTML = spinner('Asking the AI… (this can take 10–40 seconds)');
    try { outEl.innerHTML = `<div class="detail ai-answer">${mdLite(await fn())}</div>`; } catch (e) { outEl.innerHTML = errorBox(e); }
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'enable') {
      const p = el('provider').value;
      const k = el('key').value.trim();
      if (k) await saveKey(p, k);
      await save(`aiModel:${p}`, el('model').value.trim() || PROVIDERS[p].models[0][0]);
      await save('aiProvider', p);
      el('key').value = '';
      try {
        // Firefox also asks the user to agree that page content is sent to the AI provider.
        const req = { origins: [PROVIDERS[p].origin] };
        if (/Firefox\//.test(navigator.userAgent)) req.data_collection = ['websiteContent'];
        const ok = await chrome.permissions.request(req);
        toast(ok ? 'AI enabled' : 'Permission not granted', ok ? 'ok' : 'bad');
      } catch (err) { toast(err.message, 'bad'); }
      refresh();
    }
    if (act === 'forget') {
      e.preventDefault();
      const p = el('provider').value;
      await forgetKey(p);
      try { await chrome.permissions.remove({ origins: [PROVIDERS[p].origin] }); } catch (err) { /* ignore */ }
      toast('Key removed', 'ok'); refresh();
    }
    if (act === 'gentest' || act === 'explain') {
      const name = el('cls').value.trim();
      if (!name) { toast('Enter a class name', 'info'); return; }
      run(el('testOut'), async () => {
        const body = await classBody(name);
        if (act === 'explain') return askClaude(SF_SYSTEM, `Explain what this Apex class does, list risks (governor limits, security/sharing, null handling) and suggest improvements.\n\n\`\`\`apex\n${body}\n\`\`\``);
        return askClaude(SF_SYSTEM, `Write a complete Apex test class for the class below.\nRules: @isTest, no SeeAllData, create all test data inside the test (use a @TestSetup method), cover positive, negative and bulk (200 records) cases, use Test.startTest/stopTest, use System.assertEquals with clear messages, mock callouts with HttpCalloutMock if the class makes callouts. Aim for 90%+ coverage. Name it ${name}Test. Return the test class in one apex code block, then 3-5 bullet notes on anything that needs org-specific data.\n\n\`\`\`apex\n${body}\n\`\`\``, { maxTokens: 8000 });
      });
    }
    if (act === 'ask') {
      const q = el('ask').value.trim();
      if (!q) return;
      run(el('askOut'), () => askClaude(SF_SYSTEM, `Org: ${({ sbx: 'sandbox', dev: 'developer edition', prod: 'production' })[conn.envKind]} (API v${conn.apiVersion}).\n\n${q}`));
    }
  });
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
