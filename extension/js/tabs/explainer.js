import { $, esc } from '../util.js';
import { explainHtml, RULES, splitErrors, headOf } from '../explainer.js';
import { aiFixButton } from '../ai.js';

export function mount(root) {
  root.innerHTML = `
    <div class="pane-head">
      <h2>💡 Deployment Error Explainer</h2>
      <p class="sub">Paste any deployment, Apex or test error. You get a plain explanation and how to fix it. Explain works offline (nothing leaves your browser); 🤖 Ask AI and 🔎 Search send the error text only when you click them.</p>
    </div>
    <textarea class="code" rows="8" data-el="in" placeholder="e.g. No such column 'Region__c' on entity 'Account'..."></textarea>
    <div class="toolbar"><button class="btn primary" data-a="go">Explain</button><button class="btn ai-btn" data-a="ai" title="Ask the AI Assistant about the whole text">🤖 Ask AI</button>
      <span class="muted">Tip: one error per line works best. ${RULES.length} known patterns.</span></div>
    <div data-el="out"></div>`;
  // Web search for the message itself: Record and org Ids are left out so the search finds others' posts.
  const searchLinks = (msg) => {
    const q = encodeURIComponent(String(msg).replace(/\b[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?\b/g, (m) => (/\d/.test(m) && /[a-zA-Z]/.test(m) ? '' : m)).slice(0, 200).trim());
    return `<span class="muted mini">🔎 Search:</span> <a class="btn sm ghost" target="_blank" rel="noopener" href="https://www.google.com/search?q=${q}+salesforce">Google</a><a class="btn sm ghost" target="_blank" rel="noopener" href="https://help.salesforce.com/s/global-search/${q}">Salesforce Help</a><a class="btn sm ghost" target="_blank" rel="noopener" href="https://salesforce.stackexchange.com/search?q=${q}">Stack Exchange</a>`;
  };
  const input = $('[data-el="in"]', root);
  const out = $('[data-el="out"]', root);
  const run = () => {
    const errs = splitErrors(input.value);
    if (!errs.length) { out.innerHTML = ''; return; }
    out.innerHTML = (errs.length > 1 ? `<p class="muted mini">${errs.length} errors found.</p>` : '') + errs.map((l) => { const { head, rest } = headOf(l); return `<div class="fail"><div class="msg"><b>${esc(head)}</b></div>${rest ? `<details class="mini"><summary>Stack / details (${rest.split('\n').length} lines)</summary><pre class="msg">${esc(rest)}</pre></details>` : ''}${explainHtml(l, esc)}<div class="row">${aiFixButton({ message: l })}${searchLinks(head)}</div></div>`; }).join('');
  };
  $('[data-a="go"]', root).addEventListener('click', run);
  $('[data-a="ai"]', root).addEventListener('click', () => {
    const t = input.value.trim(); if (!t) { input.focus(); return; }
    const b = document.createElement('div'); b.hidden = true; b.innerHTML = aiFixButton({ message: t.slice(0, 20000) }); root.append(b); b.firstChild.click(); b.remove(); // same flow as the per-error 🤖 AI fix
  });
  input.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run(); });
  return {};
}
