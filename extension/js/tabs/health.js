import { $, esc, spinner, errorBox, toCSV, download, stamp, load, save } from '../util.js';
import { gather, evaluate, score, CATEGORIES } from '../health.js';
import { downloadXlsxBook } from '../xlsx.js';

const ICON = { bad: '🔴', warn: '🟠', info: '🔵', ok: '✅' };

export function mount(root, ctx) {
  const { conn } = ctx;
  let checks = []; let raw = null;
  root.innerHTML = `
    <div class="pane-head"><h2>🩺 Org Health</h2><p class="sub">One page that checks limits, code, automation, security and users, and gives the org a score out of 100. Read-only: nothing is changed.</p></div>
    <div class="toolbar"><button class="btn primary" data-a="run">▶ Check this org</button><label class="chk"><input type="checkbox" data-el="okToo"> Show passed checks</label><span class="grow"></span><button class="btn sm" data-a="csv">⬇ CSV</button><button class="btn sm" data-a="snap" title="One Excel file with a sheet each for checks, limits, licenses, users, flows, Apex classes, sharing defaults and record counts">⬇ Org snapshot (Excel)</button></div>
    <div data-el="out"><div class="empty">Click "Check this org". It takes about 10–20 seconds.</div></div>`;
  const out = $('[data-el="out"]', root);

  async function run() {
    out.innerHTML = spinner('Checking…');
    try {
      raw = await gather(conn, (s) => { out.innerHTML = spinner(`Checking ${s}…`); });
      checks = evaluate(raw, { currentApi: parseInt(conn.apiVersion, 10) || 62 });
      const s = score(checks);
      const key = `health:${conn.host}`;
      const prev = await load(key, null).catch(() => null);
      await save(key, { score: s.score, when: Date.now() }).catch(() => {});
      // keep one score per day (last 30) for the trend line
      const hk = `healthHist:${conn.host}`;
      const day = new Date().toISOString().slice(0, 10);
      const hist = ((await load(hk, null).catch(() => null)) || []).filter((h) => h.day !== day).concat({ day, score: s.score }).slice(-30);
      await save(hk, hist).catch(() => {});
      draw(s, prev, hist);
    } catch (e) { out.innerHTML = errorBox(e); }
  }
  function trend(hist) {
    if (!hist || hist.length < 2) return '';
    const w = 220, h = 44, n = hist.length;
    const pts = hist.map((p, i) => `${(i / (n - 1)) * (w - 8) + 4},${h - 4 - (p.score / 100) * (h - 8)}`).join(' ');
    return `<div class="mini muted" title="${esc(hist.map((p) => `${p.day}: ${p.score}`).join('\n'))}">Trend (${n} checks, ${esc(hist[0].day)} → ${esc(hist[n - 1].day)})<br><svg width="${w}" height="${h}" style="background:var(--panel2,#1f1f1f);border-radius:6px"><polyline points="${pts}" fill="none" stroke="var(--brand,#f97316)" stroke-width="2"/>${hist.map((p, i) => `<circle cx="${(i / (n - 1)) * (w - 8) + 4}" cy="${h - 4 - (p.score / 100) * (h - 8)}" r="2.5" fill="var(--brand,#f97316)"/>`).join('')}</svg></div>`;
  }
  async function snapshot() {
    if (!raw) { await run(); if (!raw) return; }
    const extra = async (q, opts) => (await conn.query(q, opts).catch(() => ({ records: [] }))).records;
    const [users, lic] = await Promise.all([
      extra("SELECT Name, Username, Profile.Name, UserType, LastLoginDate, CreatedDate FROM User WHERE IsActive = true ORDER BY LastLoginDate DESC NULLS LAST", { max: 20000 }),
      extra('SELECT Name, Status, TotalLicenses, UsedLicenses FROM UserLicense ORDER BY Name'),
    ]);
    const limits = Object.entries(raw.limits || {}).map(([k, v]) => ({ name: k, max: v.Max, remaining: v.Remaining, used: v.Max - v.Remaining, pct: v.Max ? Math.round(((v.Max - v.Remaining) / v.Max) * 100) : 0 }));
    downloadXlsxBook(`org_snapshot_${conn.host.split('.')[0]}_${stamp()}.xlsx`, [
      { name: 'Health checks', columns: ['category', 'title', 'status', 'value', 'detail', 'fix'], rows: checks },
      { name: 'Limits', columns: [{ key: 'name', label: 'Limit' }, { key: 'used', label: 'Used' }, { key: 'max', label: 'Max' }, { key: 'remaining', label: 'Remaining' }, { key: 'pct', label: 'Used %' }], rows: limits.sort((a, b) => b.pct - a.pct) },
      { name: 'Licenses', columns: ['Name', 'Status', 'TotalLicenses', 'UsedLicenses'], rows: lic },
      { name: 'Active users', columns: [{ key: 'Name', label: 'Name' }, { key: 'Username', label: 'Username' }, { key: 'p', label: 'Profile' }, { key: 'UserType', label: 'Type' }, { key: 'LastLoginDate', label: 'Last login' }, { key: 'CreatedDate', label: 'Created' }], rows: users.map((u) => ({ ...u, p: u.Profile ? u.Profile.Name : '' })) },
      { name: 'Flows', columns: ['Label', 'ProcessType', 'IsActive'], rows: raw.flows || [] },
      { name: 'Apex classes', columns: ['Name', 'ApiVersion'], rows: raw.apexVersions || [] },
      { name: 'Sharing defaults', columns: [{ key: 'QualifiedApiName', label: 'Object' }, { key: 'InternalSharingModel', label: 'Internal default' }], rows: raw.owd || [] },
      { name: 'Record counts', columns: [{ key: 'name', label: 'Object' }, { key: 'count', label: 'Records' }], rows: raw.bigObjects || [] },
    ]);
  }
  function draw(s, prev, hist) {
    const showOk = $('[data-el="okToo"]', root).checked;
    const color = s.score >= 90 ? 'var(--ok)' : s.score >= 75 ? '#2e844a' : s.score >= 60 ? 'var(--warn)' : 'var(--bad)';
    const delta = prev && prev.score !== s.score ? ` <span class="muted mini">${s.score > prev.score ? '▲' : '▼'} ${Math.abs(s.score - prev.score)} since ${new Date(prev.when).toLocaleDateString()}</span>` : '';
    out.innerHTML = `
      <div class="health-top">
        <div class="health-score" style="--c:${color}"><div class="n">${s.score}</div><div class="g">Grade ${s.grade}</div></div>
        <div class="cards small">${CATEGORIES.map((c) => { const b = s.byCategory[c]; return `<div class="card ${b.bad ? 'warn' : ''}"><div class="v sm">${b.bad ? `🔴 ${b.bad}` : ''} ${b.warn ? `🟠 ${b.warn}` : ''}${!b.bad && !b.warn ? '✅' : ''}</div><div class="l">${c}</div></div>`; }).join('')}</div>
      </div>
      ${trend(hist)}
      <div class="muted mini">Score out of 100${delta}. Red costs 8 points, orange 3; each area can lose at most 25.</div>
      ${CATEGORIES.map((cat) => {
    const list = checks.filter((c) => c.category === cat && (showOk || c.status !== 'ok'));
    if (!list.length) return '';
    return `<h3>${cat}</h3>${list.map((c) => `<div class="hcheck hc-${c.status}"><span class="i">${ICON[c.status]}</span><div class="t"><b>${esc(c.title)}</b> <span class="v">${esc(c.value)}</span>${c.detail ? `<div class="muted mini">${esc(c.detail)}</div>` : ''}${c.fix ? `<div class="fix">👉 ${esc(c.fix)}</div>` : ''}</div></div>`).join('')}`;
  }).join('')}`;
    out.dataset.score = s.score;
  }
  root.addEventListener('change', (e) => { if (e.target.matches('[data-el="okToo"]') && checks.length) load(`healthHist:${conn.host}`, null).then((h) => draw(score(checks), null, h)); });
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'run') run();
    if (a.dataset.a === 'snap') snapshot();
    if (a.dataset.a === 'csv' && checks.length) download(`org-health_${stamp()}.csv`, toCSV(['category', 'title', 'status', 'value', 'detail', 'fix'], checks));
  });
  return {};
}
