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
        .h { position: fixed; right: -10px; top: ${posY}%; transform: translateY(-50%); z-index: 2147483000; width: 30px; height: 32px; padding: 0 10px 0 2px;
             background: var(--wood); border: 1px solid var(--ln); border-right: none; border-radius: 10px 0 0 10px; box-shadow: -2px 4px 14px rgba(60,30,10,.25);
             cursor: grab; opacity: .8; transition: right .15s, opacity .15s; display: flex; align-items: center; touch-action: none; }
        .h:hover, .h.open { right: 0; opacity: 1; }
        .h::before { content: 'SF DevKit'; position: absolute; right: 100%; margin-right: 6px; white-space: nowrap; background: linear-gradient(135deg, #fb923c, #ea580c); color: #fff; ${FONT}; font-weight: 600;
             font-size: 12px; padding: 4px 10px; border-radius: 12px; opacity: 0; pointer-events: none; transition: opacity .15s; box-shadow: 0 4px 12px rgba(234,88,12,.35); }
        .h:hover::before { opacity: 1; } .h.open::before { opacity: 0; }
        .h svg { width: 28px; height: 28px; animation: bob 3s ease-in-out infinite; }
        @keyframes bob { 50% { transform: translateY(-2px); } }
        @media (prefers-reduced-motion: reduce) { .h svg { animation: none; } }
        .m { position: fixed; right: 38px; z-index: 2147483001; width: 320px; max-height: calc(100vh - 16px); overflow-y: auto !important; background: var(--bg); color: var(--tx); border: 1px solid var(--ln); border-radius: 18px;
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
        .tb { display: flex; gap: 4px; margin: 0 0 6px; } .tb button { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font: inherit; font-weight: 600; background: var(--bt); color: var(--tx); border: 1px solid var(--ln); border-radius: 10px; padding: 5px; cursor: pointer; }
        .tb button.on { border-color: var(--ac); color: var(--ac); background: var(--bh); }
        .in { width: 100%; box-sizing: border-box; font: inherit; padding: 6px 8px; border: 1px solid var(--ln); border-radius: 10px; background: var(--bg); color: var(--tx); }
        textarea.in { font: 12px ui-monospace, Menlo, Consolas, monospace; resize: vertical; min-height: 54px; }
        .u { border: 1px solid var(--ln); border-radius: 10px; padding: 6px 8px; margin-top: 5px; } .u b { display: block; } .u small { color: var(--mu); display: block; overflow-wrap: anywhere; }
        .u .row { display: flex; gap: 4px; margin-top: 5px; flex-wrap: wrap; } .u .row button { font: inherit; font-size: 12px; background: var(--bt); color: var(--tx); border: 1px solid var(--ln); border-radius: 8px; padding: 3px 7px; cursor: pointer; }
        .u .row button:hover { border-color: var(--ac); }
        .qr { max-height: 220px; overflow: auto; margin-top: 6px; border: 1px solid var(--ln); border-radius: 8px; }
        .qr table { border-collapse: collapse; font-size: 12px; width: max-content; min-width: 100%; } .qr th, .qr td { border-bottom: 1px solid var(--ln); padding: 3px 6px; text-align: left; white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
        .qr th { position: sticky; top: 0; background: var(--bt); }
        .kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; margin-top: 6px; font-size: 12px; } .kv > span:nth-child(odd) { color: var(--mu); font-weight: 600; } .kv > span { overflow-wrap: anywhere; }
        .kv a, .lk a { color: var(--ac); cursor: pointer; text-decoration: none; } .lk { font-size: 12px; margin-top: 4px; }
        .ol { margin-top: 4px; } .ol button { display: block; width: 100%; text-align: left; font: inherit; font-size: 12px; background: none; border: none; border-bottom: 1px solid var(--ln); color: var(--tx); padding: 4px 2px; cursor: pointer; } .ol button:hover { color: var(--ac); }
        .bs { display: grid; gap: 4px; margin-top: 6px; }
        .cd { border: 1px solid var(--ln); border-radius: 12px; padding: 8px 10px; margin-top: 8px; background: var(--bg); }
        .ct { font-weight: 700; display: flex; align-items: center; gap: 6px; } .tg { font-size: 10px; font-weight: 700; color: var(--ac); border: 1px solid var(--ac); border-radius: 999px; padding: 0 6px; }
        .cd .kv { grid-template-columns: 82px 1fr; margin-top: 4px; } .mu { color: var(--mu); }
        .chs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; } .ch { font-size: 11px; color: var(--ac) !important; border: 1px solid var(--ln); background: var(--bt); border-radius: 999px; padding: 2px 8px; text-decoration: none; } .ch:hover { border-color: var(--ac); } button.ch { cursor: pointer; font-family: inherit; }
        .bs3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(90px, 1fr)); gap: 4px; margin-top: 8px; } .bs3 button.a { text-align: center; }
        .msg { color: var(--mu); font-size: 12px; margin-top: 5px; } .err { color: #c23934; }
        .m { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--ac) transparent; overscroll-behavior: contain; }
        /* Small screens (13" laptops, zoomed pages): tighter spacing so the whole menu fits; it still scrolls if not. */
        @media (max-height: 860px) {
          .m { font-size: 12px; padding: 0 8px 8px; } .hd { padding: 6px 10px; margin: 0 -8px 6px; } .hd svg { width: 26px; height: 26px; }
          .sec { margin: 6px 0 3px; } button.a { padding: 4px 7px; } .g { gap: 3px; } .s { padding: 5px 8px; } .tb button { padding: 3px; }
          textarea.in { min-height: 40px; } .qr { max-height: 150px; }
        }
        @media (max-height: 640px) { .g { grid-template-columns: 1fr 1fr 1fr; } button.wide { grid-column: 1 / -1; } }
        /* A Quick tab opens in its own column on the left, so the whole menu stays on one screen. */
        .m.wide { width: 670px; padding-left: 350px; } .m.wide .hd { margin-left: -350px; }
        .m.wide .qp { position: absolute; left: 10px; width: 330px; bottom: 10px; overflow-y: auto; scrollbar-width: thin; padding-right: 2px; }
        .m.wide .qp [data-pn] > .in:first-child, .m.wide .qp textarea { margin-top: 0; }
        .f { display: flex; justify-content: space-between; margin-top: 8px; font-size: 12px; } .f a { color: var(--ac); cursor: pointer; }
      </style>
      <div class="h" role="button" tabindex="0" aria-label="SF DevKit menu" title="SF DevKit (drag to move)">${KIT}</div>
      <div class="m" role="menu">
        <div class="hd">${KIT}<div><b>SF DevKit</b><small data-ctx></small></div></div>
        <button class="s" data-act="search">🔍 Search Setup, metadata, records… <span style="float:right">Ctrl+Shift+K</span></button>
        <div data-rec></div><div data-page></div>
        <div class="sec">Quick</div>
        <div class="tb"><button data-pane="obj">🗂 Object</button><button data-pane="users">👤 Users</button><button data-pane="query">🔎 Query</button><button data-pane="org">🏢 Org</button></div>
        <div class="qp"><div data-pn="obj" hidden><input class="in" data-oq placeholder="Record Id, Id prefix or object name" aria-label="Record Id, Id prefix or object name"><div data-ores></div></div>
        <div data-pn="org" hidden><div data-orgres></div></div>
        <div data-pn="users" hidden><input class="in" data-uq placeholder="Name, username, email or alias" aria-label="Search users"><div data-ures></div></div>
        <div data-pn="query" hidden><textarea class="in" data-qq aria-label="SOQL query" placeholder="SELECT Id, Name FROM Account LIMIT 10"></textarea>
          <div class="row" style="display:flex;gap:4px;margin-top:4px"><button class="a" data-act="qrun">▶ Run (Ctrl+Enter)</button><button class="a" data-act="qopen">SOQL ↗</button><button class="a" data-act="qexp">Data Export ↗</button></div><div data-qres></div></div></div>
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
    function layout() {
      const qp = m.querySelector('.qp');
      const wide = false; // one vertical column (asked for); the .wide styles stay unused
      m.classList.toggle('wide', wide);
      qp.style.top = wide ? `${m.querySelector('.hd').offsetHeight + 8}px` : '';
    }
    function place() {
      layout();
      // Fit the window's visible height (zoom and small screens): the menu scrolls inside when taller.
      const vh = Math.round(window.visualViewport?.height || innerHeight);
      m.style.maxHeight = `${vh - 16}px`;
      const mh = Math.min(m.offsetHeight, vh - 16);
      const r = h.getBoundingClientRect();
      m.style.top = `${Math.max(8, Math.min(vh - mh - 8, r.top + r.height / 2 - mh / 2))}px`;
    }
    window.addEventListener('resize', () => { if (m.classList.contains('open')) place(); });
    window.__sfdkMenu = (open) => toggle(open); // the docked search's "← Menu" 
    const toggle = (open = !m.classList.contains('open')) => { if (open) { draw(); autoPane(); } m.classList.toggle('open', open); h.classList.toggle('open', open); if (open) place(); };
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
    // ---------- Quick: users (Login as / incognito) and a query, without opening the app ----------
    const ex = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const get = (path) => new Promise((res, rej) => {
      if (!alive()) { rej(new Error('SF DevKit was updated. Refresh this page (F5).')); return; }
      chrome.runtime.sendMessage({ type: 'sfdk-get', path }, (r) => { void chrome.runtime.lastError; r && r.ok ? res(r.data) : rej(new Error((r && r.error) || 'No answer')); });
    });
    const soql = (q) => get(`/services/data/{v}/query?q=${encodeURIComponent(q)}`);
    let pane = '';
    const showPane = (p) => {
      pane = pane === p ? '' : p;
      m.querySelectorAll('[data-pane]').forEach((x) => x.classList.toggle('on', x.dataset.pane === pane));
      m.querySelectorAll('[data-pn]').forEach((x) => { x.hidden = x.dataset.pn !== pane; });
      layout();
      try { if (pane !== 'obj') chrome.storage.local.set({ miniPane: pane }); } catch (e) { /* updated */ }
      if (pane === 'obj' && !oq.value) { oq.value = recordIdFromUrl() || pageObject() || ''; lookObj(); }
      if (pane === 'org') loadOrg();
      const f = pane && m.querySelector({ users: '[data-uq]', query: '[data-qq]', obj: '[data-oq]' }[pane]); if (f) f.focus();
      place();
    };
    // Object opens by itself only on a record page (with that record); elsewhere it stays closed. Other tabs come back as left.
    let savedPane = '';
    try { chrome.storage.local.get('miniPane').then((o) => { savedPane = o.miniPane || ''; }); } catch (e) { /* updated */ }
    function autoPane() {
      const id = recordIdFromUrl();
      if (id) { if (oq.value !== id) { oq.value = id; ores.innerHTML = ''; } if (pane !== 'obj') { pane = ''; showPane('obj'); } if (!ores.innerHTML) lookObj(); return; }
      if (pane === 'obj' || (!pane && savedPane === 'obj')) { pane = 'obj'; showPane('obj'); savedPane = ''; return; } // closes it
      if (!pane && savedPane) { showPane(savedPane); savedPane = ''; }
    }
    // ---------- Quick › Object: record Id, Id prefix or object name → what it is, links and Show all data ----------
    const pageObject = () => { const o = (location.pathname.match(/\/lightning\/[ro]\/([A-Za-z]\w*)\//) || [])[1]; return o && !/^\w{15,18}$/.test(o) ? o : ''; };
    let gl = null; // describeGlobal, once per page
    const globalList = async () => (gl ||= (await get('/services/data/{v}/sobjects/')).sobjects);
    const oq = m.querySelector('[data-oq]'), ores = m.querySelector('[data-ores]');
    const setup = (path) => `${location.origin}/lightning/setup/ObjectManager/${path}`;
    const when = (d, by) => (d ? `${new Date(d).toLocaleString()}${by ? ` (${ex(by)})` : ''}` : '');
    async function lookObj() {
      const t = oq.value.trim();
      if (!t) { ores.innerHTML = ''; return; }
      ores.innerHTML = '<div class="msg">Looking…</div>';
      try {
        const all = await globalList();
        const isId = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(t) && /\d/.test(t);
        let list = isId || /^[a-zA-Z0-9]{3}$/.test(t) ? all.filter((o) => o.keyPrefix && o.keyPrefix === t.slice(0, 3)) : [];
        if (!list.length && !isId) { const k = t.toLowerCase(); list = all.filter((o) => o.name.toLowerCase() === k || o.label.toLowerCase() === k); if (!list.length) list = all.filter((o) => o.name.toLowerCase().includes(k) || o.label.toLowerCase().includes(k)).slice(0, 10); }
        if (oq.value.trim() !== t) return;
        if (!list.length) { ores.innerHTML = '<div class="msg">Nothing matches.</div>'; return; }
        if (list.length > 1 && !isId) { ores.innerHTML = `<div class="ol">${list.map((o) => `<button data-opick="${ex(o.name)}">${ex(o.label)} <small style="color:var(--mu)">${ex(o.name)}${o.keyPrefix ? ` · ${ex(o.keyPrefix)}` : ''}</small></button>`).join('')}</div>`; place(); return; }
        const o = list[0];
        let rec = '';
        if (isId) {
          const d = await get(`/services/data/{v}/sobjects/${o.name}/describe`);
          const has = (n) => d.fields.some((f) => f.name === n);
          const nameF = (d.fields.find((f) => f.nameField) || {}).name;
          const ownerRel = d.fields.some((f) => f.name === 'OwnerId' && (f.referenceTo || []).length) ? 'Owner.Name' : '';
          const cols = ['Id', nameF, has('RecordTypeId') && 'RecordType.Name', has('RecordTypeId') && 'RecordType.DeveloperName', ownerRel, has('CreatedDate') && 'CreatedDate', has('CreatedById') && 'CreatedBy.Name', has('LastModifiedDate') && 'LastModifiedDate', has('LastModifiedById') && 'LastModifiedBy.Name'].filter(Boolean);
          const r = (await soql(`SELECT ${[...new Set(cols)].join(', ')} FROM ${o.name} WHERE Id = '${t}'`).catch(() => ({ records: [] }))).records[0];
          const row = (k, v) => (v ? `<span>${k}</span><span>${v}</span>` : '');
          rec = r ? `<div class="cd"><div class="ct">🧾 Record</div><div class="kv">${row('Name', nameF ? `<b>${ex(r[nameF])}</b>` : '')}
              ${row('Record type', has('RecordTypeId') ? (r.RecordType ? `${ex(r.RecordType.Name)} <small class="mu">${ex(r.RecordType.DeveloperName)}</small>` : '<span class="mu">Master</span>') : '<span class="mu">Master (no record types on this object)</span>')}
              ${row('Owner', ex(r.Owner?.Name))}${row('Id', `<a data-ocopy="${ex(r.Id)}" title="Copy">${ex(r.Id)} 📋</a>`)}
              ${row('Created', r.CreatedDate ? when(r.CreatedDate, r.CreatedBy?.Name) : '')}${row('Modified', r.LastModifiedDate ? when(r.LastModifiedDate, r.LastModifiedBy?.Name) : '')}</div>
              <div class="chs"><span class="mu" style="font-size:11px">Copy as</span><button class="ch" data-ocas="json" data-oo="${ex(o.name)}" data-oi="${ex(t)}" title="Every field of this record as JSON">{ } JSON</button><button class="ch" data-ocas="where" data-oo="${ex(o.name)}" data-oi="${ex(t)}" title="A SOQL query for this record">WHERE Id</button><button class="ch" data-ocas="row" data-oo="${ex(o.name)}" data-oi="${ex(t)}" title="Header + values of the fields you can set, ready to paste into Excel or Data Import">⇥ Import row</button></div>
              <div class="chs"><button class="ch" data-ohist="${ex(o.name)}|${ex(t)}" title="The last tracked field changes: who, when, old and new value">🕘 Last changes</button></div><div data-ohout></div></div>`
            : '<div class="msg">No record with this Id that you can see.</div>';
        }
        const custom = /__(c|mdt|e|x|b)$/.test(o.name);
        const chip = (href, label) => `<a class="ch" target="_blank" rel="noopener" href="${ex(href)}">${label}</a>`;
        ores.innerHTML = `<div class="cd"><div class="ct">🗂 ${ex(o.label)} <span class="tg">${custom ? 'Custom' : 'Standard'}</span></div>
            <div class="kv"><span>API name</span><span><a data-ocopy="${ex(o.name)}" title="Copy">${ex(o.name)} 📋</a></span><span>Key prefix</span><span>${ex(o.keyPrefix || '—')}</span></div>
            <div class="chs">${chip(setup(`${o.name}/FieldsAndRelationships/view`), 'Fields')}${chip(setup(`${o.name}/RecordTypes/view`), 'Record Types')}${chip(`${location.origin}/lightning/o/${o.name}/list`, 'List view')}${custom ? '' : chip(`https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-${o.name.toLowerCase()}.html`, 'Docs ↗')}</div></div>${rec}
          <div class="bs3">${isId ? `<button class="a" data-oall="${ex(t)}">🧾 All data</button><button class="a" data-oq2="${ex(o.name)}|${ex(t)}">🔎 Query</button>` : `<button class="a" data-oq3="${ex(o.name)}">🔎 Query ${ex(o.name)}</button>`}<button class="a" data-ometa="${ex(o.name)}">🗂 Fields</button></div>`;
      } catch (err) { ores.innerHTML = `<div class="msg err">${ex(err.message)}</div>`; }
      place();
    }
    let oTimer = 0;
    oq.addEventListener('input', () => { clearTimeout(oTimer); oTimer = setTimeout(lookObj, 350); });

    // ---------- Quick › Org: who and where ----------
    let orgDone = false;
    async function loadOrg() {
      const box = m.querySelector('[data-orgres]');
      if (orgDone) return;
      box.innerHTML = '<div class="msg">Loading…</div>';
      try {
        const o = (await soql('SELECT Id, Name, OrganizationType, InstanceName, IsSandbox, NamespacePrefix, CreatedDate, TrialExpirationDate, LanguageLocaleKey, TimeZoneSidKey FROM Organization')).records[0] || {};
        const lim = await get('/services/data/{v}/limits').catch(() => null);
        const api = lim?.DailyApiRequests; const st = lim?.DataStorageMB;
        const pct = (x) => (x && x.Max ? `${(x.Max - x.Remaining).toLocaleString()} of ${x.Max.toLocaleString()} (${Math.round(((x.Max - x.Remaining) / x.Max) * 100)}%)` : '');
        box.innerHTML = `<div class="cd" style="margin-top:0"><div class="ct">🏢 ${ex(o.Name)} <span class="tg">${o.IsSandbox ? 'Sandbox' : ex(o.OrganizationType)}</span></div><div class="kv"><span>Org</span><span>${ex(o.Name)}</span><span>Id</span><span>${ex(o.Id)}</span><span>Type</span><span>${ex(o.OrganizationType)}${o.IsSandbox ? ' · Sandbox' : ''}</span>
          <span>Instance</span><span><a target="_blank" rel="noopener" href="https://status.salesforce.com/instances/${ex(o.InstanceName)}">${ex(o.InstanceName)}</a></span>${o.NamespacePrefix ? `<span>Namespace</span><span>${ex(o.NamespacePrefix)}</span>` : ''}
          <span>Created</span><span>${when(o.CreatedDate)}</span>${o.TrialExpirationDate ? `<span>Trial ends</span><span>${when(o.TrialExpirationDate)}</span>` : ''}<span>Time zone</span><span>${ex(o.TimeZoneSidKey)}</span>
          ${api ? `<span>API today</span><span>${pct(api)}</span>` : ''}${st ? `<span>Data storage</span><span>${pct(st)} MB</span>` : ''}</div></div>
          <div class="chs"><a class="ch" target="_blank" rel="noopener" href="${ex(location.origin)}/lightning/setup/CompanyProfileInfo/home">Company Information</a><a class="ch" data-otab="limits">Org Limits</a><a class="ch" data-otab="health">Org Health</a></div>`;
        orgDone = true;
      } catch (err) { box.innerHTML = `<div class="msg err">${ex(err.message)}</div>`; }
      place();
    }
    let uTimer = 0;
    const uq = m.querySelector('[data-uq]'), ures = m.querySelector('[data-ures]');
    uq.addEventListener('input', () => {
      clearTimeout(uTimer);
      const t = uq.value.trim();
      if (t.length < 2) { ures.innerHTML = ''; return; }
      uTimer = setTimeout(async () => {
        const v = t.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[%_]/g, (c) => `\\${c}`);
        const like = `'%${v}%'`;
        ures.innerHTML = '<div class="msg">Searching…</div>';
        try {
          const r = await soql(`SELECT Id, Name, Username, Email, Profile.Name, UserRole.Name, IsActive, LastLoginDate FROM User WHERE Name LIKE ${like} OR Username LIKE ${like} OR Email LIKE ${like} OR Alias LIKE ${like} ORDER BY IsActive DESC, Name LIMIT 8`);
          if (uq.value.trim() !== t) return;
          ures.innerHTML = r.records.length ? r.records.map((u) => `<div class="u"><b>${ex(u.Name)}${u.IsActive ? '' : ' <span class="err">(inactive)</span>'}</b>
            <small>${ex(u.Username)}</small><small>${ex(u.Profile?.Name || '')}${u.UserRole?.Name ? ` · ${ex(u.UserRole.Name)}` : ''}</small><small>Id ${ex(u.Id)}</small>
            <div class="row">${u.IsActive ? `<button data-ula="${ex(u.Id)}">🔑 Login as</button><button data-uli="${ex(u.Id)}" title="New incognito window: your own session here stays as it is">🕶 Incognito</button>` : ''}
            <button data-uda="${ex(u.Id)}">📋 Details</button><button data-uid="${ex(u.Id)}">Copy Id</button></div></div>`).join('') : '<div class="msg">No user found.</div>';
        } catch (err) { ures.innerHTML = `<div class="msg err">${ex(err.message)}</div>`; }
      }, 300);
    });
    const qq = m.querySelector('[data-qq]'), qres = m.querySelector('[data-qres]');
    const cell = (v) => (v && typeof v === 'object' ? (v.Name ?? v.Id ?? JSON.stringify(v).slice(0, 80)) : v);
    async function runQuery() {
      const q = qq.value.trim(); if (!q) return;
      qres.innerHTML = '<div class="msg">Running…</div>';
      try {
        const r = await soql(q);
        const rows = r.records || [];
        const cols = [...new Set(rows.flatMap((x) => Object.keys(x)))].filter((k) => k !== 'attributes');
        qres.innerHTML = `<div class="msg">${r.totalSize} row(s)${rows.length < r.totalSize ? `, first ${rows.length} shown` : ''}. Open in SOQL or Data Export to see all.</div>`
          + (rows.length ? `<div class="qr"><table><tr>${cols.map((c) => `<th>${ex(c)}</th>`).join('')}</tr>${rows.slice(0, 50).map((x) => `<tr>${cols.map((c) => `<td title="${ex(cell(x[c]))}">${ex(cell(x[c]))}</td>`).join('')}</tr>`).join('')}</table></div>` : '');
      } catch (err) { qres.innerHTML = `<div class="msg err">${ex(err.message)}</div>`; }
      place();
    }
    // Salesforce listens for keys on the page: keep typing in the menu to the menu.
    m.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.target === qq && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runQuery(); }
      if (e.key === 'Escape') toggle(false);
    });
    m.addEventListener('click', (e) => {
      const pb = e.target.closest('[data-pane]'); if (pb) { showPane(pb.dataset.pane); return; }
      const hb = e.target.closest('[data-ohist]');
      if (hb) {
        const [obj, id] = hb.dataset.ohist.split('|'); const box = hb.closest('.cd').querySelector('[data-ohout]');
        box.innerHTML = '<div class="msg">Reading field history…</div>';
        (async () => {
          let h = ''; let parent = '';
          for (const c of obj.endsWith('__c') ? [obj.replace(/__c$/, '__History')] : [`${obj}History`, `${obj}FieldHistory`]) {
            const d = await get(`/services/data/{v}/sobjects/${c}/describe`).catch(() => null);
            const f = d && d.fields.find((x) => x.type === 'reference' && (x.referenceTo || []).includes(obj));
            if (f) { h = c; parent = f.name; break; }
          }
          if (!h) { box.innerHTML = `<div class="msg">Field history is not turned on for ${ex(obj)}.</div>`; return; }
          const r = await soql(`SELECT CreatedDate, CreatedBy.Name, Field, OldValue, NewValue FROM ${h} WHERE ${parent} = '${id}' AND Field != 'created' ORDER BY CreatedDate DESC LIMIT 5`);
          box.innerHTML = r.records.length ? `<div class="kv">${r.records.map((x) => `<span>${ex(x.Field)}</span><span>${ex(x.OldValue ?? '—')} → <b>${ex(x.NewValue ?? '—')}</b><br><small class="mu">${ex(x.CreatedBy?.Name || '')} · ${ex(new Date(x.CreatedDate).toLocaleString())}</small></span>`).join('')}</div>`
            : '<div class="msg">No tracked changes yet.</div>';
        })().catch((err) => { box.innerHTML = `<div class="msg err">${ex(err.message)}</div>`; });
        return;
      }
      const ca = e.target.closest('[data-ocas]');
      if (ca) {
        const { ocas: how, oo: obj, oi: id } = ca.dataset;
        const done = (txt, what) => navigator.clipboard.writeText(txt).then(() => note(`Copied ${what}`));
        if (how === 'where') { done(`SELECT FIELDS(STANDARD) FROM ${obj} WHERE Id = '${id}'`, 'the query'); return; }
        (async () => {
          const [d, r] = await Promise.all([get(`/services/data/{v}/sobjects/${obj}/describe`), get(`/services/data/{v}/sobjects/${obj}/${id}`)]);
          if (how === 'json') { const { attributes, ...rest } = r; done(JSON.stringify(rest, null, 2), `${Object.keys(rest).length} fields as JSON`); return; }
          const cols = d.fields.filter((f) => f.createable && !['base64', 'address', 'location'].includes(f.type) && r[f.name] != null && r[f.name] !== '').map((f) => f.name);
          const cell = (v) => String(v).replace(/[\t\r\n]+/g, ' ');
          done(`${cols.join('\t')}\n${cols.map((c) => cell(r[c])).join('\t')}`, `${cols.length} fields as an import row`);
        })().catch((err) => note(err.message));
        return;
      }
      const oc = e.target.closest('[data-ocopy]');
      if (oc) { navigator.clipboard.writeText(oc.dataset.ocopy).then(() => note(`Copied ${oc.dataset.ocopy}`)); return; }
      const ob = e.target.closest('[data-opick],[data-ometa],[data-oall],[data-oq2],[data-oq3],[data-otab]');
      if (ob) {
        const d = ob.dataset;
        if (d.opick) { oq.value = d.opick; lookObj(); return; }
        toggle(false);
        if (d.ometa) send({ type: 'sfdk-open', from: location.hostname, tab: 'objects', arg: `obj:${d.ometa}` });
        if (d.oall) send({ type: 'sfdk-open', from: location.hostname, record: d.oall });
        if (d.oq2) { const [o2, id2] = d.oq2.split('|'); send({ type: 'sfdk-open', from: location.hostname, tab: 'soql', arg: `rec:${o2}:${id2}` }); }
        if (d.oq3) { chrome.storage.local.set({ miniQuery: `SELECT FIELDS(STANDARD) FROM ${d.oq3} LIMIT 50` }).then(() => send({ type: 'sfdk-open', from: location.hostname, tab: 'soql', arg: 'q:mini' })); }
        if (d.otab) send({ type: 'sfdk-open', from: location.hostname, tab: d.otab });
        return;
      }
      const ub = e.target.closest('[data-ula],[data-uli],[data-uda],[data-uid]');
      if (ub) {
        if (ub.dataset.uid) { navigator.clipboard.writeText(ub.dataset.uid).then(() => note(`Copied ${ub.dataset.uid}`)); return; }
        if (ub.dataset.uda) { toggle(false); send({ type: 'sfdk-open', from: location.hostname, tab: 'useraccess', arg: `user:${ub.dataset.uda}` }); return; }
        const incognito = !!ub.dataset.uli;
        if (!alive()) { note('SF DevKit was updated. Refresh this page (F5) to use it again.'); return; }
        chrome.runtime.sendMessage({ type: 'sfdk-loginas', userId: ub.dataset.ula || ub.dataset.uli, incognito }, (r) => { void chrome.runtime.lastError; if (!r || !r.ok) note((r && r.error) || 'Login as did not start.'); });
        toggle(false); return;
      }
      if (e.target.closest('[data-act="qrun"]')) { runQuery(); return; }
      const qb = e.target.closest('[data-act="qopen"],[data-act="qexp"]');
      if (qb) {
        const q = qq.value.trim(); toggle(false);
        if (!alive()) { note('SF DevKit was updated. Refresh this page (F5) to use it again.'); return; }
        chrome.storage.local.set({ miniQuery: q }).then(() => send({ type: 'sfdk-open', from: location.hostname, tab: qb.dataset.act === 'qexp' ? 'export' : 'soql', arg: q ? 'q:mini' : undefined }));
        return;
      }
    });
    m.addEventListener('click', (e) => {
      const b = e.target.closest('button, a');
      if (b && (b.closest('[data-pn]') || b.closest('.tb'))) return; // handled above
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
      if (act === 'otherorg') (window.__sfdkOpenNav ? window.__sfdkOpenNav('Switch org', { side: true }) : note('Refresh the page to use this.'));
      if (act === 'objmgr' && obj) window.open(`${location.origin}/lightning/setup/ObjectManager/${encodeURIComponent(obj)}/Details/view`, '_blank', 'noopener');
      if (act === 'api') (window.__sfdkToggleApiNames || (() => note('Refresh the page to use this.')))();
      if (act === 'search') (window.__sfdkOpenNav || (() => note('Refresh the page to use search.')))('', { side: true });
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
