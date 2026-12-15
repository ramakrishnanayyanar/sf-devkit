// Home: org health at a glance, your tools and the records you opened last.
import { esc, spinner, empty } from '../util.js';

const STARTERS = ['soql', 'deployments', 'codeedit', 'logs', 'perms', 'audit', 'cleanup', 'pageexplorer'];

/** Percent used from a /limits entry, or null. Pure. */
export function usedPct(l) {
  if (!l || !l.Max) return null;
  return Math.round(((l.Max - l.Remaining) / l.Max) * 100);
}
/** The tools to show as tiles: favourites first, then most used, then starters. Pure. */
export function pickTools(tabs, { favs = [], usage = {} } = {}, n = 8) {
  const ids = [...favs, ...Object.entries(usage).sort((a, b) => b[1] - a[1]).map(([id]) => id), ...STARTERS];
  const out = [];
  for (const id of ids) {
    const t = tabs.find((x) => x.id === id);
    if (t && t.id !== 'home' && !out.includes(t)) out.push(t);
    if (out.length === n) break;
  }
  return out;
}

export function mount(root, ctx) {
  const { conn } = ctx;
  const tools = pickTools(ctx.tabs, ctx.navPrefs);
  const hour = new Date().getHours();
  const hi = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const kind = { sbx: 'Sandbox', dev: 'Developer org', prod: 'Production' }[conn.envKind] || '';
  root.innerHTML = `
    <div class="pane-head home-head"><h2>${esc(hi)}${conn.user?.Name ? `, ${esc(conn.user.Name.split(' ')[0])}` : ''} 👋</h2>
      <p class="sub">${esc(conn.org?.Name || conn.host)} · <span class="env ${esc(conn.envKind)}">${esc(kind)}</span>${conn.org?.OrganizationType ? ` · ${esc(conn.org.OrganizationType)}` : ''} · API v${esc(conn.apiVersion)}</p></div>
    <div class="cards home-cards" data-el="health">${spinner('Checking org health…')}</div>
    <div class="home-grid">
      <section class="card"><h3>Your tools</h3><div class="tool-tiles">${tools.map((t) => `<a class="tool-tile" href="#${t.id}"><span class="ico">${t.icon}</span>${esc(t.label)}</a>`).join('')}</div>
        <div class="note">Tip: ☆ a tool in the menu to pin it here. Press <kbd>?</kbd> for keyboard shortcuts.</div></section>
      <section class="card"><h3>Recently viewed in Salesforce</h3><div data-el="recent">${spinner()}</div></section>
    </div>`;
  const el = (n) => root.querySelector(`[data-el="${n}"]`);

  const card = (v, l, cls = '', href = '') => `<${href ? `a href="${href}"` : 'div'} class="card ${cls}"><div class="v">${v}</div><div class="l">${l}</div></${href ? 'a' : 'div'}>`;
  const level = (p) => (p == null ? '' : p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok');
  Promise.all([
    conn.rest('/limits').catch(() => null),
    conn.query("SELECT COUNT() FROM AsyncApexJob WHERE Status = 'Failed' AND CreatedDate = LAST_N_DAYS:7").then((r) => r.totalSize).catch(() => null),
    conn.query('SELECT Id, Status, CompletedDate, NumberComponentErrors, NumberTestErrors FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 1', { tooling: true }).then((r) => r.records[0] || null).catch(() => null),
  ]).then(([limits, failed, dep]) => {
    const api = usedPct(limits?.DailyApiRequests);
    const data = usedPct(limits?.DataStorageMB);
    const file = usedPct(limits?.FileStorageMB);
    const depOk = dep && /Succeeded/.test(dep.Status);
    // Any org limit at 80% or more gets one warning card (names in the tooltip).
    const hot = Object.entries(limits || {}).map(([k, v]) => [k.replace(/([a-z])([A-Z])/g, '$1 $2'), usedPct(v)]).filter(([, p]) => p >= 80).sort((x, y) => y[1] - x[1]);
    el('health').innerHTML = [
      hot.length ? `<a href="#limits" class="card bad" title="${esc(hot.map(([n, p]) => `${n}: ${p}%`).join('\n'))}"><div class="v">⚠️ ${hot.length}</div><div class="l">limit${hot.length > 1 ? 's' : ''} at 80%+ · ${esc(hot[0][0])} ${hot[0][1]}%</div></a>` : '',
      api != null ? card(`${api}%`, `API calls used today (${Number(limits.DailyApiRequests.Max).toLocaleString()} a day)`, level(api), '#limits') : '',
      data != null ? card(`${data}%`, 'data storage used', level(data), '#limits') : '',
      file != null ? card(`${file}%`, 'file storage used', level(file), '#limits') : '',
      failed != null ? card(failed, 'failed async jobs, last 7 days', failed ? 'warn' : 'ok', '#jobs') : '',
      dep ? card(depOk ? '✓' : esc(dep.Status), `last deployment${dep.CompletedDate ? ` · ${esc(new Date(dep.CompletedDate).toLocaleDateString())}` : ''}`, depOk ? 'ok' : /Failed|Canceled/.test(dep.Status) ? 'bad' : '', '#deployments') : '',
    ].join('') || empty('Org health needs the View Setup permission.', '🩺');
  });

  conn.query('SELECT Id, Name, Type FROM RecentlyViewed ORDER BY LastViewedDate DESC LIMIT 10').then((r) => {
    const rows = r.records.filter((x) => /^[a-zA-Z0-9]{15,18}$/.test(x.Id));
    el('recent').innerHTML = rows.length
      ? `<ul class="recent-list">${rows.map((x) => `<li><a class="idlink" data-id="${esc(x.Id)}" href="${esc(conn.recordUrl(x.Id))}">${esc(x.Name || x.Id)}</a> <span class="badge">${esc(x.Type)}</span></li>`).join('')}</ul><div class="note">Click a name for a quick view without leaving this page.</div>`
      : empty('Records you open in Salesforce show up here.', '🕘');
  }).catch(() => { el('recent').innerHTML = empty('Records you open in Salesforce show up here.', '🕘'); });
  return {};
}
