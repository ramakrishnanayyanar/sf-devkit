// Rule-based explanations for common Salesforce deployment / Apex errors.
// Runs fully offline in the browser.

const R = (re, build) => ({ re, build });

export const RULES = [
  R(/(average test coverage|code coverage).*?(75\s*%|at least)/i, () => ({
    title: 'Not enough Apex test coverage',
    why: 'Production deployments need at least 75% overall Apex coverage from the tests that ran, and every trigger needs some coverage. This deployment did not reach that.',
    fix: [
      'Use test level RunLocalTests, or RunSpecifiedTests that includes tests for every class/trigger in the package.',
      'With RunSpecifiedTests, each class and trigger in the package needs 75% on its own.',
      'Open the Code Coverage tab to find classes below 75% and add test methods for them.',
    ],
  })),
  R(/Test coverage of selected Apex (Trigger|Class) is (\d+)%/i, (m) => ({
    title: `Apex ${m[1]} coverage is only ${m[2]}%`,
    why: `The ${m[1].toLowerCase()} being deployed is not covered enough by the tests that ran.`,
    fix: [
      `Add or include a test class that exercises this ${m[1].toLowerCase()} (insert/update the records that fire it).`,
      'If using RunSpecifiedTests, add that test class to the list.',
    ],
  })),
  R(/No such column '([^']+)' on (?:entity|sobject of type) '?([^'\s]+?)'?(?:\.|\s|$)/i, (m) => ({
    title: `Field "${m[1]}" not found on ${m[2]}`,
    why: 'The code or metadata uses a field that is missing in the target org, is hidden from the deploying user by field-level security, or is newer than the API version of the class.',
    fix: [
      `Add CustomField ${m[2]}.${m[1]} to the same deployment (package.xml).`,
      'Check field-level security for the deploying user\'s profile / permission sets.',
      'Check spelling and the __c / __r suffix, and the class API version.',
    ],
  })),
  R(/Variable does not exist: ([\w.]+)/i, (m) => ({
    title: `Unknown variable or field: ${m[1]}`,
    why: 'Apex refers to a variable, field or constant that is not declared or does not exist in the target org.',
    fix: [
      'If it is a field, make sure the field is in the target org or in this deployment.',
      'If it is a variable, check spelling and scope (declared inside another block?).',
      'If it comes from another class, deploy that class together with this one.',
    ],
  })),
  R(/Invalid type: ([\w.]+)/i, (m) => ({
    title: `Unknown Apex type: ${m[1]}`,
    why: 'The class, custom object or inner class used here does not exist in the target org and is not part of this deployment.',
    fix: [
      `Include ${m[1]} (ApexClass or CustomObject) in package.xml.`,
      'Check namespace prefixes for managed-package types.',
      'Check that the type name is spelled correctly (case does not matter in Apex, spelling does).',
    ],
  })),
  R(/Method does not exist or incorrect signature: ([^\n]+?)(?: from the type ([\w.]+))?(?:\n|$)/i, (m) => ({
    title: 'Method not found or wrong parameters',
    why: `The call ${m[1].trim()}${m[2] ? ' on ' + m[2] : ''} does not match any method in the target org version of that class.`,
    fix: [
      'Deploy the updated version of the class that defines the method along with this one.',
      'Check the number and types of parameters, and whether the method is static.',
      'Check access modifiers (private/public/global) when calling across classes.',
    ],
  })),
  R(/Dependent class is invalid and needs recompilation/i, () => ({
    title: 'A dependent class failed to compile',
    why: 'This class depends on another class that is broken in the target org (or in this package). The real error is in the dependent class.',
    fix: [
      'Read the rest of the message — it names the class and the real error.',
      'Fix and deploy the dependent class in the same deployment.',
      'In the target org you can run "Compile all classes" from Setup > Apex Classes to see all broken classes.',
    ],
  })),
  R(/(Unexpected token|Missing ';'|expecting (?:a |an )?\S+|Extra '\)'|unexpected syntax|mismatched input)/i, () => ({
    title: 'Apex / code syntax error',
    why: 'The file has a syntax problem (missing semicolon, bracket, quote or a misplaced keyword).',
    fix: [
      'Go to the line/column shown and check the line before it too.',
      'Compile locally (VS Code + Salesforce extensions) before deploying.',
    ],
  })),
  R(/An object '([^']+)' of type (\S+) was named in package\.xml, but was not found in zipped directory/i, (m) => ({
    title: `${m[2]} "${m[1]}" listed in package.xml but file is missing`,
    why: 'package.xml lists a component whose source file is not in the deployment zip.',
    fix: [
      'Remove the member from package.xml, or add the missing file to the folder you are deploying.',
      'Check the folder structure and file name / suffix (e.g. .cls, .object, -meta.xml).',
    ],
  })),
  R(/Not in package\.xml/i, () => ({
    title: 'File is not listed in package.xml',
    why: 'The zip contains a file whose component is not declared in package.xml.',
    fix: ['Add the component (type + member) to package.xml, or remove the file from the zip.'],
  })),
  R(/(Entity of type '([^']+)' named '([^']+)' cannot be found|no (?:\S+ )?named (\S+) found|Cannot find (?:the )?(\S+))/i, (m) => ({
    title: 'Missing dependency in target org',
    why: `A referenced component${m[3] ? ` (${m[2]} "${m[3]}")` : ''} does not exist in the target org and is not in this deployment.`,
    fix: [
      'Add the referenced component to the same deployment.',
      'Deploy dependencies first (objects/fields → classes → flows/layouts → profiles/permission sets).',
    ],
  })),
  R(/(version of the flow you're updating is active|flow.*active.*can'?t be (?:overwritten|updated|deleted))/i, () => ({
    title: 'Active Flow version cannot be overwritten',
    why: 'The target org already has this Flow version active. Active versions cannot be changed in place.',
    fix: [
      'Deploy as a new Flow version, or deactivate the version in the target org first.',
      'In production, enable "Deploy processes and flows as active" in Process Automation Settings if you want them active (requires coverage).',
    ],
  })),
  R(/FIELD_CUSTOM_VALIDATION_EXCEPTION/i, () => ({
    title: 'A validation rule blocked the test data',
    why: 'During tests a record insert/update hit a validation rule in the target org.',
    fix: [
      'Make test data satisfy all validation rules in the target org.',
      'Use a test data factory class so all tests create valid records.',
      'Check if a new validation rule was added in the target org recently (Setup Audit Trail tab).',
    ],
  })),
  R(/REQUIRED_FIELD_MISSING(?:[^[]*\[([^\]]+)\])?/i, (m) => ({
    title: `Required field missing${m[1] ? ': ' + m[1] : ''}`,
    why: 'A record was saved without a field that is required in the target org.',
    fix: ['Set the required field in the test data / code.', 'Check if the field was made required in the target org only.'],
  })),
  R(/(DUPLICATE_VALUE|duplicate value found|DUPLICATES_DETECTED)/i, () => ({
    title: 'Duplicate value / duplicate rule',
    why: 'A unique field or a duplicate rule rejected the record (often test data colliding with existing data).',
    fix: ['Generate unique values in test data (e.g. add a timestamp/random suffix).', 'Check active duplicate rules in the target org.'],
  })),
  R(/UNABLE_TO_LOCK_ROW/i, () => ({
    title: 'Record lock (row lock) contention',
    why: 'Another process (batch, trigger, other test running in parallel) was updating the same record.',
    fix: ['Retry the deployment.', 'Avoid shared records in tests; consider "Disable Parallel Apex Testing" in Apex Test Execution options.'],
  })),
  R(/Too many SOQL queries: (\d+)/i, (m) => ({
    title: `Governor limit: too many SOQL queries (${m[1]})`,
    why: 'Code runs SOQL inside a loop or triggers call each other repeatedly. Limit is 100 per transaction (synchronous).',
    fix: ['Move queries out of loops (bulkify) and use Maps.', 'Check trigger recursion and use a static guard.'],
  })),
  R(/Too many DML (statements|rows)(?:: (\d+))?/i, (m) => ({
    title: `Governor limit: too many DML ${m[1]}`,
    why: 'DML is executed inside a loop or on too many rows in one transaction.',
    fix: ['Collect records in a List and do one DML after the loop.', 'For large volumes use Batch / Queueable Apex.'],
  })),
  R(/Apex CPU time limit exceeded/i, () => ({
    title: 'Governor limit: CPU time exceeded',
    why: 'The transaction used more than 10s (sync) of CPU — usually nested loops, heavy triggers/flows or recursion.',
    fix: ['Use Maps instead of nested loops.', 'Check for multiple automations (flows + triggers) firing on the same object.', 'Move heavy work to async Apex.'],
  })),
  R(/(Attempt to de-reference a null object|NullPointerException)/i, () => ({
    title: 'Null pointer in Apex',
    why: 'Code used a variable/field that was null. In deployments this often means test data or org config (custom settings/metadata) is missing in the target org.',
    fix: ['Check the line in the stack trace and add null checks.', 'Create required custom setting / custom metadata records in the test.'],
  })),
  R(/List has no rows for assignment to SObject/i, () => ({
    title: 'Query returned no rows',
    why: 'A SOQL query assigned directly to a single record found nothing — test data or reference data is missing in the target org.',
    fix: ['Query into a List and check isEmpty().', 'Create the needed records in the test (do not rely on org data; avoid SeeAllData=true).'],
  })),
  R(/MIXED_DML_OPERATION/i, () => ({
    title: 'Mixed DML (setup + non-setup objects)',
    why: 'User/Group/PermissionSet records and regular records were changed in the same transaction.',
    fix: ['In tests wrap setup-object DML in System.runAs(...).', 'In code move one part to @future / Queueable.'],
  })),
  R(/(INSUFFICIENT_ACCESS|insufficient access rights|Insufficient Privileges|You do not have permission)/i, () => ({
    title: 'Insufficient access',
    why: 'The deploying or running user lacks permission (object/field/record access or a system permission like Modify All Data / Modify Metadata).',
    fix: ['Check the deploying user\'s profile and permission sets.', 'For record access errors, check sharing rules and record ownership in test data.'],
  })),
  R(/INVALID_CROSS_REFERENCE_KEY/i, () => ({
    title: 'Invalid reference Id',
    why: 'A lookup/Id points to a record that does not exist in this org (often a hard-coded Id from another org).',
    fix: ['Remove hard-coded Ids; query by DeveloperName / Name instead.', 'Use Custom Metadata for org-specific values.'],
  })),
  R(/(bad value for restricted picklist|INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST)/i, () => ({
    title: 'Invalid restricted picklist value',
    why: 'A value was set that is not in the restricted picklist of the target org.',
    fix: ['Deploy the picklist value set (field / global value set) first.', 'Fix test data to use an existing value.'],
  })),
  R(/Picklist value: (.+?) in picklist: (\S+) not found/i, (m) => ({
    title: `Picklist value "${m[1]}" missing in ${m[2]}`,
    why: 'A record type or path references a picklist value that is not defined on the field in the target org.',
    fix: ['Deploy the field with all its values together with the record type.'],
  })),
  R(/Unknown user permission: (\S+)/i, (m) => ({
    title: `Permission ${m[1]} not available in target org`,
    why: 'A profile or permission set includes a user permission that the target org edition/feature set does not have.',
    fix: ['Remove that userPermission from the profile/permission set file.', 'Enable the related feature in the target org first.'],
  })),
  R(/(depends on permission|Permission .+ depends on)/i, () => ({
    title: 'Permission dependency missing',
    why: 'A permission was enabled without the permissions it depends on.',
    fix: ['Enable the dependent permissions shown in the message in the same profile / permission set.'],
  })),
  R(/sObject type '([^']+)' is not supported/i, (m) => ({
    title: `Object ${m[1]} not available`,
    why: 'The object does not exist in this org, the feature is off, or the user has no access to it.',
    fix: ['Deploy the custom object first / enable the feature.', 'Check object permissions for the user.'],
  })),
  R(/(STRING_TOO_LONG|data value too large)/i, () => ({
    title: 'Text value too long',
    why: 'A value is longer than the field length in the target org.',
    fix: ['Truncate the value in code/test data, or increase the field length.'],
  })),
  R(/FIELD_INTEGRITY_EXCEPTION/i, () => ({
    title: 'Field integrity error',
    why: 'A field value is not valid for this record (e.g. wrong record type, invalid lookup filter, wrong currency).',
    fix: ['Read the field name in the message and check lookup filters / record type picklists.'],
  })),
  R(/(is referenced by|is in use|cannot be deleted|Cannot delete)/i, () => ({
    title: 'Component is still in use',
    why: 'You are deleting or changing a component that other metadata still references.',
    fix: ['Remove the references first (layouts, flows, classes, reports), then delete.', 'Use destructiveChangesPost.xml so deletes run after the new versions deploy.'],
  })),
  R(/(Schedulable class has jobs pending|jobs pending or in progress|is currently scheduled)/i, () => ({
    title: 'Class blocked by scheduled jobs',
    why: 'Classes referenced by scheduled or running Apex jobs cannot be updated.',
    fix: ['Abort the scheduled jobs (Setup > Scheduled Jobs), deploy, then reschedule.', 'Or enable "Allow deployments of components when corresponding Apex jobs are pending or in progress" in Deployment Settings.'],
  })),
  R(/(ALREADY_IN_PROCESS|another deployment is in progress)/i, () => ({
    title: 'Another deployment is running',
    why: 'Only one deployment runs at a time per org.',
    fix: ['Wait for the current deployment to finish (see Deployments tab) and retry.'],
  })),
  R(/System\.(AssertException|Assert\w*Exception)\s*:?\s*(.*)/i, () => ({
    title: 'Test assertion failed',
    why: 'A test ran but the result was not what the test expected — behaviour or data in the target org differs.',
    fix: ['Compare expected vs actual in the message.', 'Check automations (flows, triggers, validation rules) that exist only in the target org.'],
  })),
  R(/System\.LimitException/i, () => ({
    title: 'Governor limit exception',
    why: 'A Salesforce governor limit was hit during tests.',
    fix: ['Look at the limit named in the message, then bulkify the code path in the stack trace.'],
  })),
  R(/(INVALID_SESSION_ID|Session expired)/i, () => ({
    title: 'Session expired',
    why: 'The login session used for the deployment is no longer valid.',
    fix: ['Log in again and retry.'],
  })),
  R(/Unsupported WebVital metrics/i, () => ({
    title: 'Lightning page-speed message from the browser console (harmless)',
    why: 'Salesforce\'s own Lightning code logs this when the browser does not report a page-speed (Web Vitals) metric. It is not caused by your code or metadata and does not break the page.',
    fix: ['Ignore it.', 'If something on the page really fails, look for the first error in the console that is not from b.static.lightning.force.com (your component or a managed package).'],
  })),
  R(/\bat [^\n]*\(?https:\/\/[^\s)]*\.(lightning\.force\.com|force\.com|salesforce\.com)[^\s)]*\.js/i, () => ({
    title: 'JavaScript error on a Lightning page (from the browser console)',
    why: 'This is a browser (JavaScript) stack trace, not a deployment or Apex error. The lines starting with "at" show where in Salesforce\'s or a component\'s code it happened.',
    fix: ['Read the first line: it is the real error message; the rest is the stack.', 'Stack lines under b.static.lightning.force.com are Salesforce\'s own code. Look for a line with your component (c/…, or a namespace) to find your code.', 'Turn on Debug Mode for your user (Setup › Debug Mode) to see readable file names, then reload the page.'],
  })),
  R(/(UNKNOWN_EXCEPTION|An unexpected error occurred)/i, () => ({
    title: 'Salesforce internal error',
    why: 'Salesforce hit an internal error. It is often temporary.',
    fix: ['Retry the deployment.', 'If it repeats, open a Salesforce support case with the error Id from the message.'],
  })),
];

/** Returns up to `max` explanations for a message. Never throws. */
export function explain(message, max = 3) {
  const text = String(message || '');
  const out = [];
  for (const rule of RULES) {
    const m = text.match(rule.re);
    if (m) {
      try { out.push(rule.build(m)); } catch (e) { /* ignore */ }
      if (out.length >= max) break;
    }
  }
  return out;
}

/** Splits pasted text into separate errors: "\\n" written out becomes a line break, and stack lines ("at …") stay with their error. Pure. */
export function splitErrors(text) {
  const lines = String(text || '').replace(/(?:\\r)?\\n/g, '\n').split(/\r?\n/);
  const out = [];
  for (const l of lines) {
    if (!l.trim()) { if (out.length && out[out.length - 1].length) out.push([]); continue; }
    const cont = /^\s/.test(l) || /^at\s/.test(l.trim());
    if (!out.length || (!cont && out[out.length - 1].length)) out.push([]);
    out[out.length - 1].push(l);
  }
  return out.filter((g) => g.length).map((g) => g.join('\n').trim());
}

/** First line of an error (the message), and the rest (stack). Pure. */
export function headOf(err) {
  const i = err.indexOf('\n');
  const head = (i < 0 ? err : err.slice(0, i)).replace(/\s+at\s.*$/, '').trim();
  return { head: head.length > 300 ? `${head.slice(0, 300)}…` : head, rest: i < 0 ? '' : err.slice(i + 1).trim() };
}

export function explainHtml(message, esc) {
  const list = explain(message);
  if (!list.length) {
    return `<div class="explain muted">No known pattern. Tip: check the line/column, deploy missing dependencies together, and validate against a sandbox first.</div>`;
  }
  return list.map((x) => `
    <div class="explain">
      <div class="ex-title">💡 ${esc(x.title)}</div>
      <div class="ex-why">${esc(x.why)}</div>
      <ul>${x.fix.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
    </div>`).join('');
}
