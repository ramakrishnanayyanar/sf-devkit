import { $, esc, load, save } from '../util.js';

const HIST_MAX = 20;
/** Same error, ignoring Ids, numbers and quotes: for "seen before". Pure. */
export const errKey = (s) => String(s).toLowerCase().replace(/\b[a-z0-9]{15}([a-z0-9]{3})?\b/g, '#').replace(/\d+/g, '#').replace(/['"`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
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
    <div data-el="out"></div>
    <details class="card imp-hist" data-el="hbox"><summary>🕘 Recent errors</summary><div data-el="hist" class="muted">None yet.</div></details>`;
  // Web search for the message itself: Record and org Ids are left out so the search finds others' posts.
  const searchLinks = (msg) => {
    const q = encodeURIComponent(String(msg).replace(/\b[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?\b/g, (m) => (/\d/.test(m) && /[a-zA-Z]/.test(m) ? '' : m)).slice(0, 200).trim());
    return `<span class="muted mini">🔎 Search:</span> <a class="btn sm ghost" target="_blank" rel="noopener" href="https://www.google.com/search?q=${q}+salesforce">Google</a><a class="btn sm ghost" target="_blank" rel="noopener" href="https://help.salesforce.com/s/global-search/${q}">Salesforce Help</a><a class="btn sm ghost" target="_blank" rel="noopener" href="https://salesforce.stackexchange.com/search?q=${q}">Stack Exchange</a>`;
  };
  const input = $('[data-el="in"]', root);
  const out = $('[data-el="out"]', root);
  // Last 20 explained errors (this browser only), so a repeat says when it was seen before.
  const drawHist = (list) => {
    $('[data-el="hist"]', root).innerHTML = list.length ? `<ul class="imp-hl">${list.map((h, i) => `<li><a href="#" data-h="${i}">${esc(h.head.slice(0, 140))}</a> <span class="muted">${h.n > 1 ? `· seen ${h.n} times · ` : '· '}${new Date(h.t).toLocaleString()}</span></li>`).join('')}</ul><button class="btn sm ghost" data-a="hclear">Clear</button>` : 'None yet.';
  };
  let hist = [];
  load('explainHistory', []).then((h) => { hist = h; drawHist(hist); });
  const run = async () => {
    const errs = splitErrors(input.value);
    if (!errs.length) { out.innerHTML = ''; return; }
    const seen = {};
    for (const l of errs) {
      const k = errKey(headOf(l).head); const old = hist.find((h) => h.k === k);
      if (old) { seen[l] = old; old.n++; old.t0 = old.t; old.t = Date.now(); hist = [old, ...hist.filter((h) => h !== old)]; }
      else hist = [{ k, head: headOf(l).head, full: l.slice(0, 4000), n: 1, t: Date.now() }, ...hist];
    }
    hist = hist.slice(0, HIST_MAX); save('explainHistory', hist).catch(() => {}); drawHist(hist);
    out.innerHTML = (errs.length > 1 ? `<p class="muted mini">${errs.length} errors found.</p>` : '') + errs.map((l) => { const { head, rest } = headOf(l); return `<div class="fail">${seen[l] ? `<div class="note">🔁 You have seen this error before (${seen[l].n - 1} time(s), last ${esc(new Date(seen[l].t0 || seen[l].t).toLocaleDateString())}).</div>` : ''}<div class="msg"><b>${esc(head)}</b></div>${rest ? `<details class="mini"><summary>Stack / details (${rest.split('\n').length} lines)</summary><pre class="msg">${esc(rest)}</pre></details>` : ''}${explainHtml(l, esc)}<div class="row">${aiFixButton({ message: l })}${searchLinks(head)}</div></div>`; }).join('');
  };
  $('[data-a="go"]', root).addEventListener('click', run);
  $('[data-a="ai"]', root).addEventListener('click', () => {
    const t = input.value.trim(); if (!t) { input.focus(); return; }
    const b = document.createElement('div'); b.hidden = true; b.innerHTML = aiFixButton({ message: t.slice(0, 20000) }); root.append(b); b.firstChild.click(); b.remove(); // same flow as the per-error 🤖 AI fix
  });
  root.addEventListener('click', (e) => {
    const h = e.target.closest('[data-h]');
    if (h) { e.preventDefault(); input.value = hist[+h.dataset.h]?.full || ''; run(); return; }
    if (e.target.closest('[data-a="hclear"]')) { hist = []; save('explainHistory', []); drawHist(hist); }
  });
  input.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run(); });
  return {};
}
