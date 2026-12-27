// "This org's Agentforce": the org's own LLM through Salesforce's Models API (aiplatform namespace) and the
// Einstein Trust Layer, called from anonymous Apex with the user's session. No API key; uses the org's Einstein requests.
// The REST Models API needs a JWT from an External Client App, so Apex is the only route with just the session.

export const ORG_MODELS = [
  ['sfdc_ai__DefaultGPT41', 'GPT-4.1 (widely available)'],
  ['sfdc_ai__DefaultBedrockAnthropicClaude55Sonnet', 'Claude Sonnet 5.5 (Bedrock)'],
  ['sfdc_ai__DefaultGPT5', 'GPT-5'],
  ['sfdc_ai__DefaultVertexAIGemini35Flash', 'Gemini 3.5 Flash'],
  ['sfdc_ai__DefaultGPT4OmniMini', 'GPT-4o mini (fastest)'],
];

const b64 = (s) => { const u = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(bin); };
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

/** Anonymous Apex that asks the org's model and writes "AI_OK:<base64 text>" or "AI_ERR:<message>" to the debug log. */
export function orgAiApex(model, prompt) {
  // Custom (BYO) models can have other names, but always only letters, digits and underscores.
  if (!/^\w{1,120}$/.test(model)) throw new Error('Model API name can only have letters, numbers and _ (e.g. sfdc_ai__DefaultGPT41).');
  return `String p = EncodingUtil.base64Decode('${b64(prompt)}').toString();
aiplatform.ModelsAPI.createGenerations_Request req = new aiplatform.ModelsAPI.createGenerations_Request();
req.modelName = '${model}';
aiplatform.ModelsAPI_GenerationRequest body = new aiplatform.ModelsAPI_GenerationRequest();
body.prompt = p;
req.body = body;
String out;
try {
  aiplatform.ModelsAPI.createGenerations_Response res = new aiplatform.ModelsAPI().createGenerations(req);
  // In pieces: Salesforce cuts long debug lines, so one long line can come back broken.
  String b = EncodingUtil.base64Encode(Blob.valueOf(res.Code200.generation.generatedText));
  Integer n = 0;
  for (Integer i = 0; i < b.length(); i += 2000) { System.debug(LoggingLevel.ERROR, 'AI_CH:' + n + ':' + b.substring(i, Math.min(i + 2000, b.length()))); n++; }
  out = 'AI_END:' + n;
} catch (Exception e) { out = 'AI_ERR:' + e.getMessage().replace('\\n', ' '); }
System.debug(LoggingLevel.ERROR, out);`;
}

const NOT_ON = 'This org cannot use its own AI: Einstein Generative AI / Agentforce is not turned on here, or your user lacks the permission for it. Turn it on in Setup → Einstein Setup.';

/** executeAnonymousWithLog result -> the model's text, or throws a clear error. */
export function orgAiResult(r) {
  if (!r.compiled) {
    if (/aiplatform|Invalid type|ModelsAPI/i.test(r.compileProblem)) throw new Error(NOT_ON);
    if (/too large|too long|maximum/i.test(r.compileProblem)) throw new Error('This request is too long for the org\'s AI (anonymous Apex size limit). Ask about a smaller piece of code.');
    throw new Error(`Salesforce could not run the AI request: ${r.compileProblem}`);
  }
  // Only real debug output: the log also repeats the Apex source ("Execute Anonymous: …"), which holds the same markers.
  const log = (r.debugLog || '').split(/\r?\n/).filter((l) => /\|USER_DEBUG\|/.test(l)).join('\n');
  const err = /AI_ERR:([^\r\n]*)/.exec(log);
  if (err) {
    if (/permission|not enabled|not available|license|not authorized/i.test(err[1])) throw new Error(`${NOT_ON}\n\nSalesforce said: ${err[1]}`);
    throw new Error(`The org's AI returned an error: ${err[1]}`);
  }
  const end = /AI_END:(\d+)/.exec(log);
  if (!end) throw new Error(r.exceptionMessage || 'The org\'s AI gave no answer (no debug output came back).');
  const parts = new Map([...log.matchAll(/AI_CH:(\d+):([A-Za-z0-9+/=]*)/g)].map((m) => [Number(m[1]), m[2]]));
  const n = Number(end[1]);
  if (parts.size !== n) throw new Error(`The org's AI answer came back incomplete (${parts.size} of ${n} pieces). Try again, or ask for a shorter answer.`);
  return unb64(Array.from({ length: n }, (_, i) => parts.get(i)).join(''));
}

/** Compile-only probe (costs no Einstein request): does this org have the Models API? */
export const ORG_AI_PROBE = 'aiplatform.ModelsAPI m; System.debug(LoggingLevel.ERROR, \'AI_PROBE\');';

export async function orgAiAvailable(conn) {
  const r = await conn.executeAnonymousWithLog(ORG_AI_PROBE);
  return r.compiled ? { ok: true } : { ok: false, why: NOT_ON };
}

export async function orgAsk(conn, model, system, prompt) {
  return orgAiResult(await conn.executeAnonymousWithLog(orgAiApex(model, `${system}\n\n${prompt}`)));
}
