// Async Apex Jobs: batch, queueable, future and scheduled jobs with progress and errors; abort a running one.
import { $, esc, spinner, errorBox, empty, table, toast, fmtDate } from '../util.js';
import { confirmWrite } from '../guard.js';

const RUNNING = ['Queued', 'Preparing', 'Processing', 'Holding'];

export function mount(root, ctx) {
  const { conn } = ctx;
  let timer = null;
  root.innerHTML = `
    <div class="pane-head"><h2>⏱ Async Apex Jobs</h2><p class="sub">Batch, Queueable, Future and Scheduled Apex: what is running, how far it got, and what failed. Abort a stuck job.</p></div>
    <div class="toolbar">
      <select data-el="days" class="input"><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select>
      <select data-el="status" class="input"><option value="">All statuses</option><option value="running">Running or queued</option><option value="Failed">Failed</option><option value="Completed">Completed</option><option value="Aborted">Aborted</option></select>
      <select data-el="type" class="input"><option value="">All types</option><option>BatchApex</option><option>Queueable</option><option>Future</option><option>ScheduledApex</option></select>
      <button class="btn" data-a="refresh">⟳ Refresh</button><label class="chk"><input type="checkbox" data-el="auto"> Refresh every 10 s</label>
    </div>
    <div data-el="out">${spinner()}</div>
    <h3>Scheduled jobs <button class="btn sm" data-a="sched" style="margin-left:8px">＋ Schedule Apex</button></h3><div data-el="schedform"></div><div data-el="cron">${spinner()}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  async function refresh() {
    const days = Number(el('days').value) || 1;
    const st = el('status').value;
    const ty = el('type').value;
    const where = [`CreatedDate = LAST_N_DAYS:${days}`];
    if (st === 'running') where.push(`Status IN (${RUNNING.map((x) => `'${x}'`).join(',')})`);
    else if (/^[A-Za-z]+$/.test(st)) where.push(`Status = '${st}'`);
    if (/^[A-Za-z]+$/.test(ty)) where.push(`JobType = '${ty}'`);
    else where.push("JobType IN ('BatchApex','Queueable','Future','ScheduledApex','BatchApexWorker')");
    try {
      const r = await conn.query(`SELECT Id, JobType, ApexClass.Name, MethodName, Status, JobItemsProcessed, TotalJobItems, NumberOfErrors, ExtendedStatus, CreatedDate, CompletedDate, CreatedBy.Name FROM AsyncApexJob WHERE ${where.join(' AND ')} ORDER BY CreatedDate DESC LIMIT 500`);
      const rows = r.records.filter((x) => x.JobType !== 'BatchApexWorker');
      el('out').innerHTML = rows.length ? table([
        { key: 'CreatedDate', label: 'Started', cls: 'nowrap', render: (x) => esc(fmtDate(x.CreatedDate)) },
        { key: 'JobType', label: 'Type' },
        { key: 'cls', label: 'Class', render: (x) => `<code>${esc(x.ApexClass?.Name || '')}${x.MethodName ? `.${esc(x.MethodName)}` : ''}</code>` },
        { key: 'Status', label: 'Status', render: (x) => `<span class="badge ${x.Status === 'Completed' && !x.NumberOfErrors ? 'ok' : x.Status === 'Failed' || x.NumberOfErrors ? 'bad' : RUNNING.includes(x.Status) ? 'info' : 'warn'}">${esc(x.Status)}</span>` },
        { key: 'p', label: 'Progress', render: (x) => (x.TotalJobItems ? `${x.JobItemsProcessed} / ${x.TotalJobItems} batches` : '') },
        { key: 'NumberOfErrors', label: 'Errors', render: (x) => (x.NumberOfErrors ? `<b style="color:var(--bad)">${x.NumberOfErrors}</b>` : '0') },
        { key: 'ExtendedStatus', label: 'Message', render: (x) => esc(x.ExtendedStatus || '') },
        { key: 'by', label: 'By', render: (x) => esc(x.CreatedBy?.Name || '') },
        { key: 'a', label: '', render: (x) => (RUNNING.includes(x.Status) ? `<button class="btn sm danger" data-abort="${esc(x.Id)}">■ Abort</button>` : '') },
      ], rows) : empty('No jobs for these filters.');
    } catch (e) { el('out').innerHTML = errorBox(e); }
    try {
      const c = await conn.query("SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, State, NextFireTime, PreviousFireTime, CronExpression, CreatedBy.Name FROM CronTrigger WHERE State IN ('WAITING','ACQUIRED','EXECUTING','PAUSED','BLOCKED','ERROR') ORDER BY NextFireTime LIMIT 500");
      el('cron').innerHTML = c.records.length ? table([
        { key: 'n', label: 'Name', render: (x) => esc(x.CronJobDetail?.Name || '') },
        { key: 'State', label: 'State', render: (x) => (/ERROR|BLOCKED/.test(x.State) ? `<span class="err-n">${esc(x.State)}</span>` : esc(x.State)) },
        { key: 'NextFireTime', label: 'Next run', cls: 'nowrap', render: (x) => esc(fmtDate(x.NextFireTime)) },
        { key: 'PreviousFireTime', label: 'Last run', cls: 'nowrap', render: (x) => esc(fmtDate(x.PreviousFireTime)) },
        { key: 'CronExpression', label: 'Schedule', render: (x) => `<code>${esc(x.CronExpression || '')}</code>` },
        { key: 'by', label: 'By', render: (x) => esc(x.CreatedBy?.Name || '') },
        { key: 'a', label: '', render: (x) => `<button class="btn sm danger" data-abort="${esc(x.Id)}" data-cron="1">Delete schedule</button>` },
      ], c.records) : empty('No scheduled jobs.');
    } catch (e) { el('cron').innerHTML = errorBox(e); }
  }

  // ＋ Schedule Apex: System.schedule(name, cron, new Class()) for a class that implements Schedulable.
  const PRESETS = [['0 0 2 * * ?', 'Every day at 2:00'], ['0 0 * * * ?', 'Every hour'], ['0 0 6 ? * MON-FRI', 'Weekdays at 6:00'], ['0 0 1 ? * SUN', 'Sundays at 1:00'], ['0 0 0 1 * ?', 'First day of each month']];
  async function schedForm() {
    const box = el('schedform');
    if (box.innerHTML) { box.innerHTML = ''; return; }
    box.innerHTML = spinner('Finding Schedulable classes…');
    let names = [];
    try { names = (await conn.query('SELECT Name, Body FROM ApexClass WHERE NamespacePrefix = null', { max: 5000 })).records.filter((c) => /implements[^{]*\bSchedulable\b/i.test(c.Body || '')).map((c) => c.Name).sort(); } catch { /* typed by hand then */ }
    box.innerHTML = `<div class="card"><div class="form-grid">
      <label>Class <input class="input" data-s="cls" list="schCls" placeholder="MyScheduler"><datalist id="schCls">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></label>
      <label>Job name <input class="input" data-s="name" placeholder="Nightly cleanup"></label>
      <label>When <select class="input" data-s="preset">${PRESETS.map(([c, l]) => `<option value="${esc(c)}">${esc(l)}</option>`).join('')}<option value="">Custom cron…</option></select></label>
      <label>Cron <input class="input" data-s="cron" value="${PRESETS[0][0]}" title="Seconds Minutes Hours Day-of-month Month Day-of-week (Year), in the org's time zone"></label></div>
      <div class="toolbar"><span class="muted mini">${names.length} Schedulable class(es) found. Times are in the scheduling user's time zone.</span><span class="grow"></span><button class="btn primary" data-a="dosched">⏱ Schedule</button></div></div>`;
    box.querySelector('[data-s="preset"]').onchange = (e) => { if (e.target.value) box.querySelector('[data-s="cron"]').value = e.target.value; };
  }
  async function schedule() {
    const box = el('schedform'); const v = (k) => box.querySelector(`[data-s="${k}"]`).value.trim();
    const cls = v('cls'); const name = v('name') || `${cls} ${new Date().toISOString().slice(0, 16)}`; const cron = v('cron');
    if (!/^[A-Za-z]\w*$/.test(cls)) { toast('Pick a class name', 'bad'); return; }
    if (!/^[\w*?,/#\-\s]+$/.test(cron) || cron.split(/\s+/).length < 6) { toast('A cron needs 6 or 7 parts: seconds minutes hours day month weekday (year)', 'bad'); return; }
    if (!(await confirmWrite(conn, `Schedule ${cls} as "${name}" (${cron})?`))) return;
    try {
      const r = await conn.executeAnonymous(`System.schedule('${name.replace(/[\\']/g, '')}', '${cron}', new ${cls}());`);
      if (!r.compiled || !r.success) throw new Error(r.compileProblem || r.exceptionMessage || 'Schedule failed');
      toast('Scheduled', 'ok'); box.innerHTML = ''; refresh();
    } catch (e) { toast(e.message, 'bad'); }
  }

  async function abort(id, cron) {
    if (!/^(707|08e)[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(id)) return;
    const msg = cron ? 'Delete this schedule? The job will not run again until someone schedules it again.' : 'Abort this job? Batches already finished are not undone.';
    if (!(await confirmWrite(conn, msg))) return;
    try {
      const r = await conn.executeAnonymous(`System.abortJob('${id}');`);
      if (!r.success) throw new Error(r.exceptionMessage || r.compileProblem || 'Abort failed');
      toast(cron ? 'Schedule deleted' : 'Job aborted', 'ok'); refresh();
    } catch (e) { toast(e.message, 'bad'); }
  }

  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-el="auto"]')) { clearInterval(timer); timer = e.target.checked ? setInterval(() => { if (!root.isConnected || ctx.conn !== conn) clearInterval(timer); else refresh(); }, 10000) : null; return; }
    if (e.target.matches('select')) refresh();
  });
  root.addEventListener('click', (e) => {
    const ab = e.target.closest('[data-abort]');
    if (ab) { abort(ab.dataset.abort, !!ab.dataset.cron); return; }
    if (e.target.closest('[data-a="refresh"]')) refresh();
    if (e.target.closest('[data-a="sched"]')) schedForm();
    if (e.target.closest('[data-a="dosched"]')) schedule();
  });
  refresh();
  return { unmount() { clearInterval(timer); } };
}
