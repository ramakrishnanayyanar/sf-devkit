// 👥 Clone user: a new user with the settings and access of an existing one.

// Copied as they are. The person's own details (name, email, username, phone, address…) are typed in.
export const COPY_FIELDS = ['ProfileId', 'UserRoleId', 'ManagerId', 'TimeZoneSidKey', 'LocaleSidKey', 'LanguageLocaleKey', 'EmailEncodingKey',
  'Department', 'Division', 'Title', 'CompanyName', 'City', 'State', 'Country', 'DefaultCurrencyIsoCode', 'CurrencyIsoCode', 'ForecastEnabled', 'CallCenterId', 'DelegatedApproverId', 'ReceivesInfoEmails', 'ReceivesAdminInfoEmails'];
// Checkbox licences and preferences on the user record (Marketing User, Flow User, Knowledge User…).
export const isFlagField = (f) => f.type === 'boolean' && f.createable && /^(UserPermissions|UserPreferences)/.test(f.name);

/** Alias: first letter of the first name + last name, at most 8 characters. */
export function defaultAlias(first, last) {
  return `${(first || '').slice(0, 1)}${last || ''}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'user';
}

/** The new User record: the source's copyable fields that this org lets you set, plus the typed details. */
export function cloneUserBody(src, form, createable) {
  const first = (form.FirstName || '').trim(); const last = (form.LastName || '').trim();
  const email = (form.Email || '').trim(); const username = (form.Username || '').trim();
  if (!last) throw new Error('Last name is required.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Type a valid email.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username)) throw new Error('Username must look like an email, for example jane.doe@company.com.sandbox.');
  const body = {};
  for (const k of Object.keys(src)) {
    if (!createable.has(k) || src[k] == null || typeof src[k] === 'object') continue;
    if (COPY_FIELDS.includes(k) || /^(UserPermissions|UserPreferences)/.test(k)) body[k] = src[k];
  }
  const alias = (form.Alias || '').trim() || defaultAlias(first, last);
  Object.assign(body, {
    FirstName: first || undefined, LastName: last, Email: email, Username: username, Alias: alias.slice(0, 8),
    CommunityNickname: ((form.CommunityNickname || '').trim() || `${username.split('@')[0]}${Math.floor(Math.random() * 900 + 100)}`).slice(0, 40),
    IsActive: form.IsActive !== false,
  });
  if (!body.FirstName) delete body.FirstName;
  return body;
}

/** What to copy after the user exists, from the source's records. Licences go first: permission sets may need them. */
export function accessPlan(newId, { psl = [], psa = [], groups = [], pkg = [] }, opts = {}) {
  const on = (k) => opts[k] !== false;
  return [
    ...(on('psl') ? psl.map((r) => ({ type: 'PermissionSetLicenseAssign', label: r.label, body: { AssigneeId: newId, PermissionSetLicenseId: r.id } })) : []),
    ...(on('pkg') ? pkg.map((r) => ({ type: 'UserPackageLicense', label: r.label, body: { UserId: newId, PackageLicenseId: r.id } })) : []),
    ...(on('psa') ? psa.map((r) => ({ type: 'PermissionSetAssignment', label: r.label, body: r.group ? { AssigneeId: newId, PermissionSetGroupId: r.id } : { AssigneeId: newId, PermissionSetId: r.id } })) : []),
    ...groups.filter((g) => on(g.queue ? 'queues' : 'groups')).map((g) => ({ type: 'GroupMember', label: g.label, body: { GroupId: g.id, UserOrGroupId: newId } })),
  ];
}
