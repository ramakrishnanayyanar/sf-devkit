// Floating SF DevKit helper ("Kit", our mascot) on the right edge of Salesforce pages, like Salesforce Inspector.
// Click it for a small menu: this record, quick tools, search. Drag it up or down; the spot is remembered.
// It reads only the page address (to find the record Id); it does not read page content.
(() => {
  if (window.top !== window || document.getElementById('sfdk-host')) return;
  const FONT = 'font:13px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  const recordIdFromUrl = () => {
    const m = location.pathname.match(/\/lightning\/r\/(?:\w+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/)
      || location.pathname.match(/^\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/);
    return m && /\d/.test(m[1]) ? m[1] : null;
  };
  // Kit: a little cloud with code-bracket eyes standing on the green bar from the SF DevKit logo.
  const KIT = `<svg viewBox="0 0 64 64" aria-hidden="true"><g fill="#ea580c"><circle cx="20" cy="35" r="14.5"/><circle cx="33" cy="26" r="17.5"/><circle cx="46" cy="35" r="14.5"/><rect x="13" y="33" width="40" height="17.5" rx="8.5"/></g>
    <g fill="#fff"><circle cx="20" cy="35" r="12"/><circle cx="33" cy="26" r="15"/><circle cx="46" cy="35" r="12"/><rect x="15.5" y="34" width="35" height="14" rx="7"/></g>
    <path d="M26 29l-4 4 4 4M40 29l4 4-4 4" fill="none" stroke="#ea580c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M29 41q4 3 8 0" fill="none" stroke="#ea580c" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="21" cy="40" r="2.2" fill="#ff9aa2" opacity=".8"/><circle cx="45" cy="40" r="2.2" fill="#ff9aa2" opacity=".8"/>
    <rect x="14" y="54" width="36" height="5" rx="2.5" fill="#45c65a"/></svg>`;

  function alive() { try { return !!chrome.runtime?.id; } catch (e) { return false; } }
  function send(msg) {
    if (!alive()) { note('SF DevKit was updated. Refresh this page (F5) to use it again.'); return false; }
    try { chrome.runtime.sendMessage(msg); return true; } catch (e) { note('SF DevKit was updated. Refresh this page (F5) to use it again.'); return false; }
  }
  function note(msg) {
    const d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText = `position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#7a3a12;color:#fff;padding:8px 14px;border-radius:6px;z-index:2147483601;${FONT}`;
    document.documentElement.appendChild(d);
    setTimeout(() => d.remove(), 3500);
  }

  function mount(posY) {
    const host = document.createElement('div');
    host.id = 'sfdk-host';
    const root = host.attachShadow({ mode: 'closed' });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = (t) => host.classList.toggle('dark', t === 'dark' || (t !== 'light' && dark.matches));
    let themePref = 'auto';
    chrome.storage.local.get('theme').then((o) => applyTheme(themePref = o.theme || 'auto')).catch(() => {});
    chrome.storage.onChanged.addListener((c) => { if (c.theme) applyTheme(themePref = c.theme.newValue || 'auto'); });
    dark.addEventListener('change', () => applyTheme(themePref));
    root.innerHTML = `
      <style>
        /* Same look as the app: light = maple wood + orange, dark = walnut + orange. */
        :host { --bg: #fff; --tx: #2a1a0e; --mu: #7a6a5c; --ln: #e7e2dc; --bt: #f6f1eb; --bh: #fff1e6; --ac: #ea580c;
          --wood: linear-gradient(180deg, rgba(255,248,238,.55), rgba(255,244,230,.35)), repeating-linear-gradient(97deg, #e2c39c 0 7px, #d8b68c 7px 12px, #e8cba6 12px 19px, #d2ae82 19px 23px); --wt: #3b2414; --wm: #7a5a40; }
        :host(.dark) { --bg: #18181b; --tx: #ececec; --mu: #a1a1aa; --ln: #2a2a2e; --bt: #232327; --bh: #2a1a0e; --ac: #fb923c;
          --wood: linear-gradient(180deg, rgba(22,12,5,.35), rgba(22,12,5,.62)), repeating-linear-gradient(97deg, #7b4a27 0 7px, #6a3d1f 7px 12px, #84522d 12px 19px, #5f361b 19px 23px); --wt: #f6e8d8; --wm: #d9bfa3; }
        .h { position: fixed; right: -14px; top: ${posY}%; transform: translateY(-50%); z-index: 2147483000; width: 58px; height: 56px; padding: 0 14px 0 4px;
             background: var(--wood); border: 1px solid var(--ln); border-right: none; border-radius: 16px 0 0 16px; box-shadow: -2px 4px 14px rgba(60,30,10,.25);
             cursor: grab; opacity: .8; transition: right .15s, opacity .15s; display: flex; align-items: center; touch-action: none; }
        .h:hover, .h.open { right: 0; opacity: 1; }
        .h::before { content: 'SF DevKit'; position: absolute; right: 100%; margin-right: 6px; white-space: nowrap; background: linear-gradient(135deg, #fb923c, #ea580c); color: #fff; ${FONT}; font-weight: 600;
             font-size: 12px; padding: 4px 10px; border-radius: 12px; opacity: 0; pointer-events: none; transition: opacity .15s; box-shadow: 0 4px 12px rgba(234,88,12,.35); }
        .h:hover::before { opacity: 1; } .h.open::before { opacity: 0; }
        .h svg { width: 46px; height: 46px; animation: bob 3s ease-in-out infinite; }
        @keyframes bob { 50% { transform: translateY(-2px); } }
        @media (prefers-reduced-motion: reduce) { .h svg { animation: none; } }
        .m { position: fixed; right: 64px; z-index: 2147483001; width: 290px; background: var(--bg); color: var(--tx); border: 1px solid var(--ln); border-radius: 18px;
             box-shadow: 0 14px 40px rgba(40,20,5,.3); ${FONT}; padding: 0 10px 10px; display: none; overflow: hidden; }
        .m.open { display: block; }
        .hd { display: flex; align-items: center; gap: 8px; margin: 0 -10px 8px; padding: 10px 12px; background: var(--wood); color: var(--wt); }
        .hd svg { width: 34px; height: 34px; } .hd b { font-size: 14px; } .hd small { color: var(--wm); display: block; }
        .sec { font-size: 11px; font-weight: 700; color: var(--ac); text-transform: uppercase; letter-spacing: .05em; margin: 9px 0 4px; }
        .g { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
        button.a { text-align: left; font: inherit; background: var(--bt); border: 1px solid transparent; border-radius: 10px; padding: 6px 8px; cursor: pointer; color: var(--tx); transition: background .12s, border-color .12s, transform .12s; }
        button.a:hover, button.a:focus-visible { background: var(--bh); border-color: var(--ac); outline: none; transform: translateX(1px); }
        button.wide { grid-column: 1 / -1; }
        .s { width: 100%; box-sizing: border-box; font: inherit; padding: 7px 9px; border: 1px solid var(--ln); border-radius: 10px; background: var(--bt); color: var(--mu); text-align: left; cursor: text; }
        .s:hover { border-color: var(--ac); }
        .f { display: flex; justify-content: space-between; margin-top: 8px; font-size: 12px; } .f a { color: var(--ac); cursor: pointer; }
      </style>
      <div class="h" role="button" tabindex="0" aria-label="SF DevKit menu" title="SF DevKit (drag to move)">${KIT}</div>
      <div class="m" role="menu">
        <div class="hd">${KIT}<div><b>SF DevKit</b><small data-ctx></small></div></div>
        <button class="s" data-act="search">🔍 Search Setup, metadata, records… <span style="float:right">Ctrl+Shift+K</span></button>
        <div data-rec></div><div data-page></div>
        <div class="sec">Tools</div>
        <div class="g">
          <button class="a" data-tab="export">📤 Data Export</button><button class="a" data-tab="dataimport">📥 Data Import</button>
          <button class="a" data-tab="soql">🔎 SOQL</button><button class="a" data-tab="logs">📜 Debug Logs</button>
          <button class="a" data-tab="deployments">🚀 Deployments</button><button class="a" data-tab="useraccess">📋 User Access</button>
          <button class="a" data-act="bug">🐞 Bug report</button><button class="a" data-act="speed">⏱ Page speed</button>
          <button class="a" data-tab="codeedit">✏️ Code Editor</button><button class="a" data-act="record">⏺ Record guide</button>
          <button class="a wide" data-tab="">🧰 Open SF DevKit</button>
        </div>
        <div class="f"><a data-act="hidepage">Hide on this page</a></div>
      </div>`;
    const h = root.querySelector('.h');
    const m = root.querySelector('.m');
    const tools = () => window.__sfdkTools || {};
    function draw() {
      const id = recordIdFromUrl();
      const obj = (location.pathname.match(/\/lightning\/r\/(\w+)\//) || [])[1];
      const okObj = obj && !/^\w{15,18}$/.test(obj) && /^[A-Za-z]\w*$/.test(obj);
      const custom = okObj && /__(c|mdt|e|x|b)$/.test(obj); // custom objects aren't in the Object Reference
      root.querySelector('[data-ctx]').textContent = id ? `${obj && !/^\w{15,18}$/.test(obj) ? obj : 'Record'} ${id}` : location.pathname.startsWith('/lightning/setup') ? 'Setup' : 'Salesforce';
      root.querySelector('[data-rec]').innerHTML = id ? `<div class="sec">This record</div><div class="g">
        <button class="a wide" data-act="inspect">🧾 Show all data (Inspect record)</button>
        <button class="a" data-act="copyid">📋 Copy Id</button><button class="a" data-act="link">🔗 Copy link</button>
        <button class="a" data-act="api">🏷 Field API names</button><button class="a" data-act="query">🔎 Query record</button>
        <button class="a wide" data-act="access">🔐 Who can see this record?</button>
        <button class="a wide" data-act="files">📎 Files &amp; Attachments</button>
        <button class="a wide" data-act="pageinfo">📄 Page Explorer: which page, actions & filters</button>
        ${okObj ? `${custom ? '' : `<button class="a" data-act="docs" title="Salesforce Object Reference for ${obj}">📖 ${obj} docs</button>`}<button class="a${custom ? ' wide' : ''}" data-act="objmgr">🛠 Object Manager</button>` : ''}</div>` : '';
      // Other pages get their own shortcuts.
      const flow = /flowBuilder\.app/.test(location.pathname);
      // Code shown on this page (Setup detail pages put the Id in ?address=/01p…; Classic uses the path).
      let href = location.pathname + location.search;
      try { href = decodeURIComponent(href); } catch (e) { /* keep */ }
      const code = (href.match(/\/((01p|01q|066|099|0Rb|0Ab)[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?)(?=[/?&#]|$)/) || []);
      const codeKind = { '01p': 'Apex class', '01q': 'Apex trigger', '066': 'Visualforce page', '099': 'Visualforce component', '0Rb': 'LWC', '0Ab': 'Aura component' }[code[2]];
      const setup = location.pathname.startsWith('/lightning/setup/');
      root.querySelector('[data-page]').innerHTML = codeKind || (!id && (flow || setup)) ? `<div class="sec">This page</div><div class="g">
        ${codeKind ? `<button class="a wide" data-act="editcode" data-code="${code[1]}">✏️ Edit this ${codeKind} in Code Editor</button>` : ''}
        ${flow ? '<button class="a wide" data-tab="flowviz">🌊 Open Flow Visualizer</button>' : ''}
        ${setup ? '<button class="a wide" data-act="otherorg">🔀 Open this Setup page in another org</button>' : ''}</div>` : '';
    }
    function place() {
      const r = h.getBoundingClientRect();
      m.style.top = `${Math.max(8, Math.min(innerHeight - m.offsetHeight - 8, r.top + r.height / 2 - m.offsetHeight / 2))}px`;
    }
    const toggle = (open = !m.classList.contains('open')) => { if (open) draw(); m.classList.toggle('open', open); h.classList.toggle('open', open); if (open) place(); };
    // Drag up/down; a click without moving opens the menu.
    let drag = null;
    h.addEventListener('pointerdown', (e) => { drag = { y: e.clientY, moved: false }; h.setPointerCapture(e.pointerId); });
    h.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (Math.abs(e.clientY - drag.y) > 4) drag.moved = true;
      if (drag.moved) { h.style.top = `${Math.max(6, Math.min(94, (e.clientY / innerHeight) * 100))}%`; if (m.classList.contains('open')) place(); }
    });
    h.addEventListener('pointerup', () => {
      if (!drag) return;
      const moved = drag.moved; drag = null;
      if (moved) { try { chrome.storage.local.set({ floatY: parseFloat(h.style.top) }); } catch (e) { /* updated */ } } else toggle();
    });
    h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
    document.addEventListener('pointerdown', (e) => { if (!e.composedPath().includes(host)) toggle(false); }, true);
    m.addEventListener('click', (e) => {
      const b = e.target.closest('button, a');
      if (!b) return;
      const act = b.dataset.act;
      const id = recordIdFromUrl();
      toggle(false);
      if (b.dataset.tab !== undefined) {
        const o = (location.pathname.match(/\/lightning\/r\/([A-Za-z]\w*)\//) || [])[1];
        const ro = o && !/^\w{15,18}$/.test(o) ? o : 'Record';
        const arg = id ? `${['soql', 'export'].includes(b.dataset.tab) ? 'rec' : 'page'}:${ro}:${id}` : undefined; // SOQL/Export open with this record written
        send({ type: 'sfdk-open', from: location.hostname, tab: b.dataset.tab || undefined, arg }); return;
      }
      if (act === 'inspect') send({ type: 'sfdk-open', from: location.hostname, record: id });
      if (act === 'copyid' && id) navigator.clipboard.writeText(id).then(() => note(`Copied ${id}`));
      const obj = (location.pathname.match(/\/lightning\/r\/([A-Za-z]\w*)\//) || [])[1];
      if (act === 'docs' && obj) window.open(`https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-${obj.toLowerCase()}.html`, '_blank', 'noopener');
      if (act === 'editcode' && /^\w{15,18}$/.test(b.dataset.code || '')) send({ type: 'sfdk-open', from: location.hostname, tab: 'codeedit', arg: `id:${b.dataset.code}` });
      if (act === 'link') navigator.clipboard.writeText(location.origin + location.pathname).then(() => note('Record link copied'));
      const recObj = obj && !/^\w{15,18}$/.test(obj) ? obj : 'Record'; // console URLs have no object name; the app works it out from the Id
      if (act === 'query' && id) send({ type: 'sfdk-open', from: location.hostname, tab: 'soql', arg: `rec:${recObj}:${id}` });
      if (act === 'files' && id) send({ type: 'sfdk-open', from: location.hostname, tab: 'files', arg: id });
      if (act === 'access' && id) send({ type: 'sfdk-open', from: location.hostname, tab: 'perms', arg: `rec:${recObj}:${id}` });
      if (act === 'pageinfo' && id) send({ type: 'sfdk-open', from: location.hostname, tab: 'pageexplorer', arg: `rec:${recObj}:${id}` });
      if (act === 'otherorg') (window.__sfdkOpenNav ? window.__sfdkOpenNav('Switch org') : note('Refresh the page to use this.'));
      if (act === 'objmgr' && obj) window.open(`${location.origin}/lightning/setup/ObjectManager/${encodeURIComponent(obj)}/Details/view`, '_blank', 'noopener');
      if (act === 'api') (window.__sfdkToggleApiNames || (() => note('Refresh the page to use this.')))();
      if (act === 'search') (window.__sfdkOpenNav || (() => note('Refresh the page to use search.')))();
      if (!alive() && ['bug', 'speed', 'guide', 'record'].includes(act)) { note('SF DevKit was updated. Refresh this page (F5) to use it again.'); return; }
      if (act === 'bug') tools().bugReport?.();
      if (act === 'speed') tools().pageSpeed?.();
      if (act === 'guide') tools().pickGuide?.();
      if (act === 'record') tools().recordGuide?.();
      if (act === 'hidepage') host.remove();
    });
    document.documentElement.appendChild(host);
  }

  chrome.storage.local.get(['showFloat', 'floatY']).then((o) => { if (o.showFloat !== false) mount(Number.isFinite(o.floatY) ? o.floatY : 50); }).catch(() => {});
})();

// Org identity: a coloured favicon and a short tab label per org, so production, sandboxes
// and other orgs can't be mixed up. Uses only the page address; turn off from the command palette.
(() => {
  if (window.top !== window) return;
  const host = location.hostname;
  const kind = /--|\.sandbox\./i.test(host) ? 'SBX' : /scratch/i.test(host) ? 'SCR' : /\.develop\.|-dev-ed\./i.test(host) ? 'DEV' : /\.trailblaze\./i.test(host) ? 'TRL' : 'PROD';
  // Same org on lightning.force.com, my.salesforce.com and setup domains: key on the My Domain name.
  const orgKey = host.split('.')[0].replace(/--c$/, '').toLowerCase();
  const PALETTE = ['#0b5cab', '#2e844a', '#8e44ad', '#d35400', '#16a085', '#c0392b', '#2c3e50', '#b8860b', '#0097a7', '#6d4c41'];
  const hash = [...orgKey].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

  function icon(color, text) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
    if (kind === 'PROD') { g.lineWidth = 6; g.strokeStyle = '#c23934'; g.stroke(); }
    g.fillStyle = '#fff';
    g.font = 'bold 26px -apple-system, Segoe UI, Roboto, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 32, 34);
    return c.toDataURL('image/png');
  }

  function apply(color, letters) {
    const url = icon(color, letters);
    let changed = false;
    document.querySelectorAll('link[rel~="icon"]').forEach((l) => { if (l.href !== url) { l.href = url; changed = true; } });
    if (!document.querySelector('link[rel~="icon"]')) {
      const l = document.createElement('link'); l.rel = 'icon'; l.href = url; document.head && document.head.appendChild(l); changed = true;
    }
    const tag = `[${kind}] `;
    if (document.title && !document.title.startsWith(tag)) document.title = tag + document.title.replace(/^\[(PROD|SBX|DEV|SCR|TRL)\] /, '');
    return changed;
  }

  chrome.storage.local.get(['orgIdentity', 'orgColors']).then((o) => {
    if (o.orgIdentity === false) return;
    const colors = o.orgColors || {};
    const color = colors[orgKey] || (kind === 'PROD' ? '#c23934' : PALETTE[hash % PALETTE.length]);
    const letters = orgKey.replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase() || kind[0];
    apply(color, letters);
    // Salesforce swaps the title and icon as you navigate; keep ours on top.
    setInterval(() => apply(color, letters), 2000);
  }).catch(() => {});
})();
