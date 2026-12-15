// Type-ahead user picker on an <input list="..."> + <datalist>. Same pattern as Access Checker.
import { esc, debounce } from './util.js';

const label = (u) => `${u.Name} (${u.Username})`;

/** Returns { get() → picked user or null, set(user) }. */
export function userPicker(input, datalist, conn, { activeOnly = false, fields = '' } = {}) {
  let found = [];
  let picked = null;
  const safe = (s) => s.replace(/['\\%_]/g, (c) => '\\' + c);
  input.addEventListener('input', debounce(async () => {
    const q = input.value.trim();
    picked = found.find((u) => label(u) === q) || null;
    if (picked || q.length < 2) return;
    const like = `'%${safe(q)}%'`;
    try {
      found = (await conn.query(`SELECT Id, Name, Username, IsActive${fields ? ', ' + fields : ''} FROM User WHERE (Name LIKE ${like} OR Username LIKE ${like})${activeOnly ? ' AND IsActive = true' : ''} ORDER BY IsActive DESC, Name LIMIT 20`)).records;
      datalist.innerHTML = found.map((u) => `<option value="${esc(label(u))}">`).join('');
      picked = found.find((u) => label(u) === input.value.trim()) || null;
    } catch (e) { /* keep the old list */ }
  }, 300));
  input.addEventListener('change', () => { picked = found.find((u) => label(u) === input.value.trim()) || picked; });
  return {
    get: () => found.find((u) => label(u) === input.value.trim()) || picked,
    set: (u) => { picked = u; found = [u]; input.value = label(u); },
  };
}
