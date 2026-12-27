// Agentforce tester: inventory of agents/topics/actions/prompt templates, prompt template runs
// (resolve only, or with the LLM), and direct tests of invocable actions (Flow / Apex) that agents call.

export const AI_TYPES = [
  ['Bot', 'Agents'], ['GenAiPlannerBundle', 'Agent planners'], ['GenAiPlugin', 'Topics'], ['GenAiFunction', 'Actions'], ['GenAiPromptTemplate', 'Prompt templates'],
];

/** {type: [{fullName, lastModifiedDate, lastModifiedByName}]}; types the org doesn't have are skipped. */
export async function inventory(conn) {
  const out = {};
  for (const [type] of AI_TYPES) {
    try { out[type] = (await conn.listMetadataQueries([{ type }])).sort((a, b) => a.fullName.localeCompare(b.fullName)); } catch (e) { out[type] = null; }
  }
  return out;
}

/** Turns [{name, value, kind}] rows into the Connect API valueMap. Object inputs (or text that looks like an Id) become {id}. */
export function valueMap(rows) {
  const m = {};
  for (const r of rows) {
    const name = String(r.name || '').trim();
    if (!name) continue;
    const v = String(r.value ?? '').trim();
    if (!v && r.kind === 'sobject') continue;
    const key = /^Input:/.test(name) ? name : `Input:${name}`;
    const looksId = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(v) && /\d/.test(v);
    m[key] = { value: r.kind === 'sobject' || (r.kind !== 'text' && looksId) ? { id: v } : v };
  }
  return m;
}

/** Element tree -> plain object (repeated children become arrays). Keeps the parser below testable without a DOM. */
export function xmlToObj(node) {
  const kids = Array.from(node.children || []);
  if (!kids.length) return (node.textContent || '').trim();
  const o = {};
  for (const k of kids) { const v = xmlToObj(k); const n = k.localName; o[n] = n in o ? [].concat(o[n], v) : v; }
  return o;
}
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Pure: a GenAiPromptTemplate (as a plain object) -> what Prompt Builder shows. Inputs come from the active version
 *  (templateVersions/inputs); if it lists none, from the {!$Input:Name} references in the template text. */
export function parseTemplate(t) {
  const versions = arr(t.templateVersions);
  const v = versions.find((x) => x.versionIdentifier && x.versionIdentifier === t.activeVersionIdentifier)
    || versions.find((x) => /publish/i.test(x.status || '')) || versions[versions.length - 1] || {};
  const inputs = [];
  const seen = new Set();
  const add = (apiName, label, definition, required) => {
    let name = String(apiName || '').replace(/^Input:/, '');
    const def = String(definition || '');
    const sobject = (def.match(/^SOBJECT:\/\/(\w+)/i) || [])[1] || '';
    // Record-based templates (field completion, record summary…) name their record input "RelatedEntity",
    // "objectToSummarize" and so on, but the generations API expects it under the object's API name:
    // Input:Warranty_Case__c.
    if (t.relatedEntity && (sobject === t.relatedEntity || /^RelatedEntity$/i.test(name))) name = t.relatedEntity;
    if (!name || seen.has(name)) return;
    seen.add(name);
    const prim = (def.match(/^primitive:\/\/(\w+)/i) || [])[1] || '';
    inputs.push({ name, label: label || name, sobject, type: sobject ? `Object: ${sobject}` : prim || (def ? def.replace(/^[a-z]+:\/\//i, '') : 'Text'), required: String(required) === 'true' });
  };
  for (const i of arr(v.inputs)) add(i.apiName || i.referenceName, i.masterLabel, i.definition, i.required);
  for (const i of arr(t.templateInputs)) add(i.referenceName || i.inputName, i.referenceNameForDisplay, i.definition || (i.dataType ? `primitive://${i.dataType}` : ''), i.required);
  const content = String(v.content || '');
  if (!inputs.length) for (const m of content.matchAll(/\{!\s*\$Input:(\w+)/g)) add(m[1], m[1], t.relatedEntity && m[1] === t.relatedEntity ? `SOBJECT://${t.relatedEntity}` : '', true);
  return {
    label: t.masterLabel || t.developerName || '', type: String(t.type || '').replace(/^einstein_gpt__/, ''), relatedEntity: t.relatedEntity || '',
    status: v.status || '', model: v.primaryModel || '', content, inputs,
  };
}

/** Reads a prompt template and its inputs, like Prompt Builder shows them. */
export async function promptTemplate(conn, name) {
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const doc = await conn.soap(`<met:readMetadata><met:type>GenAiPromptTemplate</met:type><met:fullNames>${esc(name)}</met:fullNames></met:readMetadata>`);
  const rec = Array.from(doc.getElementsByTagName('records'))[0];
  if (!rec || !Array.from(rec.children).length) throw new Error(`Prompt template ${name} was not found (use its API name).`);
  return parseTemplate(xmlToObj(rec));
}

/** Back-compat: just the inputs. */
export async function promptInputs(conn, name) { return (await promptTemplate(conn, name)).inputs; }

/** Runs a prompt template. preview=true only resolves the prompt (no LLM call). */
export async function runPromptTemplate(conn, name, rows, { preview = false } = {}) {
  const t0 = Date.now();
  const res = await conn.rest(`/einstein/prompt-templates/${encodeURIComponent(name)}/generations`, {
    method: 'POST',
    body: { isPreview: !!preview, inputParams: { valueMap: valueMap(rows) }, additionalConfig: { applicationName: 'PromptTemplateGenerationsInvocable', numGenerations: 1 } },
  });
  return { ms: Date.now() - t0, prompt: res.prompt || '', generations: (res.generations || []).map((g) => g.text || ''), safety: res.generations && res.generations[0] && res.generations[0].safetyScoreRepresentation, raw: res };
}

/** Invocable actions an agent can use: [{kind:'flow'|'apex', name, label}] */
export async function listActions(conn) {
  const out = [];
  for (const kind of ['flow', 'apex']) {
    try {
      const r = await conn.rest(`/actions/custom/${kind}`);
      for (const a of r.actions || []) out.push({ kind, name: a.name, label: a.label || a.name });
    } catch (e) { /* not available */ }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

export async function describeAction(conn, a) {
  const d = await conn.rest(`/actions/custom/${a.kind}/${encodeURIComponent(a.name)}`);
  return { label: d.label, description: d.description, inputs: d.inputs || [], outputs: d.outputs || [] };
}

/** Converts form text to the input type of an action parameter. */
export function actionValue(text, param) {
  const t = String(text ?? '').trim();
  if (t === '') return undefined;
  const type = String(param.type || '').toUpperCase();
  if (type === 'BOOLEAN') return /^(true|yes|1)$/i.test(t);
  if (['INTEGER', 'LONG'].includes(type)) return parseInt(t, 10);
  if (['DOUBLE', 'CURRENCY', 'PERCENT', 'NUMBER'].includes(type)) return Number(t);
  if (/^\s*[[{]/.test(t)) { try { return JSON.parse(t); } catch (e) { /* plain text */ } }
  return t;
}

/** A record for an SObject input: its fields (no nulls, no address / location objects), typed for the action. Pure. */
export function recordInput(rec, type) {
  const out = { attributes: { type } };
  for (const [k, v] of Object.entries(rec || {})) if (k !== 'attributes' && v !== null && typeof v !== 'object') out[k] = v;
  return out;
}
export async function runAction(conn, a, inputs) {
  const t0 = Date.now();
  const res = await conn.rest(`/actions/custom/${a.kind}/${encodeURIComponent(a.name)}`, { method: 'POST', body: { inputs: [inputs] } });
  const r = (res || [])[0] || {};
  return { ms: Date.now() - t0, ok: !!r.isSuccess, outputs: r.outputValues || {}, errors: (r.errors || []).map((e) => `${e.statusCode || ''} ${e.message || ''}`.trim()) };
}

// ---------- Talking to an agent ----------
// Every active agent is an invocable action "generateAiAgentResponse/<agent API name>" (Spring '25+), callable with the
// user's own session: no connected app or JWT needed, unlike the Agent API.
export async function listAgents(conn) {
  const r = await conn.rest('/actions/custom/generateAiAgentResponse');
  return (r.actions || []).map((a) => ({ name: a.name, label: a.label || a.name })).sort((a, b) => a.label.localeCompare(b.label));
}

/** The agent's answer as text: plain text, or JSON with value / message / text (shapes seen from the action). Pure. */
export function agentText(v) {
  if (v == null) return '';
  if (typeof v !== 'string') return agentText(v.value ?? v.message ?? v.text ?? JSON.stringify(v));
  const s = v.trim();
  if (/^[[{]/.test(s)) {
    try {
      const j = JSON.parse(s);
      const parts = (Array.isArray(j) ? j : [j]).map((x) => (typeof x === 'string' ? x : x.value ?? x.message ?? x.text ?? '')).filter(Boolean);
      if (parts.length) return parts.join('\n\n');
    } catch { /* plain text that starts with a bracket */ }
  }
  return v;
}

export async function askAgent(conn, agent, userMessage, sessionId = '') {
  const t0 = Date.now();
  const res = await conn.rest(`/actions/custom/generateAiAgentResponse/${encodeURIComponent(agent)}`, { method: 'POST', body: { inputs: [{ userMessage, ...(sessionId ? { sessionId } : {}) }] } });
  const r = (res || [])[0] || {};
  const o = r.outputValues || {};
  if (!r.isSuccess) throw new Error((r.errors || []).map((e) => e.message || e.statusCode).join('; ') || 'The agent did not answer.');
  return { ms: Date.now() - t0, text: agentText(o.agentResponse ?? o.response ?? o.output), sessionId: o.sessionId || sessionId, raw: o };
}

/**
 * Test cases, one per line: "question | must contain ; another | !must not contain". Lines starting with # are skipped.
 * Checks are case-insensitive. Pure.
 */
export function parseTests(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [q, ...rest] = l.split('|');
    const checks = rest.join('|').split(';').map((x) => x.trim()).filter(Boolean);
    return { q: q.trim(), want: checks.filter((c) => !c.startsWith('!')), avoid: checks.filter((c) => c.startsWith('!')).map((c) => c.slice(1).trim()).filter(Boolean) };
  }).filter((t) => t.q);
}
export function checkAnswer(text, t) {
  const low = String(text || '').toLowerCase();
  const missing = t.want.filter((w) => !low.includes(w.toLowerCase()));
  const found = t.avoid.filter((w) => low.includes(w.toLowerCase()));
  return { pass: !missing.length && !found.length, missing, found };
}
