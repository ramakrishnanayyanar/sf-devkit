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
  return askWrite(conn, message, opts).then((ok) => { if (ok) logChange(conn, message); return ok; });
}

export const CHANGE_LOG_MAX = 1000;
/** 📒 My Changes: every change approved here is kept in this browser only (newest first, capped). Never throws. */
export async function logChange(conn, message) {
  try {
    const entry = { t: Date.now(), org: orgLabel(conn), host: conn?.host || '', orgId: conn?.orgId || '', prod: !!conn?.isProduction,
      user: conn?.user?.Username || '', tool: toolName(), tab: (globalThis.location?.hash || '').slice(1), msg: String(message).slice(0, 1000) };
    const { changeLog = [] } = await chrome.storage.local.get('changeLog');
    await chrome.storage.local.set({ changeLog: [entry, ...changeLog].slice(0, CHANGE_LOG_MAX) });
  } catch { /* the log must never block a change */ }
}

function toolName() {
  const id = (globalThis.location?.hash || '').slice(1) || 'home';
  const a = globalThis.document?.querySelector(`a[data-tab="${CSS.escape(id)}"] .lbl`);
  return (a?.textContent || '').replace(/\s+/g, ' ').trim() || id;
}

function askWrite(conn, message, opts) {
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
