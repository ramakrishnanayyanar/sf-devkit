import { aiFixButton } from '../ai.js';
import { $, esc, spinner, errorBox, empty, table, toast, toCSV, download, stamp, load as loadPref, save } from '../util.js';
import { findTestClasses, startRun, waitForRun, abortRun, fetchResults, summarize, runCoverage, testsForChanged, updateTestHistory } from '../testrun.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  let classes = [];
  const sel = new Set();
  let running = null; // {jobId, items, stop}
  let lastResults = [];
  let flaky = [];

  root.innerHTML = `
    <div class="pane-head"><h2>🧪 Test Runner</h2><p class="sub">Run your Apex test classes, watch progress, and see every failure with its message and stack trace. Coverage then shows up per line in the ✏️ Code Editor (🟩 Coverage).</p></div>
    <div class="toolbar"><button class="btn" data-a="load">⟳ Find test classes</button><input class="input" data-el="q" placeholder="Filter…">
      <button class="btn sm" data-a="all">Select all shown</button><button class="btn sm" data-a="none">Clear</button>
      <select class="input sm" data-el="days" title="Code changed in the last…"><option value="1">1 day</option><option value="3">3 days</option><option value="7" selected>7 days</option><option value="30">30 days</option></select><button class="btn sm" data-a="changed" title="Select the tests that cover Apex changed in this period (from earlier coverage and test names)">🎯 Tests for changed code</button>
      <span class="grow"></span><span class="muted" data-el="count"></span>
      <button class="btn primary" data-a="run" disabled>▶ Run selected</button></div>
    <div data-el="list" class="picklist" style="max-height:280px;overflow:auto">${empty('Click "Find test classes".')}</div>
    <div data-el="chg"></div>
    <div data-el="prog"></div>
    <div data-el="res"></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function load() {
    el('list').innerHTML = spinner('Looking for test classes…');
    try { classes = await findTestClasses(conn); draw(); } catch (e) { el('list').innerHTML = errorBox(e); }
  }
  function draw() {
    const q = el('q').value.trim().toLowerCase();
    const shown = classes.filter((c) => !q || c.name.toLowerCase().includes(q));
    el('list').innerHTML = shown.length ? shown.map((c) => `<label class="pick"><input type="checkbox" value="${esc(c.id)}" ${sel.has(c.id) ? 'checked' : ''}> ${esc(c.name)} <span class="muted mini">${c.methods ? `${c.methods} test${c.methods > 1 ? 's' : ''}` : ''}</span></label>`).join('') : empty(classes.length ? 'No match.' : 'No test classes found.');
    el('count').textContent = `${sel.size} of ${classes.length} selected`;
    $('[data-a="run"]', root).disabled = !sel.size || !!running;
  }

  async function run(ids) {
    if (!ids.length) return;
    let stop = false;
    el('res').innerHTML = '';
    el('prog').innerHTML = `<div class="card"><b>⏳ Starting ${ids.length} test class(es)…</b></div>`;
    try {
      const jobId = await startRun(conn, ids);
      running = { jobId, items: [] };
      draw();
      const items = await waitForRun(conn, jobId, {
        shouldStop: () => stop,
        onProgress: ({ done, total, items: it }) => {
          running.items = it;
          const failing = it.filter((x) => x.Status === 'Failed').length;
          el('prog').innerHTML = `<div class="card"><div class="toolbar"><b>⏳ ${done} of ${total || ids.length} classes done</b>${failing ? ` <span style="color:var(--bad)">${failing} failing</span>` : ''}<span class="grow"></span><button class="btn sm" data-a="abort">■ Abort</button></div>
            <div class="pbar"><div style="width:${total ? Math.round((done / total) * 100) : 0}%"></div></div>
            <div class="muted mini">${it.filter((x) => x.Status === 'Processing').map((x) => esc(x.ApexClass ? x.ApexClass.Name : '')).join(', ') || ''}</div></div>`;
          root.querySelector('[data-a="abort"]').onclick = async () => { stop = true; const n = await abortRun(conn, running.items).catch(() => 0); toast(`Aborted ${n} class(es)`, 'info'); };
        },
      });
      lastResults = await fetchResults(conn, jobId);
      el('prog').innerHTML = '';
      const hk = `testHist:${conn.host}`;
      const h = updateTestHistory(await loadPref(hk, {}).catch(() => ({})), lastResults);
      await save(hk, h.hist).catch(() => {});
      flaky = h.flaky;
      showResults(items);
      loadRunCoverage(ids);
    } catch (e) { el('prog').innerHTML = errorBox(e); }
    running = null; draw();
  }

  // Coverage of the classes these tests exercised, shown next to the results.
  async function loadRunCoverage(testIds) {
    const box = el('rcov');
    if (!box) return;
    box.innerHTML = spinner('Loading coverage of the classes these tests ran…');
    try {
      const rows = await runCoverage(conn, testIds);
      const pctHtml = (p) => (p == null ? '—' : `<b style="color:var(${p < 75 ? '--bad' : '--ok'})">${p}%</b>`);
      box.innerHTML = rows.length ? `<h3>Coverage from this run</h3>
        <p class="muted mini">Classes and triggers these tests ran. "This run" counts only the tests you just ran; "All tests" is the org-wide figure. Below 75% is red. Click a name to see its lines.</p>
        ${table([
          { key: 'name', label: 'Class / Trigger', render: (r) => `<a href="#" data-cov="${esc(r.id)}" title="Show covered and uncovered lines">${esc(r.name)}</a>` },
          { key: 'pct', label: 'This run', render: (r) => pctHtml(r.pct) },
          { key: 'covered', label: 'Covered lines' },
          { key: 'uncovered', label: 'Uncovered lines' },
          { key: 'total', label: 'Total lines' },
          { key: 'orgPct', label: 'All tests', render: (r) => pctHtml(r.orgPct) },
        ], rows)}` : empty('No coverage was recorded for this run. If Setup → Apex Test Execution → Options has "Store Only Aggregated Code Coverage" turned on, Salesforce does not keep per-run figures; see ✅ Code Coverage for the org-wide numbers.');
    } catch (e) { box.innerHTML = errorBox(e); }
  }

  async function pickChanged() {
    if (!classes.length) await load();
    const days = el('days').value;
    el('chg').innerHTML = spinner('Finding changed Apex and its tests…');
    try {
      const r = await testsForChanged(conn, days, classes);
      sel.clear(); r.ids.forEach((id) => sel.add(id)); draw();
      el('chg').innerHTML = `<div class="note">${r.changed.length} Apex file(s) changed in the last ${esc(days)} day(s); ${r.ids.size} test class(es) selected.${r.noTests.length ? ` <b>No known test for:</b> ${esc(r.noTests.slice(0, 15).join(', '))}${r.noTests.length > 15 ? '…' : ''} (run all tests once to record coverage).` : ''}</div>`;
    } catch (e) { el('chg').innerHTML = errorBox(e); }
  }

  function showResults(items) {
    const s = summarize(lastResults);
    const fails = lastResults.filter((r) => r.outcome !== 'Pass' && r.outcome !== 'Skip');
    const aborted = (items || []).filter((x) => x.Status === 'Aborted').length;
    el('res').innerHTML = `
      <div class="cards small">
        <div class="card ${s.failed ? 'warn' : ''}"><div class="v">${s.failed ? '❌' : '✅'} ${s.passed}/${s.total}</div><div class="l">Tests passed</div></div>
        <div class="card"><div class="v">${s.failed}</div><div class="l">Failed</div></div>
        <div class="card"><div class="v sm">${(s.ms / 1000).toFixed(1)} s</div><div class="l">Test time</div></div>
        <div class="card"><div class="v">${s.byClass.length}</div><div class="l">Classes</div></div>
        ${aborted ? `<div class="card warn"><div class="v">${aborted}</div><div class="l">Aborted</div></div>` : ''}
      </div>
      <div class="toolbar">${fails.length ? '<button class="btn sm" data-a="rerun">↻ Re-run failed classes</button>' : ''}<button class="btn sm" data-a="csv">⬇ Results CSV</button><span class="grow"></span><a href="#coverage" class="btn sm">✅ Org coverage</a></div>
      <div data-el="rcov"></div>
      ${flaky.length ? `<h3>🎲 Flaky tests</h3><p class="muted mini">These passed in some recent runs and failed in others (last 10 runs kept in this browser). Look for test data that depends on time, order or existing records.</p>${table([{ key: 'test', label: 'Test' }, { key: 'passes', label: 'Passed', render: (f) => `${f.passes} of ${f.runs}` }, { key: 'last', label: 'Recent runs (old → new)', render: (f) => f.last.replace(/P/g, '✅').replace(/F/g, '❌') }], flaky)}` : ''}
      ${fails.length ? `<h3>Failures</h3>${fails.map((f) => `<div class="card warn"><b>${esc(f.cls)}.${esc(f.method)}</b> <span class="muted mini">${esc(f.outcome)}</span><div>${esc(f.message)}</div>${f.stack ? `<pre class="log mini">${esc(f.stack)}</pre>` : ''}${aiFixButton({ type: 'ApexClass', name: f.cls, message: `${f.cls}.${f.method}: ${f.message || ''}\n${f.stack || ''}` })}</div>`).join('')}` : ''}
      <h3>By class</h3>
      ${table([{ key: 'cls', label: 'Class' }, { key: 'passed', label: 'Passed' }, { key: 'failed', label: 'Failed', render: (c) => (c.failed ? `<b style="color:var(--bad)">${c.failed}</b>` : '0') }, { key: 'ms', label: 'Time', render: (c) => `${(c.ms / 1000).toFixed(2)} s` }], s.byClass)}
      <details><summary>All ${s.total} test methods</summary>${table([{ key: 'cls', label: 'Class' }, { key: 'method', label: 'Method' }, { key: 'outcome', label: 'Result', render: (r) => (r.outcome === 'Pass' ? '✅ Pass' : `❌ ${esc(r.outcome)}`) }, { key: 'ms', label: 'ms' }], lastResults, { maxRows: 5000 })}</details>`;
  }

  root.addEventListener('change', (e) => {
    if (e.target.matches('.pick input')) { if (e.target.checked) sel.add(e.target.value); else sel.delete(e.target.value); draw(); }
  });
  root.addEventListener('input', (e) => { if (e.target === el('q')) draw(); });
  root.addEventListener('click', (e) => {
    const cv = e.target.closest('[data-cov]');
    if (cv) { e.preventDefault(); ctx.go('coverage', { id: cv.dataset.cov }); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'load') load();
    if (act === 'all') { const q = el('q').value.trim().toLowerCase(); classes.filter((c) => !q || c.name.toLowerCase().includes(q)).forEach((c) => sel.add(c.id)); draw(); }
    if (act === 'none') { sel.clear(); draw(); }
    if (act === 'run') run([...sel]);
    if (act === 'changed') pickChanged();
    if (act === 'rerun') run([...new Set(lastResults.filter((r) => r.outcome !== 'Pass').map((r) => r.classId))]);
    if (act === 'csv') download(`tests_${stamp()}.csv`, toCSV(['cls', 'method', 'outcome', 'ms', 'message', 'stack'], lastResults));
  });
  load();
  // Flaky tests from earlier runs, shown before any new run so they are not forgotten.
  loadPref(`testHist:${conn.host}`, {}).then((hist) => {
    const f = updateTestHistory(hist, []).flaky;
    if (f.length && !el('res').innerHTML) el('res').innerHTML = `<div class="warn-box">🎲 <b>${f.length} flaky test(s)</b> in recent runs (passed sometimes, failed other times): ${f.slice(0, 8).map((x) => `<code>${esc(x.test)}</code> ${x.last.replace(/P/g, '✅').replace(/F/g, '❌')}`).join(' · ')}${f.length > 8 ? ' …' : ''}. Check test data that depends on time, order or existing records.</div>`;
  }).catch(() => {});
  return {};
}
