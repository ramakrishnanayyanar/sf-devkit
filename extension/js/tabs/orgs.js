import { $, esc, spinner, errorBox, empty, toast, load, save, download, stamp, copyText } from '../util.js';

// Same colour rule as the favicon script in content.js, so the swatch here matches the tab icon.
const PALETTE = ['#0b5cab', '#2e844a', '#8e44ad', '#d35400', '#16a085', '#c0392b', '#2c3e50', '#b8860b', '#0097a7', '#6d4c41'];
export const orgKeyOf = (host) => String(host).split('.')[0].replace(/--c$/, '').toLowerCase();
export function kindOf(host, s = {}) {
  if (s.isSandbox === true || /--|\.sandbox\./i.test(host)) return 'SBX';
  if (/scratch/i.test(host)) return 'SCR';
  if (/developer/i.test(s.type || '') || /\.develop\.|-dev-ed\./i.test(host)) return 'DEV';
  if (/\.trailblaze\./i.test(host)) return 'TRL';
  return 'PROD';
}
export function defaultColor(host, s) {
  const key = orgKeyOf(host);
  if (kindOf(host, s) === 'PROD') return '#c23934';
  const h = [...key].reduce((x, c) => (x * 31 + c.charCodeAt(0)) >>> 0, 7);
  return PALETTE[h % PALETTE.length];
}
const KIND_LABEL = { PROD: 'Production', SBX: 'Sandbox', DEV: 'Developer', SCR: 'Scratch', TRL: 'Trailhead' };
const LINKS = [['🏠', 'Home', '/lightning/page/home'], ['⚙️', 'Setup', '/lightning/setup/SetupOneHome/home'], ['🗃', 'Objects', '/lightning/setup/ObjectManager/home'],
  ['🧑‍💻', 'Dev Console', '/_ui/common/apex/debug/ApexCSIPage'], ['🚀', 'Deploy status', '/lightning/setup/DeployStatus/home']];

export function mount(root, ctx) {
  let data = { sessions: [], saved: [] };
  let colors = {};
  let nick = {};
  root.innerHTML = `
    <div class="pane-head"><h2>🔀 Org Switcher</h2><p class="sub">Every org you're logged in to in this browser, in one place: jump to Home, Setup or the Developer Console, give each org a name and a colour (used for the tab icon on Salesforce pages), and keep bookmarks for orgs you log in to often. <b>No passwords are stored</b>: "Log in" opens the org's own login page. In any Salesforce tab, ${navigator.platform.includes('Mac') ? '⌘⇧K' : 'Ctrl+Shift+K'} → "switch org" opens the same Setup page in another org.</p></div>
    <div class="toolbar"><button class="btn sm" data-a="refresh">⟳ Refresh</button><span class="grow"></span><span class="muted" data-el="count"></span></div>
    <h3>Logged in now</h3><div data-el="live">${spinner('Reading sessions…')}</div>
    <h3>Saved orgs</h3>
    <div class="form-grid">
      <label>Name <input class="input" data-el="bn" placeholder="Acme UAT"></label>
      <label>Login URL <input class="input" data-el="bu" placeholder="https://acme--uat.sandbox.my.salesforce.com"></label>
      <label>Type <select class="input" data-el="bk">${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>&nbsp;<button class="btn primary" data-a="add">＋ Save</button></label>
    </div>
    <div class="toolbar"><button class="btn sm" data-a="saveall">＋ Save all logged-in orgs</button><button class="btn sm" data-a="export">⬇ Export</button>
      <button class="btn sm" data-a="import">⬆ Import</button><input type="file" accept=".json" data-el="file" hidden>
      <span class="muted mini">Export / import to share the org list with your team (names, URLs and colours only).</span></div>
    <div data-el="saved"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function refresh() {
    el('live').innerHTML = spinner('Reading sessions…');
    try {
      [data, colors, nick] = await Promise.all([
        new Promise((r) => chrome.runtime.sendMessage({ type: 'sfdk-orgs' }, (x) => r(chrome.runtime.lastError ? { sessions: [], saved: [] } : x || { sessions: [], saved: [] }))),
        load('orgColors', {}), load('orgNick', {}),
      ]);
      draw();
    } catch (e) { el('live').innerHTML = errorBox(e); }
  }
  function draw() {
    const cur = ctx.conn ? ctx.conn.host : '';
    el('count').textContent = `${data.sessions.length} logged in · ${(data.saved || []).length} saved`;
    el('live').innerHTML = data.sessions.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th></th><th>Name</th><th>Type</th><th>My Domain</th><th>Org Id</th><th>Open</th></tr></thead><tbody>
      ${data.sessions.map((s) => {
    const key = orgKeyOf(s.host); const k = kindOf(s.host, s);
    return `<tr${s.host === cur ? ' style="background:var(--info-bg)"' : ''}><td><input type="color" data-color="${esc(key)}" value="${esc(colors[key] || defaultColor(s.host, s))}" title="Tab icon colour"></td>
        <td><input class="input sm" data-nick="${esc(s.orgId)}" value="${esc(nick[s.orgId] || s.name)}" style="width:170px">${s.host === cur ? ' <span class="muted mini">in DevKit</span>' : ''}</td>
        <td><span class="env ${k === 'PROD' ? 'prod' : 'sbx'}">${KIND_LABEL[k]}</span></td><td><code>${esc(s.host.split('.')[0])}</code></td>
        <td><code data-copy="${esc(s.orgId)}" style="cursor:copy" title="Copy">${esc(s.orgId)}</code></td>
        <td>${LINKS.map(([i, l, p]) => `<a class="btn sm" target="_blank" rel="noopener" title="${l}" href="https://${esc(s.lightning)}${p}">${i}</a>`).join(' ')}
          ${s.host !== cur ? `<button class="btn sm" data-use="${esc(s.orgId)}" title="Use this org in DevKit">↪ Use</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table></div>` : empty('No Salesforce sessions found. Log in to an org in this browser, then click Refresh.');
    const saved = data.saved || [];
    el('saved').innerHTML = saved.length ? `<div class="table-wrap"><table class="grid"><thead><tr><th>Name</th><th>Type</th><th>Login URL</th><th></th></tr></thead><tbody>
      ${saved.map((o, i) => { const live = data.sessions.some((s) => o.url.includes(s.host.split('.')[0])); return `<tr><td><b>${esc(o.name)}</b></td><td>${esc(KIND_LABEL[o.kind] || o.kind || '')}</td><td><code>${esc(o.url)}</code></td>
        <td><a class="btn sm ${live ? '' : 'primary'}" target="_blank" rel="noopener" href="${esc(o.url)}">${live ? '↗ Open' : '🔑 Log in'}</a> <button class="btn sm" data-del="${i}">✕</button></td></tr>`; }).join('')}</tbody></table></div>`
      : empty('No saved orgs yet. Add one above, or save the orgs you are logged in to.');
  }
  function normUrl(u) {
    let s = String(u || '').trim();
    if (!s) return '';
    if (!/^https:\/\//i.test(s)) s = 'https://' + s.replace(/^http:\/\//i, '');
    try {
      const x = new URL(s);
      if (!/\.(salesforce\.com|force\.com|salesforce-setup\.com)$/i.test(x.hostname)) return '';
      return `https://${x.hostname}/`;
    } catch (e) { return ''; }
  }
  async function setSaved(list) { await save('savedOrgs', list); data.saved = list; draw(); }

  root.addEventListener('change', async (e) => {
    const c = e.target.closest('[data-color]');
    if (c) { colors[c.dataset.color] = c.value; await save('orgColors', colors); toast('Colour saved. Reload that org\'s tabs to see it', 'ok'); return; }
    const n = e.target.closest('[data-nick]');
    if (n) { nick[n.dataset.nick] = n.value.trim(); if (!nick[n.dataset.nick]) delete nick[n.dataset.nick]; await save('orgNick', nick); toast('Name saved', 'ok'); return; }
    if (e.target === el('file')) {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try {
        const j = JSON.parse(await f.text());
        const add = (Array.isArray(j.orgs) ? j.orgs : []).map((o) => ({ name: String(o.name || '').slice(0, 80), url: normUrl(o.url), kind: KIND_LABEL[o.kind] ? o.kind : 'PROD' })).filter((o) => o.name && o.url);
        const list = [...(data.saved || [])];
        for (const o of add) if (!list.some((x) => x.url === o.url)) list.push(o);
        if (j.colors && typeof j.colors === 'object') { for (const [k, v] of Object.entries(j.colors)) if (/^#[0-9a-f]{6}$/i.test(v) && /^[a-z0-9-]+$/.test(k)) colors[k] = v; await save('orgColors', colors); }
        await setSaved(list);
        toast(`Imported ${add.length} org(s)`, 'ok');
      } catch (err) { toast('That file is not a DevKit org list', 'bad'); }
    }
  });
  root.addEventListener('click', async (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { copyText(cp.dataset.copy); return; }
    const u = e.target.closest('[data-use]');
    if (u) {
      const sel = document.getElementById('orgSelect');
      if (sel && [...sel.options].some((o) => o.value === u.dataset.use)) { sel.value = u.dataset.use; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      else toast('Click ⟳ next to the org picker at the top, then try again', 'info');
      return;
    }
    const d = e.target.closest('[data-del]');
    if (d) { const list = [...data.saved]; const [x] = list.splice(+d.dataset.del, 1); if (confirm(`Remove ${x.name} from saved orgs?`)) await setSaved(list); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'refresh') refresh();
    if (a.dataset.a === 'add') {
      const name = el('bn').value.trim(); const url = normUrl(el('bu').value);
      if (!name || !url) { toast('Give a name and a Salesforce URL (…my.salesforce.com, login.salesforce.com or test.salesforce.com)', 'bad'); return; }
      const list = [...(data.saved || [])].filter((x) => x.url !== url);
      list.push({ name, url, kind: el('bk').value });
      el('bn').value = ''; el('bu').value = '';
      await setSaved(list); toast('Saved', 'ok');
    }
    if (a.dataset.a === 'saveall') {
      const list = [...(data.saved || [])];
      let n = 0;
      for (const s of data.sessions) { const url = `https://${s.host}/`; if (!list.some((x) => x.url === url)) { list.push({ name: nick[s.orgId] || s.name, url, kind: kindOf(s.host, s) }); n++; } }
      await setSaved(list); toast(`${n} org(s) added`, 'ok');
    }
    if (a.dataset.a === 'export') download(`devkit-orgs_${stamp()}.json`, JSON.stringify({ app: 'SF DevKit', orgs: data.saved || [], colors }, null, 2), 'application/json');
    if (a.dataset.a === 'import') el('file').click();
  });

  refresh();
  return { receive() { refresh(); } };
}
