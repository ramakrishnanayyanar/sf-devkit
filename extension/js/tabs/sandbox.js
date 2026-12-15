// Sandbox Refresh Checklist: the usual after-refresh work in one place, with live status where the API can tell.
import { $, esc, spinner, errorBox, table, toast, load, save } from '../util.js';
import { confirmWrite } from '../guard.js';

// Hosts that look like non-production endpoints.
const TESTY = /sandbox|test|uat|qa|dev|stag|sit\b|preprod|mock|localhost|\.invalid/i;
/** Endpoints that may still point to production systems after a refresh. Pure. */
export const prodLooking = (list, key) => list.filter((x) => x[key] && !TESTY.test(x[key]));
/** Email without the ".invalid" Salesforce adds on refresh. Pure. */
export const fixEmail = (e) => String(e).replace(/\.invalid$/i, '');

const MANUAL = [
  ['deliver', 'Email deliverability', 'Setup → Deliverability: "System email only" while testing, "All email" only when needed.', '/lightning/setup/OrgEmailSettings/home'],
  ['outbound', 'Outbound messages and platform event triggers', 'Point outbound message endpoints to test systems or deactivate them.', '/lightning/setup/WorkflowOutboundMessaging/home'],
  ['connapps', 'Connected apps and auth providers', 'Callback URLs and secrets of integrations should be sandbox ones.', '/lightning/setup/ConnectedApplication/home'],
  ['custset', 'Custom settings and custom metadata', 'Values holding endpoints, keys or production Ids.', '/lightning/setup/CustomSettings/home'],
  ['data', 'Mask or remove real customer data', 'Partial/Full sandboxes copy production data; mask personal data before giving access.', ''],
  ['users', 'Give testers access', 'Activate and set up the users who will test here; freeze the ones who should not.', '/lightning/setup/ManageUsers/home'],
];

export function mount(root, ctx) {
  const { conn } = ctx;
  const key = `sbxCheck:${conn.host}`;
  let done = {}; let users = []; let jobs = [];
  root.innerHTML = `
    <div class="pane-head"><h2>🧰 Sandbox Refresh Checklist</h2><p class="sub">What to fix after a sandbox refresh: users' ".invalid" emails, scheduled jobs copied from production, endpoints that may still point to production, and the manual steps. Fixes ask before changing anything.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="run">↻ Check now</button></div><div data-el="out">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const head = (ok, title, note) => `<h3>${ok === null ? 'ℹ️' : ok ? '✅' : '⚠️'} ${esc(title)}</h3>${note ? `<p class="muted mini">${note}</p>` : ''}`;
  const q = async (soql, opts) => { try { return (await conn.query(soql, opts)).records; } catch (e) { return { error: e.message }; } };

  async function run() {
    el('out').innerHTML = spinner('Checking…');
    done = (await load(key, {}).catch(() => ({}))) || {};
    const [org, us, cron, nc, rs] = await Promise.all([
      q('SELECT Name, IsSandbox, InstanceName, OrganizationType FROM Organization'),
      q("SELECT Id, Name, Username, Email, Profile.Name FROM User WHERE IsActive = true AND Email LIKE '%.invalid' ORDER BY Name", { max: 5000 }),
      q("SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, NextFireTime, State, CreatedBy.Name FROM CronTrigger WHERE State IN ('WAITING','ACQUIRED','EXECUTING','PAUSED','BLOCKED') ORDER BY NextFireTime", { max: 2000 }),
      q('SELECT DeveloperName, MasterLabel, Endpoint FROM NamedCredential ORDER BY DeveloperName'),
      q('SELECT SiteName, EndpointUrl, IsActive FROM RemoteProxy WHERE IsActive = true ORDER BY SiteName', { tooling: true }),
    ]);
    users = Array.isArray(us) ? us : []; jobs = Array.isArray(cron) ? cron : [];
    const o = Array.isArray(org) ? org[0] : null;
    const ncP = Array.isArray(nc) ? prodLooking(nc, 'Endpoint') : [];
    const rsP = Array.isArray(rs) ? prodLooking(rs, 'EndpointUrl') : [];
    const err = (r) => (r && r.error ? `<div class="note">Could not read: ${esc(r.error)}</div>` : '');
    const link = (path) => (path ? ` <a href="${esc(conn.lightningUrl + path)}" target="_blank" rel="noopener">Open in Setup ↗</a>` : '');
    el('out').innerHTML = `
      ${o && !o.IsSandbox ? `<div class="error-box">⚠️ ${esc(o.Name)} is not a sandbox (${esc(o.OrganizationType)}). This checklist is for sandboxes; do not run the fixes here.</div>` : o ? `<div class="ok-box">Sandbox ${esc(o.Name)} on ${esc(o.InstanceName)}.</div>` : ''}
      <div class="card">${head(!users.length, `Users with ".invalid" emails (${users.length})`, 'A refresh adds ".invalid" to every user email so the sandbox cannot email real people. Fix only the testers who need email. Salesforce may send them a confirmation email.')}
        ${err(us)}${users.length ? `${table([{ key: 'x', label: '', render: (u) => `<input type="checkbox" data-u="${u.Id}">` }, { key: 'Name', label: 'User' }, { key: 'Email', label: 'Email now' }, { key: 'n', label: 'After fix', render: (u) => esc(fixEmail(u.Email)) }, { key: 'p', label: 'Profile', render: (u) => esc(u.Profile ? u.Profile.Name : '') }], users, { maxRows: 5000 })}
        <div class="toolbar"><button class="btn sm" data-a="allu">Select all</button><button class="btn" data-a="fixu">✉️ Remove ".invalid" from selected</button></div>` : ''}</div>
      <div class="card">${head(!jobs.length, `Scheduled jobs (${jobs.length})`, 'Scheduled Apex and reports copied from production run here too, and may call real systems or email users.')}
        ${err(cron)}${jobs.length ? `${table([{ key: 'x', label: '', render: (j) => `<input type="checkbox" data-j="${j.Id}">` }, { key: 'n', label: 'Job', render: (j) => esc(j.CronJobDetail ? j.CronJobDetail.Name : '') }, { key: 't', label: 'Type', render: (j) => esc(j.CronJobDetail ? j.CronJobDetail.JobType : '') }, { key: 'State', label: 'State' }, { key: 'NextFireTime', label: 'Next run', render: (j) => esc(String(j.NextFireTime || '').replace('T', ' ').slice(0, 16)) }, { key: 'b', label: 'Created by', render: (j) => esc(j.CreatedBy ? j.CreatedBy.Name : '') }], jobs)}
        <div class="toolbar"><button class="btn sm" data-a="allj">Select all</button><button class="btn" data-a="abort">⏹ Abort selected</button></div>` : ''}</div>
      <div class="card">${head(!ncP.length && !rsP.length, 'Endpoints that may point to production', 'Named credentials and remote sites whose URL has no test/sandbox/uat/qa/dev word. Check each one.')}
        ${err(nc)}${err(rs)}${ncP.length ? `<h4>Named credentials</h4>${table([{ key: 'MasterLabel', label: 'Name' }, { key: 'Endpoint', label: 'URL' }], ncP)}` : ''}${rsP.length ? `<h4>Remote site settings</h4>${table([{ key: 'SiteName', label: 'Name' }, { key: 'EndpointUrl', label: 'URL' }], rsP)}` : ''}${link('/lightning/setup/NamedCredential/home')}</div>
      <div class="card">${head(null, 'Manual steps', 'The API cannot check these. Tick them off; ticks are kept in this browser for this org.')}
        ${MANUAL.map(([k, t, d, path]) => `<label class="pkm" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-m="${k}" ${done[k] ? 'checked' : ''}><span><b>${esc(t)}</b><br><small class="muted">${esc(d)}</small>${link(path)}</span></label>`).join('')}</div>`;
  }

  const picked = (attr) => [...root.querySelectorAll(`[${attr}]:checked`)].map((c) => c.getAttribute(attr));
  async function fixUsers() {
    const ids = picked('data-u');
    if (!ids.length) { toast('Tick the users first', 'info'); return; }
    if (!(await confirmWrite(conn, `Remove ".invalid" from the email of ${ids.length} user(s) in ${conn.org?.Name || conn.host}?`))) return;
    const recs = users.filter((u) => ids.includes(u.Id)).map((u) => ({ attributes: { type: 'User' }, Id: u.Id, Email: fixEmail(u.Email) }));
    let ok = 0; const errs = [];
    for (let i = 0; i < recs.length; i += 200) (await conn.updateRecords(recs.slice(i, i + 200))).forEach((r, k) => (r.success ? ok++ : errs.push(`${recs[i + k].Email}: ${(r.errors || []).map((x) => x.message).join('; ')}`)));
    toast(`${ok} email(s) fixed${errs.length ? `, ${errs.length} failed: ${errs[0]}` : ''}`, errs.length ? 'bad' : 'ok');
    run();
  }
  async function abortJobs() {
    const ids = picked('data-j');
    if (!ids.length) { toast('Tick the jobs first', 'info'); return; }
    if (!(await confirmWrite(conn, `Abort ${ids.length} scheduled job(s) in ${conn.org?.Name || conn.host}? They stop running; schedule them again to bring them back.`))) return;
    const r = await conn.executeAnonymous(ids.map((id) => `System.abortJob('${id.replace(/\W/g, '')}');`).join('\n'));
    if (r.success) toast(`${ids.length} job(s) aborted`, 'ok'); else toast(r.exceptionMessage || r.compileProblem || 'Abort failed', 'bad');
    run();
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'run') run();
    if (a === 'allu') root.querySelectorAll('[data-u]').forEach((c) => { c.checked = true; });
    if (a === 'allj') root.querySelectorAll('[data-j]').forEach((c) => { c.checked = true; });
    if (a === 'fixu') fixUsers().catch((er) => toast(er.message, 'bad'));
    if (a === 'abort') abortJobs().catch((er) => toast(er.message, 'bad'));
  });
  root.addEventListener('change', (e) => { const m = e.target.dataset.m; if (m) { done[m] = e.target.checked; save(key, done).catch(() => {}); } });
  run().catch((e) => { el('out').innerHTML = errorBox(e); });
  return {};
}
