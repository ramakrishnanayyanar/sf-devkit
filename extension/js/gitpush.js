// 🐙 Push a deployed package to a GitHub branch, as one commit.
// Two ways, the user picks: from this browser with a GitHub token (asks for api.github.com access only then; the token stays
// in this browser session), or through the org with a Named Credential (the token stays in Salesforce; a temporary File holds the payload).
import { esc, modal, toast, download, stamp } from './util.js';
import { writeZip, buildPackageXml, FOLDER_TYPES } from './zip.js';
import { piecesApex, readPieces } from './flowdebug.js';
import { sourceRoot, sourceToMdapi, mdapiToSource, sourceGroup, OBJECT_CHILDREN } from './sfdx.js';
import { confirmWrite } from './guard.js';

const GH = 'https://api.github.com';

/** Splits files into text entries (sent inline in the tree) and binary ones (sent as blobs). Pure. */
export function gitPayload(files, { prefix = '', message = '' } = {}) {
  const dec = new TextDecoder('utf-8', { fatal: true });
  const pre = prefix.replace(/^\/+|\/+$/g, '');
  const tree = []; const bin = [];
  for (const f of files) {
    const path = (pre ? `${pre}/` : '') + f.name.replace(/^\/+/, '');
    const bytes = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data;
    let text = null;
    try { text = dec.decode(bytes); if (text.includes('\0')) text = null; } catch { text = null; }
    if (text !== null) tree.push({ path, mode: '100644', type: 'blob', content: text });
    else { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); bin.push({ path, b64: btoa(s) }); }
  }
  return { message, tree, bin };
}

/** A branch name in a URL path: each part encoded, slashes kept (release/1.2 → release/1.2). */
export const refPath = (b) => String(b).split('/').map(encodeURIComponent).join('/');

const apexStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Anonymous Apex that reads the payload File and makes the commit through the Named Credential. Pure. */
export function githubApex({ nc, owner, repo, branch, cvId }) {
  if (!/^\w+$/.test(nc)) throw new Error('Named Credential: use its API name (letters, numbers, _).');
  const base = `callout:${nc}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return `public static Map<String, Object> gh(String m, String p, Object body) {
  HttpRequest r = new HttpRequest(); r.setEndpoint(${apexStr(base)} + p); r.setMethod(m); r.setTimeout(120000);
  r.setHeader('Accept', 'application/vnd.github+json'); r.setHeader('Content-Type', 'application/json');
  if (body != null) r.setBody(JSON.serialize(body));
  HttpResponse s = new Http().send(r);
  System.assert(s.getStatusCode() < 300, 'GitHub ' + m + ' ' + p + ': ' + s.getStatusCode() + ' ' + s.getBody().left(300));
  return (Map<String, Object>) JSON.deserializeUntyped(s.getBody());
}
Map<String, Object> p = (Map<String, Object>) JSON.deserializeUntyped([SELECT VersionData FROM ContentVersion WHERE Id = ${apexStr(cvId)}].VersionData.toString());
String br = ${apexStr(refPath(branch))};
String head = (String) ((Map<String, Object>) gh('GET', '/git/ref/heads/' + br, null).get('object')).get('sha');
String baseTree = (String) ((Map<String, Object>) gh('GET', '/git/commits/' + head, null).get('tree')).get('sha');
List<Object> tree = (List<Object>) p.get('tree');
for (Object o : (List<Object>) p.get('bin')) {
  Map<String, Object> b = (Map<String, Object>) o;
  Map<String, Object> bl = gh('POST', '/git/blobs', new Map<String, Object>{ 'content' => b.get('b64'), 'encoding' => 'base64' });
  tree.add(new Map<String, Object>{ 'path' => b.get('path'), 'mode' => '100644', 'type' => 'blob', 'sha' => bl.get('sha') });
}
Map<String, Object> t = gh('POST', '/git/trees', new Map<String, Object>{ 'base_tree' => baseTree, 'tree' => tree });
Map<String, Object> c = gh('POST', '/git/commits', new Map<String, Object>{ 'message' => p.get('message'), 'tree' => t.get('sha'), 'parents' => new List<Object>{ head } });
Map<String, Object> pr = (Map<String, Object>) p.get('pr');
if (pr == null) gh('PATCH', '/git/refs/heads/' + br, new Map<String, Object>{ 'sha' => c.get('sha') });
else {
  gh('POST', '/git/refs', new Map<String, Object>{ 'ref' => 'refs/heads/' + pr.get('branch'), 'sha' => c.get('sha') });
  Map<String, Object> pull = gh('POST', '/pulls', new Map<String, Object>{ 'title' => pr.get('title'), 'head' => pr.get('branch'), 'base' => p.get('base'), 'body' => pr.get('body') });
  System.debug('SFDK_GIT_PR:' + pull.get('html_url'));
}
System.debug('SFDK_GIT_OK:' + c.get('sha'));`;
}

/** The same commit from this browser with a GitHub token. */
async function pushDirect(token, { owner, repo, branch }, payload, onStatus) {
  const api = async (m, p, body) => {
    const r = await fetch(`${GH}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${p}`, {
      method: m, credentials: 'omit', redirect: 'error', body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`GitHub ${r.status}: ${j.message || r.statusText}`);
    return j;
  };
  const br = refPath(branch);
  onStatus('Reading the branch…');
  const head = (await api('GET', `/git/ref/heads/${br}`)).object.sha;
  const baseTree = (await api('GET', `/git/commits/${head}`)).tree.sha;
  const tree = [...payload.tree];
  for (const [i, b] of payload.bin.entries()) {
    onStatus(`Uploading binary files ${i + 1} of ${payload.bin.length}…`);
    tree.push({ path: b.path, mode: '100644', type: 'blob', sha: (await api('POST', '/git/blobs', { content: b.b64, encoding: 'base64' })).sha });
  }
  onStatus('Making the commit…');
  const t = await api('POST', '/git/trees', { base_tree: baseTree, tree });
  const c = await api('POST', '/git/commits', { message: payload.message, tree: t.sha, parents: [head] });
  if (!payload.pr) { await api('PATCH', `/git/refs/heads/${br}`, { sha: c.sha }); return { sha: c.sha }; }
  onStatus('Opening the pull request…'); // new branch at the commit, then a PR into the chosen branch
  await api('POST', '/git/refs', { ref: `refs/heads/${payload.pr.branch}`, sha: c.sha });
  const pull = await api('POST', '/pulls', { title: payload.pr.title, head: payload.pr.branch, base: payload.base, body: payload.pr.body });
  return { sha: c.sha, pr: pull.html_url };
}

/** The commit through the org: payload as a temporary File, Apex calls GitHub via the Named Credential, File deleted. */
async function pushViaOrg(conn, cfg, payload, onStatus) {
  onStatus('Uploading the package to a temporary File in the org…');
  const json = new TextEncoder().encode(JSON.stringify(payload));
  let s = ''; for (let i = 0; i < json.length; i += 0x8000) s += String.fromCharCode(...json.subarray(i, i + 0x8000));
  const cv = await conn.rest('/sobjects/ContentVersion', { method: 'POST', body: { Title: 'SF DevKit git push (temporary)', PathOnClient: 'sfdk-git-push.json', VersionData: btoa(s) } });
  try {
    onStatus('Committing through the Named Credential…');
    const r = await conn.executeAnonymousWithLog(githubApex({ ...cfg, cvId: cv.id }), [['Apex_code', 'DEBUG'], ['Callout', 'NONE']]);
    if (!r.compiled) throw new Error(r.compileProblem);
    if (!r.success) throw new Error(r.exceptionMessage);
    const m = /SFDK_GIT_OK:(\w+)/.exec(r.debugLog || '');
    if (!m) throw new Error('No commit came back (check the Named Credential and the branch).');
    return { sha: m[1], pr: (/SFDK_GIT_PR:(\S+)/.exec(r.debugLog || '') || [])[1] };
  } finally {
    const doc = await conn.query(`SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${cv.id}'`).catch(() => null);
    const docId = doc?.records?.[0]?.ContentDocumentId;
    if (docId) await conn.rest(`/sobjects/ContentDocument/${docId}`, { method: 'DELETE' }).catch(() => {});
  }
}

const session = globalThis.chrome?.storage?.session;
const getToken = async () => { try { return (await session.get('ghToken')).ghToken || ''; } catch { return ''; } };
const setToken = async (t) => { try { await session.set({ ghToken: t }); } catch { /* no session storage: ask again next time */ } };

/** Opens the push dialog. files: [{name, data}] (package.xml, metadata and DEPLOYMENT.md); recordName: where DEPLOYMENT.md goes. */
export async function openGitPush(conn, { files, message, zipName }) {
  const key = `gitPush:${conn.orgId || conn.host}`;
  const cfg = await chrome.storage.local.get(key).then((r) => r[key] || {}).catch(() => ({}));
  const tok = await getToken();
  const body = modal('🐙 Push the deployed package to Git (GitHub or GitLab)', `
    <div class="form-grid">
      <label>Service <select class="input" data-g="prov"><option value="github">GitHub</option><option value="gitlab">GitLab (gitlab.com, from this browser)</option></select></label>
      <label>How <select class="input" data-g="how">
        <option value="org">🏢 Through this org (Named Credential; the token stays in Salesforce)</option>
        <option value="direct">🌐 From this browser (GitHub token, kept until the browser closes)</option>
        <option value="zip">⬇ Download the zip only (commit it yourself)</option></select></label>
      <label data-only="org direct">Repository (owner/name) <input class="input" data-g="repo" placeholder="my-company/salesforce" value="${esc(cfg.owner ? `${cfg.owner}/${cfg.repo}` : '')}"></label>
      <label data-only="org direct">Branch for this org <input class="input" data-g="branch" placeholder="uat" value="${esc(cfg.branch || '')}"></label>
      <label data-only="org direct">Folder in the repository (optional) <input class="input" data-g="prefix" placeholder="src" value="${esc(cfg.prefix || '')}"></label>
      <label data-only="org">Named Credential API name <input class="input" data-g="nc" placeholder="GitHub" value="${esc(cfg.nc || '')}"></label>
      <label data-only="direct">Token (GitHub: fine-grained, Contents read/write; GitLab: api scope) <input class="input" type="password" data-g="token" autocomplete="off" value="${esc(tok)}"></label>
      <label data-only="org direct zip">Format in the repository <select class="input" data-g="fmt"><option value="mdapi">Metadata format (as deployed)</option><option value="source">SFDX source (force-app/main/default)</option></select></label>
      <label>Commit message <input class="input" data-g="msg" value="${esc(message)}"></label>
      <label class="chk" data-only="org direct"><input type="checkbox" data-g="pr"> Open a pull request instead (new branch, then a PR into the branch above)</label>
    </div>
    <p class="muted" style="font-size:12px" data-only="org">Setup once: an External Credential with a custom header <code>Authorization: Bearer &lt;token&gt;</code>, a Named Credential for <code>https://api.github.com</code> that uses it, and access for your user. A temporary File holds the package during the push and is deleted after.</p>
    <p class="muted" style="font-size:12px" data-only="direct">SF DevKit asks your browser for access to api.github.com only now. The token is sent only to GitHub and is forgotten when the browser closes.</p>
    <div class="toolbar"><span class="muted mini">${files.length} file(s)</span><span class="grow"></span><button class="btn primary" data-g="go">🐙 Push</button></div><div data-g="res"></div>`, { wide: false, stack: true });
  const g = (n) => body.querySelector(`[data-g="${n}"]`);
  g('how').value = cfg.how || 'org';
  g('prov').value = cfg.provider === 'gitlab' ? 'gitlab' : 'github';
  const lockHow = () => { const gl = g('prov').value === 'gitlab'; g('how').querySelector('[value="org"]').disabled = gl; if (gl && g('how').value === 'org') { g('how').value = 'direct'; g('how').onchange?.(); } };
  g('prov').onchange = lockHow;
  g('fmt').value = cfg.fmt === 'source' ? 'source' : 'mdapi';
  g('pr').checked = !!cfg.pr;
  const sync = () => body.querySelectorAll('[data-only]').forEach((x) => { x.hidden = !x.dataset.only.split(' ').includes(g('how').value); });
  g('how').onchange = sync; sync(); lockHow();
  g('go').onclick = async () => {
    const how = g('how').value;
    // Asked first, while the click still counts as a user gesture (the browser requires it).
    const provider = g('prov').value;
    const permP = how === 'direct' ? chrome.permissions.request({ origins: [`${provider === 'gitlab' ? GL : GH}/*`] }).catch(() => false) : null;
    const fmt = g('fmt').value;
    const all = fmt === 'source' // DEPLOYMENT.md stays at the top; metadata goes to force-app/main/default
      ? [...files.filter((f) => f.name === 'DEPLOYMENT.md'), ...mdapiToSource(files.filter((f) => f.name !== 'DEPLOYMENT.md')).map((f) => ({ ...f, name: `force-app/main/default/${f.name}` }))]
      : [...files];
    if (how === 'zip') { download(`deployed_${stamp()}.zip`, writeZip(all), 'application/zip'); return; }
    const [owner, repo] = g('repo').value.trim().split('/');
    const branch = g('branch').value.trim(); const nc = g('nc').value.trim(); const token = g('token').value.trim();
    if (!owner || !repo || !branch) { toast('Fill in the repository (owner/name) and the branch', 'info'); return; }
    const next = { ...cfg, provider, how, owner, repo, branch, prefix: g('prefix').value.trim(), nc, fmt, pr: g('pr').checked };
    await chrome.storage.local.set({ [key]: next }).catch(() => {});
    const res = g('res'); const st = (t) => { res.innerHTML = `<div class="muted">${esc(t)}</div>`; };
    g('go').disabled = true;
    try {
      const payload = gitPayload(all, { prefix: next.prefix, message: g('msg').value.trim() || message });
      payload.base = branch;
      if (next.pr) payload.pr = { branch: `deploy-${String(conn.org?.Name || conn.host || 'org').replace(/[^\w-]+/g, '-').slice(0, 30)}-${stamp()}`, title: payload.message.split('\n')[0], body: (all.find((f) => f.name === 'DEPLOYMENT.md')?.data || '').toString() };
      let out;
      if (how === 'direct') {
        if (!token) throw new Error('Paste a token.');
        const okPerm = await permP;
        if (!okPerm) throw new Error(`Access to ${provider === 'gitlab' ? 'gitlab.com' : 'api.github.com'} was not allowed.`);
        await setToken(token);
        out = provider === 'gitlab' ? await pushGitlab(token, next, payload, st) : await pushDirect(token, next, payload, st);
      } else {
        if (!nc) throw new Error('Enter the Named Credential API name.');
        if (conn.isProduction && !(await confirmWrite(conn, 'This adds a temporary File to the org for the push and deletes it after. Continue?'))) { res.innerHTML = ''; return; }
        out = await pushViaOrg(conn, next, payload, st);
      }
      const url = out.url || `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit/${out.sha}`;
      res.innerHTML = out.pr
        ? `<div class="ok-box">✅ Pull request opened into <b>${esc(branch)}</b>: <a href="${esc(out.pr)}" target="_blank" rel="noopener">${esc(out.pr.replace(/^https:\/\/(github|gitlab)\.com\//, ''))}</a></div>`
        : `<div class="ok-box">✅ Pushed to <b>${esc(branch)}</b>: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(out.sha.slice(0, 7))}</a> (${zipName ? esc(zipName) : 'deployed package'})</div>`;
    } catch (e) { res.innerHTML = `<div class="error-box">${esc(e.message)}</div>`; }
    g('go').disabled = false;
  };
}

// ---------- 🐙 Deploy from Git: a branch (or only what changed since a commit) as a deployment zip ----------
const BUNDLES = new Set(['lwc', 'aura', 'experiences', 'waveTemplates']);

/** The component a metadata-format path belongs to: { type, member, bundle } or null. Pure. */
export function componentOf(rel) {
  const parts = rel.split('/');
  if (parts.length < 2 || rel === 'package.xml' || /^destructiveChanges/.test(parts[0])) return null;
  const type = FOLDER_TYPES[parts[0]];
  if (!type) return null;
  if (BUNDLES.has(parts[0])) return { type, member: parts[1], bundle: `${parts[0]}/${parts[1]}/` };
  const name = parts.slice(1).join('/').replace(/-meta\.xml$/, '').replace(/\.[^./]+$/, '');
  return { type, member: name, bundle: null };
}

/** Which files go in the zip and the package.xml for them. tree: [{rel}], changed: [rel] or null for the whole folder. Pure. */
export function deployPlan(tree, changed, version) {
  const all = tree.map((t) => t.rel);
  const have = new Set(all);
  if (!changed && have.has('package.xml')) return { paths: all.filter((p) => p === 'package.xml' || componentOf(p)), packageXml: null, skipped: [] };
  const types = {}; const paths = new Set(); const skipped = [];
  for (const rel of changed || all) {
    const c = componentOf(rel);
    if (!c) { if (rel !== 'package.xml') skipped.push(rel); continue; }
    (types[c.type] ||= new Set()).add(c.member);
    if (c.bundle) all.filter((p) => p.startsWith(c.bundle)).forEach((p) => paths.add(p));
    else {
      const base = rel.replace(/-meta\.xml$/, '');
      for (const p of [base, `${base}-meta.xml`]) if (have.has(p)) paths.add(p);
      // documents, email templates and the like keep their folder's -meta.xml too
      const folderMeta = `${rel.split('/').slice(0, -1).join('/')}-meta.xml`;
      if (rel.split('/').length > 2 && have.has(folderMeta)) { paths.add(folderMeta); types[c.type].add(rel.split('/').slice(1, -1).join('/')); }
    }
  }
  return { paths: [...paths], packageXml: Object.keys(types).length ? buildPackageXml(types, version) : null, skipped };
}

/** Anonymous Apex that GETs GitHub paths through the Named Credential and prints the JSON bodies in pieces. Pure. */
export function githubGetApex({ nc, owner, repo, paths }) {
  if (!/^\w+$/.test(nc)) throw new Error('Named Credential: use its API name (letters, numbers, _).');
  const base = `callout:${nc}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  return `List<String> paths = (List<String>) JSON.deserialize(${apexStr(JSON.stringify(paths))}, List<String>.class);
List<Object> out = new List<Object>();
for (String p : paths) {
  HttpRequest r = new HttpRequest(); r.setEndpoint(${apexStr(base)} + p); r.setMethod('GET'); r.setTimeout(60000);
  r.setHeader('Accept', 'application/vnd.github+json');
  HttpResponse s = new Http().send(r);
  System.assert(s.getStatusCode() < 300, 'GitHub GET ' + p + ': ' + s.getStatusCode() + ' ' + s.getBody().left(300));
  out.add(JSON.deserializeUntyped(s.getBody()));
}
${piecesApex('SFDK_GH', 'JSON.serialize(out)')}`;
}

/** A reader for GitHub GETs: from this browser (token) or through the org (Named Credential), 20 paths per org call. */
function ghReader(conn, how, cfg, token) {
  if (how === 'direct') {
    return async (paths) => Promise.all(paths.map(async (p) => {
      const r = await fetch(`${GH}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${p}`, { credentials: 'omit', redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`GitHub ${r.status} on ${p}: ${j.message || r.statusText}`);
      return j;
    }));
  }
  return async (paths) => {
    const out = [];
    for (let i = 0; i < paths.length; i += 20) {
      const r = await conn.executeAnonymousWithLog(githubGetApex({ ...cfg, paths: paths.slice(i, i + 20) }), [['Apex_code', 'ERROR'], ['Callout', 'NONE']]);
      if (!r.compiled) throw new Error(r.compileProblem);
      if (!r.success) throw new Error(r.exceptionMessage);
      const txt = readPieces(r.debugLog, 'SFDK_GH');
      if (txt == null) throw new Error('No answer came back from GitHub (debug log cut off; try a smaller folder).');
      out.push(...JSON.parse(txt));
    }
    return out;
  };
}

/** GitHub as a repository reader (through the org or this browser). */
function githubRepo(get, cfg) {
  return {
    async tree(branch) {
      const [ref] = await get([`/git/ref/heads/${refPath(branch)}`]);
      const [t] = await get([`/git/trees/${ref.object.sha}?recursive=1`]);
      return { head: ref.object.sha, truncated: t.truncated, files: (t.tree || []).filter((x) => x.type === 'blob').map((x) => ({ path: x.path, sha: x.sha })) };
    },
    async compare(base, branch) {
      const [c] = await get([`/compare/${encodeURIComponent(base)}...${refPath(branch)}`]);
      return { files: (c.files || []).map((f) => ({ filename: f.filename, status: f.status })),
        commits: (c.commits || []).map((x) => ({ sha: x.sha, msg: (x.commit?.message || '').split('\n')[0], author: x.commit?.author?.name || '' })) };
    },
    async blobs(shas) { return (await get(shas.map((x) => `/git/blobs/${x}`))).map((b) => b64Bytes(b.content)); },
  };
}

const GL = 'https://gitlab.com';
/** GitLab (gitlab.com) REST v4 from this browser with a token. */
function glApi(cfg, token) {
  const proj = encodeURIComponent(`${cfg.owner}/${cfg.repo}`);
  return async (m, p, body, raw = false) => {
    const r = await fetch(`${GL}/api/v4/projects/${proj}${p}`, { method: m, credentials: 'omit', redirect: 'error', body: body ? JSON.stringify(body) : undefined, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`GitLab ${r.status}: ${j.message ? JSON.stringify(j.message) : r.statusText}`); }
    return raw ? new Uint8Array(await r.arrayBuffer()) : r.json();
  };
}
async function glTree(api, branch) {
  const out = [];
  for (let page = 1; page < 200; page++) {
    const part = await api('GET', `/repository/tree?ref=${encodeURIComponent(branch)}&recursive=true&per_page=100&page=${page}`);
    out.push(...part.filter((x) => x.type === 'blob').map((x) => ({ path: x.path, sha: x.id })));
    if (part.length < 100) return { files: out, truncated: false };
  }
  return { files: out, truncated: true };
}
function gitlabRepo(cfg, token) {
  const api = glApi(cfg, token);
  return {
    async tree(branch) {
      const b = await api('GET', `/repository/branches/${encodeURIComponent(branch)}`);
      return { head: b.commit?.id, ...(await glTree(api, branch)) };
    },
    async compare(base, branch) {
      const c = await api('GET', `/repository/compare?from=${encodeURIComponent(base)}&to=${encodeURIComponent(branch)}`);
      const files = [];
      for (const d of c.diffs || []) {
        if (d.deleted_file) files.push({ filename: d.old_path, status: 'removed' });
        else { files.push({ filename: d.new_path, status: d.new_file ? 'added' : 'modified' }); if (d.renamed_file) files.push({ filename: d.old_path, status: 'removed' }); }
      }
      return { files, commits: (c.commits || []).map((x) => ({ sha: x.id, msg: x.title || '', author: x.author_name || '' })) };
    },
    async blobs(shas) { return Promise.all(shas.map((x) => api('GET', `/repository/blobs/${x}/raw`, null, true))); },
  };
}

/** The GitLab actions for one commit: create or update each file. Pure. */
export function gitlabActions(payload, existing) {
  return [...payload.tree.map((t) => ({ action: existing.has(t.path) ? 'update' : 'create', file_path: t.path, content: t.content })),
    ...payload.bin.map((b) => ({ action: existing.has(b.path) ? 'update' : 'create', file_path: b.path, content: b.b64, encoding: 'base64' }))];
}

/** Push to GitLab from this browser: one commit (create/update), or a new branch + merge request. */
async function pushGitlab(token, cfg, payload, onStatus) {
  const api = glApi(cfg, token);
  onStatus('Reading the branch…');
  const { files } = await glTree(api, cfg.branch);
  const branch = payload.pr ? payload.pr.branch : cfg.branch;
  onStatus('Making the commit…');
  const c = await api('POST', '/repository/commits', { branch, ...(payload.pr ? { start_branch: cfg.branch } : {}), commit_message: payload.message, actions: gitlabActions(payload, new Set(files.map((f) => f.path))) });
  if (!payload.pr) return { sha: c.id, url: c.web_url };
  onStatus('Opening the merge request…');
  const mr = await api('POST', '/merge_requests', { source_branch: branch, target_branch: cfg.branch, title: payload.pr.title, description: payload.pr.body });
  return { sha: c.id, pr: mr.web_url };
}

const all0 = (files, root) => files.filter((f) => f.rel.startsWith(root)).map((f) => f.rel.slice(root.length));

/** The component of a path, in either format: { type, member } or null. */
function compOfPath(rel, isSource) {
  const parts = rel.split('/');
  if (isSource && parts[0] === 'objects' && parts.length >= 3) {
    if (parts.length === 3 && rel.endsWith('.object-meta.xml')) return { type: 'CustomObject', member: parts[1] };
    const kid = OBJECT_CHILDREN[parts[2]];
    return kid && parts[3] ? { type: kid[0], member: `${parts[1]}.${parts[3].replace(/\.[^.]+-meta\.xml$/, '')}` } : null;
  }
  if (parts[0] === 'staticresources' && parts[1]) return { type: 'StaticResource', member: parts[1].replace(/(\.resource-meta\.xml|\.[^.]+)$/, '') };
  if (parts[0] === 'objects' && parts.length === 2) return { type: 'CustomObject', member: parts[1].replace(/\.object$/, '') };
  const c = componentOf(rel); return c && { type: c.type, member: c.member };
}

/** destructiveChanges members for components whose every file was removed in Git (a removed file of a component that still has files is a change, not a delete). Pure. */
export function removedComponents(removed, headPaths, isSource) {
  const key = (c) => `${c.type}:${c.member}`;
  const still = new Set(headPaths.map((p) => compOfPath(p, isSource)).filter(Boolean).map(key));
  const out = {};
  for (const r of removed) {
    const c = compOfPath(r, isSource);
    if (c && !still.has(key(c))) (out[c.type] ||= new Set()).add(c.member);
  }
  return Object.fromEntries(Object.entries(out).map(([t, m]) => [t, [...m]]));
}

const b64Bytes = (b64) => Uint8Array.from(atob(String(b64).replace(/\s/g, '')), (c) => c.charCodeAt(0));

/** Builds the deployment zip from the branch. Returns { file, plan, removed, truncated }. */
async function zipFromGit(conn, how, cfg, token, { base, format = 'auto', destroy = false }, onStatus) {
  const repoR = cfg.provider === 'gitlab' ? gitlabRepo(cfg, token) : githubRepo(ghReader(conn, how, cfg, token), cfg);
  const pre = cfg.prefix ? `${cfg.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
  onStatus('Reading the branch…');
  const { head: headSha, files: treeFiles, truncated } = await repoR.tree(cfg.branch);
  const files = treeFiles.filter((t) => t.path.startsWith(pre)).map((t) => ({ rel: t.path.slice(pre.length), sha: t.sha }));
  if (!files.length) throw new Error(`No files under "${pre || '/'}" on ${cfg.branch}.`);
  let changed = null; let removed = []; let commits = [];
  if (base) {
    onStatus(`Comparing ${base} with ${cfg.branch}…`);
    const cmp = await repoR.compare(base, cfg.branch);
    const inFolder = cmp.files.filter((f) => f.filename.startsWith(pre));
    changed = inFolder.filter((f) => f.status !== 'removed').map((f) => f.filename.slice(pre.length));
    removed = inFolder.filter((f) => f.status === 'removed').map((f) => f.filename.slice(pre.length));
    commits = cmp.commits;
    if (!changed.length && !(destroy && removed.length)) throw new Error(`Nothing to deploy: no changes under "${pre || '/'}" since ${base}${removed.length ? ` (only ${removed.length} removed file(s))` : ''}.`);
  }
  const sha = new Map(files.map((f) => [f.rel, f.sha]));
  const fetchAll = async (paths, prefixLen = 0) => {
    const got = new Map();
    for (let i = 0; i < paths.length; i += 20) {
      onStatus(`Downloading files ${i + 1}–${Math.min(i + 20, paths.length)} of ${paths.length}…`);
      const chunk = paths.slice(i, i + 20);
      const blobs = await repoR.blobs(chunk.map((p) => sha.get(p)));
      chunk.forEach((p, k) => got.set(p.slice(prefixLen), blobs[k]));
    }
    return got;
  };
  const root = format === 'mdapi' ? null : sourceRoot(files.map((f) => f.rel));
  if (format === 'source' && !root) throw new Error(`No SFDX source folder (…/main/default/) under "${pre || '/'}".`);
  let plan; const out = [];
  if (root) { // SFDX source format: download the touched components, convert to metadata format
    const all = files.filter((f) => f.rel.startsWith(root)).map((f) => f.rel.slice(root.length));
    const changedSrc = changed && changed.filter((r) => r.startsWith(root)).map((r) => r.slice(root.length));
    removed = removed.filter((r) => r.startsWith(root)).map((r) => r.slice(root.length));
    if (changed && !changedSrc.length && !(destroy && removed.length)) throw new Error(`Nothing to deploy: no changes under ${root} since ${base}.`);
    const need = changed ? [...new Set(changedSrc.flatMap((r) => sourceGroup(r, all)))] : all.filter((r) => FOLDER_TYPES[r.split('/')[0]]);
    const src = await fetchAll(need.map((r) => root + r), root.length);
    onStatus('Converting from SFDX source format…');
    const { files: md, from } = sourceToMdapi(src);
    plan = deployPlan([...md.keys()].map((rel) => ({ rel })), changed ? [...new Set(changedSrc.map((r) => from.get(r)).filter(Boolean))] : null, conn.apiVersion);
    plan.paths.forEach((p) => out.push({ name: p, data: md.get(p) }));
  } else {
    plan = deployPlan(files, changed, conn.apiVersion);
    if (!plan.paths.length) throw new Error('No Salesforce metadata found. The folder must be in metadata format (classes/, objects/, lwc/ … with package.xml) or SFDX source format (force-app/main/default/…).');
    const got = await fetchAll(plan.paths);
    plan.paths.forEach((p) => out.push({ name: p, data: got.get(p) }));
  }
  const gone = destroy ? removedComponents(removed, root ? all0(files, root) : files.map((f) => f.rel), !!root) : {};
  if (!plan.paths.length && !Object.keys(gone).length) throw new Error('No Salesforce metadata found in the changed files.');
  if (plan.packageXml || !plan.paths.length) out.push({ name: 'package.xml', data: plan.packageXml || buildPackageXml({}, conn.apiVersion) });
  if (Object.keys(gone).length) out.push({ name: 'destructiveChangesPost.xml', data: buildPackageXml(gone, conn.apiVersion) });
  const file = new File([writeZip(out)], `${cfg.repo}_${cfg.branch}${base ? `_since_${base.slice(0, 12)}` : ''}_${stamp()}.zip`.replace(/[^\w.-]+/g, '-'), { type: 'application/zip' });
  file.gitInfo = { repo: `${cfg.owner}/${cfg.repo}`, branch: cfg.branch, folder: cfg.prefix || '', base, head: headSha, commits };
  return { file, plan, removed, gone, truncated: !!truncated };
}

/** Opens the "Deploy from Git" dialog; onFile(file) gets the zip for Validate & Deploy. */
export async function openGitDeploy(conn, onFile) {
  const key = `gitPush:${conn.orgId || conn.host}`;
  const cfg = await chrome.storage.local.get(key).then((r) => r[key] || {}).catch(() => ({}));
  const tok = await getToken();
  const body = modal('🐙 Deploy from Git', `
    <div class="form-grid">
      <label>Service <select class="input" data-g="prov"><option value="github">GitHub</option><option value="gitlab">GitLab (gitlab.com, from this browser)</option></select></label>
      <label>How <select class="input" data-g="how">
        <option value="org">🏢 Through this org (Named Credential)</option>
        <option value="direct">🌐 From this browser (GitHub token)</option></select></label>
      <label>Repository (owner/name) <input class="input" data-g="repo" placeholder="my-company/salesforce" value="${esc(cfg.owner ? `${cfg.owner}/${cfg.repo}` : '')}"></label>
      <label>Branch <input class="input" data-g="branch" placeholder="uat" value="${esc(cfg.branch || '')}"></label>
      <label>Folder in the repository (optional) <input class="input" data-g="prefix" placeholder="src" value="${esc(cfg.prefix || '')}"></label>
      <label data-only="org">Named Credential API name <input class="input" data-g="nc" placeholder="GitHub" value="${esc(cfg.nc || '')}"></label>
      <label data-only="direct">Token (GitHub: fine-grained, Contents read; GitLab: read_api) <input class="input" type="password" data-g="token" autocomplete="off" value="${esc(tok)}"></label>
      <label>Format <select class="input" data-g="fmt"><option value="auto">Find out (SFDX source or metadata)</option><option value="source">SFDX source (force-app/main/default)</option><option value="mdapi">Metadata format (package.xml, classes/ …)</option></select></label>
      <label>What to deploy <select class="input" data-g="mode"><option value="all">The whole folder</option><option value="delta">Only what changed since…</option></select></label>
      <label data-mode="delta">Since (commit SHA, tag or branch) <input class="input" data-g="base" placeholder="main or a1b2c3d"></label>
      <label class="chk" data-mode="delta"><input type="checkbox" data-g="destroy"> Also delete in the org what was deleted in Git (destructiveChangesPost.xml)</label>
    </div>
    <p class="muted" style="font-size:12px">SFDX source format (force-app/main/default) is converted to metadata format for the deploy; objects are deployed whole. "Only what changed" builds a package.xml for the changed components and takes whole LWC/Aura bundles; deleted files are listed, not deleted in the org.</p>
    <div class="toolbar"><span class="grow"></span><button class="btn primary" data-g="go">📦 Build the deployment zip</button></div><div data-g="res"></div>`, { wide: false, stack: true });
  const g = (n) => body.querySelector(`[data-g="${n}"]`);
  g('how').value = cfg.how === 'direct' ? 'direct' : 'org';
  g('prov').value = cfg.provider === 'gitlab' ? 'gitlab' : 'github';
  const lockHow = () => { const gl = g('prov').value === 'gitlab'; g('how').querySelector('[value="org"]').disabled = gl; if (gl && g('how').value === 'org') { g('how').value = 'direct'; g('how').onchange?.(); } };
  g('prov').onchange = lockHow;
  const sync = () => {
    body.querySelectorAll('[data-only]').forEach((x) => { x.hidden = x.dataset.only !== g('how').value; });
    body.querySelectorAll('[data-mode]').forEach((x) => { x.hidden = x.dataset.mode !== g('mode').value; });
  };
  g('how').onchange = sync; g('mode').onchange = sync; sync(); lockHow();
  g('go').onclick = async () => {
    const how = g('how').value;
    const provider = g('prov').value;
    const permP = how === 'direct' ? chrome.permissions.request({ origins: [`${provider === 'gitlab' ? GL : GH}/*`] }).catch(() => false) : null;
    const [owner, repo] = g('repo').value.trim().split('/');
    const branch = g('branch').value.trim(); const nc = g('nc').value.trim(); const token = g('token').value.trim();
    const base = g('mode').value === 'delta' ? g('base').value.trim() : '';
    const res = g('res'); const st = (t) => { res.innerHTML = `<div class="muted">${esc(t)}</div>`; };
    if (!owner || !repo || !branch) { toast('Fill in the repository (owner/name) and the branch', 'info'); return; }
    if (g('mode').value === 'delta' && !base) { toast('Enter the commit, tag or branch to compare with', 'info'); return; }
    const next = { ...cfg, provider, how, owner, repo, branch, prefix: g('prefix').value.trim(), nc };
    await chrome.storage.local.set({ [key]: next }).catch(() => {});
    g('go').disabled = true;
    try {
      if (how === 'direct') {
        if (!token) throw new Error('Paste a token.');
        if (!(await permP)) throw new Error(`Access to ${provider === 'gitlab' ? 'gitlab.com' : 'api.github.com'} was not allowed.`);
        await setToken(token);
      } else if (!nc) throw new Error('Enter the Named Credential API name.');
      const destroy = !!base && g('destroy').checked;
      const r = await zipFromGit(conn, how, next, token, { base, format: g('fmt').value, destroy }, st);
      const notes = [r.truncated && '⚠️ The repository is very large: GitHub returned only part of the file list.',
        Object.keys(r.gone).length && `🗑 The zip DELETES in the org: ${Object.entries(r.gone).map(([t, m]) => `${t} ${m.join(', ')}`).join('; ')}`,
        r.removed.length && !destroy && `🔴 ${r.removed.length} file(s) were removed in Git but are not deleted in the org: ${r.removed.slice(0, 10).join(', ')}${r.removed.length > 10 ? '…' : ''}`,
        r.plan.skipped.length && `Skipped (not metadata): ${r.plan.skipped.slice(0, 10).join(', ')}${r.plan.skipped.length > 10 ? '…' : ''}`].filter(Boolean);
      body.closest('.modal').remove();
      onFile(r.file, notes);
    } catch (e) { res.innerHTML = `<div class="error-box">${esc(e.message)}</div>`; g('go').disabled = false; }
  };
}
