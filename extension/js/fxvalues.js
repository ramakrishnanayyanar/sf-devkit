// Values a formula reads from one record: own fields, cross-object paths and $User fields.
// Shared by Record Inspector (🧮 Evaluate formula) and the Formula Editor preview.
import { formulaRefs, formulaLiteral } from './formula.js';
import { typeLabel } from './tabs/record.js';

const walk = (o, path) => path.split('.').reduce((x, p) => { if (x == null) return undefined; const k = Object.keys(x).find((y) => y.toLowerCase() === p.toLowerCase()); return k ? x[k] : undefined; }, o);

/** -> { values: Map(lower ref → literal), used: [{ref, type, value}], unresolved: [ref] } */
export async function formulaValues(conn, objName, rec, desc, formula) {
  const refs = formulaRefs(formula);
  const used = []; const values = new Map();
  const keys = new Map(Object.keys(rec).map((k) => [k.toLowerCase(), k]));
  const put = (ref, value, type) => { values.set(ref.toLowerCase(), formulaLiteral(value)); used.push({ ref, type, value: formulaLiteral(value) }); };
  const dotted = refs.filter((x) => x.includes('.') && !x.startsWith('$'));
  const users = refs.filter((x) => /^\$User\./i.test(x));
  let cross = {}, me = {}; const bad = new Set();
  if (dotted.length) {
    try { cross = (await conn.query(`SELECT ${dotted.join(', ')} FROM ${objName} WHERE Id = '${rec.Id}'`)).records[0] || {}; }
    catch (e) { for (const d of dotted) { try { Object.assign(cross, (await conn.query(`SELECT ${d} FROM ${objName} WHERE Id = '${rec.Id}'`)).records[0]); } catch (e2) { bad.add(d); } } }
  }
  if (users.length && conn.user?.Id) { try { me = (await conn.query(`SELECT ${users.map((u) => u.slice(6)).join(', ')} FROM User WHERE Id = '${conn.user.Id}'`)).records[0] || {}; } catch (e) { /* left unresolved */ } }
  const unresolved = [];
  for (const ref of refs) {
    if (keys.has(ref.toLowerCase())) { const f = desc?.fields.find((x) => x.name.toLowerCase() === ref.toLowerCase()); put(ref, rec[keys.get(ref.toLowerCase())], f ? typeLabel(f) : ''); continue; }
    // A blank lookup gives no parent object, so its fields read as NULL, as they do in the formula.
    const from = /^\$User\./i.test(ref) ? [me, ref.slice(6)] : ref.startsWith('$') ? null : [cross, ref];
    if (from && from[0].attributes && !bad.has(ref)) put(ref, walk(...from) ?? null, ref.startsWith('$') ? 'global' : 'cross-object');
    else unresolved.push(ref);
  }
  return { values, used, unresolved };
}
