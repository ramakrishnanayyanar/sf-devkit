// Home: org health at a glance, your tools and the records you opened last.
import { esc, spinner, empty, load, fmtDate } from '../util.js';
import { DEFAULT_OBJECTS, deletedRecords } from '../recycle.js';
import { releaseOf, nextRelease, RELEASE_NOTES_URL, trustUrl } from '../release.js';

const STARTERS = ['soql', 'deployments', 'codeedit', 'logs', 'perms', 'audit', 'cleanup', 'pageexplorer'];

/** Percent used from a /limits entry, or null. Pure. */
export function usedPct(l) {
  if (!l || !l.Max) return null;
  return Math.round(((l.Max - l.Remaining) / l.Max) * 100);
}
/** The tools to show as tiles: favourites first, then most used, then starters. Pure. */
/** 🎯 Starting tools per role, for people who have not used many tools yet. */
export const ROLE_STARTERS = {
  admin: ['access', 'users', 'bulkassign', 'export', 'dataimport', 'recyclebin', 'objects', 'loginhistory', 'health', 'record'],
  dev: ['codeedit', 'soql', 'apex', 'logs', 'testrunner', 'deploy', 'lwcpreview', 'explainer', 'codescan', 'compare'],
  release: ['deploy', 'deployments', 'compare', 'pkgbuilder', 'testrunner', 'coverage', 'backup', 'releasenotes', 'changes', 'audit'],
};

export function pickTools(tabs, { favs = [], usage = {} } = {}, n = 8, role = '') {
  const ids = [...favs, ...Object.entries(usage).sort((a, b) => b[1] - a[1]).slice(0, role && Object.keys(usage).length < n ? 3 : undefined).map(([id]) => id), ...(ROLE_STARTERS[role] || []), ...STARTERS];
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
  let role = '';
  const hour = new Date().getHours();
  const hi = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const kind = { sbx: 'Sandbox', dev: 'Developer org', prod: 'Production' }[conn.envKind] || '';
  root.innerHTML = `
    <div class="pane-head home-head"><h2>${esc(hi)}${conn.user?.Name ? `, ${esc(conn.user.Name.split(' ')[0])}` : ''} 👋</h2>
      <p class="sub">${esc(conn.org?.Name || conn.host)} · <span class="env ${esc(conn.envKind)}">${esc(kind)}</span>${conn.org?.OrganizationType ? ` · ${esc(conn.org.OrganizationType)}` : ''} · API v${esc(conn.apiVersion)}</p></div>
    <div class="cards home-cards" data-el="health">${spinner('Checking org health…')}</div>
    <div class="home-grid">
      <section class="card"><h3>Your tools</h3>
        <div class="toolbar mini" data-el="roles"><span class="muted">I mostly work as:</span>${[['admin', '🛠 Admin'], ['dev', '💻 Developer'], ['release', '🚀 Release manager']].map(([k, l]) => `<button class="btn sm" data-role="${k}">${l}</button>`).join('')}</div>
        <div class="tool-tiles" data-el="tiles"></div>
        <div class="note">Tip: ☆ a tool in the menu to pin it here. Press <kbd>?</kbd> for keyboard shortcuts.</div></section>
      <section class="card"><h3>Recently viewed in Salesforce</h3><div data-el="recent">${spinner()}</div></section>
      <section class="card"><h3>🚀 Salesforce release</h3><div data-el="rel">${spinner()}</div></section>
      <section class="card"><h3>♻️ Recycle Bin <a class="mini" href="#recyclebin" style="font-weight:400;margin-left:8px">Open →</a></h3><div data-el="bin">${spinner()}</div></section>
    </div>`;
  const el = (n) => root.querySelector(`[data-el="${n}"]`);
  const drawTiles = () => {
    el('tiles').innerHTML = pickTools(ctx.tabs, ctx.navPrefs, 8, role).map((t) => `<a class="tool-tile" href="#${t.id}"><span class="ico">${t.icon}</span>${esc(t.label)}</a>`).join('');
    el('roles').querySelectorAll('[data-role]').forEach((b) => b.classList.toggle('primary', b.dataset.role === role));
  };
  drawTiles();
  load('homeRole', '').then((r) => { role = r || ''; drawTiles(); }).catch(() => {});
  el('roles').addEventListener('click', (e) => {
    const b = e.target.closest('[data-role]'); if (!b) return;
    role = role === b.dataset.role ? '' : b.dataset.role;
    chrome.storage.local.set({ homeRole: role }).catch(() => {});
    drawTiles();
  });

  const card = (v, l, cls = '', href = '') => `<${href ? `a href="${href}"` : 'div'} class="card ${cls}"><div class="v">${v}</div><div class="l">${l}</div></${href ? 'a' : 'div'}>`;
  const level = (p) => (p == null ? '' : p >= 90 ? 'bad' : p >= 75 ? 'warn' : 'ok');
  Promise.all([
    conn.rest('/limits').catch(() => null),
    conn.query("SELECT COUNT() FROM AsyncApexJob WHERE Status = 'Failed' AND CreatedDate = LAST_N_DAYS:7").then((r) => r.totalSize).catch(() => null),
    conn.query('SELECT Id, Status, CompletedDate, NumberComponentErrors, NumberTestErrors FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 1', { tooling: true }).then((r) => r.records[0] || null).catch(() => null),
    // Certificates that expire in the next 30 days (or already did): an expired one breaks SSO and callouts.
    conn.query(`SELECT MasterLabel, ExpirationDate FROM Certificate WHERE ExpirationDate <= ${new Date(Date.now() + 30 * 864e5).toISOString().replace(/\.\d{3}Z$/, 'Z')} ORDER BY ExpirationDate`, { tooling: true }).then((r) => r.records).catch(() => []),
    // Scheduled jobs whose last run broke them (state ERROR / BLOCKED).
    conn.query("SELECT COUNT() FROM CronTrigger WHERE State IN ('ERROR', 'BLOCKED')").then((r) => r.totalSize).catch(() => 0),
  ]).then(([limits, failed, dep, certs, cronBad]) => {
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
      certs.length ? `<a href="#health" class="card bad" title="${esc(certs.map((c) => `${c.MasterLabel}: ${new Date(c.ExpirationDate).toLocaleDateString()}`).join('\n'))}"><div class="v">🔐 ${certs.length}</div><div class="l">certificate${certs.length > 1 ? 's' : ''} expiring in 30 days · ${esc(certs[0].MasterLabel)} ${esc(new Date(certs[0].ExpirationDate).toLocaleDateString())}</div></a>` : '',
      cronBad ? card(`⏰ ${cronBad}`, 'scheduled job(s) in error or blocked', 'bad', '#jobs') : '',
      dep ? card(depOk ? '✓' : esc(dep.Status), `last deployment${dep.CompletedDate ? ` · ${esc(new Date(dep.CompletedDate).toLocaleDateString())}` : ''}`, depOk ? 'ok' : /Failed|Canceled/.test(dep.Status) ? 'bad' : '', '#deployments') : '',
    ].join('') || empty('Org health needs the View Setup permission.', '🩺');
    // 📸 Org Backup reminder, when the user asked for one and the last snapshot is over 7 days old.
    Promise.all([load('backupLast', {}), load('backupRemind', {})]).then(([last, remind]) => {
      const t = last[conn.orgId] || 0;
      if (remind[conn.orgId] && Date.now() - t > 7 * 864e5) el('health').insertAdjacentHTML('afterbegin', card('📸', t ? `last backup ${Math.floor((Date.now() - t) / 864e5)} days ago` : 'no backup yet', 'warn', '#backup'));
    }).catch(() => {});
  });

  conn.query('SELECT Id, Name, Type FROM RecentlyViewed ORDER BY LastViewedDate DESC LIMIT 10').then((r) => {
    const rows = r.records.filter((x) => /^[a-zA-Z0-9]{15,18}$/.test(x.Id));
    el('recent').innerHTML = rows.length
      ? `<ul class="recent-list">${rows.map((x) => `<li><a class="idlink" data-id="${esc(x.Id)}" href="${esc(conn.recordUrl(x.Id))}">${esc(x.Name || x.Id)}</a> <span class="badge">${esc(x.Type)}</span></li>`).join('')}</ul><div class="note">Click a name for a quick view without leaving this page.</div>`
      : empty('Records you open in Salesforce show up here.', '🕘');
  }).catch(() => { el('recent').innerHTML = empty('Records you open in Salesforce show up here.', '🕘'); });
  // Which release this org is on, the next one, and where to read about it.
  (async () => {
    const cur = releaseOf(conn.apiVersion); const nx = nextRelease(conn.apiVersion);
    let inst = ''; let sbx = false;
    try { const o = (await conn.query('SELECT InstanceName, IsSandbox FROM Organization')).records[0]; inst = o.InstanceName; sbx = o.IsSandbox; } catch { /* optional */ }
    el('rel').innerHTML = cur ? `<div style="font-size:1.4em;font-weight:700">${esc(cur.name)}</div>
      <div class="muted">This org (API v${esc(conn.apiVersion)}${inst ? `, instance ${esc(inst)}` : ''})</div>
      <p style="margin:10px 0 4px">Next: <b>${esc(nx.name)}</b>, usually in production in <b>${esc(nx.usual)}</b>. ${sbx ? 'Sandboxes on a preview instance get it about a month earlier.' : 'Preview sandboxes get it about a month earlier: test there first.'}</p>
      <div class="toolbar"><a class="btn sm" target="_blank" rel="noopener" href="${esc(RELEASE_NOTES_URL)}">📖 Release notes ↗</a><a class="btn sm" target="_blank" rel="noopener" href="${esc(trustUrl(inst))}" title="Exact upgrade dates and maintenance for this org's instance">📅 Dates for ${esc(inst || 'your instance')} ↗</a><a class="btn sm" target="_blank" rel="noopener" href="${esc(`${conn.lightningUrl}/lightning/setup/ReleaseUpdates/home`)}">🔔 Release Updates ↗</a><a class="btn sm" href="#retire">🛎 Retirement Radar</a></div>`
      : empty('Could not tell the release.');
  })();
  // Latest deleted records, from the objects picked in the Recycle Bin tool.
  load('recycleObjects', DEFAULT_OBJECTS).then((v) => deletedRecords(conn, String(v || DEFAULT_OBJECTS).split(/[\s,;]+/).filter(Boolean), { limit: 5 })).then(({ rows }) => {
    el('bin').innerHTML = rows.length
      ? `<ul class="recent-list">${rows.slice(0, 8).map((x) => `<li>${esc(x.name)} <span class="badge">${esc(x.object)}</span> <span class="muted mini">${esc(fmtDate(x.when))}${x.by ? ` · ${esc(x.by)}` : ''}</span></li>`).join('')}</ul><div class="note"><a href="#recyclebin">Open the Recycle Bin</a> to restore them.</div>`
      : empty('Nothing deleted in the last 15 days.', '♻️');
  }).catch(() => { el('bin').innerHTML = empty('Could not read the Recycle Bin.', '♻️'); });
  return {};
}
