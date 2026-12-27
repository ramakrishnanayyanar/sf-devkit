// Limit alerts: when an org is opened, the limits that are nearly used up (85%+) show in a strip under the top bar
// and as "!" on the toolbar icon. Read only; checked at most every 6 hours per org.
import { load, save, esc } from './util.js';
import { apexUsageFromSetup } from './tabs/limits.js';

const WATCH = { DataStorageMB: 'Data storage', FileStorageMB: 'File storage', DailyApiRequests: 'API requests today', DailyAsyncApexExecutions: 'Async Apex today', DailyBulkV2QueryJobs: 'Bulk query jobs today', HourlyPublishedPlatformEvents: 'Platform events this hour', SingleEmail: 'Single emails today', MassEmail: 'Mass emails today' };
const LIMIT = 85;
const EVERY = 6 * 3600e3;

/** Limits at or over `at` percent: [{name, pct, used, max}]. Pure. */
export function nearLimits(limits, apex, at = LIMIT) {
  const out = Object.entries(WATCH).map(([k, name]) => {
    const v = limits?.[k]; if (!v || !v.Max) return null;
    const used = v.Max - v.Remaining;
    return { name, used, max: v.Max, pct: Math.round((used / v.Max) * 1000) / 10 };
  }).filter(Boolean);
  if (apex) out.push({ name: 'Apex code', used: apex.used, max: apex.max, pct: Math.round((apex.used / apex.max) * 1000) / 10 });
  return out.filter((x) => x.pct >= at).sort((a, b) => b.pct - a.pct);
}

export async function checkLimits(conn, { force = false } = {}) {
  const key = `limitAlert:${conn.orgId}`;
  const old = await load(key, null).catch(() => null);
  if (!force && old && Date.now() - old.at < EVERY) return old.list;
  const [limits, apex] = await Promise.all([conn.rest('/limits/').catch(() => null), apexUsageFromSetup(conn).catch(() => null)]);
  const list = nearLimits(limits, apex);
  await save(key, { at: Date.now(), list }).catch(() => {});
  return list;
}

export function alertHtml(list) {
  if (!list.length) return '';
  return `<div class="limit-alert" role="status">⚠ Nearly used up: ${list.map((x) => `<b>${esc(x.name)} ${x.pct}%</b>`).join(' · ')}
    <a href="#limits" data-limits>Open Org Limits</a> <button class="btn sm ghost" data-limitx aria-label="Hide">✕</button></div>`;
}
