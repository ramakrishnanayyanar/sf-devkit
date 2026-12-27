// 🛎 Retirement Radar tab.
import { esc, spinner } from '../util.js';
import { CHECKS, runCheck } from '../retire.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🛎 Retirement Radar</h2>
      <p class="sub">Does this org use something Salesforce is retiring? Every check only reads. Dates come from Salesforce's announcements; check the release notes for your org's exact timing.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="run">▶ Scan this org</button><span class="muted" data-el="st"></span></div>
    <div data-el="list">${CHECKS.map((c) => row(c, null)).join('')}</div>`;
  const icon = { ok: '✅', warn: '⚠️', unknown: '❔', error: '⛔' };
  function row(c, r) {
    return `<div class="card" data-c="${c.id}"><div class="toolbar"><b>${r ? icon[r.status] : '⏳'} ${esc(c.title)}</b><span class="badge">${esc(c.when)}</span></div>
      <p class="muted" style="margin:4px 0">${esc(c.why)}</p>
      ${r ? `<p style="margin:4px 0">${esc(r.note)}</p>${r.items.length ? `<details ${r.items.length <= 10 ? 'open' : ''}><summary>${r.items.length} item(s)</summary><ul>${r.items.slice(0, 200).map((i) => `<li>${esc(i)}</li>`).join('')}</ul></details><p style="margin:4px 0"><b>What to do:</b> ${esc(c.fix)}</p>` : ''}` : ''}</div>`;
  }
  root.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-a="run"]')) return;
    const st = root.querySelector('[data-el="st"]'); let warn = 0;
    for (const c of CHECKS) {
      const box = root.querySelector(`[data-c="${c.id}"]`);
      st.innerHTML = spinner(`Checking ${esc(c.title)}…`);
      let r;
      try { r = await runCheck(conn, c.id); } catch (err) { r = { status: 'error', items: [], note: `Could not check: ${err.message}` }; }
      if (r.status === 'warn') warn++;
      box.outerHTML = row(c, r);
    }
    st.textContent = warn ? `${warn} retirement(s) affect this org.` : 'Nothing here is affected.';
  });
  return {};
}
