import { $, esc, load, save, copyText, toast } from '../util.js';
import { confirmWrite } from '../guard.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  const v = `/services/data/v${conn.apiVersion}`;
  const QUICK = [
    ['Versions', '/services/data/'], ['Resources', v + '/'], ['Limits', v + '/limits/'], ['sObjects', v + '/sobjects/'],
    ['Account describe', v + '/sobjects/Account/describe/'], ['Recent items', v + '/recent/'],
    ['Tooling sObjects', v + '/tooling/sobjects/'], ['UI API: Account', v + '/ui-api/object-info/Account'],
  ];
  root.innerHTML = `
    <div class="pane-head"><h2>🌐 REST Explorer</h2><p class="sub">Call any Salesforce REST endpoint. Click a "/services/…" link in the response to follow it.</p></div>
    <div class="toolbar">${QUICK.map(([l, p]) => `<button class="btn sm ghost" data-path="${esc(p)}">${esc(l)}</button>`).join('')}</div>
    <div class="toolbar">
      <select data-el="method"><option>GET</option><option>POST</option><option>PATCH</option><option>PUT</option><option>DELETE</option></select>
      <input class="input wide" data-el="path" value="${esc(v)}/">
      <button class="btn primary" data-a="send">Send</button>
      <select data-el="hist"><option value="">🕘 History…</option></select>
    </div>
    <textarea class="code" rows="5" data-el="body" placeholder='Request body (JSON) for POST / PATCH / PUT' hidden></textarea>
    <div class="toolbar" data-el="meta"></div>
    <pre class="log json" data-el="out"></pre>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const method = el('method');
  const out = el('out');
  let lastText = '';

  const syncBody = () => { el('body').hidden = !['POST', 'PATCH', 'PUT'].includes(method.value); };
  method.addEventListener('change', syncBody);

  async function refreshHist() {
    const h = await load('restHistory', []);
    el('hist').innerHTML = '<option value="">🕘 History…</option>' + h.map((x, i) => `<option value="${i}">${esc(x.m + ' ' + x.p)}</option>`).join('');
  }

  function highlight(json) {
    return esc(json)
      .replace(/(&quot;(\/services\/[^&]*?)&quot;)/g, '<a href="#" data-follow="$2">$1</a>')
      .replace(/^(\s*)(&quot;[^&]*?&quot;)(:)/gm, '$1<span class="k">$2</span>$3');
  }

  async function send() {
    const m = method.value;
    const p = el('path').value.trim();
    if (!p) return;
    if (m !== 'GET' && conn.isProduction && !(await confirmWrite(conn, `${m} ${p} in PRODUCTION?`))) return;
    out.textContent = 'Loading…';
    try {
      const r = await conn.request(m, p, m === 'GET' || m === 'DELETE' ? null : el('body').value.trim() || null);
      lastText = r.text;
      let pretty = r.text;
      try { pretty = JSON.stringify(JSON.parse(r.text), null, 2); } catch (e) { /* not JSON */ }
      el('meta').innerHTML = `<span class="badge ${r.status < 300 ? 'ok' : 'bad'}">${r.status} ${esc(r.statusText)}</span><span class="muted">${r.ms} ms · ${(r.text.length / 1024).toFixed(1)} KB</span><span class="grow"></span><button class="btn sm" data-a="copy">Copy</button>`;
      out.innerHTML = highlight(pretty.length > 2_000_000 ? pretty.slice(0, 2_000_000) + '\n… (truncated)' : pretty) || '<span class="muted">(empty)</span>';
      let h = await load('restHistory', []);
      h = [{ m, p }, ...h.filter((x) => !(x.m === m && x.p === p))].slice(0, 30);
      await save('restHistory', h);
      refreshHist();
    } catch (e) { out.textContent = e.message; }
  }

  root.addEventListener('click', async (e) => {
    const q = e.target.closest('[data-path]');
    if (q) { method.value = 'GET'; syncBody(); el('path').value = q.dataset.path; send(); return; }
    const f = e.target.closest('[data-follow]');
    if (f) { e.preventDefault(); method.value = 'GET'; syncBody(); el('path').value = f.dataset.follow; send(); return; }
    const a = e.target.closest('[data-a]');
    if (a && a.dataset.a === 'send') send();
    if (a && a.dataset.a === 'copy') copyText(lastText);
  });
  el('path').addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  el('hist').addEventListener('change', async (e) => {
    const h = (await load('restHistory', []))[Number(e.target.value)];
    if (h) { method.value = h.m; syncBody(); el('path').value = h.p; }
    e.target.value = '';
  });
  refreshHist();
  return {};
}
