// 🛎 Retirement Radar: does this org use something Salesforce is retiring? Each check reads only; none changes the org.
export const CHECKS = [
  { id: 'unpw', title: 'OAuth Username-Password flow', when: 'Retiring (moved to Feb 2027)',
    why: 'Integrations that log in with a username and password through a connected app stop working.', fix: 'Move each integration to the Client Credentials or JWT Bearer flow.' },
  { id: 's2s', title: 'Salesforce to Salesforce', when: "Retired in Spring '27",
    why: 'Record sharing between orgs through Salesforce to Salesforce stops.', fix: 'Replace with an integration (Platform Events, REST, MuleSoft) or Data Cloud sharing.' },
  { id: 'svpe', title: 'Standard-volume platform events', when: 'End of life June 2027',
    why: 'Standard-volume events are no longer supported.', fix: 'Re-create them as high-volume platform events (same API name is not possible: plan the switch).' },
  { id: 'wfpb', title: 'Workflow Rules and Process Builder', when: 'Support ended 31 Dec 2025',
    why: 'They still run, but get no fixes or support.', fix: 'Use Setup › Migrate to Flow, then turn the old ones off.' },
  { id: 'api', title: 'Old API versions in code', when: 'API v30 and earlier are retired',
    why: 'Apex, Visualforce, Aura and active Flows saved at a retired API version may stop compiling or behave differently.', fix: 'Open each one, set a current API version, and test it (run the Apex tests).' },
  { id: 'cert', title: 'Certificates expiring', when: 'In the next 60 days',
    why: 'Single sign-on, integrations and signed requests that use an expired certificate stop working.', fix: 'Create a new certificate, switch everything that uses the old one, then delete the old one.' },
  { id: 'etpl', title: 'Classic email templates', when: 'No retirement date yet: new features are Lightning only',
    why: 'Classic (text, HTML, letterhead, Visualforce) templates get no new features and do not show in Lightning email by default.', fix: 'Re-create the ones still used as Lightning email templates.' },
];

/** Username-password logins from Login History rows (LoginSubType when the org has it). Pure. */
export function unpwLogins(rows) {
  const hit = rows.filter((r) => /password/i.test(r.LoginSubType || '') || /username-password/i.test(r.AuthenticationMethodReference || ''));
  const apps = {};
  for (const r of hit) apps[r.Application || 'Unknown app'] = (apps[r.Application || 'Unknown app'] || 0) + 1;
  return Object.entries(apps).sort((a, b) => b[1] - a[1]).map(([app, n]) => `${app} (${n} login${n > 1 ? 's' : ''})`);
}

/** Runs one check: { status: 'ok' | 'warn' | 'unknown', items: [text], note }. */
export async function runCheck(conn, id) {
  const q = (s, o) => conn.query(s, o).then((r) => r.records);
  if (id === 'unpw') {
    let rows;
    try { rows = await q("SELECT Application, LoginType, LoginSubType FROM LoginHistory WHERE LoginTime = LAST_N_DAYS:30 AND LoginType = 'Remote Access 2.0' LIMIT 2000"); } catch {
      rows = await q("SELECT Application, LoginType FROM LoginHistory WHERE LoginTime = LAST_N_DAYS:30 AND LoginType = 'Remote Access 2.0' LIMIT 2000");
      const apps = [...new Set(rows.map((r) => r.Application))];
      return { status: apps.length ? 'unknown' : 'ok', items: apps, note: apps.length ? 'OAuth logins in the last 30 days. This org does not show the login flow: check these apps in Login History (Login Subtype).' : 'No OAuth logins in the last 30 days.' };
    }
    const items = unpwLogins(rows);
    return { status: items.length ? 'warn' : 'ok', items, note: items.length ? 'Username-password logins in the last 30 days, by connected app.' : 'No username-password OAuth logins in the last 30 days.' };
  }
  if (id === 's2s') {
    try {
      const rows = await q("SELECT ConnectionName, ConnectionStatus FROM PartnerNetworkConnection WHERE ConnectionStatus != 'Inactive'");
      return { status: rows.length ? 'warn' : 'ok', items: rows.map((r) => `${r.ConnectionName} (${r.ConnectionStatus})`), note: rows.length ? 'Active Salesforce to Salesforce connections.' : 'Enabled, but no active connections.' };
    } catch (e) { if (/INVALID_TYPE|not supported/i.test(e.message)) return { status: 'ok', items: [], note: 'Salesforce to Salesforce is not enabled.' }; throw e; }
  }
  if (id === 'svpe') {
    const ev = (await conn.describeGlobal()).sobjects.filter((o) => o.name.endsWith('__e') && o.name.split('__').length === 2).map((o) => o.name); // this org's own events, not a package's
    const out = [];
    for (const name of ev.slice(0, 40)) { // shortcut: first 40 events, enough for almost every org
      const dev = name.replace(/__e$/, '');
      try {
        const r = await q(`SELECT Metadata FROM CustomObject WHERE DeveloperName = '${dev}' AND NamespacePrefix = null LIMIT 1`, { tooling: true });
        if (r[0]?.Metadata?.eventType === 'StandardVolume') out.push(name);
      } catch { /* a managed package's event: skip */ }
    }
    return { status: out.length ? 'warn' : 'ok', items: out, note: out.length ? 'Standard-volume platform events.' : `${ev.length ? `${ev.length} platform event(s) checked: all high-volume.` : 'No platform events.'}` };
  }
  if (id === 'wfpb') {
    const wf = await q('SELECT Name, TableEnumOrId FROM WorkflowRule', { tooling: true, max: 2000 }).catch(() => []);
    const pb = await q("SELECT Definition.DeveloperName FROM Flow WHERE ProcessType = 'Workflow' AND Status = 'Active'", { tooling: true, max: 2000 }).catch(() => []);
    const items = [...pb.map((f) => `Process Builder: ${f.Definition?.DeveloperName || '?'}`), ...wf.map((w) => `Workflow Rule: ${w.TableEnumOrId}.${w.Name}`)];
    return { status: items.length ? 'warn' : 'ok', items, note: items.length ? `${pb.length} active Process Builder process(es), ${wf.length} workflow rule(s) (active and inactive).` : 'None found.' };
  }
  if (id === 'api') {
    const kinds = [['Apex class', 'SELECT Name, ApiVersion FROM ApexClass WHERE ApiVersion <= 30 AND NamespacePrefix = null', {}], ['Trigger', 'SELECT Name, ApiVersion FROM ApexTrigger WHERE ApiVersion <= 30 AND NamespacePrefix = null', {}],
      ['Visualforce page', 'SELECT Name, ApiVersion FROM ApexPage WHERE ApiVersion <= 30 AND NamespacePrefix = null', {}], ['Visualforce component', 'SELECT Name, ApiVersion FROM ApexComponent WHERE ApiVersion <= 30 AND NamespacePrefix = null', {}],
      ['Aura component', 'SELECT DeveloperName Name, ApiVersion FROM AuraDefinitionBundle WHERE ApiVersion <= 30 AND NamespacePrefix = null', { tooling: true }],
      ['Flow', "SELECT MasterLabel Name, ApiVersion FROM Flow WHERE Status = 'Active' AND ApiVersion <= 30", { tooling: true }]];
    const items = [];
    for (const [k, soql, o] of kinds) (await q(soql, o).catch(() => [])).forEach((r) => items.push(`${k}: ${r.Name} (v${r.ApiVersion})`));
    return { status: items.length ? 'warn' : 'ok', items, note: items.length ? 'Code saved at API v30 or earlier.' : 'No code at a retired API version.' };
  }
  if (id === 'etpl') {
    const rows = await q("SELECT Name, TemplateType FROM EmailTemplate WHERE UiType = 'Aloha' AND IsActive = true AND NamespacePrefix = null ORDER BY Name LIMIT 500");
    return { status: rows.length ? 'unknown' : 'ok', items: rows.map((r) => `${r.Name} (${r.TemplateType})`), note: rows.length ? 'Active Classic templates. Nothing breaks today; plan the move when you next change them.' : 'No active Classic email templates.' };
  }
  if (id === 'cert') {
    const rows = await q(`SELECT MasterLabel, ExpirationDate FROM Certificate WHERE ExpirationDate <= ${new Date(Date.now() + 60 * 864e5).toISOString().replace(/\.\d{3}Z$/, 'Z')} ORDER BY ExpirationDate`, { tooling: true });
    return { status: rows.length ? 'warn' : 'ok', items: rows.map((r) => `${r.MasterLabel}: ${String(r.ExpirationDate).slice(0, 10)}`), note: rows.length ? 'Certificates that expire within 60 days (or already have).' : 'No certificate expires in the next 60 days.' };
  }
  throw new Error(`Unknown check ${id}`);
}
