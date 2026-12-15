import { $, esc, arr, spinner, errorBox, statusBadge, bar, pct, fmtDuration, toast, table, modal } from '../util.js';
import { explainHtml } from '../explainer.js';
import { analyzeDeployZip } from '../zip.js';
import { previewDeploy } from '../deploypreview.js';
import { diffHtml } from '../diff.js';
import { confirmWrite } from '../guard.js';
import { aiFixButton } from '../ai.js';
import { openButton } from '../errors.js';
import { deployRisks } from '../deployrisk.js';
import { analyzeApex, sevRank } from '../apexlint.js';
import { scheduleQuickDeploy, scheduledHtml, cancelScheduled } from '../schedule.js';

const DONE = /^(Succeeded|SucceededPartial|Failed|Canceled)$/;

export function mount(root, ctx) {
  const { conn } = ctx;
  const prod = conn.isProduction;
  let file = null;
  let info = null;
  let timer = null;

  root.innerHTML = `
    <div class="pane-head"><h2>✔️ Validate & Deploy</h2>
      <p class="sub">Upload a deployment zip (with package.xml), pick tests, then validate (check only). When validation passes you can Quick Deploy without running tests again.</p></div>
    ${prod ? '<div class="error-box">⚠️ You are connected to <b>PRODUCTION</b>. Validate first; deploy only after approval.</div>' : ''}
    <label class="drop" data-el="drop">
      <input type="file" accept=".zip" data-el="file" hidden>
      <div class="drop-in">📦 <b>Drop deployment .zip here</b> or click to choose<br><span class="muted">Same zip you use with Workbench / ANT / sf CLI (mdapi format)</span></div>
    </label>
    <div data-el="summary"></div>
    <div class="form-grid" data-el="opts" hidden>
      <label>Test level
        <select data-el="level">
          <option value="RunSpecifiedTests">Run specified tests</option>
          <option value="RunLocalTests">Run local tests</option>
          <option value="RunAllTestsInOrg">Run all tests in org</option>
          ${prod ? '' : '<option value="NoTestRun">No tests (sandbox only)</option>'}
          <option value="">Default</option>
        </select>
      </label>
      <label class="wide" data-el="testsWrap">Test classes (comma separated)
        <div class="row"><input class="input wide" data-el="tests" placeholder="AccountServiceTest, HelperTest">
        <button class="btn" data-a="detect" type="button">🔎 Auto-detect</button></div>
      </label>
      <div class="wide row">
        <label class="chk"><input type="checkbox" data-el="ignoreWarnings"> Ignore warnings</label>
        <label class="chk"><input type="checkbox" data-el="rollback" checked ${prod ? 'disabled' : ''}> Rollback on error</label>
        <label class="chk"><input type="checkbox" data-el="purge"> Purge on delete (sandbox)</label>
      </div>
      <div class="wide row">
        <button class="btn primary" data-a="validate" type="button">✔ Validate (check only)</button>
        <button class="btn danger" data-a="deploy" type="button">🚀 Deploy now</button>
      </div>
    </div>
    <div data-el="progress"></div>
    <div data-el="sched"></div>`;

  const el = (n) => $(`[data-el="${n}"]`, root);
  const drop = el('drop');
  const levelSel = el('level');

  function syncLevel() { el('testsWrap').style.display = levelSel.value === 'RunSpecifiedTests' ? '' : 'none'; }
  levelSel.addEventListener('change', syncLevel);

  el('summary').addEventListener('click', (e) => {
    if (e.target.closest('[data-pv="run"]')) { runPreview(); return; }
    const c = e.target.closest('[data-pvc]');
    if (c) { e.preventDefault(); showComponentDiff(c.dataset.pvc); }
  });

  async function pick(f) {
    if (!f) return;
    file = f;
    el('summary').innerHTML = spinner('Reading zip…');
    try {
      info = await analyzeDeployZip(f);
      const rows = Object.entries(info.counts).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="tag">${esc(t)}: ${n}</span>`).join(' ');
      el('summary').innerHTML = `
        <div class="detail">
          <b>${esc(f.name)}</b> <span class="muted">${Math.round(f.size / 1024)} KB · package.xml ${info.singlePackage ? 'at root' : 'in folder ' + esc(info.prefix)}${info.hasDestructive ? ' · includes destructive changes' : ''}</span>
          <div class="tags">${rows || '<span class="muted">No components detected</span>'}</div>
          <div data-el="risk"></div>
          <div data-el="codecheck"></div>
          ${info.testClasses.length ? `<div class="note">Test classes in zip: ${esc(info.testClasses.join(', '))}</div>` : ''}
          <div class="toolbar"><button class="btn" data-pv="run">🔍 Preview changes in this org</button><span class="muted mini">See what is new, what changes and what stays the same before you deploy. Nothing is deployed.</span></div>
          <div data-pv="out"></div>
        </div>`;
      el('opts').hidden = false;
      syncLevel();
      await detectTests(true);
      drawRisk();
      drawCodeCheck();
    } catch (e) {
      el('summary').innerHTML = errorBox(e);
      el('opts').hidden = true;
      file = null;
    }
  }

  // Pre-deploy code check: the Code Analyzer's Apex rules on the classes and triggers in the zip. A warning, not a block.
  function drawCodeCheck() {
    const box = el('codecheck');
    if (!box || !info || !info.sources || !info.sources.length) return;
    const issues = info.sources.flatMap((f) => analyzeApex(f.name, f.kind, f.body).map((i) => ({ ...i, kind: f.kind === 'class' ? 'Class' : 'Trigger' })))
      .sort((a, b) => sevRank(a.sev) - sevRank(b.sev) || a.file.localeCompare(b.file));
    const n = (s) => issues.filter((i) => i.sev === s).length;
    const arg = (i) => `${i.kind === 'Class' ? 'apex' : 'trigger'}:${i.file}${i.line ? ':' + i.line : ''}`;
    const serious = issues.filter((i) => i.sev === 'High' || i.sev === 'Medium');
    box.innerHTML = `<h4>Code check (${info.sources.length} Apex files in the zip)</h4>
      ${n('High') ? `<div class="note">🔴 ${n('High')} high-severity issue(s), such as SOQL or DML inside loops or SOQL injection. Fix them before deploying to production.</div>` : `<div class="ok-box">✅ No high-severity issues.</div>`}
      ${serious.length ? `<details ${n('High') ? 'open' : ''}><summary>${n('High')} high · ${n('Medium')} medium · ${n('Low')} low</summary>${table([{ key: 'sev', label: 'Severity' }, { key: 'kind', label: 'Type' }, { key: 'file', label: 'File' }, { key: 'line', label: 'Line' }, { key: 'title', label: 'Issue' }, { key: 'fix', label: 'How to fix', render: (i) => `<small>${esc(i.fix)}</small>` }, { key: 'x', label: '', render: (i) => `<button class="link" data-open="${esc(arg(i))}" title="Open in the Code Editor (the version in the org)">✏️</button>` }], serious, { maxRows: 300 })}</details>` : ''}`;
  }

  // DEP-1: risk summary, redrawn when the test level or test list changes.
  function drawRisk() {
    const box = el('risk');
    if (!box || !info) return;
    const runTests = el('tests').value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const risks = deployRisks(info, { prod, testLevel: levelSel.value, runTests });
    const icon = { high: '🔴', medium: '🟠', low: '🔵' };
    box.innerHTML = `<h4>Before you validate</h4>${risks.length ? risks.map((r) => `<div class="note">${icon[r.severity]} ${esc(r.text)}</div>`).join('') : '<div class="ok-box">✅ Nothing risky stands out in this zip.</div>'}`;
  }
  levelSel.addEventListener('change', drawRisk);
  el('tests').addEventListener('input', drawRisk);

  let preview = null;
  async function runPreview() {
    const out = el('summary').querySelector('[data-pv="out"]');
    const btn = el('summary').querySelector('[data-pv="run"]');
    btn.disabled = true;
    out.innerHTML = spinner('Reading the zip…');
    try {
      preview = await previewDeploy(conn, file, { prefix: info.prefix, packageXml: info.packageXml, onStatus: (m) => { out.innerHTML = spinner(`${m}…`); } });
      const { counts, components, deletes } = preview;
      const icon = { new: '🟢 New', changed: '🟠 Changes', same: '⚪ Same' };
      out.innerHTML = `
        <div class="cards small">
          <div class="card"><div class="v">${counts.new}</div><div class="l">🟢 New in this org</div></div>
          <div class="card ${counts.changed ? 'warn' : ''}"><div class="v">${counts.changed}</div><div class="l">🟠 Will change</div></div>
          <div class="card"><div class="v">${counts.same}</div><div class="l">⚪ Already the same</div></div>
          ${deletes.length ? `<div class="card warn"><div class="v">${deletes.length}</div><div class="l">🗑 To delete</div></div>` : ''}
        </div>
        <div class="toolbar"><label class="chk"><input type="checkbox" data-pv="hide" checked> Hide "same"</label><span class="muted mini">Compared ignoring whitespace and line endings. Click a row to see the differences.</span></div>
        <div data-pv="table"></div>
        ${deletes.length ? `<h3>Destructive changes</h3>${table([{ key: 'type', label: 'Type' }, { key: 'member', label: 'Component' }, { key: 'exists', label: 'In this org', render: (d) => (d.exists === true ? '✅ yes, will be deleted' : d.exists === false ? '— not found (nothing to delete)' : '?') }], deletes)}` : ''}
        ${preview.retrieveMessages.length ? `<details><summary class="muted">${preview.retrieveMessages.length} retrieve message(s)</summary><pre class="log mini">${esc(preview.retrieveMessages.join('\n'))}</pre></details>` : ''}`;
      const drawTable = () => {
        const hide = out.querySelector('[data-pv="hide"]').checked;
        const rows = components.filter((c) => !hide || c.status !== 'same');
        out.querySelector('[data-pv="table"]').innerHTML = rows.length ? table([
          { key: 'status', label: 'Result', render: (c) => icon[c.status] },
          { key: 'folder', label: 'Folder' },
          { key: 'component', label: 'Component', render: (c) => `<a href="#" data-pvc="${esc(c.folder + '/' + c.component)}">${esc(c.component)}</a>` },
          { key: 'files', label: 'Files', render: (c) => c.files.map((f) => `<span class="tag" title="${esc(f.status)}">${f.status === 'new' ? '🟢' : f.status === 'changed' ? '🟠' : '⚪'} ${esc(f.rel.split('/').pop())}</span>`).join(' ') },
        ], rows) : '<div class="empty">✅ Everything in this zip is already the same in this org.</div>';
      };
      out.querySelector('[data-pv="hide"]').addEventListener('change', drawTable);
      drawTable();
    } catch (e) { out.innerHTML = errorBox(e); }
    btn.disabled = false;
  }
  function showComponentDiff(key) {
    const c = preview.components.find((x) => `${x.folder}/${x.component}` === key);
    if (!c) return;
    modal(`${c.component}: zip vs this org`, c.files.map((f) => `<h3>${esc(f.rel)} <span class="muted mini">${esc(f.status)}</span></h3>${f.status === 'new' ? `<div class="note">New file, not in this org yet.</div><pre class="log mini">${esc(String(preview.files[f.rel]).slice(0, 20000))}</pre>` : f.status === 'same' ? '<div class="muted">Same.</div>' : diffHtml(preview.target[f.rel], preview.files[f.rel], 'In this org now', 'In the zip')}`).join(''));
  }

  async function detectTests(quiet) {
    if (!info) return;
    const found = new Set(info.testClasses);
    const candidates = new Set();
    for (const c of info.normalClasses) ['Test', '_Test', 'Tests', '_Tests'].forEach((s) => candidates.add(c + s)), candidates.add('Test' + c), candidates.add('Test_' + c);
    for (const t of info.triggers) ['Test', '_Test', 'TriggerTest', '_TriggerTest'].forEach((s) => candidates.add(t + s));
    const list = [...candidates].filter((n) => /^\w+$/.test(n) && n.length <= 40);
    try {
      for (let i = 0; i < list.length; i += 150) {
        const inList = list.slice(i, i + 150).map((n) => `'${n}'`).join(',');
        const r = await conn.query(`SELECT Name FROM ApexClass WHERE Name IN (${inList})`);
        r.records.forEach((x) => found.add(x.Name));
      }
    } catch (e) { if (!quiet) toast('Could not search org test classes: ' + e.message, 'bad'); }
    el('tests').value = [...found].join(', ');
    drawRisk();
    if (!quiet) toast(found.size ? `Found ${found.size} test class(es)` : 'No matching test classes found', found.size ? 'ok' : 'info');
    if (!found.size && levelSel.value === 'RunSpecifiedTests' && (info.normalClasses.length || info.triggers.length)) {
      el('summary').insertAdjacentHTML('beforeend', '<div class="note">⚠️ No test classes detected. Enter them manually or choose "Run local tests".</div>');
    }
  }

  async function start(checkOnly) {
    if (!file) { toast('Choose a zip first', 'info'); return; }
    const testLevel = levelSel.value;
    const runTests = el('tests').value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    if (testLevel === 'RunSpecifiedTests' && !runTests.length) { toast('Enter at least one test class', 'bad'); return; }
    if (!checkOnly) {
      if (!(await confirmWrite(conn, `Deploy ${file.name} to ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}?`))) return;
    }
    const deployOptions = {
      checkOnly,
      singlePackage: info.singlePackage,
      rollbackOnError: prod ? true : el('rollback').checked,
      ignoreWarnings: el('ignoreWarnings').checked,
      purgeOnDelete: !prod && el('purge').checked,
    };
    if (testLevel) deployOptions.testLevel = testLevel;
    if (testLevel === 'RunSpecifiedTests') deployOptions.runTests = runTests;
    el('progress').innerHTML = spinner(checkOnly ? 'Starting validation…' : 'Starting deployment…');
    try {
      const r = await conn.deployZip(file, deployOptions);
      track(r.id);
    } catch (e) { el('progress').innerHTML = errorBox(e); }
  }

  function track(id) {
    clearInterval(timer);
    const poll = async () => {
      try {
        const r = await conn.deployDetail(id);
        render(id, r.deployResult || {});
        if (DONE.test((r.deployResult || {}).status || '')) clearInterval(timer);
      } catch (e) { el('progress').innerHTML = errorBox(e); clearInterval(timer); }
    };
    poll();
    timer = setInterval(poll, 3000);
  }

  function render(id, d) {
    const det = d.details || {};
    const fails = arr(det.componentFailures);
    const rtr = det.runTestResult || {};
    const tFails = arr(rtr.failures);
    const covWarn = arr(rtr.codeCoverageWarnings);
    const cPct = pct(Number(d.numberComponentsDeployed) || 0, Number(d.numberComponentsTotal) || 0);
    const tPct = pct(Number(d.numberTestsCompleted) || 0, Number(d.numberTestsTotal) || 0);
    const dur = d.startDate ? (d.completedDate ? new Date(d.completedDate) : new Date()) - new Date(d.startDate) : null;
    const canQuick = d.checkOnly && d.status === 'Succeeded';
    el('progress').innerHTML = `
      <div class="detail">
        <div class="detail-head"><div>
          <h3>${statusBadge(d.status)} ${d.checkOnly ? 'Validation' : 'Deployment'} <code>${esc(id)}</code></h3>
          <div class="meta">${esc(d.stateDetail || '')} ${dur ? '· ' + esc(fmtDuration(dur)) : ''}</div></div>
          <div class="actions">
            ${canQuick ? '<button class="btn primary sm" data-a="quick">⚡ Quick Deploy</button><button class="btn sm" data-a="schedule">⏰ Schedule</button>' : ''}
            ${!DONE.test(d.status || '') ? '<button class="btn danger sm" data-a="cancel">Cancel</button>' : ''}
            <button class="btn sm" data-a="open">Open full report</button>
          </div></div>
        <div class="prog"><span>Components ${esc(d.numberComponentsDeployed ?? 0)}/${esc(d.numberComponentsTotal ?? 0)}${d.numberComponentErrors ? ` · <b class="err-n">${d.numberComponentErrors} errors</b>` : ''}</span>${bar(cPct ?? 0)}</div>
        <div class="prog"><span>Tests ${esc(d.numberTestsCompleted ?? 0)}/${esc(d.numberTestsTotal ?? 0)}${d.numberTestErrors ? ` · <b class="err-n">${d.numberTestErrors} failures</b>` : ''}</span>${bar(tPct ?? 0)}</div>
        ${canQuick ? '<div class="ok-box">✅ Validation passed. Click ⚡ Quick Deploy to deploy without running tests again (available for about 10 days, if tests ran).</div>' : ''}
        ${d.errorMessage ? `<div class="error-box">${esc(d.errorMessage)}</div>${explainHtml(d.errorMessage, esc)}` : ''}
        ${fails.map((c) => `<div class="fail"><div class="fail-h"><span class="tag">${esc(c.componentType || '')}</span> <b>${esc(c.fullName || c.fileName || '')}</b> ${c.lineNumber ? `<span class="muted">line ${esc(c.lineNumber)}</span>` : ''}</div><pre class="msg">${esc(c.problem || '')}</pre>${explainHtml(c.problem, esc)}${aiFixButton({ type: c.componentType, name: c.fullName, line: c.lineNumber, message: c.problem })}${openButton(c, esc)}</div>`).join('')}
        ${tFails.map((t) => `<div class="fail"><div class="fail-h"><b>${esc(t.name)}.${esc(t.methodName)}</b></div><pre class="msg">${esc(t.message || '')}${t.stackTrace ? '\n\n' + esc(t.stackTrace) : ''}</pre>${explainHtml(t.message, esc)}${openButton(t, esc)}${aiFixButton({ type: 'ApexClass', name: t.name, message: `${t.name}.${t.methodName}: ${t.message || ''}\n${t.stackTrace || ''}` })}</div>`).join('')}
        ${covWarn.map((w) => `<div class="fail"><b>${esc(w.name || 'Coverage')}</b><pre class="msg">${esc(w.message)}</pre>${explainHtml(w.message, esc)}</div>`).join('')}
      </div>`;
    el('progress').dataset.id = id;
  }

  root.addEventListener('click', async (e) => {
    const op = e.target.closest('[data-open]');
    if (op) { ctx.go('codeedit', { arg: op.dataset.open }); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const id = el('progress').dataset.id;
    switch (a.dataset.a) {
      case 'detect': detectTests(false); break;
      case 'validate': start(true); break;
      case 'deploy': start(false); break;
      case 'open': ctx.go('deployments', { open: id }); break;
      case 'cancel':
        if (!confirm('Cancel this deployment?')) return;
        try { await conn.cancelDeploy(id); toast('Cancel requested', 'ok'); } catch (err) { toast(err.message, 'bad'); }
        break;
      case 'schedule':
        try { await scheduleQuickDeploy(conn, id); drawSched(); } catch (err) { toast(err.message, 'bad'); }
        break;
      case 'unsched':
        await cancelScheduled(a.dataset.job); drawSched();
        break;
      case 'quick':
        if (!(await confirmWrite(conn, `Quick deploy validation ${id} to ${conn.org?.Name || conn.host}${prod ? ' (PRODUCTION)' : ''}?`))) return;
        try { const nid = await conn.quickDeploy(id); toast('Quick deploy started', 'ok'); track(nid); } catch (err) { toast(err.message, 'bad'); }
        break;
      default:
    }
  });
  async function drawSched() { el('sched').innerHTML = await scheduledHtml(conn); }
  drawSched();
  el('file').addEventListener('change', (e) => pick(e.target.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); });

  return {
    // {file}: a zip handed over by Package Builder's Retrieve; {track}: follow a running deployment
    receive({ track: id, file } = {}) { if (file) pick(file); if (id) track(id); },
    destroy() { clearInterval(timer); },
  };
}
