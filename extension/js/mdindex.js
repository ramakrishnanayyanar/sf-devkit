// Metadata index per org (BAL-2): names of Apex classes, triggers, LWC bundles, flows and objects,
// kept in chrome.storage.local under mdIndex:<orgId> so search does not have to query the org each time.
import { load, save } from './util.js';

export const INDEX_MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_ITEMS = 30000;
const key = (orgId) => `mdIndex:${orgId}`;
const full = (r, field = 'Name') => (r.NamespacePrefix ? `${r.NamespacePrefix}__${r[field]}` : r[field]);

/** The saved index for an org, or null. */
export async function loadIndex(orgId) {
  const v = await load(key(orgId), null);
  return v && Array.isArray(v.items) ? v : null;
}

/** Queries the org and saves a fresh index. A type that fails (no access, old API) is skipped. */
export async function buildIndex(conn) {
  const items = [];
  const tryQ = async (soql, tooling, map) => {
    try { const r = await conn.query(soql, { tooling, max: 20000 }); for (const x of r.records || []) items.push(map(x)); } catch (e) { /* skipped */ }
  };
  await Promise.all([
    tryQ('SELECT Id, Name, NamespacePrefix FROM ApexClass', false, (x) => ({ t: 'ApexClass', n: full(x), id: x.Id })),
    tryQ('SELECT Id, Name, NamespacePrefix FROM ApexTrigger', false, (x) => ({ t: 'ApexTrigger', n: full(x), id: x.Id })),
    tryQ('SELECT Id, DeveloperName, NamespacePrefix FROM LightningComponentBundle', true, (x) => ({ t: 'LightningComponentBundle', n: full(x, 'DeveloperName'), id: x.Id })),
    tryQ('SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId FROM FlowDefinition', true, (x) => ({ t: 'Flow', n: full(x, 'DeveloperName'), id: x.ActiveVersionId || x.LatestVersionId || x.Id })),
    (async () => { try { const g = await conn.describeGlobal(); for (const o of g.sobjects || []) if (o.layoutable || o.custom) items.push({ t: 'Object', n: o.name, label: o.label }); } catch (e) { /* skipped */ } })(),
  ]);
  const idx = { at: Date.now(), items: items.slice(0, MAX_ITEMS) };
  await save(key(conn.orgId), idx);
  return idx;
}

/** Saved index if it is fresh enough, otherwise a new one. */
export async function getIndex(conn, { refresh = false } = {}) {
  const old = refresh ? null : await loadIndex(conn.orgId);
  if (old && Date.now() - old.at < INDEX_MAX_AGE) return old;
  return buildIndex(conn);
}

/** Best matches for q: exact name, then prefix, then contains; shorter names first. Pure. */
export function searchIndex(idx, q, limit = 8) {
  const s = String(q || '').trim().toLowerCase();
  if (!idx || s.length < 2) return [];
  const out = [];
  for (const it of idx.items) {
    const n = it.n.toLowerCase();
    const l = (it.label || '').toLowerCase();
    const rank = n === s ? 0 : n.startsWith(s) ? 1 : n.includes(s) ? 2 : l.includes(s) ? 3 : -1;
    if (rank >= 0) out.push([rank, it]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1].n.length - b[1].n.length || a[1].n.localeCompare(b[1].n)).slice(0, limit).map((x) => x[1]);
}

export const TYPE_ICON = { ApexClass: '📄', ApexTrigger: '⚡', LightningComponentBundle: '🧩', Flow: '🌊', Object: '🗂' };
export const TYPE_LABEL = { ApexClass: 'Apex class', ApexTrigger: 'Apex trigger', LightningComponentBundle: 'LWC', Flow: 'Flow', Object: 'Object' };
