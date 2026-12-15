import { esc } from './util.js';

/** Line diff via LCS. Returns [{t:' '|'-'|'+', a, b, line}] ; null if too large. */
export function diffLines(aText, bText, maxCells = 6_000_000) {
  const a = String(aText ?? '').replace(/\r/g, '').split('\n');
  const b = String(bText ?? '').replace(/\r/g, '').split('\n');
  // trim common prefix/suffix to keep the table small
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  if ((A.length + 1) * (B.length + 1) > maxCells) return null;
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  for (let k = 0; k < pre; k++) out.push({ t: ' ', a: k + 1, b: k + 1, line: a[k] });
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: ' ', a: pre + i + 1, b: pre + j + 1, line: A[i] }); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', a: pre + i + 1, line: A[i] }); i++; } else { out.push({ t: '+', b: pre + j + 1, line: B[j] }); j++; }
  }
  while (i < n) { out.push({ t: '-', a: pre + i + 1, line: A[i] }); i++; }
  while (j < m) { out.push({ t: '+', b: pre + j + 1, line: B[j] }); j++; }
  for (let k = 0; k < suf; k++) out.push({ t: ' ', a: a.length - suf + k + 1, b: b.length - suf + k + 1, line: a[a.length - suf + k] });
  return out;
}

/** HTML for a diff, collapsing unchanged runs (keeps 3 lines of context). */
export function diffHtml(aText, bText, labelA = 'Org A', labelB = 'Org B') {
  const d = diffLines(aText, bText);
  if (!d) return '<div class="note">Files are too large to diff here.</div>';
  const changed = d.map((x) => x.t !== ' ');
  const keep = d.map((_, k) => changed.slice(Math.max(0, k - 3), k + 4).some(Boolean));
  let html = '';
  let skipped = 0;
  d.forEach((x, k) => {
    if (!keep[k]) { skipped++; return; }
    if (skipped) { html += `<div class="d-skip">⋯ ${skipped} unchanged lines ⋯</div>`; skipped = 0; }
    html += `<div class="d-${x.t === '-' ? 'del' : x.t === '+' ? 'add' : 'eq'}"><span class="d-n">${x.a ?? ''}</span><span class="d-n">${x.b ?? ''}</span><span class="d-t">${x.t}</span>${esc(x.line)}</div>`;
  });
  if (skipped) html += `<div class="d-skip">⋯ ${skipped} unchanged lines ⋯</div>`;
  const adds = d.filter((x) => x.t === '+').length;
  const dels = d.filter((x) => x.t === '-').length;
  return `<div class="note"><span class="err-n">− ${dels} only in ${esc(labelA)}</span> · <span class="t">+ ${adds} only in ${esc(labelB)}</span></div><pre class="diff">${html || '<span class="muted">No differences</span>'}</pre>`;
}
