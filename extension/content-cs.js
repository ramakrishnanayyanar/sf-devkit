// Change Set helper: on the classic "Add To Change Set" page, adds a filter box, "select all
// shown", and "paste a list of names" to tick many components at once. Runs only on that page.
(() => {
  if (document.getElementById('sfdk-cs')) return;
  const table = () => document.querySelector('table.list');
  const rows = () => [...(table()?.querySelectorAll('tr.dataRow') || [])].filter((r) => r.querySelector('input[type="checkbox"]'));
  if (!table() || !rows().length) return;
  const nameOf = (r) => [...r.cells].map((c) => c.textContent.trim()).filter(Boolean).slice(0, 2).join(' ').toLowerCase();

  const bar = document.createElement('div');
  bar.id = 'sfdk-cs';
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;padding:8px 10px;background:#e8f1fb;border:1px solid #b6d4f2;border-radius:6px;font:13px -apple-system,Segoe UI,Roboto,sans-serif;color:#181818';
  bar.innerHTML = `<b>🧰 DevKit</b>
    <input type="search" placeholder="Filter by name…" style="padding:4px 8px;border:1px solid #c9c9c9;border-radius:4px;width:220px">
    <button type="button" data-a="sel" style="padding:4px 10px">☑ Select shown</button>
    <button type="button" data-a="none" style="padding:4px 10px">☐ Clear shown</button>
    <button type="button" data-a="paste" style="padding:4px 10px">📋 Tick from a list…</button>
    <span data-el="n" style="color:#5c6670"></span>`;
  table().parentNode.insertBefore(bar, table());
  const q = bar.querySelector('input');
  const count = () => { const all = rows(); const shown = all.filter((r) => r.style.display !== 'none'); bar.querySelector('[data-el="n"]').textContent = `${shown.length} shown · ${all.filter((r) => r.querySelector('input[type="checkbox"]').checked).length} ticked`; };
  const tick = (r, on) => { const cb = r.querySelector('input[type="checkbox"]'); if (cb.checked !== on) cb.click(); };
  q.addEventListener('input', () => { const t = q.value.trim().toLowerCase(); rows().forEach((r) => { r.style.display = !t || nameOf(r).includes(t) ? '' : 'none'; }); count(); });
  bar.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'sel' || a === 'none') rows().filter((r) => r.style.display !== 'none').forEach((r) => tick(r, a === 'sel'));
    if (a === 'paste') {
      const text = prompt('Paste component API names (one per line or comma separated). Matching rows on this page will be ticked.');
      if (!text) return;
      const want = new Set(text.split(/[\n,;\t]+/).map((s) => s.trim().toLowerCase()).filter(Boolean));
      const hit = new Set();
      rows().forEach((r) => { const cells = [...r.cells].map((c) => c.textContent.trim().toLowerCase()); const m = cells.find((c) => want.has(c)); if (m) { tick(r, true); hit.add(m); } });
      const miss = [...want].filter((w) => !hit.has(w));
      alert(`Ticked ${hit.size} of ${want.size}.${miss.length ? `\nNot on this page: ${miss.slice(0, 20).join(', ')}${miss.length > 20 ? '…' : ''}\n(Check the component type, or show more rows.)` : ''}`);
    }
    count();
  });
  table().addEventListener('change', count);
  count();
})();
