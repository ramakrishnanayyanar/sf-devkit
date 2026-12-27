// 📒 My Changes: the changes approved in SF DevKit, kept in this browser only.
import { $, esc, empty, toast, toCSV, download, stamp } from '../util.js';

// Where a change can be reversed. Undo data lives in the tool (its last run), so we open the tool rather than replay from this log.
const UNDO_TABS = { dataimport: 'Data Import keeps ↩ Undo for its last run', bulkassign: 'Bulk Assign keeps ↩ Undo for its last run', access: 'Permission Manager keeps ↩ Undo after a save' };
export function undoFor(e) {
  if (/\bdelete/i.test(e.msg) && !/^Undo/i.test(e.msg)) return { tab: 'recyclebin', label: '♻️ Restore', tip: 'Deleted records stay in the Recycle Bin about 15 days' };
  if (UNDO_TABS[e.tab]) return { tab: e.tab, label: '↩ Undo in tool', tip: `${UNDO_TABS[e.tab]}, while the tool stays open` };
  return null;
}

export function mount(root, ctx) {
  root.innerHTML = `
    <div class="pane-head"><h2>📒 My Changes</h2>
      <p class="sub">Every change you approved in SF DevKit (deploys, imports, deletes, permission saves, clones…), newest first. Kept only in this browser, never sent anywhere. Shows what was approved; check the tool's result for whether Salesforce accepted it.</p></div>
    <div class="toolbar"><select class="input" data-el="org"></select><input class="input" data-el="q" placeholder="Filter: tool, text, user…" style="max-width:260px">
      <span class="grow"></span><button class="btn" data-a="csv">⬇ CSV</button><button class="btn danger" data-a="clear">🗑 Clear</button></div>
    <div data-el="list"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  let all = [];
  const shown = () => {
    const o = el('org').value; const q = el('q').value.trim().toLowerCase();
    return all.filter((e) => (!o || e.host === o) && (!q || `${e.tool} ${e.msg} ${e.user} ${e.org}`.toLowerCase().includes(q)));
  };
  const draw = () => {
    const rows = shown();
    el('list').innerHTML = rows.length ? `<table class="tbl"><thead><tr><th>When</th><th>Org</th><th>Tool</th><th>Change</th><th></th></tr></thead><tbody>${rows.map((e) => `<tr>
      <td class="nowrap">${esc(new Date(e.t).toLocaleString())}</td><td>${e.prod ? '<span class="badge bad">PROD</span> ' : ''}${esc(e.org)}<div class="muted mini">${esc(e.user)}</div></td>
      <td>${esc(e.tool)}</td><td style="white-space:pre-wrap">${esc(e.msg)}</td><td>${(() => { const u = undoFor(e); return u ? `<button class="btn sm" data-go="${esc(u.tab)}" title="${esc(u.tip)}">${esc(u.label)}</button>` : ''; })()}</td></tr>`).join('')}</tbody></table>`
      : empty(all.length ? 'No change matches the filter.' : 'No changes yet. Changes you approve in SF DevKit show up here.', '📒');
  };
  const reload = async () => {
    all = (await chrome.storage.local.get('changeLog').catch(() => ({}))).changeLog || [];
    const orgs = [...new Map(all.map((e) => [e.host, e.org])).entries()];
    el('org').innerHTML = `<option value="">All orgs (${all.length})</option>${orgs.map(([h, n]) => `<option value="${esc(h)}">${esc(n)}</option>`).join('')}`;
    draw();
  };
  el('org').onchange = draw; el('q').oninput = draw;
  root.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (go && ctx?.go) { ctx.go(go); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'csv') download(`devkit_changes_${stamp()}.csv`, toCSV(['When', 'Org', 'Host', 'Production', 'User', 'Tool', 'Change'], shown().map((x) => ({ When: new Date(x.t).toISOString(), Org: x.org, Host: x.host, Production: x.prod, User: x.user, Tool: x.tool, Change: x.msg }))));
    if (a === 'clear' && confirm('Clear the whole change log in this browser?')) { await chrome.storage.local.set({ changeLog: [] }); toast('Change log cleared', 'ok'); reload(); }
  });
  reload();
  return { receive: reload };
}
