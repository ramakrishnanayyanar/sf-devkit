// Walkthrough guides shared as JSON files. Imported files come from other people, so every field is checked
// and trimmed here; guide text is only ever shown with textContent on the page.
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Checks an imported file. Returns { guides, skipped } with only valid, cleaned guides. Pure. */
export function validateGuides(data) {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.guides) ? data.guides : null;
  if (!list) throw new Error('This is not an SF DevKit guides file.');
  const guides = [];
  let skipped = 0;
  for (const g of list.slice(0, 500)) {
    const match = str(g && g.match, 300);
    const steps = (Array.isArray(g && g.steps) ? g.steps : []).slice(0, 50).map((s) => ({
      css: str(s && s.css, 500), tag: /^[a-z][a-z0-9-]{0,39}$/.test((s && s.tag) || '') ? s.tag : '', label: str(s && s.label, 80),
      title: str(s && s.title, 120), text: str(s && s.text, 1000),
    })).filter((s) => s.css || (s.tag && s.label));
    if (!/^\/[\w\-/*.]*$/.test(match) || !steps.length) { skipped++; continue; }
    guides.push({ id: /^g[a-z0-9]{1,20}$/.test((g && g.id) || '') ? g.id : `g${Math.random().toString(36).slice(2, 10)}`, name: str(g.name, 120) || 'Imported guide', match, steps, created: str(g.created, 40) });
  }
  return { guides, skipped };
}

/** Adds imported guides; one with the same id replaces the old one. Pure. */
export function mergeGuides(existing, incoming) {
  const byId = new Map(existing.map((g) => [g.id, g]));
  incoming.forEach((g) => byId.set(g.id, g));
  return [...byId.values()];
}
