// 📸 Org Backup: one-click metadata snapshot as a zip, and a diff between two snapshots (or a snapshot and now).
import { $, esc, spinner, errorBox, empty, toast, stamp, load, save } from '../util.js';
import { base64ToBlob, readZip } from '../zip.js';
import { diffHtml } from '../diff.js';
import { zipDiff } from '../more.js';

const TYPES = [['ApexClass', 'Apex classes'], ['ApexTrigger', 'Apex triggers'], ['ApexPage', 'Visualforce pages'], ['ApexComponent', 'Visualforce components'], ['LightningComponentBundle', 'LWC'], ['AuraDefinitionBundle', 'Aura'],
  ['Flow', 'Flows'], ['CustomObject', 'Custom objects (fields, rules, record types)'], ['Layout', 'Page layouts'], ['PermissionSet', 'Permission sets'], ['CustomLabels', 'Custom labels'], ['CustomTab', 'Tabs'], ['CustomApplication', 'Apps'], ['EmailTemplate', 'Email templates'], ['StaticResource', 'Static resources']];
const DEFAULT = new Set(['ApexClass', 'ApexTrigger', 'ApexPage', 'LightningComponentBundle', 'AuraDefinitionBundle', 'Flow', 'CustomObject', 'Layout', 'PermissionSet', 'CustomLabels']);

export function mount(root, ctx) {
  const { conn } = ctx;
  root.innerHTML = `
    <div class="pane-head"><h2>📸 Org Backup</h2>
      <p class="sub">Take a snapshot of this org's metadata as a zip, in one click. Keep the zips (weekly, before a release). Compare two of them, or one with the org right now, to see exactly what changed. Salesforce returns at most 10,000 files and about 400 MB in one retrieve.</p></div>
    <div class="card"><b>Snapshot</b><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:4px;margin:8px 0">${TYPES.map(([t, l]) => `<label class="chk"><input type="checkbox" data-t="${t}" ${DEFAULT.has(t) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
      <div class="toolbar"><label class="chk"><input type="checkbox" data-el="remind"> 🔔 Remind me on Home when the last snapshot of this org is over 7 days old</label><span class="grow"></span><button class="btn primary" data-a="snap">📸 Take snapshot (zip)</button></div><div data-el="snapst"></div></div>
    <div class="card"><b>What changed?</b>
      <div class="toolbar"><label class="btn">📂 Older snapshot<input type="file" accept=".zip" data-el="a" hidden></label><span class="muted" data-el="aname">none</span>
        <span class="muted">vs</span><label class="btn">📂 Newer snapshot<input type="file" accept=".zip" data-el="b" hidden></label><span class="muted" data-el="bname">or the org now</span>
        <span class="grow"></span><button class="btn primary" data-a="cmp">⇄ Compare</button></div>
      <div data-el="cmp"></div></div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);
  const types = () => Object.fromEntries([...root.querySelectorAll('[data-t]:checked')].map((c) => [c.dataset.t, ['*']]));
  let files = { a: null, b: null };
  load('backupRemind', {}).then((r) => { el('remind').checked = !!r[conn.orgId]; }).catch(() => {});
  el('remind').addEventListener('change', async (e) => { const r = await load('backupRemind', {}).catch(() => ({})); r[conn.orgId] = e.target.checked; await save('backupRemind', r).catch(() => {}); });

  async function retrieveNow(onStatus) {
    const t = types(); if (!Object.keys(t).length) throw new Error('Tick at least one type.');
    const r = await conn.retrievePackage(t, onStatus);
    return base64ToBlob(r.zipBase64);
  }
  async function asMap(blob) {
    const z = await readZip(blob); const m = new Map();
    for (const e of z.entries) if (!/\.(png|jpe?g|gif|zip|pdf|woff2?|ttf|ico)$/i.test(e.name) && e.size < 3e6) m.set(e.name.replace(/^unpackaged\//, ''), await z.text(e));
    return m;
  }

  root.addEventListener('change', (e) => {
    const k = e.target.dataset.el; if (k !== 'a' && k !== 'b') return;
    files[k] = e.target.files[0] || null; el(`${k}name`).textContent = files[k] ? files[k].name : (k === 'a' ? 'none' : 'or the org now');
  });
  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'snap') {
      try {
        const blob = await retrieveNow((m) => { el('snapst').innerHTML = spinner(`Retrieving… ${esc(m)}`); });
        const name = `backup_${(conn.org?.Name || conn.host || 'org').replace(/\W+/g, '-')}_${stamp()}.zip`;
        const u = URL.createObjectURL(blob); const x = document.createElement('a'); x.href = u; x.download = name; x.click(); setTimeout(() => URL.revokeObjectURL(u), 2000);
        load('backupLast', {}).then((l) => save('backupLast', { ...l, [conn.orgId]: Date.now() })).catch(() => {});
        el('snapst').innerHTML = `<div class="ok-box">✅ ${esc(name)} saved (${(blob.size / 1048576).toFixed(1)} MB). Keep it with your other snapshots.</div>`;
      } catch (err) { el('snapst').innerHTML = errorBox(err); }
    }
    if (a === 'cmp') {
      if (!files.a) { toast('Pick the older snapshot zip first', 'info'); return; }
      const out = el('cmp');
      try {
        out.innerHTML = spinner('Reading the older snapshot…');
        const A = await asMap(files.a);
        const B = await asMap(files.b || await retrieveNow((m) => { out.innerHTML = spinner(`Retrieving the org now… ${esc(m)}`); }));
        const d = zipDiff(A, B).filter((x) => x.name !== 'package.xml');
        const icon = { added: '🟢 added', removed: '🔴 removed', changed: '🟡 changed' };
        out.innerHTML = d.length ? `<div class="toolbar"><b>${d.length} file(s) differ</b>: ${['added', 'changed', 'removed'].map((k) => `${d.filter((x) => x.kind === k).length} ${k}`).join(', ')}</div>
          <div style="max-height:40vh;overflow:auto">${d.map((x, i) => `<div><a href="#" data-d="${i}">${esc(x.name)}</a> <span class="muted mini">${icon[x.kind]}</span></div>`).join('')}</div><div data-el="one" style="margin-top:8px"></div>`
          : empty('No differences in these types.');
        out.onclick = (ev) => {
          const l = ev.target.closest('[data-d]'); if (!l) return; ev.preventDefault();
          const x = d[+l.dataset.d];
          el('one').innerHTML = `<h4>${esc(x.name)}</h4><div style="max-height:55vh;overflow:auto">${diffHtml(A.get(x.name) || '', B.get(x.name) || '', files.a.name, files.b ? files.b.name : 'Org now')}</div>`;
        };
      } catch (err) { out.innerHTML = errorBox(err); }
    }
  });
  return {};
}
