import { $, esc } from '../util.js';
import { explainHtml, RULES } from '../explainer.js';
import { aiFixButton } from '../ai.js';

export function mount(root) {
  root.innerHTML = `
    <div class="pane-head">
      <h2>💡 Deployment Error Explainer</h2>
      <p class="sub">Paste any deployment, Apex or test error. You get a plain explanation and how to fix it. Works offline — nothing leaves your browser.</p>
    </div>
    <textarea class="code" rows="8" data-el="in" placeholder="e.g. No such column 'Region__c' on entity 'Account'..."></textarea>
    <div class="toolbar"><button class="btn primary" data-a="go">Explain</button>
      <span class="muted">Tip: one error per line works best. ${RULES.length} known patterns.</span></div>
    <div data-el="out"></div>`;
  const input = $('[data-el="in"]', root);
  const out = $('[data-el="out"]', root);
  const run = () => {
    const lines = input.value.split(/\n{2,}|\r?\n(?=\S)/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) { out.innerHTML = ''; return; }
    out.innerHTML = lines.map((l) => `<div class="fail"><pre class="msg">${esc(l)}</pre>${explainHtml(l, esc)}${aiFixButton({ message: l })}</div>`).join('');
  };
  $('[data-a="go"]', root).addEventListener('click', run);
  input.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run(); });
  return {};
}
