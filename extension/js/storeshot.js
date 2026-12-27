// 📸 Store screenshots: the current SF DevKit screen drawn at 1280×800 (the size the Chrome, Edge and Firefox stores
// take), plain or framed with a caption. Draws the page itself (SVG foreignObject), so no screenshot permission is needed.
const W = 1280; const H = 800;
const toDataUrl = (blob) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
const loadImg = (src) => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('Could not draw this screen')); i.src = src; });

/** The page as an SVG image string at W×H. */
async function pageSvg() {
  const css = await (await fetch(chrome.runtime.getURL('css/app.css'))).text();
  const clone = document.body.cloneNode(true);
  // Typed values live in properties, not attributes: copy them so the picture shows them.
  const src = document.body.querySelectorAll('input, textarea, select'); const dst = clone.querySelectorAll('input, textarea, select');
  src.forEach((s, i) => {
    const d = dst[i]; if (!d) return;
    if (s.type === 'checkbox' || s.type === 'radio') d.toggleAttribute('checked', s.checked);
    else if (s.tagName === 'SELECT') [...d.options].forEach((o, k) => o.toggleAttribute('selected', k === s.selectedIndex));
    else if (s.tagName === 'TEXTAREA') d.textContent = s.value;
    else d.setAttribute('value', s.value);
  });
  clone.querySelectorAll('script, .modal, .toast, #palette, .id-menu').forEach((x) => x.remove());
  for (const img of clone.querySelectorAll('img')) { try { img.setAttribute('src', await toDataUrl(await (await fetch(img.src)).blob())); } catch { img.remove(); } }
  const attrs = [...document.documentElement.attributes].map((a) => `${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join(' ');
  const body = new XMLSerializer().serializeToString(clone);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="${W}" height="${H}"><html xmlns="http://www.w3.org/1999/xhtml" ${attrs} style="width:${W}px;height:${H}px;overflow:hidden"><head><style><![CDATA[${css.replace(/\]\]>/g, '')}]]></style></head>${body}</html></foreignObject></svg>`;
}

/** Wraps caption lines to a width. Pure-ish (needs a canvas context for measuring). */
function wrap(ctx, text, max) {
  const out = []; let line = '';
  for (const w of String(text).split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t; }
  if (line) out.push(line);
  return out.slice(0, 2);
}

/** Returns a PNG blob of the current screen; caption '' = plain. */
export async function storeShot(caption = '') {
  const shot = await loadImg(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(await pageSvg())}`);
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const g = c.getContext('2d');
  if (!caption) { g.fillStyle = getComputedStyle(document.body).backgroundColor || '#fff'; g.fillRect(0, 0, W, H); g.drawImage(shot, 0, 0); }
  else {
    const grad = g.createLinearGradient(0, 0, W, H); grad.addColorStop(0, '#fb923c'); grad.addColorStop(1, '#c2410c');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    g.fillStyle = '#fff'; g.font = '600 38px system-ui, -apple-system, Segoe UI, sans-serif'; g.textBaseline = 'top';
    const lines = wrap(g, caption, W - 120);
    lines.forEach((l, i) => g.fillText(l, 60, 34 + i * 46));
    const top = 34 + lines.length * 46 + 24; const sh = H - top - 30; const sw = Math.round(W * (sh / H)); const x = Math.round((W - sw) / 2);
    g.save(); g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 30; g.shadowOffsetY = 10;
    g.beginPath(); g.roundRect(x, top, sw, sh, 14); g.fillStyle = '#fff'; g.fill(); g.restore();
    g.save(); g.beginPath(); g.roundRect(x, top, sw, sh, 14); g.clip(); g.drawImage(shot, x, top, sw, sh); g.restore();
  }
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}
