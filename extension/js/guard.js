// Write guard (BAL-1). In a production org, a change must be confirmed by typing the org name.
// Sandboxes and developer orgs get the plain yes/no box as before.
import { modal, esc } from './util.js';

/** The name the user must type: the org name, or the host when the name is unknown. */
export function orgLabel(conn) {
  return (conn && (conn.org?.Name || conn.host)) || 'this org';
}

/** Resolves true when the user confirms, false when they cancel or close the box.
 *  opts.typeName: ask for the org name in every org, not only production (permission changes). */
export function confirmWrite(conn, message, opts = {}) {
  if (!conn || (!conn.isProduction && !opts.typeName)) return Promise.resolve(confirm(message));
  const name = orgLabel(conn);
  return new Promise((resolve) => {
    const body = modal(conn.isProduction ? '⚠️ Production change' : '⚠️ Confirm change', `
      <p style="white-space:pre-wrap">${esc(message)}</p>
      <p>Type the org name to continue: <b>${esc(name)}</b></p>
      <input class="input" data-g autocomplete="off" placeholder="${esc(name)}">
      <div class="toolbar"><span class="grow"></span><button class="btn danger" data-ok>Continue</button></div>`, { wide: false, stack: true });
    const box = body.closest('.modal');
    const input = body.querySelector('[data-g]');
    const ok = body.querySelector('[data-ok]');
    let settled = false;
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    const done = (v) => { if (settled) return; settled = true; document.removeEventListener('keydown', onKey); resolve(v); };
    document.addEventListener('keydown', onKey);
    ok.addEventListener('click', () => {
      if (input.value.trim() === name) { done(true); box.remove(); } else { input.classList.add('bad'); input.focus(); }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
    box.addEventListener('click', (e) => { if (e.target === box || e.target.closest('[data-close]')) done(false); }, true);
    input.focus();
  });
}
