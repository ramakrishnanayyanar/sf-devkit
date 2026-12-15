// Flow Cleanup: old flow versions, flows on old API versions, paused or failed interviews (pure helpers + loaders).

export const OLD_API = 50; // active flows below this API version are flagged

/** Marks each version: deletable = not active, not the newest version of its flow. */
export function markVersions(versions) {
  const newest = new Map();
  for (const v of versions) if (!newest.has(v.DefinitionId) || v.VersionNumber > newest.get(v.DefinitionId)) newest.set(v.DefinitionId, v.VersionNumber);
  return versions.map((v) => ({
    id: v.Id, flow: v.Definition?.DeveloperName || v.MasterLabel, label: v.MasterLabel, version: v.VersionNumber, status: v.Status,
    api: v.ApiVersion, type: v.ProcessType, modified: v.LastModifiedDate,
    latest: newest.get(v.DefinitionId) === v.VersionNumber,
    deletable: v.Status !== 'Active' && newest.get(v.DefinitionId) !== v.VersionNumber,
    oldApi: v.Status === 'Active' && Number(v.ApiVersion) < OLD_API,
  })).sort((a, b) => a.flow.localeCompare(b.flow) || b.version - a.version);
}

export async function loadVersions(conn) {
  const r = await conn.query('SELECT Id, DefinitionId, Definition.DeveloperName, MasterLabel, VersionNumber, Status, ApiVersion, ProcessType, LastModifiedDate FROM Flow WHERE ManageableState IN (\'unmanaged\', \'installedEditable\')', { tooling: true, max: 20000 });
  return markVersions(r.records);
}

export async function loadInterviews(conn) {
  const r = await conn.query('SELECT Id, Name, InterviewLabel, InterviewStatus, CurrentElement, PauseLabel, CreatedDate, CreatedBy.Name FROM FlowInterview ORDER BY CreatedDate DESC', { max: 20000 });
  return r.records.map((i) => ({ id: i.Id, name: i.InterviewLabel || i.Name, status: i.InterviewStatus, element: i.CurrentElement || '', pause: i.PauseLabel || '', created: i.CreatedDate, by: i.CreatedBy?.Name || '' }));
}

/** Deletes flow versions one by one (Tooling API). -> [{id, ok, error}] */
export async function deleteVersions(conn, ids, onStatus = () => {}) {
  const out = [];
  for (const [n, id] of ids.entries()) {
    onStatus(`Deleting ${n + 1} of ${ids.length}…`);
    try { await conn.tooling(`/sobjects/Flow/${id}`, { method: 'DELETE' }); out.push({ id, ok: true }); } catch (e) { out.push({ id, ok: false, error: e.message }); }
  }
  return out;
}
