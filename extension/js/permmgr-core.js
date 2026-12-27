// Permission Manager and Groups & Queues: pure helpers (no network).

const xmlEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Kind of a PermissionSet row: profile | group | muting | ps. */
export function setKind(ps) {
  if (ps.IsOwnedByProfile) return 'profile';
  if (ps.Type === 'Group' || ps.PermissionSetGroupId) return 'group';
  if (ps.Type === 'Muting') return 'muting';
  return 'ps';
}

/** Why a set cannot be edited here, or '' when it can. Standard profiles, managed sets and group aggregates are read-only. */
export function editBlock(ps, canManage) {
  if (canManage === false) return 'Your user does not have "Manage Profiles and Permission Sets" in this org.';
  const k = setKind(ps);
  if (k === 'group') return 'A permission set group gets its permissions from its permission sets. Edit those, or add/remove sets in "Permission sets in group".';
  if (k === 'muting') return 'Muting permission sets are edited from their permission set group.';
  if (k === 'profile' && !ps.IsCustom) return 'Standard Salesforce profiles cannot be changed. Clone it as a custom profile in Setup first.';
  if (ps.NamespacePrefix) return `This belongs to the managed package "${ps.NamespacePrefix}" and cannot be changed.`;
  if (k === 'ps' && ps.IsCustom === false) return 'Standard permission sets cannot be changed.';
  return '';
}

/** Readable list: [{id, label, kind, sub}] for the scope switch. psgs: PermissionSetGroup rows. */
export function listItems(sets, psgs, scope) {
  const out = [];
  if (scope === 'all' || scope === 'profile') for (const s of sets) if (setKind(s) === 'profile') out.push({ id: s.Id, label: (s.Profile && s.Profile.Name) || s.Label, kind: 'profile', sub: `${s.IsCustom ? 'Custom' : 'Standard'} profile${s.License ? ` · ${s.License.Name}` : ''}` });
  if (scope === 'all' || scope === 'ps') for (const s of sets) if (setKind(s) === 'ps') out.push({ id: s.Id, label: s.Label, kind: 'ps', sub: `Permission set · ${s.Name}${s.NamespacePrefix ? ` · ${s.NamespacePrefix}` : ''}` });
  if (scope === 'all' || scope === 'psg') for (const g of psgs) out.push({ id: g.Id, label: g.MasterLabel, kind: 'psg', sub: `Permission set group · ${g.DeveloperName}${g.Status && g.Status !== 'Updated' ? ` · ${g.Status}` : ''}` });
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** Text of the first child element named `tag` (any namespace). */
const kid = (el, tag) => { const c = [...el.children].find((x) => x.localName === tag); return c ? c.textContent : ''; };
const kids = (el, tag) => [...el.children].filter((x) => x.localName === tag);

/** From a readMetadata response document (Profile or PermissionSet): record types, layouts, login IP ranges. */
export function parseAccessMeta(doc) {
  const rec = [...doc.getElementsByTagNameNS('*', 'records')][0];
  if (!rec) return null;
  return {
    fullName: kid(rec, 'fullName'),
    recordTypes: kids(rec, 'recordTypeVisibilities').map((r) => ({ recordType: kid(r, 'recordType'), visible: kid(r, 'visible') === 'true', default: kid(r, 'default') === 'true', personAccountDefault: kid(r, 'personAccountDefault') === 'true' })),
    layouts: kids(rec, 'layoutAssignments').map((l) => ({ layout: kid(l, 'layout'), recordType: kid(l, 'recordType') })),
    ipRanges: kids(rec, 'loginIpRanges').map((r) => ({ startAddress: kid(r, 'startAddress'), endAddress: kid(r, 'endAddress'), description: kid(r, 'description') })),
  };
}

/** <met:metadata> body for updateMetadata with only the parts given (others are left as they are in the org). */
export function accessMetaXml(type, fullName, { recordTypes, layouts, ipRanges } = {}) {
  const t = (n, v) => (v === undefined || v === null || v === '' ? '' : `<met:${n}>${xmlEsc(v)}</met:${n}>`);
  const rts = (recordTypes || []).map((r) => `<met:recordTypeVisibilities>${type === 'Profile' ? t('default', String(!!r.default)) : ''}${type === 'Profile' && r.personAccountDefault ? t('personAccountDefault', 'true') : ''}${t('recordType', r.recordType)}${t('visible', String(!!r.visible))}</met:recordTypeVisibilities>`).join('');
  const lays = (layouts || []).map((l) => `<met:layoutAssignments>${t('layout', l.layout)}${t('recordType', l.recordType)}</met:layoutAssignments>`).join('');
  const ips = (ipRanges || []).map((r) => `<met:loginIpRanges>${t('description', r.description)}${t('endAddress', r.endAddress)}${t('startAddress', r.startAddress)}</met:loginIpRanges>`).join('');
  // Element order follows the Metadata API schema: fullName, layoutAssignments, loginIpRanges, recordTypeVisibilities.
  return `<met:metadata xsi:type="met:${type}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${t('fullName', fullName)}${lays}${ips}${rts}</met:metadata>`;
}

/** Record-type rules: a profile has exactly one default per object and the default must be visible. Returns the fixed list. */
export function setRecordType(list, recordType, key, value) {
  const obj = recordType.split('.')[0];
  // A record type not in the metadata yet (shown from the org's list) is added when switched on.
  if (value && !list.some((r) => r.recordType === recordType)) list = [...list, { recordType, visible: false, default: false }];
  return list.map((r) => {
    if (r.recordType === recordType) {
      const n = { ...r, [key]: value };
      if (key === 'default' && value) n.visible = true;
      if (key === 'visible' && !value) n.default = false;
      return n;
    }
    if (key === 'default' && value && r.recordType.split('.')[0] === obj) return { ...r, default: false };
    return r;
  });
}

/** Simple IPv4 check for login IP ranges. */
export const isIp = (s) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(String(s).trim());
export const ipNum = (s) => String(s).split('.').reduce((n, x) => n * 256 + +x, 0);

/** Role ids at and below `roleId` in the hierarchy. roles: [{Id, ParentRoleId}] */
export function roleSubtree(roles, roleId) {
  const kidsOf = new Map();
  for (const r of roles) (kidsOf.get(r.ParentRoleId) || kidsOf.set(r.ParentRoleId, []).get(r.ParentRoleId)).push(r.Id);
  const out = new Set([roleId]); const q = [roleId];
  while (q.length) for (const c of kidsOf.get(q.pop()) || []) if (!out.has(c)) { out.add(c); q.push(c); }
  return out;
}

/** What a GroupMember's UserOrGroupId points to. groupsById: Group rows (Type, RelatedId, Name). */
export function memberKind(id, groupsById) {
  if (String(id).startsWith('005')) return { kind: 'user' };
  const g = groupsById.get(id);
  if (!g) return { kind: 'group' };
  if (g.Type === 'Role') return { kind: 'role', roleId: g.RelatedId };
  if (/^RoleAndSubordinates/.test(g.Type)) return { kind: 'roleSubs', roleId: g.RelatedId, internal: g.Type === 'RoleAndSubordinatesInternal' };
  if (g.Type === 'Regular') return { kind: 'group' };
  return { kind: g.Type.toLowerCase() };
}
