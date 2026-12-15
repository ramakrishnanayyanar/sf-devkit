// Scheduled Quick Deploy (best effort): runs from the extension's background
// worker at the chosen time. Chrome must be running and the org session valid.
import { esc, load, save, modal, toast, fmtDate } from './util.js';

export async function listScheduled() { return load('scheduled', []); }

export function scheduleQuickDeploy(conn, validationId) {
  return new Promise((resolve) => {
    const d = new Date(Date.now() + 60 * 60000);
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const body = modal('⏰ Schedule Quick Deploy', `
      <p>Quick deploy validation <code>${esc(validationId)}</code> to <b>${esc(conn.org?.Name || conn.host)}</b> ${conn.isProduction ? '<span class="badge bad">PRODUCTION</span>' : ''} at:</p>
      <input type="datetime-local" class="input" data-el="when" value="${local}">
      ${conn.isProduction ? `<label class="field">Type the production org name to confirm: <input class="input" data-el="confirm-org" autocomplete="off" placeholder="${esc(conn.org?.Name || conn.host)}"></label>` : ''}
      <div class="note">⚠️ Best effort: at that time your computer must be on, Chrome open, and you must still be logged in to this org. Validations can be quick deployed for about 10 days.</div>
      <div class="toolbar"><button class="btn primary" data-go>Schedule</button></div>`, { wide: false });
    body.querySelector('[data-go]').addEventListener('click', async () => {
      const when = new Date(body.querySelector('[data-el="when"]').value).getTime();
      if (!(when > Date.now() + 30000)) { toast('Pick a time in the future', 'bad'); return; }
      const orgName = conn.org?.Name || conn.host;
      if (conn.isProduction && body.querySelector('[data-el="confirm-org"]')?.value.trim() !== orgName) { toast('Production org name does not match. Schedule canceled.', 'bad'); return; }
      const job = { production: !!conn.isProduction, productionConfirmed: !!conn.isProduction, confirmedOrgName: conn.isProduction ? orgName : '', alarm: `sfdk-qd-${validationId}-${when}`, validationId, host: conn.host, orgId: conn.orgId, orgName, apiVersion: conn.apiVersion, when, status: 'Scheduled' };
      const list = await listScheduled();
      list.push(job);
      await save('scheduled', list);
      await chrome.alarms.create(job.alarm, { when });
      body.closest('.modal').remove();
      toast(`Quick deploy scheduled for ${new Date(when).toLocaleString()}`, 'ok');
      resolve(job);
    });
  });
}

export async function cancelScheduled(alarm) {
  const list = await listScheduled();
  const job = list.find((j) => j.alarm === alarm);
  if (job && job.status === 'Scheduled') { await chrome.alarms.clear(alarm); job.status = 'Canceled'; }
  await save('scheduled', list.filter((j) => j.alarm !== alarm || job.status === 'Canceled'));
}

export async function scheduledHtml(conn) {
  const list = (await listScheduled()).filter((j) => j.orgId === conn.orgId).sort((a, b) => b.when - a.when).slice(0, 20);
  if (!list.length) return '';
  return `<h4>⏰ Scheduled quick deploys</h4><div class="table-wrap"><table class="grid"><thead><tr><th>When</th><th>Validation</th><th>Status</th><th>Result</th><th></th></tr></thead><tbody>${list.map((j) => `
    <tr><td>${esc(fmtDate(j.when))}</td><td><code>${esc(j.validationId)}</code></td>
    <td><span class="badge ${j.status === 'Started' ? 'ok' : j.status === 'Failed' ? 'bad' : j.status === 'Scheduled' ? 'info' : 'muted'}">${esc(j.status)}</span></td>
    <td>${j.deployId ? `Deploy <code>${esc(j.deployId)}</code>` : esc(j.error || '')}</td>
    <td>${j.status === 'Scheduled' ? `<button class="btn sm danger" data-a="unsched" data-job="${esc(j.alarm)}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
