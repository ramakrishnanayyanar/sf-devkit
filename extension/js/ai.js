// Optional AI features, answered by the connected org's own Agentforce AI after the user's explicit action.
import { load, save, esc, modal } from './util.js';
import { getPolicy } from './policy.js';
import { ORG_MODELS, orgAsk } from './orgai.js';
import { bumpLocal } from './aiusage.js';

// AI runs only inside the connected Salesforce org (Agentforce / Einstein Trust Layer). No outside provider, no API key.
let aiConn = null;
/** The org the user is working in; set by the app on every org switch. */
export function setAiConn(conn) { aiConn = conn; }
export const AI_LABEL = "This org's Agentforce AI";
export async function modelFor() { return (await load('aiModel:sforg', '')) || ORG_MODELS[0][0]; }

/** Secret scan run before every AI question. */
import { detectSecrets } from './security.js';
export function secretsIn(text) { return detectSecrets(text); }

/** AI-1: shows exactly what will be sent; the user can edit the question first. Resolves to the (edited) prompt on Send, false on Cancel. */
export function previewSend({ label, model, system, prompt, forced = false }) {
  const all = `${system}\n\n${prompt}`;
  const found = secretsIn(all);
  return new Promise((resolve) => {
    const body = modal('Review before sending to AI', `
      <p>Provider: <b>${esc(label)}</b> · model <code>${esc(model)}</code> · ${all.length.toLocaleString()} characters (about ${Math.ceil(all.length / 4).toLocaleString()} tokens)</p>
      ${found.length ? `<div class="error-box">⛔ Sending is blocked because this content appears to contain ${esc(found.join(', '))}. Cancel, remove the secret from your source text, then try again.</div>` : ''}
      <details><summary>Instructions sent with it</summary><pre class="msg" style="white-space:pre-wrap">${esc(system)}</pre></details>
      <label class="mini muted" for="ai-prompt-edit">✏️ You can edit this before sending (remove names or data you don't want to share, add details):</label>
      <textarea id="ai-prompt-edit" class="code" data-p="text" rows="12" style="width:100%;max-height:45vh" spellcheck="false">${esc(prompt)}</textarea>
      <div class="error-box" data-p="secret" hidden></div>
      <div class="toolbar">${forced ? '<span class="mini muted">Preview is required by your company policy.</span>' : '<label class="mini"><input type="checkbox" data-p="skip"> Don\'t show this again (turn it back on in 🤖 AI Assistant)</label>'}
        <span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-p="send" ${found.length ? 'disabled title="Remove detected secrets before sending"' : ''}>Send</button></div>`);
    const box = body.closest('.modal');
    let settled = false;
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    const done = (v) => { if (settled) return; settled = true; document.removeEventListener('keydown', onKey); resolve(v); };
    document.addEventListener('keydown', onKey);
    const ta = body.querySelector('[data-p="text"]'), sendBtn = body.querySelector('[data-p="send"]'), warn = body.querySelector('[data-p="secret"]');
    ta.addEventListener('input', () => { // re-check the edited text for secrets
      const f = secretsIn(`${system}\n\n${ta.value}`);
      warn.hidden = !f.length; warn.textContent = f.length ? `⛔ The text contains ${f.join(', ')}. Remove it to send.` : '';
      sendBtn.disabled = !!f.length || !ta.value.trim();
    });
    sendBtn.addEventListener('click', async () => {
      if (secretsIn(`${system}\n\n${ta.value}`).length || !ta.value.trim()) return;
      if (body.querySelector('[data-p="skip"]')?.checked) await save('aiPreview', false);
      done(ta.value); box.remove();
    });
    box.addEventListener('click', (e) => { if (e.target === box || e.target.closest('[data-close]')) done(false); }, true);
  });
}

export async function askClaude(system, prompt) {
  const policy = await getPolicy();
  if (policy.disableAI) throw new Error('AI features are turned off by your company policy. Nothing was sent.');
  if (!aiConn) throw new Error("Connect to a Salesforce org first: the AI runs inside that org.");
  const model = await modelFor();
  // Block detected credentials before anything is sent, regardless of preview preference.
  const detectedSecrets = secretsIn(`${system}\n${prompt}`);
  if (detectedSecrets.length) throw new Error(`Blocked: remove ${detectedSecrets.join(', ')} from the prompt before sending it to the AI.`);
  if (policy.requireAIPreview || await load('aiPreview', true)) {
    const edited = await previewSend({ label: `${AI_LABEL} · ${aiConn.host} (uses this org's Einstein requests)`, model, system, prompt, forced: !!policy.requireAIPreview });
    if (edited === false) throw new Error('Cancelled. Nothing was sent to the AI.');
    prompt = edited;
  }
  const text = await orgAsk(aiConn, model, system, prompt);
  // Counted per org on this computer, for 📈 Agentforce Usage.
  const k = `orgAiUse:${aiConn.orgId}`;
  save(k, bumpLocal(await load(k, {}), system.length + prompt.length));
  return text;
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
