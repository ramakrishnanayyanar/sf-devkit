import { ranges } from './coverage.js';
import { $, $$, esc, arr, toCSV, download, copyText, stamp, fmtDate, fmtDuration, pct, statusBadge, bar, spinner, errorBox, empty, table, toast } from '../util.js';
import { confirmWrite } from '../guard.js';
import { explainHtml, explain } from '../explainer.js';
import { buildPackageXml, base64ToBlob } from '../zip.js';
import { aiFixButton } from '../ai.js';
import { openButton } from '../errors.js';
import { scheduleQuickDeploy } from '../schedule.js';

const QUERIES = [
  'SELECT Id, Status, CheckOnly, StartDate, CompletedDate, CreatedDate, CreatedById, NumberComponentsTotal, NumberComponentsDeployed, NumberComponentErrors, NumberTestsTotal, NumberTestsCompleted, NumberTestErrors, RunTestsEnabled, ErrorMessage, ErrorStatusCode FROM DeployRequest ORDER BY StartDate DESC NULLS FIRST LIMIT 500',
  'SELECT Id, Status, CheckOnly, StartDate, CompletedDate, CreatedById, NumberComponentsTotal, NumberComponentErrors, NumberTestsTotal, NumberTestErrors FROM DeployRequest ORDER BY StartDate DESC LIMIT 500',
  'SELECT Id, Status, StartDate, CompletedDate, CreatedById FROM DeployRequest LIMIT 500',
];

const RUNNING = /InProgress|Pending|Canceling/i;

export function mount(root, ctx) {
  const { conn } = ctx;
  let all = [];
  let users = {};
  let timer = null;

  root.innerHTML = `
    <div class="pane-head">
      <h2>🚀 Deployment History</h2>
      <p class="sub">Every deploy and validation in this org (Salesforce keeps about the last 30 days).</p>
    </div>
    <div class="toolbar">
      <select data-f="range">
        <option value="1">Last 24 hours</option>
        <option value="7" selected>Last 7 days</option>
        <option value="30">Last 30 days</option>
        <option value="0">All available</option>
      </select>
      <select data-f="status">
        <option value="">All statuses</option>
        <option>Succeeded</option><option>Failed</option><option>SucceededPartial</option>
        <option>InProgress</option><option>Pending</option><option>Canceled</option>
      </select>
      <select data-f="type">
        <option value="">Deploys + validations</option>
        <option value="deploy">Deploys only</option>
        <option value="validate">Validations only</option>
      </select>
      <select data-f="user"><option value="">All users</option></select>
      <span class="grow"></span>
      <label class="chk"><input type="checkbox" data-f="auto"> Auto-refresh</label>
      <button class="btn" data-a="refresh">⟳ Refresh</button>
      <button class="btn" data-a="csv">⬇ Export CSV</button>
      <button class="btn primary" data-a="newdeploy">⬆ Validate / Deploy</button>
    </div>
    <div class="cards" data-el="stats"></div>
    <div data-el="list">${spinner('Loading deployments…')}</div>
    <div class="detail" data-el="detail" hidden></div>`;

  const f = (k) => $(`[data-f="${k}"]`, root);
  const listEl = $('[data-el="list"]', root);
  const statsEl = $('[data-el="stats"]', root);
  const detailEl = $('[data-el="detail"]', root);

  async function fetchAll() {
    let lastErr;
    for (const q of QUERIES) {
      try { return (await conn.query(q, { tooling: true })).records; } catch (e) {
        lastErr = e;
        if (e.status === 401) throw e;
      }
    }
    throw lastErr;
  }

  async function load(quiet) {
    if (!quiet) listEl.innerHTML = spinner('Loading deployments…');
    try {
      const recs = await fetchAll();
      const need = recs.map((r) => r.CreatedById).filter((id) => id && !users[id]);
      if (need.length) Object.assign(users, await conn.userNames(need));
      all = recs.map((r) => ({
        ...r,
        _by: users[r.CreatedById] || r.CreatedById || '',
        _type: r.CheckOnly ? 'Validation' : 'Deploy',
        _start: r.StartDate || r.CreatedDate || null,
        _dur: r.StartDate ? (r.CompletedDate ? new Date(r.CompletedDate) : (RUNNING.test(r.Status) ? new Date() : null)) - new Date(r.StartDate) : null,
      }));
      all.sort((a, b) => (b._start ? new Date(b._start) : Infinity) - (a._start ? new Date(a._start) : Infinity));
      fillUsers();
      render();
    } catch (e) {
      listEl.innerHTML = errorBox(e) + `<p class="note">DeployRequest needs the "Modify Metadata" or "Modify All Data" / "View Setup" permission.</p>`;
      statsEl.innerHTML = '';
    }
  }

  function fillUsers() {
    const sel = f('user');
    const cur = sel.value;
    const names = [...new Set(all.map((r) => r._by).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">All users</option>' + names.map((n) => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
  }

  function filtered() {
    const days = Number(f('range').value);
    const since = days ? Date.now() - days * 86400000 : 0;
    const st = f('status').value;
    const ty = f('type').value;
    const us = f('user').value;
    return all.filter((r) => {
      if (since && r._start && new Date(r._start).getTime() < since) return false;
      if (st && r.Status !== st) return false;
      if (ty === 'deploy' && r.CheckOnly) return false;
      if (ty === 'validate' && !r.CheckOnly) return false;
      if (us && r._by !== us) return false;
      return true;
    });
  }

  function render() {
    const rows = filtered();
    const done = rows.filter((r) => /Succeeded|Failed|SucceededPartial/.test(r.Status));
    const ok = rows.filter((r) => r.Status === 'Succeeded').length;
    const failed = rows.filter((r) => r.Status === 'Failed').length;
    const durs = done.map((r) => r._dur).filter((d) => d > 0);
    const avg = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null;
    const rate = pct(ok, done.length);
    const running = rows.filter((r) => RUNNING.test(r.Status)).length;
    statsEl.innerHTML = [
      ['Total', rows.length, ''],
      ['Succeeded', ok, 'ok'],
      ['Failed', failed, failed ? 'bad' : ''],
      ['Validations', rows.filter((r) => r.CheckOnly).length, ''],
      ['Success rate', rate == null ? '—' : rate + '%', rate == null ? '' : rate >= 80 ? 'ok' : rate >= 50 ? 'warn' : 'bad'],
      ['Avg duration', avg ? fmtDuration(avg) : '—', ''],
      ['Running now', running, running ? 'info' : ''],
    ].map(([l, v, c]) => `<div class="card ${c}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('');

    if (!rows.length) { listEl.innerHTML = empty('No deployments match these filters.'); return; }
    const cols = [
      { key: 'Status', label: 'Status', render: (r) => statusBadge(r.Status) },
      { key: '_type', label: 'Type', render: (r) => r.CheckOnly ? '<span class="tag">Validate</span>' : '<span class="tag deploy">Deploy</span>' },
      { key: '_start', label: 'Started', render: (r) => esc(fmtDate(r._start)) },
      { key: '_dur', label: 'Duration', render: (r) => esc(fmtDuration(r._dur)) },
      { key: '_by', label: 'Deployed by', render: (r) => esc(r._by) },
      { key: 'c', label: 'Components', render: (r) => r.NumberComponentsTotal == null ? '' : `${r.NumberComponentsDeployed ?? '?'}/${r.NumberComponentsTotal}${r.NumberComponentErrors ? ` <span class="err-n">✖ ${r.NumberComponentErrors}</span>` : ''}` },
      { key: 't', label: 'Tests', render: (r) => r.NumberTestsTotal ? `${r.NumberTestsCompleted ?? '?'}/${r.NumberTestsTotal}${r.NumberTestErrors ? ` <span class="err-n">✖ ${r.NumberTestErrors}</span>` : ''}` : (r.NumberTestsTotal === 0 ? '<span class="muted">none</span>' : '') },
      { key: 'Id', label: 'Id', render: (r) => `<code>${esc(r.Id)}</code>` },
      { key: 'a', label: '', render: (r) => `<button class="btn sm" data-detail="${esc(r.Id)}">Details</button>` },
    ];
    listEl.innerHTML = table(cols, rows, { rowAttrs: (r) => `class="clickable" data-detail="${esc(r.Id)}"` });
    setupAuto();
  }

  function setupAuto() {
    clearInterval(timer);
    if (f('auto').checked) timer = setInterval(() => { if (!document.hidden) load(true); }, 15000);
  }

  function exportList() {
    const rows = filtered();
    const cols = [
      { key: 'Id', label: 'Id' }, { key: 'Status', label: 'Status' }, { key: '_type', label: 'Type' },
      { label: 'Started', csv: (r) => r._start || '' }, { label: 'Completed', csv: (r) => r.CompletedDate || '' },
      { label: 'Duration (sec)', csv: (r) => (r._dur ? Math.round(r._dur / 1000) : '') },
      { key: '_by', label: 'Deployed By' },
      { key: 'NumberComponentsTotal', label: 'Components Total' }, { key: 'NumberComponentsDeployed', label: 'Components Deployed' },
      { key: 'NumberComponentErrors', label: 'Component Errors' }, { key: 'NumberTestsTotal', label: 'Tests Total' },
      { key: 'NumberTestsCompleted', label: 'Tests Completed' }, { key: 'NumberTestErrors', label: 'Test Errors' },
      { key: 'ErrorMessage', label: 'Error Message' },
    ];
    download(`deployments_${conn.host.split('.')[0]}_${stamp()}.csv`, toCSV(cols, rows));
  }

  function setupUrl(id) {
    const addr = encodeURIComponent(`/changemgmt/monitorDeploymentsDetails.apexp?asyncId=${id}`);
    return `${conn.lightningUrl}/lightning/setup/DeployStatus/page?address=${addr}`;
  }

  async function openDetail(id) {
    detailEl.hidden = false;
    detailEl.innerHTML = spinner('Loading deployment details…');
    detailEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    let r;
    try { r = await conn.deployDetail(id); } catch (e) { detailEl.innerHTML = errorBox(e); return; }
    const d = r.deployResult || {};
    const det = d.details || {};
    const fails = arr(det.componentFailures);
    const succ = arr(det.componentSuccesses).filter((c) => c.fullName !== 'package.xml' && c.componentType);
    const rtr = det.runTestResult || {};
    const tFails = arr(rtr.failures);
    const cov = arr(rtr.codeCoverage).map((c) => {
      const total = Number(c.numLocations) || 0;
      const miss = Number(c.numLocationsNotCovered) || 0;
      return { ...c, _pct: total ? pct(total - miss, total) : null, _total: total, _miss: miss };
    }).sort((a, b) => (a._pct ?? 101) - (b._pct ?? 101));
    const covWarn = arr(rtr.codeCoverageWarnings);
    const start = d.startDate ? new Date(d.startDate) : null;
    const end = d.completedDate ? new Date(d.completedDate) : null;
    const summary = buildSummary(d, fails, tFails, covWarn, start, end);
    const typesMap = {};
    for (const c of [...succ, ...fails]) {
      if (!c.componentType || !c.fullName || c.fullName === 'package.xml' || String(c.deleted) === 'true') continue;
      (typesMap[c.componentType] = typesMap[c.componentType] || new Set()).add(c.fullName);
    }
    const pkgTypes = Object.keys(typesMap).length ? typesMap : null;

    detailEl.innerHTML = `
      <div class="detail-head">
        <div>
          <h3>${statusBadge(d.status)} ${d.checkOnly ? 'Validation' : 'Deployment'} <code>${esc(id)}</code></h3>
          <div class="meta">
            By <b>${esc(d.createdByName || '')}</b> · Started ${esc(fmtDate(d.startDate))} · Duration ${esc(fmtDuration(start && end ? end - start : null))}
            ${d.runTestsEnabled ? ' · Tests run' : ''}
          </div>
        </div>
        <div class="actions">
          <button class="btn sm" data-a="copysum">📋 Copy summary</button>
          <button class="btn sm" data-a="csvdetail">⬇ Detail CSV</button>
          ${pkgTypes ? '<button class="btn sm" data-a="pkgxml">⬇ package.xml</button><button class="btn sm" data-a="retrieve" title="Downloads the current org version of these components">⬇ Package zip</button>' : ''}
          ${d.checkOnly && d.status === 'Succeeded' ? '<button class="btn sm primary" data-a="quick">⚡ Quick Deploy</button><button class="btn sm" data-a="schedule">⏰ Schedule</button>' : ''}
          <a class="btn sm" href="${esc(setupUrl(id))}" target="_blank" rel="noopener">Open in Setup ↗</a>
          ${RUNNING.test(d.status || '') ? '<button class="btn sm danger" data-a="cancel">Cancel deploy</button>' : ''}
          <button class="btn sm ghost" data-a="close">✕</button>
        </div>
      </div>
      <div class="cards small">
        <div class="card"><div class="v">${esc(d.numberComponentsDeployed ?? '—')}/${esc(d.numberComponentsTotal ?? '—')}</div><div class="l">Components</div></div>
        <div class="card ${d.numberComponentErrors ? 'bad' : ''}"><div class="v">${esc(d.numberComponentErrors ?? 0)}</div><div class="l">Component errors</div></div>
        <div class="card"><div class="v">${esc(d.numberTestsCompleted ?? 0)}/${esc(d.numberTestsTotal ?? 0)}</div><div class="l">Tests</div></div>
        <div class="card ${d.numberTestErrors ? 'bad' : ''}"><div class="v">${esc(d.numberTestErrors ?? 0)}</div><div class="l">Test failures</div></div>
        <div class="card ${covWarn.length ? 'warn' : ''}"><div class="v">${covWarn.length}</div><div class="l">Coverage warnings</div></div>
      </div>
      ${d.errorMessage ? `<div class="error-box">${esc(d.errorStatusCode ? d.errorStatusCode + ': ' : '')}${esc(d.errorMessage)}</div>${explainHtml(d.errorMessage, esc)}` : ''}

      ${fails.length ? `<h4>❌ Component errors (${fails.length})</h4>
        ${fails.map((c) => `
          <div class="fail">
            <div class="fail-h"><span class="tag">${esc(c.componentType || '')}</span> <b>${esc(c.fullName || c.fileName || '')}</b>
              ${c.lineNumber ? `<span class="muted">line ${esc(c.lineNumber)}${c.columnNumber ? ':' + esc(c.columnNumber) : ''}</span>` : ''}
              <span class="muted">${esc(c.problemType || '')}</span></div>
            <pre class="msg">${esc(c.problem || '')}</pre>
            ${explainHtml(c.problem, esc)}
            ${aiFixButton({ type: c.componentType, name: c.fullName, line: c.lineNumber, message: c.problem })}${openButton(c, esc)}
          </div>`).join('')}` : ''}

      ${tFails.length ? `<h4>🧪 Test failures (${tFails.length})</h4>
        ${tFails.map((t) => `
          <div class="fail">
            <div class="fail-h"><b>${esc(t.name)}.${esc(t.methodName)}</b> <span class="muted">${t.time ? esc(Math.round(t.time)) + ' ms' : ''}</span></div>
            <pre class="msg">${esc(t.message || '')}${t.stackTrace ? '\n\n' + esc(t.stackTrace) : ''}</pre>
            ${explainHtml(t.message, esc)}
            ${openButton(t, esc)}${aiFixButton({ type: 'ApexClass', name: t.name, line: '', message: `${t.name}.${t.methodName}: ${t.message || ''}\n${t.stackTrace || ''}` })}
          </div>`).join('')}` : ''}

      ${covWarn.length ? `<h4>⚠️ Coverage warnings</h4>
        ${covWarn.map((w) => `<div class="fail"><b>${esc(w.name || 'Org')}</b><pre class="msg">${esc(w.message)}</pre>${explainHtml(w.message, esc)}</div>`).join('')}` : ''}

      ${cov.length ? `<h4>📈 Code coverage from this run (${cov.length})</h4>
        ${table([
    { key: 'name', label: 'Class / Trigger' }, { key: 'type', label: 'Type' },
    { key: '_pct', label: 'Coverage', render: (c) => c._pct == null ? '' : `${bar(c._pct)} ${c._pct}%` },
    { key: '_miss', label: 'Lines not covered', render: (c) => `${c._miss} / ${c._total}` },
    { key: '_lines', label: 'Which lines', render: (c) => `<span class="mini">${esc(ranges(arr(c.locationsNotCovered).map((l) => Number(l.line)).filter(Boolean)) || '—')}</span>` },
  ], cov)}` : ''}

      ${succ.length ? `<h4>✅ Components (${succ.length})</h4>
        <input class="input" placeholder="Filter components…" data-el="compfilter">
        <div data-el="comps">${compTable(succ)}</div>` : (d.status && !fails.length ? '<p class="note">Component list is not available for this deployment.</p>' : '')}
    `;

    const filt = $('[data-el="compfilter"]', detailEl);
    if (filt) {
      filt.addEventListener('input', () => {
        const q = filt.value.toLowerCase();
        $('[data-el="comps"]', detailEl).innerHTML = compTable(succ.filter((c) => `${c.componentType} ${c.fullName}`.toLowerCase().includes(q)));
      });
    }
    detailEl.onclick = async (ev) => {
      const op = ev.target.closest('[data-open]');
      if (op) { ctx.go('codeedit', { arg: op.dataset.open }); return; }
      const a = ev.target.closest('[data-a]');
      if (!a) return;
      const act = a.dataset.a;
      if (act === 'close') { detailEl.hidden = true; detailEl.innerHTML = ''; }
      if (act === 'copysum') copyText(summary);
      if (act === 'pkgxml') download(`package_${id}.xml`, buildPackageXml(typesMap, conn.apiVersion), 'text/xml');
      if (act === 'retrieve') {
        a.disabled = true;
        const label = a.textContent;
        try {
          const plain = Object.fromEntries(Object.entries(typesMap).map(([k, v]) => [k, [...v]]));
          const r = await conn.retrievePackage(plain, (st) => { a.textContent = `⏳ ${st}…`; });
          download(`package_${id}.zip`, base64ToBlob(r.zipBase64), 'application/zip');
          toast(r.messages.length ? `Downloaded with ${r.messages.length} warning(s)` : 'Package zip downloaded', r.messages.length ? 'info' : 'ok');
          if (r.messages.length) detailEl.insertAdjacentHTML('afterbegin', `<div class="note">Retrieve warnings:<br>${r.messages.map(esc).join('<br>')}</div>`);
        } catch (e) { toast(e.message, 'bad'); }
        a.disabled = false; a.textContent = label;
      }
      if (act === 'quick') {
        if (!(await confirmWrite(conn, `Quick deploy this validation to ${conn.org?.Name || conn.host}?`))) return;
        try { const nid = await conn.quickDeploy(id); toast('Quick deploy started', 'ok'); ctx.go('deploy', { track: nid }); } catch (e) { toast(e.message, 'bad'); }
      }
      if (act === 'schedule') scheduleQuickDeploy(conn, id).catch((e) => toast(e.message, 'bad'));
      if (act === 'csvdetail') download(`deploy_${id}_${stamp()}.csv`, detailCsv(fails, succ, tFails, covWarn, cov));
      if (act === 'cancel') {
        if (!confirm('Cancel this deployment?')) return;
        try { await conn.cancelDeploy(id); toast('Cancel requested', 'ok'); setTimeout(() => { load(true); openDetail(id); }, 2000); } catch (e) { toast(e.message, 'bad'); }
      }
    };
  }

  function compTable(list) {
    return table([
      { key: 'componentType', label: 'Type' },
      { key: 'fullName', label: 'Name' },
      { key: 'x', label: 'Action', render: (c) => c.created === true || c.created === 'true' ? '<span class="badge ok">Created</span>'
        : c.deleted === true || c.deleted === 'true' ? '<span class="badge bad">Deleted</span>'
          : c.changed === true || c.changed === 'true' ? '<span class="badge info">Changed</span>' : '<span class="badge muted">No change</span>' },
      { key: 'fileName', label: 'File' },
    ], list, { maxRows: 1000 });
  }

  function buildSummary(d, fails, tFails, covWarn, start, end) {
    const lines = [
      `${d.checkOnly ? 'Validation' : 'Deployment'} ${d.id} — ${d.status}`,
      `Org: ${conn.org?.Name || conn.host} | By: ${d.createdByName || ''} | Started: ${fmtDate(d.startDate)} | Duration: ${fmtDuration(start && end ? end - start : null)}`,
      `Components: ${d.numberComponentsDeployed ?? '?'}/${d.numberComponentsTotal ?? '?'} deployed, ${d.numberComponentErrors ?? 0} errors`,
      `Tests: ${d.numberTestsCompleted ?? 0}/${d.numberTestsTotal ?? 0} run, ${d.numberTestErrors ?? 0} failures`,
    ];
    if (d.errorMessage) lines.push(`Error: ${d.errorMessage}`);
    if (fails.length) {
      lines.push('', 'Component errors:');
      fails.slice(0, 30).forEach((c) => {
        const ex = explain(c.problem, 1)[0];
        lines.push(`- ${c.componentType} ${c.fullName}${c.lineNumber ? ` (line ${c.lineNumber})` : ''}: ${c.problem}${ex ? `  → ${ex.title}` : ''}`);
      });
    }
    if (tFails.length) {
      lines.push('', 'Test failures:');
      tFails.slice(0, 30).forEach((t) => lines.push(`- ${t.name}.${t.methodName}: ${String(t.message || '').split('\n')[0]}`));
    }
    if (covWarn.length) {
      lines.push('', 'Coverage warnings:');
      covWarn.forEach((w) => lines.push(`- ${w.name || 'Org'}: ${w.message}`));
    }
    return lines.join('\n');
  }

  function detailCsv(fails, succ, tFails, covWarn, cov) {
    const rows = [
      ...fails.map((c) => ({ s: 'Component Error', t: c.componentType, n: c.fullName, f: c.fileName, l: c.lineNumber, c: c.columnNumber, p: c.problemType, m: c.problem, e: explain(c.problem, 1)[0]?.title })),
      ...tFails.map((t) => ({ s: 'Test Failure', t: 'ApexClass', n: `${t.name}.${t.methodName}`, m: t.message, e: explain(t.message, 1)[0]?.title, f: t.stackTrace })),
      ...covWarn.map((w) => ({ s: 'Coverage Warning', n: w.name, m: w.message })),
      ...cov.map((c) => ({ s: 'Coverage', t: c.type, n: c.name, m: c._pct == null ? '' : `${c._pct}% (${c._miss} of ${c._total} lines not covered)` })),
      ...succ.map((c) => ({ s: 'Component', t: c.componentType, n: c.fullName, f: c.fileName, m: String(c.created) === 'true' ? 'Created' : String(c.deleted) === 'true' ? 'Deleted' : String(c.changed) === 'true' ? 'Changed' : 'No change' })),
    ];
    return toCSV([
      { key: 's', label: 'Section' }, { key: 't', label: 'Type' }, { key: 'n', label: 'Name' }, { key: 'f', label: 'File / Stack' },
      { key: 'l', label: 'Line' }, { key: 'c', label: 'Column' }, { key: 'p', label: 'Problem Type' }, { key: 'm', label: 'Message / Status' },
      { key: 'e', label: 'Explanation' },
    ], rows);
  }

  root.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-f="auto"]')) setupAuto();
    else if (ev.target.matches('[data-f]')) render();
  });
  root.addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-a]');
    if (a && !detailEl.contains(a)) {
      if (a.dataset.a === 'refresh') load();
      if (a.dataset.a === 'csv') exportList();
      if (a.dataset.a === 'newdeploy') ctx.go('deploy', {});
      return;
    }
    const d = ev.target.closest('[data-detail]');
    if (d && !ev.target.closest('a')) openDetail(d.dataset.detail);
  });

  load();
  return {
    destroy() { clearInterval(timer); },
    receive({ open }) { if (open) { load(true); openDetail(open); } },
  };
}
