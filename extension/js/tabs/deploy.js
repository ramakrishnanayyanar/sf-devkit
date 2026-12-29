import { $, esc, arr, spinner, errorBox, statusBadge, bar, pct, fmtDuration, toast, table, modal, load, save, download, stamp, copyText } from '../util.js';
import { diffLines } from '../diff.js';
import { explainHtml, explain } from '../explainer.js';
import { analyzeDeployZip, base64ToBlob, readZip, writeZip } from '../zip.js';
import { deployRecordMd } from '../more.js';
import { openGitPush, openGitDeploy } from '../gitpush.js';
import { parsePackageXml } from '../mdtypes.js';
import { previewDeploy } from '../deploypreview.js';
import { diffHtml } from '../diff.js';
import { confirmWrite } from '../guard.js';
import { aiFixButton } from '../ai.js';
import { openButton } from '../errors.js';
import { deployRisks, riskScore } from '../deployrisk.js';
import { analyzeApex, sevRank } from '../apexlint.js';
import { ranges, linesWithState } from './coverage.js';
import { doneAlert } from '../donealert.js';
import { scheduleQuickDeploy, scheduledHtml, cancelScheduled } from '../schedule.js';

const DONE = /^(Succeeded|SucceededPartial|Failed|Canceled)$/;

/**
 * Per-class coverage from a deploy's runTestResult.codeCoverage. Pure.
 * Classes and triggers in the deploy zip come first (their line numbers match the code being deployed), then the lowest coverage.
 */
export function deployCoverage(rtr, deployed = []) {
  const mine = new Set(deployed.map((n) => n.toLowerCase()));
  return arr(rtr && rtr.codeCoverage).map((c) => {
    const total = Number(c.numLocations) || 0;
    const unc = arr(c.locationsNotCovered).map((l) => Number(l.line)).filter(Boolean);
    const uncovered = [...new Set(unc)].sort((a, b) => a - b);
    const nUnc = Number(c.numLocationsNotCovered) || uncovered.length;
    return { name: (c.namespace ? `${c.namespace}__` : '') + c.name, type: c.type || 'Class', total, uncovered, covered: total - nUnc,
      pct: total ? Math.floor(((total - nUnc) / total) * 100) : 100, inDeploy: mine.has(String(c.name).toLowerCase()) };
  }).sort((a, b) => (b.inDeploy - a.inDeploy) || (a.pct - b.pct) || a.name.localeCompare(b.name));
}

/** Line numbers (in the new text) that are new or changed compared with the old text. Pure. null when too big to compare. */
export function changedLines(oldText, newText) {
  if (!oldText) return null; // a new class: every line is new
  const d = diffLines(oldText, newText);
  return d ? new Set(d.filter((x) => x.t === '+').map((x) => x.b)) : null;
}

/** Keeps the last 5 coverage numbers per class; returns { hist, prev: Map name -> previous pct }. Pure. */
export function addCoverageHistory(hist, rows, when) {
  const h = { ...(hist || {}) }; const prev = new Map();
  for (const r of rows) {
    const k = r.name.toLowerCase(); const list = h[k] || [];
    if (list.length) prev.set(r.name, list[0].pct);
    h[k] = [{ when, pct: r.pct }, ...list].slice(0, 5);
  }
  return { hist: h, prev };
}

export function mount(root, ctx) {
  const { conn } = ctx;
  const prod = conn.isProduction;
  let file = null;
  const zipOf = new Map(); // deploy id -> the zip that was sent, for 📦 Deployed package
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
    <div class="toolbar"><span class="muted mini">or</span><button class="btn sm" data-a="fromgit" title="Build the deployment zip from a GitHub branch, whole folder or only what changed">🐙 Deploy from Git</button></div>
    <div data-el="gitnotes"></div>
    <div data-el="progress"></div>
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
        <label class="chk" title="Before deploying, download what the org has now for every component in the zip, so you can deploy it back if something goes wrong"><input type="checkbox" data-el="backup" checked> 💾 Save a rollback zip first</label>
      </div>
      <div class="wide row">
        <button class="btn primary" data-a="validate" type="button">✔ Validate (check only)</button>
        <button class="btn danger" data-a="deploy" type="button">🚀 Deploy now</button>
      </div>
    </div>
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
          <div data-el="covcheck"></div>
          ${info.testClasses.length ? `<div class="note">Test classes in zip: ${esc(info.testClasses.join(', '))}</div>` : ''}
          <div class="toolbar"><button class="btn" data-pv="run">🔍 Preview changes in this org</button><span class="muted mini">See what is new, what changes and what stays the same before you deploy. Nothing is deployed.</span></div>
          <div data-pv="out"></div>
        </div>`;
      el('opts').hidden = false;
      syncLevel();
      await detectTests(true);
      drawRisk();
      drawCodeCheck();
      drawCovCheck();
    } catch (e) {
      el('summary').innerHTML = errorBox(e);
      el('opts').hidden = true;
      file = null;
    }
  }

  // Before deploying: each class / trigger in the zip with its coverage in the org now, and the tests that cover it today.
  let orgBodies = new Map(); // lower-case name -> body in the org (for "your changed lines" after the run)
  async function drawCovCheck() {
    const box = el('covcheck');
    const code = (info?.sources || []).filter((x) => !(x.kind === 'class' && /@\s*istest\b/i.test(x.body)));
    if (!box || !code.length) return;
    box.innerHTML = spinner('Checking coverage in the org…');
    try {
      const names = (k) => code.filter((x) => x.kind === k).map((x) => `'${x.name.replace(/\W/g, '')}'`).join(',');
      const ns = "NamespacePrefix = null";
      const [cls, trg] = await Promise.all([
        names('class') ? conn.query(`SELECT Id, Name, Body FROM ApexClass WHERE ${ns} AND Name IN (${names('class')})`, { tooling: true }) : { records: [] },
        names('trigger') ? conn.query(`SELECT Id, Name, Body FROM ApexTrigger WHERE ${ns} AND Name IN (${names('trigger')})`, { tooling: true }) : { records: [] },
      ]);
      const inOrg = [...cls.records, ...trg.records];
      orgBodies = new Map(inOrg.map((x) => [x.Name.toLowerCase(), x.Body]));
      const ids = inOrg.map((x) => `'${x.Id}'`).join(',');
      const [agg, per] = ids ? await Promise.all([
        conn.query(`SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId IN (${ids})`, { tooling: true }),
        conn.query(`SELECT ApexClassOrTriggerId, ApexTestClass.Name FROM ApexCodeCoverage WHERE ApexClassOrTriggerId IN (${ids})`, { tooling: true }),
      ]) : [{ records: [] }, { records: [] }];
      const covById = new Map(agg.records.map((a) => [a.ApexClassOrTriggerId, a]));
      const testsById = new Map();
      for (const p of per.records) { const n = p.ApexTestClass?.Name; if (n) (testsById.get(p.ApexClassOrTriggerId) || testsById.set(p.ApexClassOrTriggerId, new Set()).get(p.ApexClassOrTriggerId)).add(n); }
      const rows = code.map((c) => {
        const o = inOrg.find((x) => x.Name.toLowerCase() === c.name.toLowerCase());
        const a = o && covById.get(o.Id); const t = a ? a.NumLinesCovered + a.NumLinesUncovered : 0;
        return { name: c.name, kind: c.kind === 'class' ? 'Class' : 'Trigger', status: o ? 'Changed' : 'New', pct: t ? Math.floor((a.NumLinesCovered / t) * 100) : null, tests: o ? [...(testsById.get(o.Id) || [])] : [] };
      });
      const allTests = [...new Set(rows.flatMap((r) => r.tests))].sort();
      box.innerHTML = `<h4>🧪 Coverage before you deploy</h4>
        ${table([{ key: 'name', label: 'Class / Trigger' }, { key: 'kind', label: 'Type' }, { key: 'status', label: 'In the org' },
    { key: 'pct', label: 'Coverage now', render: (r) => (r.pct == null ? '<span class="muted">—</span>' : `<span class="badge ${r.pct >= 75 ? 'ok' : 'bad'}">${r.pct}%</span>`) },
    { key: 'tests', label: 'Tests that cover it today', render: (r) => (r.tests.length ? esc(r.tests.join(', ')) : `<span class="err-n">${r.status === 'New' ? 'New code: add a test for it' : 'No test covers it'}</span>`) }], rows)}
        ${allTests.length ? `<div class="toolbar"><button class="btn sm" data-a="usetests">Use these ${allTests.length} test(s)</button><span class="muted mini">${esc(allTests.join(', '))}</span></div>` : ''}
        <p class="muted" style="font-size:12px">Coverage is from the last test run in this org, for the version there now. Your new code can change it.</p>`;
      box.dataset.tests = allTests.join(', ');
    } catch (e) { box.innerHTML = `<p class="muted" style="font-size:12px">Coverage could not be read: ${esc(e.message)}</p>`; }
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
    const rs = riskScore(risks);
    box.innerHTML = `<div class="dep-score ${rs.level}"><b>${rs.label}</b><span class="dep-meter"><span style="width:${Math.max(4, rs.score)}%"></span></span><span class="muted mini">${rs.score} / 100 · ${risks.length} thing(s) to check${prod ? ' · PRODUCTION' : ''}</span></div><h4>Before you validate</h4>${risks.length ? risks.map((r) => `<div class="note">${icon[r.severity]} ${esc(r.text)}</div>`).join('') : '<div class="ok-box">✅ Nothing risky stands out in this zip.</div>'}`;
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
        ${preview.missing?.length ? `<div class="error-box">⚠️ <b>${preview.missing.length} thing(s) the code uses are not in this org and not in the zip</b>, so the deploy will likely fail. Add them to the package, or deploy them first.<ul>${preview.missing.map((m) => `<li>${m.kind}: <b>${esc(m.name)}</b> <span class="muted">used by ${esc(m.usedBy.slice(0, 3).map((f) => f.split('/').pop()).join(', '))}${m.usedBy.length > 3 ? '…' : ''}</span></li>`).join('')}</ul></div>` : preview.missing ? '<div class="ok-box">✅ Every custom object and field the code uses is in this org or in the zip.</div>' : ''}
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
    if (!checkOnly && el('backup').checked) {
      // Rollback zip: the org's current version of each component in package.xml, deployable back as it is.
      const types = parsePackageXml(info.packageXml || '');
      if (Object.keys(types).length) {
        el('progress').innerHTML = spinner('Saving a rollback zip of what the org has now…');
        try {
          const rb = await conn.retrievePackage(types, (st) => { el('progress').innerHTML = spinner(`Saving a rollback zip… ${st}`); });
          const name = `rollback_${(conn.org?.Name || conn.host).replace(/[^\w.-]+/g, '-')}_${stamp()}.zip`;
          download(name, base64ToBlob(rb.zipBase64), 'application/zip');
          toast(`💾 ${name} downloaded${rb.messages.length ? ` (${rb.messages.length} component(s) are new and not in it)` : ''}. Deploy it back to undo.`, 'ok');
        } catch (e) {
          if (!confirm(`Could not save the rollback zip (${e.message}). Deploy anyway?`)) { el('progress').innerHTML = ''; return; }
        }
      }
    }
    el('progress').innerHTML = spinner(checkOnly ? 'Starting validation…' : 'Starting deployment…');
    try {
      const r = await conn.deployZip(file, deployOptions);
      zipOf.set(r.id, file);
      track(r.id);
    } catch (e) { el('progress').innerHTML = errorBox(e); }
  }

  function track(id) {
    clearInterval(timer);
    let seenLive = false;
    const poll = async () => {
      try {
        const r = await conn.deployDetail(id);
        const d = r.deployResult || {};
        render(id, d);
        if (!DONE.test(d.status || '')) seenLive = true;
        else {
          clearInterval(timer);
          if (seenLive && !d.checkOnly && d.status === 'Succeeded') window.dispatchEvent(new CustomEvent('sfdk-win', { detail: 'deploy' }));
          if (seenLive) doneAlert(d.status === 'Succeeded', `${d.checkOnly ? 'Validation' : 'Deploy'} ${d.status === 'Succeeded' ? 'passed' : (d.status || '').toLowerCase()}`);
        }
      } catch (e) { el('progress').innerHTML = errorBox(e); clearInterval(timer); }
    };
    poll();
    timer = setInterval(poll, 3000);
  }

  const covPrev = new Map(); // deploy id -> Map(name -> pct of the previous validation)
  let curId = '';
  async function keepHistory(id, rtr) {
    if (covPrev.has(id)) return;
    const rows = deployCoverage(rtr, []);
    if (!rows.length) return;
    covPrev.set(id, new Map());
    const key = `deployCoverage:${conn.host}`;
    const { hist, prev } = addCoverageHistory(await load(key, {}).catch(() => ({})), rows, Date.now());
    covPrev.set(id, prev);
    await save(key, hist).catch(() => {});
    const w = curId === id && el('progress').querySelector('[data-covwrap]');
    if (w && prev.size) w.innerHTML = coverageHtml(rtr); // re-draw with the ▲▼ trend (only when there is history)
  }
  function render(id, d) {
    curId = id;
    const det = d.details || {};
    const fails = arr(det.componentFailures);
    const rtr = det.runTestResult || {};
    const tFails = arr(rtr.failures);
    const covWarn = arr(rtr.codeCoverageWarnings);
    const cPct = pct(Number(d.numberComponentsDeployed) || 0, Number(d.numberComponentsTotal) || 0);
    const tPct = pct(Number(d.numberTestsCompleted) || 0, Number(d.numberTestsTotal) || 0);
    const dur = d.startDate ? (d.completedDate ? new Date(d.completedDate) : new Date()) - new Date(d.startDate) : null;
    const canQuick = d.checkOnly && d.status === 'Succeeded';
    const live = !DONE.test(d.status || '');
    // While it runs: moving bars (a plain 0% bar looked red and stuck). Done: the usual coloured bars.
    const pbar = (p) => (live ? `<div class="bar live"><span style="width:${Math.max(4, Math.min(100, p ?? 0))}%"></span></div>` : bar(p ?? 0));
    const first = el('progress').dataset.id !== id;
    el('progress').dataset.id = id;
    el('progress').innerHTML = `
      <div class="detail${live ? ' dep-live' : ''}">
        ${live ? `<div class="dep-now"><span class="dep-spin" aria-hidden="true"></span><b>${d.checkOnly ? 'Validating' : 'Deploying'}…</b> <span class="muted">${esc(d.stateDetail || d.status || 'Queued')}</span></div>` : ''}
        <div class="detail-head"><div>
          <h3>${statusBadge(d.status)} ${d.checkOnly ? 'Validation' : 'Deployment'} <code>${esc(id)}</code></h3>
          <div class="meta">${esc(d.stateDetail || '')} ${dur ? '· ' + esc(fmtDuration(dur)) : ''}</div></div>
          <div class="actions">
            ${canQuick && !quickLeft(d.completedDate, Date.now()).expired ? '<button class="btn primary sm" data-a="quick">⚡ Quick Deploy</button><button class="btn sm" data-a="schedule">⏰ Schedule</button>' : ''}
            ${!DONE.test(d.status || '') ? '<button class="btn danger sm" data-a="cancel">Cancel</button>' : ''}
            ${!d.checkOnly && d.status === 'Succeeded' && zipOf.has(id) ? '<button class="btn sm" data-a="pkg" title="The zip that was deployed (package.xml and all metadata) plus DEPLOYMENT.md, ready to commit to Git">📦 Deployed package</button><button class="btn sm" data-a="git" title="Commit the deployed package to a GitHub branch">🐙 Push to Git</button>' : ''}
            <button class="btn sm" data-a="open">Open full report</button>
          </div></div>
        <div class="prog"><span>Components ${esc(d.numberComponentsDeployed ?? 0)}/${esc(d.numberComponentsTotal ?? 0)}${d.numberComponentErrors ? ` · <b class="err-n">${d.numberComponentErrors} errors</b>` : ''}</span>${pbar(cPct)}</div>
        <div class="prog"><span>Tests ${esc(d.numberTestsCompleted ?? 0)}/${esc(d.numberTestsTotal ?? 0)}${d.numberTestErrors ? ` · <b class="err-n">${d.numberTestErrors} failures</b>` : ''}</span>${pbar(tPct)}</div>
        ${canQuick ? quickBox(quickLeft(d.completedDate, Date.now())) : ''}
        ${d.errorMessage ? `<div class="error-box">${esc(d.errorMessage)}</div>${explainHtml(d.errorMessage, esc)}` : ''}
        ${fails.length + tFails.length > 1 ? `<details class="card dep-fix" open><summary><b>🧰 Fix list: ${fails.length + tFails.length} problem(s)</b> <button class="btn sm ghost" data-a="copyfails" title="Copy every problem as text, one per line">📋 Copy all</button></summary><table class="tbl"><thead><tr><th>#</th><th>Component</th><th>Line</th><th>What it means</th><th></th></tr></thead><tbody>${[...fails.map((c) => ({ t: c.componentType || '', n: c.fullName || c.fileName || '', l: c.lineNumber || '', m: c.problem || '', o: c })), ...tFails.map((t) => ({ t: 'Test', n: `${t.name}.${t.methodName}`, l: '', m: t.message || '', o: t }))].map((x, i) => `<tr data-cp="${esc([x.t, x.n, x.l ? `line ${x.l}` : '', x.m.replace(/\s+/g, ' ')].filter(Boolean).join(' · '))}"><td>${i + 1}</td><td><span class="tag">${esc(x.t)}</span> <b>${esc(x.n)}</b></td><td>${esc(x.l)}</td><td>${esc(explain(x.m, 1)[0]?.title || x.m.slice(0, 140))}</td><td>${openButton(x.o, esc)}</td></tr>`).join('')}</tbody></table></details>` : ''}
        ${fails.map((c) => `<div class="fail"><div class="fail-h"><span class="tag">${esc(c.componentType || '')}</span> <b>${esc(c.fullName || c.fileName || '')}</b> ${c.lineNumber ? `<span class="muted">line ${esc(c.lineNumber)}</span>` : ''}</div><pre class="msg">${esc(c.problem || '')}</pre>${explainHtml(c.problem, esc)}${aiFixButton({ type: c.componentType, name: c.fullName, line: c.lineNumber, message: c.problem })}${openButton(c, esc)}</div>`).join('')}
        ${tFails.map((t) => `<div class="fail"><div class="fail-h"><b>${esc(t.name)}.${esc(t.methodName)}</b></div><pre class="msg">${esc(t.message || '')}${t.stackTrace ? '\n\n' + esc(t.stackTrace) : ''}</pre>${explainHtml(t.message, esc)}${openButton(t, esc)}${aiFixButton({ type: 'ApexClass', name: t.name, message: `${t.name}.${t.methodName}: ${t.message || ''}\n${t.stackTrace || ''}` })}</div>`).join('')}
        ${covWarn.map((w) => `<div class="fail"><b>${esc(w.name || 'Coverage')}</b><pre class="msg">${esc(w.message)}</pre>${explainHtml(w.message, esc)}</div>`).join('')}
        <div data-covwrap>${coverageHtml(rtr)}</div>
      </div>`;
    if (DONE.test(d.status || '') && arr(rtr.codeCoverage).length) keepHistory(id, rtr);
    if (first) el('progress').scrollIntoView({ behavior: 'smooth', block: 'start' }); // the running deploy, above the package table
    el('progress').dataset.id = id;
  }

  // Coverage of every class the tests touched; the ones being deployed open with their code and the uncovered lines in red.
  function coverageHtml(rtr) {
    const rows = deployCoverage(rtr, (info?.sources || []).map((x) => x.name));
    if (!rows.length) return '';
    const prev = covPrev.get(curId) || new Map();
    const src = new Map((info?.sources || []).map((x) => [x.name.toLowerCase(), x.body]));
    const low = rows.filter((r) => r.pct < 75).length;
    const one = (r) => {
      const body = src.get(r.name.toLowerCase());
      // Your changed lines: new or edited compared with the org's version (all lines when the class is new).
      const chg = body ? changedLines(orgBodies.get(r.name.toLowerCase()), body) : null;
      const chgUnc = chg ? r.uncovered.filter((n) => chg.has(n)) : [];
      const code = body ? `${chg ? `<p class="mini">✏️ You changed or added <b>${chg.size}</b> line(s)${chgUnc.length ? `; <b class="err-n">${chgUnc.length} of your executable changed lines are not covered</b>: ${esc(ranges(chgUnc))}` : '; all of the executable ones are covered ✅'}.</p>` : ''}
        <label class="chk mini"><input type="checkbox" data-onlyunc> Show only uncovered lines</label>
        <pre class="cov-src">${linesWithState(body, { covered: new Set(), uncovered: new Set(r.uncovered) }).map((l) => `<div class="cl ${l.state}${chg && chg.has(l.n) ? ' chg' : ''}"${chg && chg.has(l.n) ? ' title="Changed in this deploy"' : ''}><span class="ln">${l.n}</span><span class="lt">${esc(l.text) || ' '}</span></div>`).join('')}</pre>`
        : '<p class="muted" style="font-size:12px">The code is not in this deploy, so only the line numbers are shown (they refer to the version in the org).</p>';
      return `<details class="dep-cov"${r.inDeploy && r.uncovered.length ? ' open' : ''}><summary><span class="badge ${r.pct >= 75 ? 'ok' : 'bad'}">${r.pct}%</span>${prev.has(r.name) && prev.get(r.name) !== r.pct ? `<span class="mini ${r.pct > prev.get(r.name) ? 'ok-n' : 'err-n'}" title="Last validation: ${prev.get(r.name)}%">${r.pct > prev.get(r.name) ? '▲' : '▼'} from ${prev.get(r.name)}%</span>` : ''} <b>${esc(r.name)}</b> <span class="muted mini">${esc(r.type)} · ${r.covered}/${r.total} lines covered${r.total - r.covered ? ` · ${r.total - r.covered} not covered` : ''}${r.inDeploy ? ' · in this deploy' : ''}</span>
        <button class="btn sm ghost" data-open="${esc(r.name)}" title="Open in Code Editor">✏️</button></summary>
        ${r.uncovered.length ? `<p class="mini">Not covered: <b>${esc(ranges(r.uncovered))}</b></p>${code}` : '<p class="ok-n mini">✅ Every line is covered.</p>'}</details>`;
    };
    return `<h4>🧪 Code coverage · ${rows.length} class(es) / trigger(s)${low ? ` · <span class="err-n">${low} under 75%</span>` : ''}</h4>
      <div class="muted mini">From the tests this ${'validation'} ran. Classes in this deploy come first; open one to see its code with the uncovered lines in red.</div>
      ${rows.map(one).join('')}`;
  }
  root.addEventListener('change', (e) => { const c = e.target.closest('[data-onlyunc]'); if (c) c.closest('.dep-cov').classList.toggle('only-unc', c.checked); });

  root.addEventListener('click', async (e) => {
    const op = e.target.closest('[data-open]');
    if (op) { ctx.go('codeedit', { arg: op.dataset.open }); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'copyfails') { e.preventDefault(); copyText([...el('progress').querySelectorAll('.dep-fix tbody tr')].map((r) => r.dataset.cp).join('\n')); return; }
    const id = el('progress').dataset.id;
    switch (a.dataset.a) {
      case 'detect': detectTests(false); break;
      case 'fromgit': openGitDeploy(conn, (f, notes) => { pick(f); el('gitnotes').innerHTML = notes.length ? `<div class="${notes.some((n) => n.startsWith('🗑')) ? 'error-box' : 'card'}">${notes.map((n) => `<div>${esc(n)}</div>`).join('')}</div>` : ''; }); break;
      case 'usetests': {
        const have = el('tests').value.split(/[,\s]+/).filter(Boolean);
        el('tests').value = [...new Set([...have, ...el('covcheck').dataset.tests.split(/,\s*/)])].join(', ');
        levelSel.value = 'RunSpecifiedTests'; syncLevel(); drawRisk(); toast('Tests added to “Run specified tests”', 'ok'); break;
      }
      case 'validate': start(true); break;
      case 'deploy': start(false); break;
      case 'open': ctx.go('deployments', { open: id }); break;
      case 'git':
      case 'pkg': {
        try {
          const src = zipOf.get(id); const z = await readZip(src);
          const d = (await conn.deployDetail(id)).deployResult || {};
          const files = [];
          for (const e of z.entries) if (!e.name.endsWith('/')) files.push({ name: e.name, data: await z.bytes(e) });
          const org = conn.org?.Name || conn.host;
          const user = `${conn.user?.Name || ''} ${conn.user?.Username ? `(${conn.user.Username})` : ''}`.trim();
          files.push({ name: 'DEPLOYMENT.md', data: deployRecordMd(d, { org: `${org} (${conn.host})`, user, zipName: src.name, git: src.gitInfo }) });
          const n = [].concat(d.details?.componentSuccesses || []).filter((c) => c.componentType).length;
          if (a.dataset.a === 'git') { await openGitPush(conn, { files, zipName: src.name, message: `Deploy ${id} to ${org} by ${conn.user?.Name || 'SF DevKit'}: ${n} component(s)` }); break; }
          download(`deployed_${org.replace(/[^\w.-]+/g, '-')}_${stamp()}.zip`, writeZip(files), 'application/zip');
          toast('Deployed package saved: unzip it into your repository and commit', 'ok');
        } catch (err) { toast(err.message, 'bad'); }
        break;
      }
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
        try { const nid = await conn.quickDeploy(id); if (zipOf.has(id)) zipOf.set(nid, zipOf.get(id)); toast('Quick deploy started', 'ok'); track(nid); } catch (err) { toast(err.message, 'bad'); }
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

// Quick Deploy works for 10 days after a passing validation (with tests run).
export function quickLeft(completedDate, now) {
  const end = completedDate ? new Date(completedDate).getTime() + 10 * 864e5 : NaN;
  if (!Number.isFinite(end)) return { expired: false, text: 'about 10 days' };
  const ms = end - now;
  if (ms <= 0) return { expired: true, ms, end, text: 'expired' };
  const d = Math.floor(ms / 864e5); const h = Math.floor((ms % 864e5) / 36e5);
  return { expired: false, ms, end, text: d ? `${d} day${d > 1 ? 's' : ''} ${h} h` : `${h} h ${Math.floor((ms % 36e5) / 6e4)} min` };
}
function quickBox(q) {
  if (q.expired) return '<div class="warn-box">⌛ This validation is older than 10 days: Quick Deploy is no longer possible. Validate again.</div>';
  const soon = q.ms && q.ms < 864e5;
  return `<div class="${soon ? 'warn-box' : 'ok-box'}">✅ Validation passed. Click ⚡ Quick Deploy to deploy without running tests again. <b>⏳ ${q.text} left</b>${q.end ? ` <span class="muted">(until ${new Date(q.end).toLocaleString()})</span>` : ''}${soon ? ' · less than a day!' : ''}</div>`;
}
