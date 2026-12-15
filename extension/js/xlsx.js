// Minimal .xlsx writer: one or more sheets, header row in bold, numbers as numbers, everything else as text.
import { writeZipBytes, readZip } from './zip.js';
import { safeCell } from './util.js';

const x = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
export function colName(i) { let s = ''; i += 1; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
const cellVal = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v);

/** columns: [{key,label}] or [string]; rows: objects. -> Uint8Array */
export function xlsxBytes(columns, rows, sheetName = 'Sheet1') { return xlsxBookBytes([{ name: sheetName, columns, rows }]); }

/** Several sheets in one workbook: sheets = [{name, columns, rows}] -> Uint8Array */
export function xlsxBookBytes(sheets) {
  const strings = []; const idx = new Map();
  const si = (s) => { s = String(s); if (!idx.has(s)) { idx.set(s, strings.length); strings.push(s); } return idx.get(s); };
  const used = new Set();
  const built = sheets.map(({ name: sheetName, columns, rows }) => {
    const cols = columns.map((c) => (typeof c === 'string' ? { key: c, label: c } : c));
    const cell = (r, c, v, head) => {
      const ref = `${colName(c)}${r}`;
      v = cellVal(v);
      if (v === '') return '';
      if (!head && typeof v === 'number' && isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
      if (!head && typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
      return `<c r="${ref}" t="s"${head ? ' s="1"' : ''}><v>${si(v)}</v></c>`;
    };
    const sheetRows = [`<row r="1">${cols.map((c, i) => cell(1, i, c.label ?? c.key, true)).join('')}</row>`];
    rows.forEach((row, ri) => { sheetRows.push(`<row r="${ri + 2}">${cols.map((c, i) => cell(ri + 2, i, row[c.key], false)).join('')}</row>`); });
    const widths = cols.map((c) => Math.min(60, Math.max(8, String(c.label ?? c.key).length + 2, ...rows.slice(0, 200).map((r) => String(cellVal(r[c.key])).length + 1))));
    const last = `${colName(Math.max(cols.length - 1, 0))}${rows.length + 1}`;
    let name = String(sheetName || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name.slice(0, 27)} (${n})`;
    used.add(name.toLowerCase());
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows.join('')}</sheetData>${cols.length ? `<autoFilter ref="A1:${last}"/>` : ''}</worksheet>`;
    return { name: x(name), xml, cols, rows };
  });
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${x(s)}</t></si>`).join('')}</sst>`;
  const n = built.length;
  return writeZipBytes([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${built.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>` },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${built.map((b, i) => `<sheet name="${b.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${built.map((b, i) => (b.cols.length ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${b.name}'!$A$1:$${colName(b.cols.length - 1)}$${b.rows.length + 1}</definedName>` : '')).join('')}</definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${built.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf fontId="1" fillId="2" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
    ...built.map((b, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: b.xml })),
    { name: 'xl/sharedStrings.xml', data: sst },
  ]);
}

/** Download several sheets as one .xlsx: sheets = [{name, columns, rows}] */
export function downloadXlsxBook(filename, sheets) { saveBlob(filename, xlsxBookBytes(sheets)); }
const saveBlob = (filename, bytes) => {
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename.replace(/\.(csv|xlsx)$/i, '') + '.xlsx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};

export function downloadXlsx(filename, columns, rows, sheetName) { saveBlob(filename, xlsxBytes(columns, rows, sheetName)); }

export function toTSV(columns, rows) {
  const cols = columns.map((c) => (typeof c === 'string' ? { key: c, label: c } : c));
  const clean = (v) => safeCell(cellVal(v)).replace(/[\t\r\n]+/g, ' ');
  return [cols.map((c) => clean(c.label ?? c.key)).join('\t'), ...rows.map((r) => cols.map((c) => clean(r[c.key])).join('\t'))].join('\n');
}

// ---------- Reading .xlsx (first sheet) ----------

const unx = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
export function colIndex(ref) { const m = /^([A-Z]+)/.exec(ref); let n = 0; for (const ch of m ? m[1] : 'A') n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
const DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Excel serial date -> ISO text (date or datetime) */
export function excelDate(n) {
  const ms = Math.round((n - 25569) * 86400000);
  const iso = new Date(ms).toISOString();
  return Math.abs(n % 1) < 1e-9 ? iso.slice(0, 10) : iso.replace('.000Z', 'Z');
}

/** Parses sheet XML + shared strings -> rows of text (like parseCSV). styles: xf index -> is date */
export function parseSheetXml(xml, shared = [], dateStyles = new Set()) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]; const inner = cm[2] || '';
      const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
      const t = (/\bt="(\w+)"/.exec(attrs) || [])[1];
      const sIdx = +((/\bs="(\d+)"/.exec(attrs) || [])[1] || 0);
      const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
      let val = '';
      if (t === 's') val = shared[+v] ?? '';
      else if (t === 'inlineStr') val = unx([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
      else if (t === 'b') val = v === '1' ? 'true' : 'false';
      else if (v !== undefined) val = dateStyles.has(sIdx) && !isNaN(+v) ? excelDate(+v) : unx(v);
      const ci = ref ? colIndex(ref) : row.length;
      while (row.length < ci) row.push('');
      row[ci] = val;
    }
    rows.push(row);
  }
  const w = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => { while (r.length < w) r.push(''); return r; }).filter((r) => r.some((v) => v !== ''));
}

export function parseSharedStrings(xml) {
  return [...String(xml || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unx([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('')));
}
export function dateStylesOf(stylesXml) {
  const custom = new Map([...String(stylesXml || '').matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [+m[1], m[2]]));
  const xfs = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml || '') || [])[1] || '';
  const out = new Set();
  [...xfs.matchAll(/<xf\b([^>]*)/g)].forEach((m, i) => {
    const id = +((/numFmtId="(\d+)"/.exec(m[1]) || [])[1] || 0);
    const code = custom.get(id);
    if (DATE_FMT.has(id) || (code && /[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/^[#0.,%]+$/.test(code))) out.add(i);
  });
  return out;
}

/** File (.xlsx) -> rows of text from the first sheet */
/** Every worksheet, in workbook order. -> [{name, rows}] */
export async function readXlsxSheets(file) {
  const z = await readZip(file);
  const get = (n) => z.entries.find((e) => e.name === n);
  const wbRels = get('xl/_rels/workbook.xml.rels') ? await z.text(get('xl/_rels/workbook.xml.rels')) : '';
  const wb = get('xl/workbook.xml') ? await z.text(get('xl/workbook.xml')) : '';
  const shared = get('xl/sharedStrings.xml') ? parseSharedStrings(await z.text(get('xl/sharedStrings.xml'))) : [];
  const styles = get('xl/styles.xml') ? dateStylesOf(await z.text(get('xl/styles.xml'))) : new Set();
  const out = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = unx((/\bname="([^"]*)"/.exec(m[1]) || [])[1] || `Sheet${out.length + 1}`);
    const rid = (/\br:id="([^"]+)"/.exec(m[1]) || [])[1];
    let target = rid && (new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(wbRels) || new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(wbRels) || [])[1];
    target = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`) : `xl/worksheets/sheet${out.length + 1}.xml`;
    const sheet = get(target);
    if (sheet) out.push({ name, rows: parseSheetXml(await z.text(sheet), shared, styles) });
  }
  if (!out.length) throw new Error('No worksheet found in this Excel file.');
  return out;
}

export async function readXlsx(file) {
  return (await readXlsxSheets(file))[0].rows;
}
