// Salesforce connection layer. Uses the browser's existing Salesforce session
// (the "sid" cookie) so no password or OAuth setup is needed. Nothing is sent
// anywhere except directly to the user's own Salesforce org.
import { parseSplittable, fieldChunks, mergeRecord, expandFields } from './soqlsplit.js';
import { getPolicy, writeBlockReason, orgBlockReason, hostEnvKind } from './policy.js';
import { resolveSalesforceUrl } from './security.js';

export function xmlEsc(s) {
  return String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}
function tagText(node, name) {
  const el = node.getElementsByTagNameNS('*', name)[0];
  return el ? el.textContent : '';
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hostScore(h) {
  if (h.endsWith('.my.salesforce.com')) return 3;
  if (/^[a-z]{2,4}\d+(-s)?\.salesforce\.com$/.test(h)) return 2; // legacy instance URLs
  return 0;
}

/** Returns one session per logged-in org: [{orgId, host, sid}] */
export async function findSessions() {
  const cookies = await chrome.cookies.getAll({ name: 'sid' });
  const byOrg = new Map();
  for (const c of cookies) {
    const host = c.domain.replace(/^\./, '').toLowerCase();
    if (!c.value || !c.value.includes('!')) continue;
    const score = hostScore(host);
    if (!score) continue;
    const orgId = c.value.split('!')[0];
    const prev = byOrg.get(orgId);
    if (!prev || score > prev.score) byOrg.set(orgId, { orgId, host, sid: c.value, score });
  }
  return [...byOrg.values()].sort((a, b) => a.host.localeCompare(b.host));
}

/** Org Id for any Salesforce host (lightning, setup, vf ...) via its sid cookie. */
export async function orgIdForHost(host) {
  try {
    const c = await chrome.cookies.get({ url: `https://${host}/`, name: 'sid' });
    if (c && c.value && c.value.includes('!')) return c.value.split('!')[0];
  } catch (e) { /* ignore */ }
  return null;
}

/** Best-effort conversion of a lightning / setup / visualforce host to the API host. */
export function toApiHost(host) {
  return host
    .replace(/\.lightning\.force\.com$/i, '.my.salesforce.com')
    .replace(/\.my\.salesforce-setup\.com$/i, '.my.salesforce.com')
    .replace(/--c\.(sandbox\.|scratch\.|develop\.)?vf\.force\.com$/i, '.$1my.salesforce.com');
}

export function lightningHost(apiHost) {
  return apiHost.replace(/\.my\.salesforce\.com$/i, '.lightning.force.com');
}

/** Recent API calls made from this page (newest last, capped). Read by the API Statistics tab. */
export const apiLog = [];
const API_LOG_MAX = 500;
// ⚡ Describes kept between visits (IndexedDB, 30 minutes) so tools open faster on big orgs; ⟳ clears them.
export const DESCRIBE_TTL = 30 * 60 * 1000;
let descDb = null;
function describeDb() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  descDb ||= new Promise((res) => { const r = indexedDB.open('sfdk-describe', 1); r.onupgradeneeded = () => r.result.createObjectStore('d'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
  return descDb;
}
async function descGet(key) {
  const db = await describeDb(); if (!db) return null;
  return new Promise((res) => { const q = db.transaction('d').objectStore('d').get(key); q.onsuccess = () => res(q.result && Date.now() - q.result.t < DESCRIBE_TTL ? q.result.d : null); q.onerror = () => res(null); });
}
async function descPut(key, d) {
  const db = await describeDb(); if (!db) return;
  try { db.transaction('d', 'readwrite').objectStore('d').put({ t: Date.now(), d }, key); } catch { /* quota or closed: cache is optional */ }
}
/** Forget the kept describes (all orgs). */
export async function clearDescribeCache() {
  const db = await describeDb(); if (!db) return;
  await new Promise((res) => { const q = db.transaction('d', 'readwrite').objectStore('d').clear(); q.onsuccess = q.onerror = () => res(); });
}

export function recordCall(entry) {
  apiLog.push(entry);
  if (apiLog.length > API_LOG_MAX) apiLog.splice(0, apiLog.length - API_LOG_MAX);
}
/** Groups ids and long values so similar calls land in one row: /sobjects/Account/001xx… -> /sobjects/Account/:id. */
export function endpointOf(path) {
  return String(path).replace(/[?#].*$/, '').replace(/\/services\/data\/v[\d.]+/, '').replace(/\b[a-zA-Z0-9]{15,18}\b/g, ':id').slice(0, 160);
}

export class SFConnection {
  constructor({ host, sid, orgId }) {
    this.host = host;
    this.sid = sid;
    this.orgId = orgId;
    this.apiVersion = '60.0';
    this.user = null;
    this.org = null;
    this._global = null;
    this.globalData = null;
    this._toolingGlobal = null;
    this._describe = new Map();
  }

  get baseUrl() { return `https://${this.host}`; }
  /** 'prod' | 'sbx' | 'dev'. Developer Edition orgs report IsSandbox=false but are not production. */
  get envKind() {
    const o = this.org;
    if (o) return o.IsSandbox ? 'sbx' : /developer/i.test(o.OrganizationType || '') ? 'dev' : 'prod';
    return hostEnvKind(this.host);
  }
  get isProduction() { return this.envKind === 'prod'; }
  /** This org's own namespace (packaging orgs have one), or ''. */
  get namespace() { return (this.org && this.org.NamespacePrefix) || ''; }
  /** True for code from an installed managed package, not this org's own namespace. */
  isManaged(ns) { return !!ns && ns !== this.namespace; }
  get lightningUrl() { return `https://${lightningHost(this.host)}`; }
  recordUrl(id) { return `${this.baseUrl}/${id}`; }

  async guard(call) {
    const why = writeBlockReason({ ...(await getPolicy()), isProduction: this.isProduction, ...call });
    if (why) throw new Error(why);
  }

  async raw(path, opts = {}) {
    try { return await this.raw1(path, opts); } catch (e) {
      // 🔄 Session expired (logged in again, or a new session in another tab): take the org's current session and retry once.
      if (e.status !== 401 || opts._retried || !(await this.refreshSid())) throw e;
      return this.raw1(path, { ...opts, _retried: true });
    }
  }

  /** A newer session for this org from the browser's cookies; true when it changed. */
  async refreshSid() {
    try {
      const s = (await findSessions()).find((x) => (this.orgId && x.orgId === this.orgId) || toApiHost(x.host) === this.host);
      if (!s || s.sid === this.sid) return false;
      this.sid = s.sid; return true;
    } catch { return false; }
  }

  async raw1(path, { method = 'GET', body, text = false, accept, form, rawBody, blob, contentType, headers: extra, validateOnly, binary, withHeaders } = {}) {
    if (this.blocked) throw new Error(this.blocked);
    await this.guard({ method, path, validateOnly });
    const headers = { ...(extra || {}), Authorization: `Bearer ${this.sid}`, Accept: accept || (text ? '*/*' : 'application/json') };
    let payload;
    if (blob) { payload = blob; headers['Content-Type'] = contentType; } // pre-built body (e.g. multipart)
    else if (form) payload = form; // browser sets multipart boundary
    else if (rawBody !== undefined) { payload = rawBody; headers['Content-Type'] = 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    const url = resolveSalesforceUrl(this.baseUrl, path);
    let res;
    const t0 = performance.now();
    const entry = { at: Date.now(), host: this.host, method, endpoint: endpointOf(path), status: 0, ms: 0 };
    try {
      res = await fetch(url, { method, headers, credentials: 'omit', redirect: 'error', body: payload });
    } catch (e) {
      entry.ms = performance.now() - t0; recordCall(entry);
      throw new Error(`Network error talking to ${this.host}: ${e.message}`);
    }
    entry.status = res.status; entry.ms = performance.now() - t0; recordCall(entry);
    if (res.status === 204) return null;
    if (binary && res.ok) return new Uint8Array(await res.arrayBuffer()); // file downloads
    const txt = await res.text();
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      let code = '';
      try {
        const j = JSON.parse(txt);
        const e = Array.isArray(j) ? j[0] : j;
        // Invocable actions answer [{errors: [{statusCode, message}], isSuccess: false}]
        const inner = (e.errors || []).map((x) => [x.statusCode, x.message].filter(Boolean).join(': ')).filter(Boolean).join('; ');
        code = e.errorCode || (e.errors && e.errors[0] && e.errors[0].statusCode) || '';
        msg = e.message ? (e.errorCode ? `${e.errorCode}: ` : '') + e.message : inner || `${msg.trim()} - ${txt.slice(0, 300)}`;
      } catch (e) { if (txt) msg += ' - ' + txt.slice(0, 300); }
      if (res.status === 401) msg = 'Session expired or invalid. Open/refresh your Salesforce tab, then click ⟳ here. (' + msg + ')';
      const err = new Error(msg);
      err.status = res.status;
      err.code = code;
      throw err;
    }
    if (text) return withHeaders ? { text: txt, headers: res.headers } : txt;
    return txt ? JSON.parse(txt) : null;
  }

  rest(path, opts) { return this.raw(`/services/data/v${this.apiVersion}${path}`, opts); }
  tooling(path, opts) { return this.rest('/tooling' + path, opts); }

  async init() {
    const policy = await getPolicy();
    let why = orgBlockReason(policy, { orgId: this.orgId });
    if (why) { this.blocked = why; throw new Error(why); }
    const versions = await this.raw('/services/data/');
    if (Array.isArray(versions) && versions.length) this.apiVersion = versions[versions.length - 1].version;
    let userId = null;
    try {
      const root = await this.rest('');
      const m = root && root.identity && root.identity.match(/\/id\/(\w+)\/(\w+)/);
      if (m) userId = m[2];
    } catch (e) { /* fall through */ }
    if (!userId) {
      try {
        const info = await this.raw('/services/oauth2/userinfo');
        userId = info.user_id;
      } catch (e) { /* ignore */ }
    }
    if (userId) {
      try {
        const r = await this.query(`SELECT Id, Name, Username, Email FROM User WHERE Id = '${userId}'`);
        this.user = r.records[0] || { Id: userId };
      } catch (e) { this.user = { Id: userId }; }
    }
    try {
      const r = await this.query('SELECT Id, Name, IsSandbox, InstanceName, OrganizationType, NamespacePrefix FROM Organization');
      this.org = r.records[0] || null;
    } catch (e) { this.org = null; }
    why = orgBlockReason(policy, { orgId: this.orgId || this.org?.Id, envKind: this.envKind });
    if (why) { this.blocked = why; throw new Error(why); }
    return this;
  }

  /** Runs SOQL and follows nextRecordsUrl until done (or max reached). */
  // onProgress(rows, total, step?) — step is {part, parts, done, of} while extra field groups of a split query are read. signal: AbortSignal to stop.
  async query(soql, { tooling = false, all = false, max = 50000, onProgress, signal } = {}) {
    if (!tooling) soql = await this.expandSoql(soql);
    // Salesforce rejects very long GET URLs (431/414): split long field lists and join the rows by Id.
    if (encodeURIComponent(soql).length > 12000) {
      const p = parseSplittable(soql);
      if (p) return this._querySplit(p, { tooling, all, max, onProgress, signal });
    }
    const base = tooling ? '/tooling' : '';
    const endpoint = all && !tooling ? 'queryAll' : 'query';
    let res = await this.rest(`${base}/${endpoint}/?q=${encodeURIComponent(soql)}`);
    const records = [...(res.records || [])];
    const totalSize = res.totalSize;
    while (!res.done && res.nextRecordsUrl && records.length < max) {
      if (signal && signal.aborted) throw new Error('Stopped');
      res = await this.raw(res.nextRecordsUrl);
      records.push(...(res.records || []));
      if (onProgress) onProgress(records.length, totalSize);
    }
    return { records, totalSize, done: res.done };
  }

  /** FIELDS(ALL|CUSTOM) with no LIMIT (or one over 200, or for the Bulk API) -> the real field list, so the query works. */
  async expandSoql(soql, always = false) {
    if (!/\bFIELDS\s*\(\s*(ALL|CUSTOM)\s*\)/i.test(soql)) return soql;
    const obj = (String(soql).match(/\sFROM\s+(\w+)/i) || [])[1];
    if (!obj) return soql;
    return expandFields(soql, (await this.describe(obj)).fields, always) || soql;
  }

  async _querySplit({ fields, object, tail }, opts) {
    const [first, ...others] = fieldChunks(fields, object);
    const wantId = fields.some((f) => f.toLowerCase() === 'id');
    const head = await this.query(`SELECT Id, ${first.join(', ')} FROM ${object}${tail}`, opts);
    const byId = new Map(head.records.map((r) => [r.Id, r]));
    const ids = [...byId.keys()];
    for (const [k, chunk] of others.entries()) {
      // 4 batches at a time: several times faster than one by one, still gentle on the org.
      let next = 0; let done = 0;
      const worker = async () => {
        while (next < ids.length) {
          const i = next; next += 200;
          if (opts.signal && opts.signal.aborted) throw new Error('Stopped');
          const r = await this.query(`SELECT Id, ${chunk.join(', ')} FROM ${object} WHERE Id IN ('${ids.slice(i, i + 200).join("','")}')`, { ...opts, max: 200, onProgress: undefined });
          for (const rec of r.records) if (byId.has(rec.Id)) mergeRecord(byId.get(rec.Id), rec);
          done += Math.min(200, ids.length - i);
          if (opts.onProgress) opts.onProgress(head.records.length, head.totalSize, { part: k + 2, parts: others.length + 1, done, of: ids.length });
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }
    if (!wantId) head.records.forEach((r) => delete r.Id);
    return head;
  }

  explainPlan(soql) {
    return this.rest(`/query/?explain=${encodeURIComponent(soql)}`);
  }

  async describeGlobal(tooling = false) {
    if (tooling) {
      if (!this._toolingGlobal) this._toolingGlobal = await this.tooling('/sobjects/');
      return this._toolingGlobal;
    }
    // Cache the promise, not the result, so calls made at the same time share one request.
    if (!this._global) this._global = this.rest('/sobjects/').then((g) => (this.globalData = g)).catch((e) => { this._global = null; throw e; });
    return this._global;
  }

  async describe(name, tooling = false) {
    const key = (tooling ? 't:' : '') + name;
    if (!this._describe.has(key)) {
      const idb = `${this.host}|${this.apiVersion}|${key}`;
      let d = await descGet(idb);
      if (!d) { d = await (tooling ? this.tooling : this.rest).call(this, `/sobjects/${encodeURIComponent(name)}/describe/`); descPut(idb, d); }
      this._describe.set(key, d);
    }
    return this._describe.get(key);
  }

  /** Map of userId -> Name for the given ids. */
  async userNames(ids) {
    const uniq = [...new Set(ids.filter(Boolean))];
    const out = {};
    for (let i = 0; i < uniq.length; i += 200) {
      const chunk = uniq.slice(i, i + 200).map((id) => `'${id}'`).join(',');
      try {
        const r = await this.query(`SELECT Id, Name FROM User WHERE Id IN (${chunk})`);
        for (const u of r.records) out[u.Id] = u.Name;
      } catch (e) { /* ignore */ }
    }
    // Map 15-char ids too
    for (const [id, name] of Object.entries(out)) out[id.slice(0, 15)] = name;
    return out;
  }

  deployDetail(id) {
    return this.rest(`/metadata/deployRequest/${id}?includeDetails=true`);
  }

  cancelDeploy(id) {
    return this.rest(`/metadata/deployRequest/${id}`, { method: 'PATCH', body: { deployResult: { status: 'Canceling' } } });
  }

  /** Raw REST call that returns status + body even on errors (REST Explorer). */
  async request(method, path, bodyText) {
    await this.guard({ method, path });
    const headers = { Authorization: `Bearer ${this.sid}`, Accept: 'application/json' };
    if (bodyText) headers['Content-Type'] = 'application/json';
    const url = resolveSalesforceUrl(this.baseUrl, path.startsWith('/') ? path : '/' + path);
    const t0 = performance.now();
    const res = await fetch(url, { method, headers, credentials: 'omit', redirect: 'error', body: bodyText || undefined });
    const txt = await res.text();
    return { status: res.status, statusText: res.statusText, ms: Math.round(performance.now() - t0), text: txt };
  }

  // ---------- Metadata API (SOAP) ----------
  async soap(bodyXml) {
    await this.guard({ soapBody: bodyXml });
    const env = '<?xml version="1.0" encoding="utf-8"?>'
      + '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:met="http://soap.sforce.com/2006/04/metadata">'
      + `<env:Header><met:SessionHeader><met:sessionId>${xmlEsc(this.sid)}</met:sessionId></met:SessionHeader></env:Header>`
      + `<env:Body>${bodyXml}</env:Body></env:Envelope>`;
    const url = resolveSalesforceUrl(this.baseUrl, `/services/Soap/m/${this.apiVersion}`);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: '""' },
        body: env,
      });
    } catch (e) { throw new Error(`Network error talking to ${this.host}: ${e.message}`); }
    const txt = await res.text();
    const doc = new DOMParser().parseFromString(txt, 'text/xml');
    const fault = doc.getElementsByTagName('faultstring')[0];
    if (fault || !res.ok) throw new Error('Metadata API: ' + (fault ? fault.textContent : `${res.status} ${txt.slice(0, 200)}`));
    return doc;
  }

  /** Retrieves the current org version of components. typesMap: {ApexClass:['A','B']} */
  async retrievePackage(typesMap, onStatus) {
    const typesXml = Object.entries(typesMap).map(([name, members]) =>
      `<met:types>${members.map((m) => `<met:members>${xmlEsc(m)}</met:members>`).join('')}<met:name>${xmlEsc(name)}</met:name></met:types>`).join('');
    let doc = await this.soap(`<met:retrieve><met:retrieveRequest><met:apiVersion>${this.apiVersion}</met:apiVersion><met:singlePackage>true</met:singlePackage><met:unpackaged>${typesXml}<met:version>${this.apiVersion}</met:version></met:unpackaged></met:retrieveRequest></met:retrieve>`);
    const id = tagText(doc, 'id');
    if (!id) throw new Error('Retrieve did not start.');
    const t0 = Date.now();
    while (Date.now() - t0 < 10 * 60000) {
      await sleep(2500);
      doc = await this.soap(`<met:checkRetrieveStatus><met:asyncProcessId>${xmlEsc(id)}</met:asyncProcessId><met:includeZip>true</met:includeZip></met:checkRetrieveStatus>`);
      const done = tagText(doc, 'done') === 'true';
      const status = tagText(doc, 'status') || 'InProgress';
      if (onStatus) onStatus(status);
      if (done) {
        if (status !== 'Succeeded') throw new Error(`Retrieve ${status}: ${tagText(doc, 'errorMessage') || ''}`);
        const messages = [...doc.getElementsByTagNameNS('*', 'messages')].map((m) => `${tagText(m, 'fileName')}: ${tagText(m, 'problem')}`);
        return { id, zipBase64: tagText(doc, 'zipFile'), messages };
      }
    }
    throw new Error('Retrieve timed out after 10 minutes.');
  }

  /** Lists metadata components for the given types (3 types per SOAP call). */
  async listMetadata(types) {
    const out = [];
    for (let i = 0; i < types.length; i += 3) {
      const q = types.slice(i, i + 3).map((t) => `<met:queries><met:type>${xmlEsc(t)}</met:type></met:queries>`).join('');
      const doc = await this.soap(`<met:listMetadata>${q}<met:asOfVersion>${this.apiVersion}</met:asOfVersion></met:listMetadata>`);
      for (const r of doc.getElementsByTagNameNS('*', 'result')) {
        out.push({
          type: tagText(r, 'type'), fullName: tagText(r, 'fullName'), id: tagText(r, 'id'),
          lastModifiedByName: tagText(r, 'lastModifiedByName'), lastModifiedDate: tagText(r, 'lastModifiedDate'),
          createdByName: tagText(r, 'createdByName'), manageableState: tagText(r, 'manageableState'),
        });
      }
    }
    return out;
  }

  /** Every metadata type the org supports: [{xmlName, directoryName, inFolder, children:[...]}] */
  async describeMetadata() {
    const doc = await this.soap(`<met:describeMetadata><met:asOfVersion>${this.apiVersion}</met:asOfVersion></met:describeMetadata>`);
    const out = [];
    for (const m of doc.getElementsByTagNameNS('*', 'metadataObjects')) {
      out.push({
        xmlName: tagText(m, 'xmlName'),
        directoryName: tagText(m, 'directoryName'),
        inFolder: tagText(m, 'inFolder') === 'true',
        children: [...m.getElementsByTagNameNS('*', 'childXmlNames')].map((c) => c.textContent).filter(Boolean),
      });
    }
    return out;
  }

  /** listMetadata for up to 3 queries [{type, folder?}] in one call. */
  async listMetadataQueries(queries) {
    const q = queries.map((x) => `<met:queries>${x.folder ? `<met:folder>${xmlEsc(x.folder)}</met:folder>` : ''}<met:type>${xmlEsc(x.type)}</met:type></met:queries>`).join('');
    const doc = await this.soap(`<met:listMetadata>${q}<met:asOfVersion>${this.apiVersion}</met:asOfVersion></met:listMetadata>`);
    return [...doc.getElementsByTagNameNS('*', 'result')].map((r) => ({
      type: tagText(r, 'type'), fullName: tagText(r, 'fullName'),
      lastModifiedByName: tagText(r, 'lastModifiedByName'), lastModifiedDate: tagText(r, 'lastModifiedDate'),
      createdByName: tagText(r, 'createdByName'), manageableState: tagText(r, 'manageableState'),
      namespacePrefix: tagText(r, 'namespacePrefix'),
    }));
  }

  /** Starts a deploy / validation from a zip file (REST Metadata API). */
  async deployZip(file, deployOptions) {
    // Build the multipart body by hand: Salesforce rejects the browser's FormData encoding
    // (it adds filename="blob" to the JSON part) with INVALID_MULTIPART_REQUEST.
    const boundary = '----SFDevKit' + Math.random().toString(16).slice(2) + Date.now().toString(16);
    const enc = new TextEncoder();
    const fileName = String(file.name || 'deploy.zip').replace(/[^A-Za-z0-9._-]/g, '_');
    const head = `--${boundary}\r\n`
      + 'Content-Disposition: form-data; name="json"\r\n'
      + 'Content-Type: application/json\r\n\r\n'
      + JSON.stringify({ deployOptions }) + '\r\n'
      + `--${boundary}\r\n`
      + `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n`
      + 'Content-Type: application/zip\r\n\r\n';
    const tail = `\r\n--${boundary}--\r\n`;
    const body = new Blob([enc.encode(head), await file.arrayBuffer(), enc.encode(tail)]);
    return this.raw(`/services/data/v${this.apiVersion}/metadata/deployRequest`, {
      method: 'POST', blob: body, contentType: `multipart/form-data; boundary=${boundary}`,
      validateOnly: !!(deployOptions && deployOptions.checkOnly),
    });
  }

  /** Quick deploy a validation that succeeded recently. Returns new deploy id. */
  async quickDeploy(validationId) {
    const doc = await this.soap(`<met:deployRecentValidation><met:validationId>${xmlEsc(validationId)}</met:validationId></met:deployRecentValidation>`);
    const id = tagText(doc, 'result');
    if (!id) throw new Error('Quick deploy did not return an id.');
    return id;
  }

  // ---------- Data (composite sObject collections, 200 per call) ----------
  // headers: optional REST call options, e.g. { 'Sforce-Auto-Assign': 'TRUE', 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }
  insertRecords(records, headers) { return this.rest('/composite/sobjects', { method: 'POST', body: { allOrNone: false, records }, headers }); }
  updateRecords(records, headers) { return this.rest('/composite/sobjects', { method: 'PATCH', body: { allOrNone: false, records }, headers }); }
  upsertRecords(obj, extField, records, headers) { return this.rest(`/composite/sobjects/${obj}/${extField}`, { method: 'PATCH', body: { allOrNone: false, records }, headers }); }
  /** Undelete from the recycle bin (only the SOAP API has this call). Returns [{ id, success, errors }]. */
  async undeleteRecords(ids) {
    const env = `<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:partner.soap.sforce.com"><soapenv:Header><urn:SessionHeader><urn:sessionId>${xmlEsc(this.sid)}</urn:sessionId></urn:SessionHeader></soapenv:Header><soapenv:Body><urn:undelete>${ids.map((i) => `<urn:ids>${xmlEsc(i)}</urn:ids>`).join('')}</urn:undelete></soapenv:Body></soapenv:Envelope>`;
    const txt = await this.raw(`/services/Soap/u/${this.apiVersion}`, { method: 'POST', blob: env, contentType: 'text/xml; charset=UTF-8', text: true, accept: 'text/xml', headers: { SOAPAction: '""' } });
    const doc = new DOMParser().parseFromString(txt, 'text/xml');
    const fault = doc.getElementsByTagName('faultstring')[0];
    if (fault) throw new Error(fault.textContent);
    return [...doc.getElementsByTagName('result')].map((r) => ({
      id: r.getElementsByTagName('id')[0]?.textContent || '',
      success: r.getElementsByTagName('success')[0]?.textContent === 'true',
      errors: [...r.getElementsByTagName('errors')].map((e) => ({ statusCode: e.getElementsByTagName('statusCode')[0]?.textContent, message: e.getElementsByTagName('message')[0]?.textContent })),
    }));
  }
  deleteRecords(ids) { return this.rest(`/composite/sobjects?ids=${ids.map(encodeURIComponent).join(',')}&allOrNone=false`, { method: 'DELETE' }); }

  executeAnonymous(code) {
    return this.tooling(`/executeAnonymous/?anonymousBody=${encodeURIComponent(code)}`);
  }

  /** executeAnonymous through the Apex SOAP API: no URL length limit, and returns the debug log in the response. */
  // levels: [[category, level]], e.g. [['Workflow', 'FINER']] for flow steps.
  async executeAnonymousWithLog(code, levels = [['Apex_code', 'ERROR']]) {
    const env = `<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:apex="http://soap.sforce.com/2006/08/apex"><soapenv:Header>`
      + `<apex:DebuggingHeader>${levels.map(([c, l]) => `<apex:categories><apex:category>${xmlEsc(c)}</apex:category><apex:level>${xmlEsc(l)}</apex:level></apex:categories>`).join('')}<apex:debugLevel>NONE</apex:debugLevel></apex:DebuggingHeader>`
      + `<apex:SessionHeader><apex:sessionId>${xmlEsc(this.sid)}</apex:sessionId></apex:SessionHeader></soapenv:Header>`
      + `<soapenv:Body><apex:executeAnonymous><apex:String>${xmlEsc(code)}</apex:String></apex:executeAnonymous></soapenv:Body></soapenv:Envelope>`;
    const txt = await this.raw(`/services/Soap/s/${this.apiVersion}`, { method: 'POST', blob: env, contentType: 'text/xml; charset=UTF-8', text: true, accept: 'text/xml', headers: { SOAPAction: '""' } });
    const doc = new DOMParser().parseFromString(txt, 'text/xml');
    const fault = doc.getElementsByTagName('faultstring')[0];
    if (fault) throw new Error(fault.textContent);
    const tag = (n) => doc.getElementsByTagNameNS('*', n)[0]?.textContent ?? '';
    return { compiled: tag('compiled') === 'true', compileProblem: tag('compileProblem'), success: tag('success') === 'true', exceptionMessage: tag('exceptionMessage'), exceptionStackTrace: tag('exceptionStackTrace'), line: tag('line'), column: tag('column'), debugLog: tag('debugLog') };
  }

  logBody(id) {
    return this.tooling(`/sobjects/ApexLog/${id}/Body`, { text: true });
  }

  /**
   * Makes sure the current user has an active DEVELOPER_LOG trace flag for the
   * next `minutes`. Re-uses an existing flag (keeping its debug level) if present.
   */
  // flow: true makes sure the flag's level logs flow steps (Workflow = FINER), for replaying a run on the diagram.
  async ensureTraceFlag(minutes = 60, userId = this.user && this.user.Id, { flow = false } = {}) {
    if (!userId) throw new Error('Current user not known.');
    if (!/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(userId)) throw new Error('Not a user Id.');
    // Your own logs use DEVELOPER_LOG (as the Developer Console does); another user's use USER_DEBUG.
    const logType = userId === (this.user && this.user.Id) ? 'DEVELOPER_LOG' : 'USER_DEBUG';
    const now = new Date();
    const exp = new Date(now.getTime() + minutes * 60000);
    const existing = (await this.query(
      `SELECT Id, StartDate, ExpirationDate, DebugLevelId FROM TraceFlag WHERE TracedEntityId = '${userId}' AND LogType = '${logType}'`,
      { tooling: true })).records[0];
    const flowLevel = async () => {
      let d = (await this.query(`SELECT Id, Workflow FROM DebugLevel WHERE DeveloperName = 'SF_DevKit'`, { tooling: true })).records[0];
      if (!d) {
        return (await this.tooling('/sobjects/DebugLevel/', { method: 'POST', body: { DeveloperName: 'SF_DevKit', MasterLabel: 'SF DevKit', ApexCode: 'FINEST', ApexProfiling: 'INFO', Callout: 'INFO', Database: 'INFO', System: 'DEBUG', Validation: 'INFO', Visualforce: 'INFO', Workflow: 'FINER' } })).id;
      }
      if (!/^(FINER|FINEST)$/.test(d.Workflow)) await this.tooling(`/sobjects/DebugLevel/${d.Id}`, { method: 'PATCH', body: { Workflow: 'FINER' } });
      return d.Id;
    };
    if (existing) {
      const curExp = existing.ExpirationDate ? new Date(existing.ExpirationDate) : null;
      const body = {};
      if (!curExp || curExp < exp) Object.assign(body, { StartDate: now.toISOString(), ExpirationDate: exp.toISOString() });
      if (flow) {
        const lvl = (await this.query(`SELECT Workflow FROM DebugLevel WHERE Id = '${existing.DebugLevelId}'`, { tooling: true })).records[0];
        if (!lvl || !/^(FINER|FINEST)$/.test(lvl.Workflow)) body.DebugLevelId = (await flowLevel()) || existing.DebugLevelId;
      }
      if (Object.keys(body).length) await this.tooling(`/sobjects/TraceFlag/${existing.Id}`, { method: 'PATCH', body });
      return { created: false, expires: curExp && curExp > exp ? curExp : exp };
    }
    let dlId = flow ? await flowLevel() : ((await this.query(`SELECT Id FROM DebugLevel WHERE DeveloperName = 'SF_DevKit'`, { tooling: true })).records[0] || {}).Id;
    if (!dlId) {
      const r = await this.tooling('/sobjects/DebugLevel/', {
        method: 'POST',
        body: {
          DeveloperName: 'SF_DevKit', MasterLabel: 'SF DevKit',
          ApexCode: 'FINEST', ApexProfiling: 'INFO', Callout: 'INFO', Database: 'INFO',
          System: 'DEBUG', Validation: 'INFO', Visualforce: 'INFO', Workflow: flow ? 'FINER' : 'INFO',
        },
      });
      dlId = r.id;
    }
    await this.tooling('/sobjects/TraceFlag/', {
      method: 'POST',
      body: {
        TracedEntityId: userId, DebugLevelId: dlId, LogType: logType,
        StartDate: now.toISOString(), ExpirationDate: exp.toISOString(),
      },
    });
    return { created: true, expires: exp };
  }
}
