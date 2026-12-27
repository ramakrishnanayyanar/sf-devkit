// 📧 Template & Callout Tester: anonymous Apex that renders an email template or calls a Named Credential,
// and sends the result back as base64 pieces in the debug log (read with readPieces).
import { piecesApex, apexStr } from './flowdebug.js';

const idOrNull = (id) => (id ? apexStr(id) : 'null');
const isId = (id) => !id || /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(id);

/** Renders a stored email template for a recipient (who) and a related record (what). Nothing is sent. */
export function templateApex(templateId, whoId, whatId) {
  if (!isId(templateId) || !templateId) throw new Error('Pick a template.');
  if (!isId(whoId) || !isId(whatId)) throw new Error('Record Ids must be 15 or 18 characters.');
  return `Messaging.SingleEmailMessage m = Messaging.renderStoredEmailTemplate(${apexStr(templateId)}, ${idOrNull(whoId)}, ${idOrNull(whatId)});
Map<String, Object> tOut = new Map<String, Object>{ 'subject' => m.getSubject(), 'html' => m.getHtmlBody(), 'text' => m.getPlainTextBody() };
${piecesApex('TPL_OUT', 'JSON.serialize(tOut)')}`;
}

/** One HTTP callout through a Named Credential (callout:Name/path). headers: [[name, value]]. */
export function calloutApex(name, { method = 'GET', path = '', headers = [], body = '' } = {}) {
  if (!/^\w+$/.test(name || '')) throw new Error('Pick a Named Credential.');
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(method)) throw new Error('Unknown HTTP method.');
  const p = String(path || '').trim();
  if (p && !p.startsWith('/') && !p.startsWith('?')) throw new Error('The path starts with / (or ? for a query).');
  return `HttpRequest req = new HttpRequest();
req.setEndpoint(${apexStr(`callout:${name}${p}`)});
req.setMethod(${apexStr(method)});
req.setTimeout(60000);
${headers.filter(([k]) => /^[\w-]+$/.test(k)).map(([k, v]) => `req.setHeader(${apexStr(k)}, ${apexStr(v)});`).join('\n')}
${body && !/^(GET|HEAD)$/.test(method) ? `req.setBody(${apexStr(body)});` : ''}
Long t0 = System.currentTimeMillis();
HttpResponse res = new Http().send(req);
Map<String, Object> cOut = new Map<String, Object>{ 'status' => res.getStatus(), 'code' => res.getStatusCode(), 'ms' => System.currentTimeMillis() - t0, 'body' => res.getBody() == null ? '' : res.getBody().left(200000) };
Map<String, String> hs = new Map<String, String>(); for (String k : res.getHeaderKeys()) { if (k != null) hs.put(k, res.getHeader(k)); } cOut.put('headers', hs);
${piecesApex('CALL_OUT', 'JSON.serialize(cOut)')}`;
}
