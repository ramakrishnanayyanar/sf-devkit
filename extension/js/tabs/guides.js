// Walkthrough Guides: the step-by-step guides recorded on Salesforce pages. Rename, delete, and share them
// as a JSON file (Export), which others add with Import. Guides are kept in this browser only.
import { esc, empty, table, toast, download, stamp, fmtDate } from '../util.js';
import { validateGuides, mergeGuides } from '../guides.js';

const KEY = 'sfdkGuides';
const get = async () => ((await chrome.storage.local.get(KEY))[KEY] || []);
const set = (g) => chrome.storage.local.set({ [KEY]: g });

export function mount(root) {
  async function draw() {
    const guides = await get();
    root.innerHTML = `
      <div class="pane-head"><h2>📘 Walkthrough Guides</h2><p class="sub">Step-by-step guides that highlight parts of a Salesforce page with a tooltip, for training new users. To make one, open the page, press <b>Ctrl+Shift+K</b> (⌘⇧K on Mac) → "Record a walkthrough guide", and click the elements in order. Pages with a guide show a 📘 button. Share guides with your team by exporting them to a file; others import it.</p></div>
      <div class="toolbar">
        <button class="btn primary" data-a="export" ${guides.length ? '' : 'disabled'}>⬇ Export ${guides.length ? 'selected (or all)' : ''}</button>
        <label class="btn">⬆ Import file<input type="file" accept=".json,application/json" data-el="file" hidden></label>
        <button class="btn" data-a="delete" ${guides.length ? '' : 'disabled'}>🗑 Delete selected</button>
      </div>
      ${guides.length ? table([
    { key: 's', label: '', render: (g) => `<input type="checkbox" data-sel="${esc(g.id)}" aria-label="Select ${esc(g.name)}">` },
    { key: 'name', label: 'Guide', render: (g) => `<input class="input" data-name="${esc(g.id)}" value="${esc(g.name)}" maxlength="120">` },
    { key: 'match', label: 'Shows on pages', render: (g) => `<code>${esc(g.match)}</code>` },
    { key: 'n', label: 'Steps', render: (g) => `${g.steps.length} <small class="muted">${esc(g.steps.map((s) => s.title).filter(Boolean).slice(0, 3).join(' → '))}</small>` },
    { key: 'created', label: 'Created', render: (g) => esc(g.created ? fmtDate(g.created) : '') },
  ], guides) : empty('No guides yet. Record one on a Salesforce page, or import a file someone shared.')}
      <div class="note">Guides find elements by their labels and attributes. If an admin changes the page layout, re-record the steps that no longer show.</div>`;
  }

  root.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    const guides = await get();
    const sel = new Set([...root.querySelectorAll('[data-sel]:checked')].map((c) => c.dataset.sel));
    if (a === 'export') {
      const out = sel.size ? guides.filter((g) => sel.has(g.id)) : guides;
      download(`sfdk-guides-${stamp()}.json`, JSON.stringify({ format: 'sfdk-guides', version: 1, guides: out }, null, 2), 'application/json');
      toast(`Exported ${out.length} guide(s)`, 'ok');
    }
    if (a === 'delete') {
      if (!sel.size) { toast('Tick the guides to delete', 'info'); return; }
      if (!confirm(`Delete ${sel.size} guide(s) from this browser?`)) return;
      await set(guides.filter((g) => !sel.has(g.id)));
      draw();
    }
  });
  root.addEventListener('change', async (e) => {
    if (e.target.matches('[data-el="file"]') && e.target.files[0]) {
      const f = e.target.files[0];
      try {
        if (f.size > 2 * 1024 * 1024) throw new Error('File is too large for a guides file (over 2 MB).');
        const { guides, skipped } = validateGuides(JSON.parse(await f.text()));
        await set(mergeGuides(await get(), guides));
        toast(`Imported ${guides.length} guide(s)${skipped ? `, skipped ${skipped} invalid` : ''}`, guides.length ? 'ok' : 'warn');
        draw();
      } catch (er) { toast(er.message, 'bad'); }
    }
    const n = e.target.closest('[data-name]');
    if (n) {
      const guides = await get();
      const g = guides.find((x) => x.id === n.dataset.name);
      if (g) { g.name = n.value.trim().slice(0, 120) || g.name; await set(guides); toast('Renamed', 'ok'); }
    }
  });
  draw();
  return {};
}
