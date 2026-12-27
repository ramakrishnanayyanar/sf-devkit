// Same query, two orgs: which rows are only on one side and which fields differ.
// Rows are matched by a key column (Id when present; between orgs an External Id or Name is often better).
export function diffRows(a, b, key, cols) {
  const k = (r) => String(r[key] ?? '');
  const mapB = new Map(b.map((r) => [k(r), r]));
  const seen = new Set();
  const onlyA = []; const changed = []; let same = 0; let dupes = 0;
  for (const r of a) {
    const id = k(r);
    if (seen.has(id)) { dupes++; continue; }
    seen.add(id);
    const o = mapB.get(id);
    if (!o) { onlyA.push(r); continue; }
    const diffs = cols.filter((c) => c !== key && String(r[c] ?? '') !== String(o[c] ?? ''));
    if (diffs.length) diffs.forEach((c) => changed.push({ key: id, field: c, a: r[c] ?? '', b: o[c] ?? '' })); else same++;
  }
  const onlyB = b.filter((r) => !seen.has(k(r)));
  return { onlyA, onlyB, changed, same, dupes };
}
// Fields whose values are expected to differ between orgs and only add noise.
export const NOISY = /^(Id|OwnerId|CreatedById|LastModifiedById|CreatedDate|LastModifiedDate|SystemModstamp|LastViewedDate|LastReferencedDate|LastActivityDate)$|\.Id$|Id$/;
