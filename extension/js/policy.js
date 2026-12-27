// Enterprise controls. IT admins set these through Chrome/Edge policy (chrome.storage.managed);
// users cannot change them. See managed_schema.json.
let cached;
const MANAGED = ['disableAI', 'readOnlyProduction', 'requireAIPreview', 'nonProductionOnly', 'allowedOrgIds'];
export const LOCKS = { off: 'Off', readonly: 'Read-only in production', block: 'Block production orgs' };

/** Company policy merged with the user's own production lock. The user can only make it stricter. Pure. */
export function mergePolicy(managed = {}, prodLock = 'off') {
  const ids = Array.isArray(managed.allowedOrgIds) ? managed.allowedOrgIds.map((x) => String(x).trim().slice(0, 15)).filter((x) => /^00D[a-zA-Z0-9]{12}$/.test(x)) : [];
  return {
    ...managed,
    allowedOrgIds: ids,
    readOnlyProduction: !!managed.readOnlyProduction || prodLock === 'readonly' || prodLock === 'block',
    nonProductionOnly: !!managed.nonProductionOnly || prodLock === 'block',
    // What the user may not loosen: shown in Settings.
    lockedByCompany: managed.nonProductionOnly ? 'block' : managed.readOnlyProduction ? 'readonly' : '',
    prodLock,
  };
}

/** 'sbx' | 'dev' | 'prod' from the host alone (used until the Organization record is read). Pure. */
export function hostEnvKind(host = '') {
  return /sandbox|--/.test(host) ? 'sbx' : /\.develop\.|-dev-ed\./.test(host) ? 'dev' : 'prod';
}

// A changed lock or company policy applies at once, also in the background worker.
try {
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'managed' || c.prodLock) cached = null; });
} catch (e) { /* not in an extension page (tests) */ }

export async function getPolicy() {
  if (!cached) {
    let managed = {};
    let prodLock = 'off';
    try { managed = await chrome.storage.managed.get(MANAGED); } catch (e) { managed = {}; }
    try { prodLock = (await chrome.storage.local.get('prodLock')).prodLock || 'off'; } catch (e) { /* keep off */ }
    cached = mergePolicy(managed, LOCKS[prodLock] ? prodLock : 'off');
  }
  return cached;
}

/** Why SF DevKit may not work with this org at all, or ''. envKind: 'prod' | 'sbx' | 'dev' | '' (not known yet). Pure. */
export function orgBlockReason(policy, { orgId = '', envKind = '' } = {}) {
  if (policy.allowedOrgIds && policy.allowedOrgIds.length && !policy.allowedOrgIds.includes(String(orgId).slice(0, 15))) {
    return 'Blocked by your company policy: SF DevKit is only allowed in your company\'s approved Salesforce orgs, and this org is not one of them.';
  }
  if (policy.nonProductionOnly && envKind === 'prod') {
    return policy.lockedByCompany === 'block'
      ? 'Blocked by your company policy: SF DevKit works only in sandboxes and developer orgs, not in production.'
      : 'Production lock is on: SF DevKit works only in sandboxes and developer orgs. Turn it off in Settings (Ctrl+K → Production lock).';
  }
  return '';
}

// Metadata API calls that only read.
const READ_SOAP = /^<met:(retrieve|checkRetrieveStatus|listMetadata|describeMetadata|readMetadata|checkDeployStatus)>/;

/** Why a call is blocked by the read-only-production policy, or '' if allowed. Pure. */
export function writeBlockReason({ readOnlyProduction, isProduction, method = 'GET', path = '', soapBody, validateOnly }) {
  if (!readOnlyProduction || !isProduction) return '';
  const blocked = soapBody !== undefined
    ? !READ_SOAP.test(soapBody.trim())
    // Bulk API 2.0 query jobs (create / abort) and Data Cloud SQL queries only read data.
    : (method.toUpperCase() !== 'GET' && !validateOnly && !/\/jobs\/query(\/\w+)?\/?$|\/ssot\/query(-sql|v2)\/?$/.test(path)) || /\/executeAnonymous\b/i.test(path);
  return blocked ? 'Read-only in production: SF DevKit cannot change this org (company policy or your Production lock). Validation (check-only) deploys and all read tools still work.' : '';
}
