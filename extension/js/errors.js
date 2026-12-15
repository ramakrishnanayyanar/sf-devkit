// Shared error parser (BAL-4). Turns the different shapes Salesforce uses for errors into one:
// { type, name, line, column, code, message, open } where `open` is a Code Editor argument or ''.
// Pure functions, tested in Node.

const TYPE_ALIAS = { Class: 'ApexClass', Trigger: 'ApexTrigger', ApexClass: 'ApexClass', ApexTrigger: 'ApexTrigger', LightningComponentBundle: 'LightningComponentBundle' };

/** Code Editor argument for a component, or '' when the editor can't open that type. */
export function openArgFor(type, name, line) {
  const n = String(name || '').replace(/^.*\//, '').replace(/\.(cls|trigger|js|html|css)$/i, '');
  if (!/^(\w+__)?\w+$/.test(n)) return '';
  const ln = Number(line) > 0 ? `:${Number(line)}` : '';
  const t = TYPE_ALIAS[type] || type;
  if (t === 'ApexClass') return `apex:${n}${ln}`;
  if (t === 'ApexTrigger') return `trigger:${n}${ln}`;
  if (t === 'LightningComponentBundle') return `lwc:${n}`;
  return '';
}

/** First "Class.Foo.bar: line 12, column 1" (or Trigger.X) frame in a stack trace that is not a test class frame when possible. */
export function firstFrame(stack, { skip = [] } = {}) {
  const frames = [...String(stack || '').matchAll(/\b(Class|Trigger)\.((?:\w+__)?\w+)(?:\.[\w.<>]+)?: line (\d+)(?:, column (\d+))?/g)]
    .map((m) => ({ type: TYPE_ALIAS[m[1]], name: m[2], line: +m[3], column: +(m[4] || 0) }));
  return frames.find((f) => !skip.includes(f.name)) || frames[0] || null;
}

/** Line and column written inside a message: "(12:5)", "line 12, column 5", "Line: 12". */
export function lineInText(text) {
  const s = String(text || '');
  let m = s.match(/line (\d+), column (\d+)/i) || s.match(/\((\d+):(\d+)\)/);
  if (m) return { line: +m[1], column: +m[2] };
  m = s.match(/\bline:? (\d+)/i);
  return m ? { line: +m[1], column: 0 } : { line: 0, column: 0 };
}

/** Normalises one error of any known shape. */
export function parseSfError(e) {
  if (e == null) return { type: '', name: '', line: 0, column: 0, code: '', message: '', open: '' };
  if (typeof e === 'string') {
    const f = firstFrame(e); const at = lineInText(e);
    const out = { type: f?.type || '', name: f?.name || '', line: f?.line || at.line, column: f?.column || at.column, code: (e.match(/^([A-Z_]{4,}):/) || [])[1] || '', message: e };
    return { ...out, open: openArgFor(out.type, out.name, out.line) };
  }
  if (e instanceof Error) { const r = parseSfError(e.message); return { ...r, code: e.code || r.code }; }
  // Metadata API componentFailure
  if (e.componentType !== undefined || e.problem !== undefined) {
    const at = lineInText(e.problem);
    const out = { type: e.componentType || '', name: e.fullName || e.fileName || '', line: +e.lineNumber || at.line, column: +e.columnNumber || at.column, code: e.problemType || '', message: e.problem || '' };
    return { ...out, open: openArgFor(out.type, out.name, out.line) };
  }
  // Apex test failure: { name, methodName, message, stackTrace }
  if (e.methodName !== undefined || e.stackTrace !== undefined) {
    const f = firstFrame(e.stackTrace);
    const out = { type: f?.type || 'ApexClass', name: f?.name || e.name || '', line: f?.line || 0, column: f?.column || 0, code: '', message: e.message || '' };
    return { ...out, open: openArgFor(out.type, out.name, out.line) };
  }
  // REST error body: { errorCode, message } (or an array of them)
  if (Array.isArray(e)) return parseSfError(e[0]);
  if (e.errorCode !== undefined || e.message !== undefined) { const r = parseSfError(String(e.message || '')); return { ...r, code: e.errorCode || r.code }; }
  return { type: '', name: '', line: 0, column: 0, code: '', message: String(e), open: '' };
}

/** "Open in Code Editor" button HTML for an error, or '' (the caller handles clicks on [data-open]). */
export function openButton(err, esc) {
  const p = err && err.open !== undefined ? err : parseSfError(err);
  return p.open ? ` <button class="btn sm ghost" data-open="${esc(p.open)}" title="Open in Code Editor">↗ Open${p.line ? ` line ${p.line}` : ''}</button>` : '';
}
