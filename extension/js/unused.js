// Pure part of 🧹 Unused Code: components with no reference, with a note on why one may still be in use.

/** comps: [{type, id, name, body?}], refs: [{RefMetadataComponentId}] -> unused comps with a note. */
export function unusedOf(comps, refs) {
  const used = new Set(refs.map((r) => String(r.RefMetadataComponentId).slice(0, 15)));
  return comps.filter((c) => !used.has(String(c.id).slice(0, 15))).map((c) => ({ ...c, body: undefined, note: noteFor(c) }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

function noteFor(c) {
  const b = String(c.body || '');
  if (c.type !== 'ApexClass') return c.type === 'ApexPage' ? 'May be opened by URL or a button' : '';
  if (/@istest/i.test(b)) return 'Test class (runs by itself)';
  if (/@RestResource/i.test(b)) return 'REST resource (called from outside)';
  if (/\bimplements\s+[^{]*\b(Schedulable|Database\.Batchable|Queueable|Messaging\.InboundEmailHandler|Auth\.RegistrationHandler|Process\.Plugin)/i.test(b)) return 'Scheduled, batch, queueable or handler: may run without a caller';
  if (/\bwebservice\b|@InvocableMethod|@AuraEnabled/i.test(b)) return 'Callable from flows, LWC/Aura or web services: check before deleting';
  return '';
}
