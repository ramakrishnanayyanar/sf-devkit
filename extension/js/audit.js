// Setup Audit Trail: query building, risk tagging and summaries. Pure, so it can be tested.

const lit = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

// Setup areas where a change can open access or break security. Matched on Section and the change text.
export const RISK = [
  { tag: 'Access', re: /profile|permission set|permission set group|role|sharing|public group|queue|organization-wide|field-level|object permission/i },
  { tag: 'Security', re: /password|session|login ip|ip range|network access|certificate|single sign-on|sso|identity|auth\. provider|connected app|named credential|remote site|cors|csp|trusted url|mfa|multi-factor|health check/i },
  { tag: 'Users', re: /manage users|freeze|frozen|deactivat|activated user|reset password|changed .*email|login as|grant(ed)? login access/i },
  { tag: 'Code', re: /apex|trigger|visualforce|lightning component|aura|lwc|flow|process builder|workflow|validation rule|static resource/i },
  { tag: 'Data', re: /field|custom object|picklist|record type|page layout|lookup|delete/i },
];

/** Risk tags for one audit row. Pure. */
export function riskTags(row) {
  const text = `${row.section || ''} ${row.display || ''}`;
  return RISK.filter((r) => r.re.test(text)).map((r) => r.tag);
}

/** SOQL for the chosen filters. from/to are ISO datetimes; days is used when no range is given. Pure. */
export function auditSoql({ days = 7, from = '', to = '', userId = '', section = '', delegatedOnly = false, limit = 2000 } = {}) {
  const where = [];
  if (from || to) {
    if (from) where.push(`CreatedDate >= ${isoLit(from)}`);
    if (to) where.push(`CreatedDate <= ${isoLit(to)}`);
  } else where.push(`CreatedDate = LAST_N_DAYS:${Math.max(1, Math.min(180, parseInt(days, 10) || 7))}`);
  if (userId) {
    if (!ID.test(userId)) throw new Error('Bad user Id.');
    where.push(`CreatedById = '${userId}'`);
  }
  if (section) where.push(`Section = '${lit(section)}'`);
  if (delegatedOnly) where.push('DelegateUser != null');
  return `SELECT Id, CreatedDate, CreatedById, CreatedBy.Name, Action, Section, Display, DelegateUser FROM SetupAuditTrail WHERE ${where.join(' AND ')} ORDER BY CreatedDate DESC LIMIT ${limit}`;
}

function isoLit(v) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad date: ${v}`);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z'); // SOQL datetime literal, no quotes, no milliseconds
}

/** Counts per user, per section and per day, plus totals. Pure. */
export function summarize(rows) {
  const count = (key) => {
    const m = new Map();
    for (const r of rows) { const k = key(r); if (k) m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  return {
    total: rows.length,
    users: count((r) => r.user),
    sections: count((r) => r.section),
    days: count((r) => String(r.date || '').slice(0, 10)).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    risky: rows.filter((r) => r.risk.some((t) => t === 'Access' || t === 'Security' || t === 'Users')).length,
    delegated: rows.filter((r) => r.delegate).length,
  };
}

/**
 * Access changes from audit rows: who gained or lost what (permission sets, groups, profiles, roles, licences,
 * and permissions inside a permission set or profile). [{date, by, direction: 'gained'|'lost'|'changed', what, text}]. Pure.
 */
export function accessChanges(rows) {
  const ACCESS = /permission ?set|permset|profile|role|license|licence|public group|queue|sharing|manage users|login as|modify all|view all/i;
  return rows.filter((r) => ACCESS.test(`${r.section} ${r.action} ${r.display}`)).map((r) => {
    const t = `${r.action} ${r.display}`;
    const direction = /unassign|removed|revoked|disabled|deactivat|frozen|deleted|from .*true to false/i.test(t) ? 'lost'
      : /assign|added|granted|enabled|activat|created|from .*false to true|changed profile/i.test(t) ? 'gained' : 'changed';
    const what = /permission set group/i.test(t) ? 'Permission set group' : /permission ?set|permset/i.test(t) ? 'Permission set' : /profile/i.test(t) ? 'Profile'
      : /role/i.test(t) ? 'Role' : /licen[cs]e/i.test(t) ? 'License' : /group|queue/i.test(t) ? 'Group / queue' : /sharing/i.test(r.section || t) ? 'Sharing' : 'User';
    return { date: r.date, by: r.user, direction, what, text: r.display || r.action };
  });
}
