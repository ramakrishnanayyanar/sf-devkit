// SF DevKit on-page tools (opened from the Ctrl/Cmd+Shift+K navigator):
//  1. Bug report: collects page details (record, visible error messages, browser) for the Bug Report tab.
//  2. Page speed: how long this Lightning page took to settle, its server calls and components, with tips.
//  3. Walkthroughs: record step-by-step guides on a page, and play them. Guides live in this browser
//     (chrome.storage.local) and are shared as JSON files from the DevKit "Walkthrough Guides" tab.
// Everything stays in the browser. Guide text is always shown with textContent, never as HTML.
(() => {
  if (window.top !== window || window.__sfdkTools) return;
  const T = (window.__sfdkTools = {});
  const FONT = 'font:13px -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  const ID_RE = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

  /** A shadow-DOM host so Salesforce styles don't leak in (and ours don't leak out). */
  function shadowHost(css) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:auto;z-index:2147483600';
    const root = host.attachShadow({ mode: 'closed' });
    const st = document.createElement('style');
    st.textContent = css;
    root.appendChild(st);
    document.documentElement.appendChild(host);
    return { host, root };
  }
  const h = (tag, props = {}, kids = []) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'text') e.textContent = v; else if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const c of [].concat(kids)) if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
  };
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };

  // ---------- 1. bug report ----------
  const ERROR_SEL = ['.forceToastMessage .toastMessage', '.slds-notify_toast', '.slds-notify--toast', '.forcePageError', 'records-record-edit-error',
    '.slds-has-error .slds-form-element__help', '.genericNotification', '.pageErrorHeader', '.errorMsg', '.message.errorM3', '.slds-theme_error'].join(',');
  function pageInfo() {
    let m = location.pathname.match(/\/lightning\/r\/(\w+)\/([a-zA-Z0-9]{15,18})\//);
    const errors = [...new Set([...document.querySelectorAll(ERROR_SEL)].filter(visible).map((e) => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 10);
    let recordId = m ? m[2] : '';
    if (!recordId && (m = location.pathname.match(/\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/)) && /\d/.test(m[1])) recordId = m[1];
    return {
      title: document.title, recordId: ID_RE.test(recordId) ? recordId : '', object: m && m[1] && !ID_RE.test(m[1]) ? m[1] : '',
      errors, viewport: `${innerWidth}x${innerHeight}`, ua: navigator.userAgent, lang: navigator.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  T.bugReport = () => setTimeout(() => chrome.runtime.sendMessage({ type: 'sfdk-bug', page: pageInfo() }), 200); // let the navigator close first
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !msg) return;
    if (msg.type === 'sfdk-bug-collect') reply(pageInfo());
  });

  // ---------- 2. page speed ----------
  // Lightning is a single-page app: a "page load" is a URL change followed by DOM updates. The page has
  // "settled" when nothing changed for 1.5 s. We measure that for every navigation in this tab.
  const nav = { start: 0, last: 0, url: location.href, settledMs: null, history: [] };
  let lastMut = performance.now();
  new MutationObserver(() => { lastMut = performance.now(); }).observe(document.documentElement, { childList: true, subtree: true });
  let longTasks = 0;
  try { new PerformanceObserver((l) => { longTasks += l.getEntries().filter((e) => e.startTime >= nav.start).length; }).observe({ type: 'longtask', buffered: true }); } catch (e) { /* not supported */ }
  setInterval(() => {
    const now = performance.now();
    if (location.href !== nav.url) { nav.url = location.href; nav.start = now; nav.settledMs = null; longTasks = 0; lastMut = now; }
    // Some pages never stop changing (live feeds, timers): stop waiting after 20 s.
    if (nav.settledMs === null && (now - lastMut > 1500 || now - nav.start > 20000)) {
      nav.settledMs = Math.max(0, Math.round((now - lastMut > 1500 ? lastMut : now) - nav.start));
      nav.history.unshift({ path: location.pathname, ms: nav.settledMs });
      nav.history.length = Math.min(nav.history.length, 10);
      if (pendingSpeed) { pendingSpeed = false; T.pageSpeed(); }
    }
  }, 300);
  let pendingSpeed = false;
  try { if (sessionStorage.getItem('sfdkSpeed') === '1') { sessionStorage.removeItem('sfdkSpeed'); pendingSpeed = true; } } catch (e) { /* ignore */ }

  function measure() {
    const res = performance.getEntriesByType('resource').filter((r) => r.startTime >= nav.start);
    const kind = (u) => (/\/aura\?|\/aura$/.test(u) ? 'Aura (server actions)' : /\/ui-api\//.test(u) ? 'UI API' : /\/services\/data\//.test(u) ? 'REST API' : /\.(js|css)(\?|$)/.test(u) ? 'JS / CSS files' : /\.(png|jpe?g|svg|gif|woff2?)(\?|$)/.test(u) ? 'Images / fonts' : 'Other');
    const byKind = {};
    res.forEach((r) => { const k = kind(r.name); byKind[k] = (byKind[k] || 0) + 1; });
    const apex = res.filter((r) => /ApexAction/.test(r.name)).length;
    const bytes = res.reduce((s, r) => s + (r.transferSize || 0), 0);
    const slow = res.slice().sort((a, b) => b.duration - a.duration).slice(0, 6).map((r) => {
      let label = r.name;
      try { const u = new URL(r.name); const acts = (u.search.match(/[?&](\w+\.\w+)=1/g) || []).map((x) => x.replace(/^[?&]|=1$/g, '')); label = u.pathname.split('/').slice(-2).join('/') + (acts.length ? ` (${acts.slice(0, 3).join(', ')})` : ''); } catch (e) { /* keep */ }
      return { label, ms: Math.round(r.duration) };
    });
    const all = document.getElementsByTagName('*');
    const tags = {};
    for (const e of all) { const t = e.localName; if (t.includes('-')) tags[t] = (tags[t] || 0) + 1; }
    const count = (sel) => document.querySelectorAll(sel).length;
    const custom = Object.entries(tags).filter(([t]) => t.startsWith('c-')).reduce((s, [, n]) => s + n, 0);
    const navEntry = performance.getEntriesByType('navigation')[0];
    return {
      settledMs: nav.settledMs, fullLoad: nav.start === 0 && navEntry ? Math.round(navEntry.loadEventEnd || navEntry.domContentLoadedEventEnd) : null,
      requests: res.length, byKind, apex, bytes, slow, longTasks,
      domNodes: all.length, flexComponents: count('flexipage-component2'), relatedLists: count('lst-related-list-single-container, force-related-list-single-container, lst-related-list-view-manager'),
      iframes: count('iframe'), customLwc: custom,
      topTags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 12),
      history: nav.history.slice(),
    };
  }
  /** Tips from the measurements. Each: [level 'bad'|'warn'|'ok', text] */
  function tips(m) {
    const t = [];
    if (m.settledMs > 5000) t.push(['bad', `The page took ${(m.settledMs / 1000).toFixed(1)} s to settle. Aim for under 3 s.`]);
    else if (m.settledMs > 3000) t.push(['warn', `The page took ${(m.settledMs / 1000).toFixed(1)} s to settle. Aim for under 3 s.`]);
    if (m.flexComponents > 25) t.push(['warn', `${m.flexComponents} components on the Lightning page. Move less-used ones into Tabs or an Accordion (they load only when opened), or use component visibility rules.`]);
    if (m.relatedLists > 8) t.push(['warn', `${m.relatedLists} related lists. Show the few that matter, and put the rest on a "Related" tab or use Related List Quick Links.`]);
    if (m.iframes > 0) t.push(['warn', `${m.iframes} iframe(s), usually Visualforce pages or canvas apps. Each loads a separate page; rebuild them as LWC where possible.`]);
    if (m.domNodes > 15000) t.push(['warn', `${m.domNodes.toLocaleString()} page elements. Very large pages are slow to draw; reduce fields, components and list sizes.`]);
    if (m.apex > 10) t.push(['warn', `${m.apex} Apex calls from components. Mark read-only methods @AuraEnabled(cacheable=true) and combine calls.`]);
    if (m.requests > 80) t.push(['warn', `${m.requests} network requests since this page opened.`]);
    if (m.bytes > 5 * 1024 * 1024) t.push(['warn', `${(m.bytes / 1048576).toFixed(1)} MB downloaded. Check large images or static resources.`]);
    if (m.longTasks > 5) t.push(['warn', `${m.longTasks} long browser tasks (over 50 ms each) blocked the page. Heavy custom components are a common cause.`]);
    if (!t.length) t.push(['ok', 'No obvious problems on this page.']);
    t.push(['ok', 'Also check Setup → Session Settings → "Enable secure and persistent browser caching" is on, and try the page in Salesforce\'s own Lightning Usage app for EPT trends.']);
    return t;
  }

  let speedUi = null;
  T.pageSpeed = () => {
    if (nav.settledMs === null) { pendingSpeed = true; flash('Measuring… the report opens when the page settles.'); return; }
    const m = measure();
    if (speedUi) speedUi.host.remove();
    speedUi = shadowHost(`.p{position:fixed;top:60px;right:16px;width:400px;max-height:80vh;overflow:auto;background:#fff;color:#181818;border:1px solid #c9c9c9;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.25);${FONT};padding:12px}
      h3{margin:0 0 8px;font-size:15px}.big{font-size:28px;font-weight:700}.bad{color:#ba0517}.warn{color:#a96404}.ok{color:#2e844a}
      table{width:100%;border-collapse:collapse;margin:6px 0}td{padding:3px 4px;border-bottom:1px solid #eee;vertical-align:top}td:last-child{text-align:right;white-space:nowrap}
      li{margin:4px 0}button{font:inherit;padding:4px 10px;border:1px solid #c9c9c9;border-radius:6px;background:#f3f3f3;cursor:pointer;margin-right:6px}.x{float:right}.muted{color:#706e6b;font-size:12px}`);
    const s = m.settledMs / 1000;
    const level = s > 5 ? 'bad' : s > 3 ? 'warn' : 'ok';
    const row = (a, b) => h('tr', {}, [h('td', { text: a }), h('td', { text: String(b) })]);
    const report = [`Page speed: ${location.pathname}`, `Settled in ${s.toFixed(1)} s`, `Requests ${m.requests} (Apex ${m.apex}), ${(m.bytes / 1024).toFixed(0)} KB`, `Components ${m.flexComponents}, related lists ${m.relatedLists}, custom LWC ${m.customLwc}, iframes ${m.iframes}, elements ${m.domNodes}`, '', ...tips(m).map(([, x]) => `- ${x}`)].join('\n');
    const panel = h('div', { class: 'p' }, [
      h('button', { class: 'x', text: '✕', onclick: () => speedUi.host.remove() }),
      h('h3', { text: '⏱ Page speed' }),
      h('div', {}, [h('span', { class: `big ${level}`, text: `${s.toFixed(1)} s` }), h('span', { class: 'muted', text: '  to settle after this page opened' })]),
      m.fullLoad ? h('div', { class: 'muted', text: `Full browser load: ${(m.fullLoad / 1000).toFixed(1)} s` }) : null,
      h('table', {}, [row('Network requests', m.requests), ...Object.entries(m.byKind).map(([k, v]) => row(`  ${k}`, v)), row('Apex calls', m.apex), row('Downloaded', `${(m.bytes / 1024).toFixed(0)} KB`),
        row('Lightning page components', m.flexComponents), row('Related lists', m.relatedLists), row('Custom LWC elements (c-)', m.customLwc), row('Iframes (Visualforce etc.)', m.iframes), row('Page elements', m.domNodes.toLocaleString()), row('Long tasks', m.longTasks)]),
      h('b', { text: 'Tips' }), h('ul', {}, tips(m).map(([l, x]) => h('li', { class: l, text: x }))),
      h('b', { text: 'Slowest requests' }), h('table', {}, m.slow.map((r) => row(r.label, `${r.ms} ms`))),
      h('b', { text: 'Most used components' }), h('table', {}, m.topTags.map(([t, n]) => row(t, n))),
      m.history.length > 1 ? h('div', {}, [h('b', { text: 'Recent pages in this tab' }), h('table', {}, m.history.map((x) => row(x.path, `${(x.ms / 1000).toFixed(1)} s`)))]) : null,
      h('div', { class: 'muted', text: 'Measured in your browser: time until the page stopped changing. A component\'s own server time can\'t be seen from outside, so slow requests are listed instead.' }),
      h('div', { style: 'margin-top:8px' }, [
        h('button', { text: '↻ Reload & measure', onclick: () => { try { sessionStorage.setItem('sfdkSpeed', '1'); } catch (e) { /* ignore */ } location.reload(); } }),
        h('button', { text: '📋 Copy report', onclick: () => navigator.clipboard.writeText(report).then(() => flash('Copied')) }),
      ]),
    ]);
    speedUi.root.appendChild(panel);
  };

  function flash(msg) {
    const d = h('div', { text: msg, style: `position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#032d60;color:#fff;padding:7px 14px;border-radius:6px;z-index:2147483601;${FONT}` });
    document.documentElement.appendChild(d);
    setTimeout(() => d.remove(), 2200);
  }

  // ---------- 3. walkthroughs ----------
  // A guide matches pages by path, with record Ids turned into *: /lightning/r/Account/*/view
  const pathPattern = (p) => p.replace(/\/[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?(?=\/|$)/g, (s) => (/\d/.test(s) ? '/*' : s));
  const matches = (pattern, p) => new RegExp('^' + pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '/?$').test(p);
  const getGuides = async () => ((await chrome.storage.local.get('sfdkGuides')).sfdkGuides || []);
  const setGuides = (g) => chrome.storage.local.set({ sfdkGuides: g });

  /** A way to find the element again later: a CSS path of stable attributes, plus its tag and text as a fallback. */
  function locator(el) {
    const attrs = ['data-target-selection-name', 'data-field-api-name', 'data-field', 'field-label', 'data-name', 'name', 'title', 'aria-label', 'data-id'];
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur !== document.body && depth < 4; depth++, cur = cur.parentElement) {
      const a = attrs.find((x) => cur.getAttribute(x) && cur.getAttribute(x).length < 80);
      if (a) { parts.unshift(`${cur.localName}[${a}="${CSS.escape(cur.getAttribute(a))}"]`); if (depth > 0 || parts.length > 1) break; }
      else if (depth === 0) parts.unshift(cur.localName);
    }
    return { css: parts.join(' '), tag: el.localName, label: (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 80) };
  }
  function find(loc) {
    if (!loc) return null;
    const txt = (e) => (e.innerText || e.value || '').replace(/\s+/g, ' ').trim();
    try { if (loc.css) { const c = [...document.querySelectorAll(loc.css)].filter(visible); if (c.length === 1 || (c.length && !loc.label)) return c[0]; const t = c.find((e) => txt(e).startsWith(loc.label)); if (t) return t; } } catch (e) { /* bad selector */ }
    if (loc.label) return [...document.getElementsByTagName(loc.tag || '*')].find((e) => visible(e) && txt(e) === loc.label) || null;
    return null;
  }

  const UI_CSS = `.bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);background:#032d60;color:#fff;border-radius:10px;padding:8px 12px;${FONT};box-shadow:0 6px 24px rgba(0,0,0,.3);display:flex;gap:8px;align-items:center}
    .box{position:fixed;border:3px solid #1b96ff;border-radius:6px;pointer-events:none;box-shadow:0 0 0 9999px rgba(0,0,0,.35);transition:all .15s}
    .hl{position:fixed;border:2px dashed #1b96ff;pointer-events:none;border-radius:4px}
    .tip{position:fixed;width:300px;background:#fff;color:#181818;border-radius:10px;padding:12px;${FONT};box-shadow:0 8px 30px rgba(0,0,0,.35)}
    .tip b{display:block;font-size:14px;margin-bottom:4px}.tip p{margin:0 0 10px;white-space:pre-wrap}.n{color:#706e6b;font-size:12px}
    button{font:inherit;padding:4px 10px;border:1px solid #c9c9c9;border-radius:6px;background:#f3f3f3;color:#181818;cursor:pointer}button.pri{background:#0176d3;color:#fff;border-color:#0176d3}
    input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:5px;border:1px solid #c9c9c9;border-radius:6px;margin-bottom:6px}
    .chip{position:fixed;right:16px;bottom:16px;background:#0176d3;color:#fff;border-radius:18px;padding:7px 12px;${FONT};cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}`;
  function placeTip(tip, r) {
    const below = r && r.bottom + 180 < innerHeight;
    tip.style.top = r ? `${Math.max(8, below ? r.bottom + 10 : r.top - tip.offsetHeight - 10)}px` : '35%';
    tip.style.left = r ? `${Math.min(innerWidth - 316, Math.max(8, r.left))}px` : 'calc(50% - 150px)';
  }

  // Recorder: click elements on the page; each click adds a step with a title and text.
  T.recordGuide = async () => {
    const ui = shadowHost(UI_CSS);
    const steps = [];
    const hl = h('div', { class: 'hl' });
    const count = h('span', { text: '0 steps' });
    const nameIn = h('input', { placeholder: 'Guide name, e.g. "Create a new Opportunity"', style: 'width:260px;margin:0;color:#181818' });
    let editing = false;
    const stopAll = () => { document.removeEventListener('mousemove', onMove, true); document.removeEventListener('click', onClick, true); ui.host.remove(); };
    const bar = h('div', { class: 'bar' }, ['📘 Recording: click anything on the page to add a step ·', count, nameIn,
      h('button', { class: 'pri', text: 'Save guide', onclick: async () => {
        if (!steps.length) { flash('Add at least one step'); return; }
        const g = await getGuides();
        g.push({ id: `g${Date.now().toString(36)}`, name: nameIn.value.trim() || `Guide for ${document.title}`, match: pathPattern(location.pathname), steps, created: new Date().toISOString() });
        await setGuides(g); stopAll(); flash('Guide saved. Share it from DevKit → Walkthrough Guides.'); checkChip();
      } }),
      h('button', { text: 'Cancel', onclick: stopAll })]);
    ui.root.append(hl, bar);
    const inUi = (e) => e.composedPath().includes(ui.host);
    function onMove(e) {
      if (editing || inUi(e)) { hl.style.display = 'none'; return; }
      const r = e.target.getBoundingClientRect();
      Object.assign(hl.style, { display: 'block', top: `${r.top - 2}px`, left: `${r.left - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    }
    function onClick(e) {
      if (inUi(e) || editing) return;
      e.preventDefault(); e.stopPropagation();
      const target = e.target;
      const loc = locator(target);
      editing = true; hl.style.display = 'none';
      const title = h('input', { placeholder: 'Step title', value: loc.label.slice(0, 40) });
      const text = h('textarea', { rows: '3', placeholder: 'What should the user do here?' });
      const tip = h('div', { class: 'tip' }, [h('b', { text: `Step ${steps.length + 1}` }), title, text,
        h('button', { class: 'pri', text: 'Add step', onclick: () => { steps.push({ ...loc, title: title.value.trim().slice(0, 120), text: text.value.trim().slice(0, 1000) }); count.textContent = `${steps.length} step${steps.length > 1 ? 's' : ''}`; tip.remove(); editing = false; } }),
        ' ', h('button', { text: 'Skip', onclick: () => { tip.remove(); editing = false; } })]);
      ui.root.appendChild(tip);
      placeTip(tip, target.getBoundingClientRect());
      title.focus();
    }
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
  };

  // Player: highlights each step's element with a tooltip; Back / Next / Close.
  T.playGuide = async (id) => {
    const g = (await getGuides()).find((x) => x.id === id);
    if (!g) return;
    const ui = shadowHost(UI_CSS);
    const box = h('div', { class: 'box' });
    const tip = h('div', { class: 'tip' });
    ui.root.append(box, tip);
    let i = 0;
    const close = () => { ui.host.remove(); removeEventListener('resize', show); };
    async function show() {
      const s = g.steps[i];
      let el = null;
      for (let t = 0; t < 10 && !(el = find(s)); t++) await new Promise((r) => setTimeout(r, 300)); // wait for Lightning to draw it
      if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el && el.getBoundingClientRect();
      box.style.display = r ? 'block' : 'none';
      if (r) Object.assign(box.style, { top: `${r.top - 4}px`, left: `${r.left - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      tip.replaceChildren(h('div', { class: 'n', text: `${g.name} · step ${i + 1} of ${g.steps.length}` }), h('b', { text: s.title || `Step ${i + 1}` }), h('p', { text: s.text || '' }),
        el ? null : h('p', { class: 'n', text: 'This element is not on the screen right now (it may be on another tab or section).' }),
        h('button', { text: '← Back', onclick: () => { if (i > 0) { i--; show(); } } }), ' ',
        h('button', { class: 'pri', text: i === g.steps.length - 1 ? 'Finish' : 'Next →', onclick: () => { if (i < g.steps.length - 1) { i++; show(); } else close(); } }), ' ',
        h('button', { text: 'Close', onclick: close }));
      placeTip(tip, r);
    }
    addEventListener('resize', show);
    show();
  };

  // A small "Guide available" chip on pages that have guides.
  let chip = null;
  const dismissed = new Set();
  async function checkChip() {
    let g = [];
    try { g = (await getGuides()).filter((x) => !dismissed.has(x.id) && matches(x.match, location.pathname)); } catch (e) { return; } // extension was updated: stop quietly
    if (chip) { chip.host.remove(); chip = null; }
    if (!g.length) return;
    chip = shadowHost(UI_CSS);
    const c = h('div', { class: 'chip', title: 'Walkthrough guide for this page' }, [`📘 ${g.length === 1 ? g[0].name : `${g.length} guides`} ▶`,
      h('span', { text: '  ✕', title: 'Hide', onclick: (e) => { e.stopPropagation(); g.forEach((x) => dismissed.add(x.id)); chip.host.remove(); chip = null; } })]);
    c.addEventListener('click', () => { chip.host.remove(); chip = null; if (g.length === 1) T.playGuide(g[0].id); else T.pickGuide(g); });
    chip.root.appendChild(c);
  }
  T.pickGuide = async (list) => {
    list = list || (await getGuides()).filter((x) => matches(x.match, location.pathname));
    if (!list.length) { flash('No guides for this page yet. Use "Record a walkthrough guide" to make one.'); return; }
    if (list.length === 1) { T.playGuide(list[0].id); return; }
    const ui = shadowHost(UI_CSS);
    const tip = h('div', { class: 'tip', style: 'top:30%;left:calc(50% - 150px)' }, [h('b', { text: 'Choose a guide' }),
      ...list.map((g) => h('div', { style: 'margin:4px 0' }, [h('button', { class: 'pri', text: `▶ ${g.name} (${g.steps.length})`, onclick: () => { ui.host.remove(); T.playGuide(g.id); } })])),
      h('button', { text: 'Close', onclick: () => ui.host.remove() })]);
    ui.root.appendChild(tip);
  };
  let lastPath = location.pathname;
  setInterval(() => { if (location.pathname !== lastPath) { lastPath = location.pathname; setTimeout(checkChip, 1500); } }, 700);
  setTimeout(checkChip, 2500);
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.sfdkGuides) checkChip(); });
})();
