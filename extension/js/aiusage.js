// Agentforce / Einstein usage: tokens and estimated Einstein Requests per day, month, model, feature and user.
// Source: TenantSecurityAIGtwyUsage (API 65+), whose field names we read from describe instead of hard-coding.

/** Picks the fields to use from a describe. Pure. */
export function pickUsageFields(fields) {
  const names = fields.map((f) => f.name);
  // Data Cloud names look like prompt_tokens__c or PromptTokenCount__c: compare without __c, _ and case.
  const norm = (n) => n.replace(/__c$/i, '').replace(/_/g, '');
  const find = (re, not) => names.find((n) => re.test(norm(n)) && !(not && not.test(norm(n))));
  return {
    date: find(/^(Timestamp|RequestTimestamp|EventDate|CreatedDate|RequestDate|ssotCreatedDate)$/i) || find(/Timestamp|Date$/i, /LastModified|SystemModstamp/) || 'CreatedDate',
    prompt: find(/^Prompt(Token|Tokens|TokenCount)$/i),
    completion: find(/^(Completion|Response|Output)(Token|Tokens|TokenCount)$/i),
    total: find(/^(Prompt)?Total(Token|Tokens|TokenCount)$/i),
    model: find(/^(Model|ModelName|LlmModel|GatewayModel)$/i) || find(/Model/i, /Version|Id$/),
    feature: find(/^(Feature|FeatureName|AppType|App|Application|GenAiFeature|GenAiGatewayFeatureName)$/i) || find(/Feature/i),
    user: find(/^(UserId|User|ssotUserId)$/i) || find(/UserId$/i) || (names.includes('CreatedById') ? 'CreatedById' : undefined),
  };
}

const tokensOf = (r, f) => (f.total ? Number(r[f.total]) || 0 : 0) || (Number(r[f.prompt]) || 0) + (Number(r[f.completion]) || 0);

/**
 * Einstein Requests for one call before the model's usage multiplier: tokens / 2,000 rounded up (the rate card's
 * "API call size factor"). The Digital Wallet stays the real bill.
 */
export const sizeFactor = (tokens) => Math.max(1, Math.ceil((tokens || 0) / 2000));

/** Rows -> totals by day, month, model, feature and user. Pure. now: ms, for "today" and "this month". */
export function summarizeUsage(rows, f, now = Date.now()) {
  const day = (d) => String(d || '').slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const add = (map, k, t) => { const o = map.get(k) || { key: k, calls: 0, tokens: 0, requests: 0 }; o.calls++; o.tokens += t; o.requests += sizeFactor(t); map.set(k, o); };
  const byDay = new Map(); const byMonth = new Map(); const byModel = new Map(); const byFeature = new Map(); const byUser = new Map();
  const tot = { calls: 0, tokens: 0, requests: 0, todayCalls: 0, todayTokens: 0, todayRequests: 0, monthCalls: 0, monthTokens: 0, monthRequests: 0 };
  for (const r of rows) {
    const t = tokensOf(r, f); const d = day(r[f.date]); const q = sizeFactor(t);
    add(byDay, d, t); add(byMonth, d.slice(0, 7), t);
    add(byModel, (f.model && r[f.model]) || '(unknown)', t);
    add(byFeature, (f.feature && r[f.feature]) || '(unknown)', t);
    add(byUser, r[f.user] || '(unknown)', t);
    tot.calls++; tot.tokens += t; tot.requests += q;
    if (d === today) { tot.todayCalls++; tot.todayTokens += t; tot.todayRequests += q; }
    if (d.slice(0, 7) === month) { tot.monthCalls++; tot.monthTokens += t; tot.monthRequests += q; }
  }
  const sorted = (m, by = 'tokens') => [...m.values()].sort((a, b) => b[by] - a[by]);
  return { tot, byDay: [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key)), byMonth: [...byMonth.values()].sort((a, b) => b.key.localeCompare(a.key)),
    byModel: sorted(byModel), byFeature: sorted(byFeature), byUser: sorted(byUser) };
}

/** Last n days as [{key, tokens, calls, requests}] with zero days filled in. Pure. */
export function lastDays(byDay, n, now = Date.now()) {
  const m = new Map(byDay.map((d) => [d.key, d]));
  return Array.from({ length: n }, (_, i) => {
    const k = new Date(now - (n - 1 - i) * 864e5).toISOString().slice(0, 10);
    return m.get(k) || { key: k, calls: 0, tokens: 0, requests: 0 };
  });
}

/** SF DevKit's own calls to the org's AI, counted on this computer: { 'YYYY-MM-DD': {calls, chars} }. */
export function bumpLocal(log, chars, now = Date.now()) {
  const k = new Date(now).toISOString().slice(0, 10);
  const o = { ...(log || {}) };
  o[k] = { calls: (o[k]?.calls || 0) + 1, chars: (o[k]?.chars || 0) + chars };
  const keep = Object.keys(o).sort().slice(-400); // about 13 months
  return Object.fromEntries(keep.map((x) => [x, o[x]]));
}

// Data Cloud (Data 360) tables with Einstein gateway usage, newest model first.
export const DC_TABLES = ['AiAgentGenerativeAiUsage_std__dlm', 'GenAiGatewayRequest_std__dlm', 'GenAIGatewayRequest__dlm'];

/** A Data Cloud SQL answer (query-sql: arrays + metadata list; queryv2: objects or arrays + metadata map) -> {cols, rows}. Pure. */
export function dcRows(j) {
  const md = j.metadata || [];
  const cols = Array.isArray(md) ? md.map((m) => m.name) : Object.entries(md).sort((a, b) => (a[1].placeInOrder ?? 0) - (b[1].placeInOrder ?? 0)).map(([k]) => k);
  const data = j.data || [];
  const rows = data.map((r) => (Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i]])) : r));
  return { cols: cols.length ? cols : Object.keys(rows[0] || {}), rows };
}
