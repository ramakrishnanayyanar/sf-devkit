// Security helpers shared by the Salesforce connection and background worker.
// Salesforce API requests must remain on the selected org origin.
export function isSalesforceApiHost(value) {
  const host = String(value || '').toLowerCase().replace(/\.$/, '');
  return /^(?:[a-z0-9-]+\.)*my\.salesforce\.com$/.test(host)
    || /^[a-z]{2,4}\d+(-s)?\.salesforce\.com$/.test(host);
}

export function resolveSalesforceUrl(baseUrl, path) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || !isSalesforceApiHost(base.hostname)) {
    throw new Error('Blocked request: invalid Salesforce API host.');
  }
  const target = new URL(String(path || ''), base);
  if (target.protocol !== 'https:' || target.origin !== base.origin
      || target.username || target.password) {
    throw new Error('Blocked request: Salesforce session credentials may only be sent to the selected org.');
  }
  return target.href;
}

export function isValidValidationId(value) {
  return /^[a-f0-9]{15}(?:[a-f0-9]{3})?$/i.test(String(value || ''));
}

const SECRET_PATTERNS = [
  [/\b00D\w{12,15}![\w.]{20,}/, 'a Salesforce session id'],
  [/\bsk-(ant-)?[\w-]{20,}/, 'an API key'],
  [/\bAIza[\w-]{30,}/, 'a Google API key'],
  [/\bBearer\s+[\w.!-]{20,}/i, 'a bearer token'],
  [/\b(password|passwd|pwd)\s*[:=]\s*\S+/i, 'a password'],
];
export function detectSecrets(value) {
  const text = String(value || '');
  return SECRET_PATTERNS.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
}
