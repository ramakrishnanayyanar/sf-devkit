// Optional AI features. Provider API keys are kept in temporary browser-session storage.
// Data is sent to the selected provider only after the user's explicit action.
import { load, save, esc, modal } from './util.js';
import { getPolicy } from './policy.js';

export const PROVIDERS = {
  claude: {
    label: 'Claude (Anthropic)', origin: 'https://api.anthropic.com/*', keyHint: 'sk-ant-…', site: 'console.anthropic.com',
    models: [['claude-sonnet-5-5', 'Claude Sonnet 5.5 (recommended)'], ['claude-opus-5-5', 'Claude Opus 5.5 (best quality)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (fastest, cheapest)']],
  },
  openai: {
    label: 'ChatGPT (OpenAI)', origin: 'https://api.openai.com/*', keyHint: 'sk-…', site: 'platform.openai.com',
    models: [['gpt-5', 'GPT-5 (recommended)'], ['gpt-5-mini', 'GPT-5 mini (faster, cheaper)']],
  },
  gemini: {
    label: 'Gemini (Google)', origin: 'https://generativelanguage.googleapis.com/*', keyHint: 'AIza…', site: 'aistudio.google.com',
    models: [['gemini-2.5-pro', 'Gemini 2.5 Pro (recommended)'], ['gemini-2.5-flash', 'Gemini 2.5 Flash (faster, cheaper)']],
  },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const AI_ORIGIN = PROVIDERS.claude.origin;
// Kept for the Claude default, so older callers still work.
export const AI_MODELS = PROVIDERS.claude.models;

/** The provider the user picked (defaults to Claude). */
export async function getProvider() {
  const p = await load('aiProvider', 'claude');
  return PROVIDERS[p] ? p : 'claude';
}
// Claude keys were saved before providers existed under plain 'aiKey' / 'aiModel'; they still count.
// API keys live in chrome.storage.session (cleared when the browser session ends),
// not persistent local storage. Migrate any legacy key and remove its plaintext copy.
export async function keyFor(p) {
  const keyName = `aiKey:${p}`;
  const current = await chrome.storage.session.get(keyName);
  if (current[keyName]) return current[keyName];
  const legacy = (await load(keyName, '')) || (p === 'claude' ? await load('aiKey', '') : '');
  if (legacy) {
    await chrome.storage.session.set({ [keyName]: legacy });
    await chrome.storage.local.remove([keyName, ...(p === 'claude' ? ['aiKey'] : [])]);
  }
  return legacy;
}
export async function saveKey(p, value) {
  if (value) await chrome.storage.session.set({ [`aiKey:${p}`]: value });
  else await chrome.storage.session.remove(`aiKey:${p}`);
  if (p === 'claude') await chrome.storage.local.remove('aiKey');
}
export async function forgetKey(p) {
  await chrome.storage.session.remove(`aiKey:${p}`);
  await chrome.storage.local.remove([`aiKey:${p}`, ...(p === 'claude' ? ['aiKey'] : [])]);
}
export async function modelFor(p) { return (await load(`aiModel:${p}`, '')) || (p === 'claude' ? await load('aiModel', '') : '') || PROVIDERS[p].models[0][0]; }

export async function aiStatus(p = null) {
  p = p || await getProvider();
  const hasKey = !!(await keyFor(p));
  let perm = false;
  try { perm = await chrome.permissions.contains({ origins: [PROVIDERS[p].origin] }); } catch (e) { perm = false; }
  return { provider: p, hasKey, perm, ready: hasKey && perm };
}

/** Sends one system + user message to the chosen provider and returns the text. */
import { detectSecrets } from './security.js';
export function secretsIn(text) { return detectSecrets(text); }

/** AI-1: shows exactly what will be sent and resolves true only when the user clicks Send. */
export function previewSend({ label, model, system, prompt, forced = false }) {
  const all = `${system}\n\n${prompt}`;
  const found = secretsIn(all);
  return new Promise((resolve) => {
    const body = modal('Review before sending to AI', `
      <p>Provider: <b>${esc(label)}</b> · model <code>${esc(model)}</code> · ${all.length.toLocaleString()} characters (about ${Math.ceil(all.length / 4).toLocaleString()} tokens)</p>
      ${found.length ? `<div class="error-box">⛔ Sending is blocked because this content appears to contain ${esc(found.join(', '))}. Cancel, remove the secret from your source text, then try again.</div>` : ''}
      <details><summary>Instructions sent with it</summary><pre class="msg" style="white-space:pre-wrap">${esc(system)}</pre></details>
      <pre class="msg" style="white-space:pre-wrap;max-height:45vh;overflow:auto">${esc(prompt)}</pre>
      <div class="toolbar">${forced ? '<span class="mini muted">Preview is required by your company policy.</span>' : '<label class="mini"><input type="checkbox" data-p="skip"> Don\'t show this again (turn it back on in 🤖 AI Assistant)</label>'}
        <span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-p="send" ${found.length ? 'disabled title="Remove detected secrets before sending"' : ''}>Send</button></div>`);
    const box = body.closest('.modal');
    let settled = false;
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    const done = (v) => { if (settled) return; settled = true; document.removeEventListener('keydown', onKey); resolve(v); };
    document.addEventListener('keydown', onKey);
    body.querySelector('[data-p="send"]').addEventListener('click', async () => {
      if (body.querySelector('[data-p="skip"]')?.checked) await save('aiPreview', false);
      done(true); box.remove();
    });
    box.addEventListener('click', (e) => { if (e.target === box || e.target.closest('[data-close]')) done(false); }, true);
  });
}

export async function askClaude(system, prompt, { maxTokens = 4000 } = {}) {
  const policy = await getPolicy();
  if (policy.disableAI) throw new Error('AI features are turned off by your company policy. Nothing was sent.');
  const p = await getProvider();
  const st = await aiStatus(p);
  if (!st.ready) throw new Error(`AI is not set up yet. Open the 🤖 AI Assistant tab, choose ${PROVIDERS[p].label}, add your API key and click Save & Enable.`);
  const key = await keyFor(p);
  const model = await modelFor(p);
  // Block detected credentials before any provider request, regardless of preview preference.
  const detectedSecrets = secretsIn(`${system}\n${prompt}`);
  if (detectedSecrets.length) throw new Error(`Blocked: remove ${detectedSecrets.join(', ')} from the prompt before sending it to an AI provider.`);
  if (policy.requireAIPreview || await load('aiPreview', true)) {
    if (!(await previewSend({ label: PROVIDERS[p].label, model, system, prompt, forced: !!policy.requireAIPreview }))) throw new Error('Cancelled. Nothing was sent to the AI provider.');
  }
  let url; let headers; let body; let pick;
  if (p === 'claude') {
    url = 'https://api.anthropic.com/v1/messages';
    headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
    body = { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] };
    pick = (j) => (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  } else if (p === 'openai') {
    url = 'https://api.openai.com/v1/chat/completions';
    headers = { 'content-type': 'application/json', authorization: `Bearer ${key}` };
    body = { model, max_completion_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
    pick = (j) => j.choices?.[0]?.message?.content || '';
  } else {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    headers = { 'content-type': 'application/json', 'x-goog-api-key': key };
    body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens } };
    pick = (j) => (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
  }
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  let j = {};
  try { j = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) throw new Error(`${PROVIDERS[p].label} error ${res.status}: ${j.error?.message || res.statusText}`);
  return pick(j);
}

export const SF_SYSTEM = 'You are a senior Salesforce developer and release manager. Be precise and practical. '
  + 'When you show code, show complete corrected code in fenced code blocks with the language (apex, javascript, xml, html). '
  + 'Prefer bulkified, governor-limit-safe Apex. Keep explanations short.';

/** HTML for an "AI fix" button carrying the failure details. */
export function aiFixButton({ type = '', name = '', line = '', message = '' }) {
  return `<button class="btn sm ai-btn" data-ai-fix data-type="${esc(type)}" data-name="${esc(name)}" data-line="${esc(line)}" data-msg="${esc(message)}">🤖 AI fix</button>`;
}

/** Fetches current source for Apex classes/triggers (best effort). */
export async function fetchSource(conn, type, name) {
  const clean = String(name || '').split('.')[0];
  if (!/^[A-Za-z]\w{0,254}$/.test(clean)) return null; // Apex names only: keeps the SOQL literal safe
  try {
    if (/ApexClass/i.test(type) || !type) {
      const r = await conn.query(`SELECT Body FROM ApexClass WHERE Name = '${clean}'`, { tooling: true });
      if (r.records[0]) return r.records[0].Body;
    }
    if (/ApexTrigger/i.test(type)) {
      const r = await conn.query(`SELECT Body FROM ApexTrigger WHERE Name = '${clean}'`, { tooling: true });
      if (r.records[0]) return r.records[0].Body;
    }
  } catch (e) { /* ignore */ }
  return null;
}
