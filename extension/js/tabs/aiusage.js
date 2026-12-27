// 🤖 Agentforce Usage: how much the org's generative AI is used (tokens, calls, estimated Einstein Requests) per day,
// month, model, feature and user, with a monthly budget alert. Read only.
import { $, esc, spinner, errorBox, table, toCSV, download, stamp, load, save, bar, toast } from '../util.js';
import { pickUsageFields, summarizeUsage, lastDays, DC_TABLES, dcRows } from '../aiusage.js';

const OBJ = 'TenantSecurityAIGtwyUsage';
const n0 = (x) => Math.round(x || 0).toLocaleString();

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>🤖 Agentforce Usage</h2>
      <p class="sub">How much this org's generative AI is used: tokens, calls and <b>estimated</b> Einstein Requests per day and month, by model, feature and user. Estimate = tokens ÷ 2,000 rounded up per call, before the model's multiplier; the <b>Digital Wallet</b> (Setup) is the real bill. Read only.</p></div>
    <div class="toolbar">
      <label>Period <select class="input" data-el="days"><option value="30">Last 30 days</option><option value="90" selected>Last 90 days</option><option value="365">Last 12 months</option></select></label>
      <label>Monthly budget <input class="input" type="number" min="0" step="1000" data-el="budget" placeholder="Einstein Requests" style="width:150px"></label>
      <span class="grow"></span><button class="btn sm" data-a="csv">⬇ CSV (daily)</button><button class="btn sm" data-a="go">⟳ Refresh</button></div>
    <div data-el="out">${spinner('Reading AI usage…')}</div>
    <h3>🧰 SF DevKit's own AI questions in this org</h3><div data-el="local"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const bKey = `aiBudget:${conn.orgId}`;
  let sum = null;

  async function drawLocal() {
    const log = await load(`orgAiUse:${conn.orgId}`, {});
    const days = Object.entries(log).sort((a, b) => b[0].localeCompare(a[0]));
    const month = new Date().toISOString().slice(0, 7);
    const m = days.filter(([k]) => k.startsWith(month)).reduce((a, [, v]) => ({ calls: a.calls + v.calls, chars: a.chars + v.chars }), { calls: 0, chars: 0 });
    el('local').innerHTML = days.length
      ? `<p class="muted mini">Counted on this computer when you use "This org's Agentforce AI" in SF DevKit. This month: <b>${n0(m.calls)}</b> question(s), about <b>${n0(m.chars / 4)}</b> prompt tokens.</p>${table([{ key: 'k', label: 'Day' }, { key: 'calls', label: 'Questions' }, { key: 'tok', label: '≈ prompt tokens' }], days.slice(0, 31).map(([k, v]) => ({ k, calls: v.calls, tok: n0(v.chars / 4) })))}`
      : '<p class="muted mini">None yet. When you ask with "This org\'s Agentforce AI" in 🤖 AI Assistant, each question is counted here.</p>';
  }

  function chart(days) {
    const max = Math.max(1, ...days.map((d) => d.tokens));
    return `<div class="ai-chart">${days.map((d) => `<div class="ai-col" title="${esc(d.key)}: ${n0(d.tokens)} tokens · ${n0(d.calls)} calls · ≈${n0(d.requests)} requests"><span style="height:${Math.max(d.tokens ? 3 : 0, (d.tokens / max) * 100)}%"></span></div>`).join('')}</div>
      <div class="ai-axis"><span>${esc(days[0].key)}</span><span>${esc(days.at(-1).key)}</span></div>`;
  }

  // Data Cloud SQL with the org session: the newer query-sql API first, then queryv2.
  async function dcSql(sql) {
    try { return await conn.rest('/ssot/query-sql', { method: 'POST', body: { sql } }); } catch (e) {
      if (!/404|NOT_FOUND|not exist/i.test(e.message)) throw e;
      return conn.rest('/ssot/queryv2', { method: 'POST', body: { sql } });
    }
  }

  async function go() {
    const out = el('out');
    out.innerHTML = spinner('Reading AI usage…');
    const days = Number(el('days').value);
    let f; let cols; let rows; let source; const tried = [];
    // 1) The standard object (API 65+). 2) Einstein audit data in Data Cloud, through the org's own SQL query API.
    try {
      const d = await conn.describe(OBJ);
      f = pickUsageFields(d.fields);
      if (!f.prompt && !f.total) throw new Error(`no token fields (${d.fields.map((x) => x.name).join(', ')})`);
      cols = [...new Set(['Id', f.date, f.prompt, f.completion, f.total, f.model, f.feature, f.user].filter(Boolean))];
      // shortcut: reads up to 50,000 calls and adds them up here; use SOQL GROUP BY if orgs need more
      rows = (await conn.query(`SELECT ${cols.join(', ')} FROM ${OBJ} WHERE ${f.date} = LAST_N_DAYS:${days} ORDER BY ${f.date} DESC`, { max: 50000 })).records;
      source = OBJ;
    } catch (e) { tried.push(`${OBJ}: ${e.message}`); }
    for (const t of rows ? [] : DC_TABLES) {
      try {
        const probe = dcRows(await dcSql(`SELECT * FROM "${t}" LIMIT 1`));
        f = pickUsageFields(probe.cols.map((name) => ({ name })));
        if (!f.prompt && !f.total) throw new Error(`no token columns (${probe.cols.join(', ')})`);
        cols = [...new Set([f.date, f.prompt, f.completion, f.total, f.model, f.feature, f.user].filter(Boolean))];
        const since = Date.now() - days * 864e5;
        // shortcut: newest 50,000 rows, period filtered here (no date SQL, as the date column's type differs per table)
        rows = dcRows(await dcSql(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM "${t}" ORDER BY "${f.date}" DESC LIMIT 50000`)).rows.filter((r) => Date.parse(r[f.date]) >= since);
        source = `Data Cloud ${t}`;
        break;
      } catch (e) { tried.push(`${t}: ${e.message}`); }
    }
    if (!rows) {
      out.innerHTML = `<div class="warn-box"><b>This org has no AI usage data that SF DevKit can read yet.</b><br>
        Salesforce keeps it in one of two places: the <b>${esc(OBJ)}</b> object (API 65+), or the <b>Einstein audit data in Data Cloud</b>. To turn it on: Setup → <b>Einstein Trust Layer</b> (or Einstein Feedback) → turn on <b>data collection and storage</b> (needs Data Cloud). Usage shows up from then on, often with a delay.<br>
        The official numbers are always in Setup → <b>Digital Wallet</b>. SF DevKit's own questions are counted below either way.</div>
        <details class="mini muted"><summary>What was tried</summary><pre class="msg">${esc(tried.join('\n'))}</pre></details>`;
      return;
    }
    sum = summarizeUsage(rows, f);
    // Names for the top users.
    const ids = sum.byUser.slice(0, 15).map((u) => u.key).filter((k) => /^005\w{12,15}$/.test(k));
    const names = {};
    if (ids.length) { try { (await conn.query(`SELECT Id, Name FROM User WHERE Id IN ('${ids.join("','")}')`)).records.forEach((u) => { names[u.Id] = u.Name; }); } catch { /* names are optional */ } }
    const budget = Number(await load(bKey, 0)) || 0;
    el('budget').value = budget || '';
    const used = sum.tot.monthRequests; const pct = budget ? Math.round((used / budget) * 100) : null;
    const dayOfMonth = new Date().getUTCDate(); const daysInMonth = new Date(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0).getDate();
    const forecast = Math.round((used / dayOfMonth) * daysInMonth);
    const t = sum.tot;
    const g = [{ key: 'key', label: '' }, { key: 'calls', label: 'Calls', render: (r) => n0(r.calls) }, { key: 'tokens', label: 'Tokens', render: (r) => n0(r.tokens) }, { key: 'requests', label: '≈ Einstein Requests', render: (r) => n0(r.requests) }];
    out.innerHTML = `
      ${rows.length >= 50000 ? '<div class="warn-box">Only the latest 50,000 calls were read; pick a shorter period for exact totals.</div>' : ''}
      <div class="cards">
        <div class="card"><div class="v">${n0(t.todayTokens)}</div><div class="l">tokens today · ${n0(t.todayCalls)} calls · ≈${n0(t.todayRequests)} requests</div></div>
        <div class="card"><div class="v">${n0(t.monthTokens)}</div><div class="l">tokens this month · ${n0(t.monthCalls)} calls</div></div>
        <div class="card ${pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok'}"><div class="v">≈${n0(used)}</div><div class="l">Einstein Requests this month${budget ? ` · ${pct}% of ${n0(budget)}` : ''}</div>${budget ? bar(Math.max(0, 100 - pct)) : ''}</div>
        <div class="card"><div class="v">≈${n0(forecast)}</div><div class="l">requests by month end at this pace</div></div>
        <div class="card"><div class="v">${n0(t.tokens)}</div><div class="l">tokens in the last ${days} days · ${n0(t.calls)} calls</div></div></div>
      ${budget && forecast > budget ? `<div class="warn-box">⚠️ At this pace the org uses about ${n0(forecast)} Einstein Requests this month, ${n0(forecast - budget)} over your budget of ${n0(budget)}.</div>` : ''}
      ${rows.length ? `<h3>Tokens per day</h3>${chart(lastDays(sum.byDay, Math.min(days, 90)))}
      <div class="grid2">
        <div><h3>Per month</h3>${table(g, sum.byMonth)}</div>
        <div><h3>By model</h3>${table(g, sum.byModel)}</div>
        <div><h3>By feature</h3>${table(g, sum.byFeature)}</div>
        <div><h3>Top users</h3>${table(g, sum.byUser.slice(0, 15).map((u) => ({ ...u, key: names[u.key] || u.key })))}</div>
      </div>` : `<p class="muted">No AI calls in the last ${days} days.</p>`}
      <p class="mini muted">Source: ${esc(source)} (fields ${esc(cols.join(', '))}). Usage records can arrive with a delay.</p>`;
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'go') go();
    if (a === 'csv') {
      if (!sum) { toast('Nothing to export yet', 'info'); return; }
      download(`agentforce-usage_${stamp()}.csv`, toCSV(['Day', 'Calls', 'Tokens', 'EstimatedEinsteinRequests'], sum.byDay.map((d) => ({ Day: d.key, Calls: d.calls, Tokens: d.tokens, EstimatedEinsteinRequests: d.requests }))));
    }
  });
  el('days').addEventListener('change', go);
  el('budget').addEventListener('change', async () => { await save(bKey, Number(el('budget').value) || 0); go(); });
  go(); drawLocal();
  return {};
}
