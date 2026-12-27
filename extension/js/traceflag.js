// New Trace Flag, as Setup's page: who or what to trace, when, and at which debug level.
export const ENTITY_TYPES = { user: 'User', auto: 'Automated Process', integ: 'Platform Integration', cls: 'Apex Class', trg: 'Apex Trigger' };
// Setup's names in the labels; DataAccess is the Access row, which older orgs don't have.
export const CATEGORIES = ['Database', 'Workflow', 'Validation', 'Callout', 'ApexCode', 'ApexProfiling', 'Visualforce', 'System', 'Wave', 'Nba', 'DataAccess'];
export const CAT_LABEL = { Callout: 'Callouts', ApexCode: 'Apex Code', ApexProfiling: 'Apex Profiling', DataAccess: 'Access' };
export const LEVELS = ['NONE', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'FINE', 'FINER', 'FINEST'];
// Developer Console's defaults, a good start for a new level.
export const DEFAULT_LEVEL = { ApexCode: 'FINEST', ApexProfiling: 'INFO', Callout: 'INFO', Database: 'INFO', System: 'DEBUG', Validation: 'INFO', Visualforce: 'FINER', Workflow: 'INFO', Wave: 'INFO', Nba: 'INFO', DataAccess: 'NONE' };

/** The TraceFlag record. Classes and triggers use CLASS_TRACING, your own user DEVELOPER_LOG, anyone else USER_DEBUG. */
export function traceFlagBody({ type, entityId, start, minutes, levelId, selfId }) {
  if (!entityId) throw new Error('Pick what to trace.');
  if (!levelId) throw new Error('Pick a debug level.');
  const m = Number(minutes);
  if (!(m >= 1 && m <= 1440)) throw new Error('Salesforce allows 1 minute to 24 hours.');
  const s = start ? new Date(start) : new Date();
  if (Number.isNaN(s.getTime())) throw new Error('Start date is not valid.');
  const logType = type === 'cls' || type === 'trg' ? 'CLASS_TRACING' : entityId === selfId ? 'DEVELOPER_LOG' : 'USER_DEBUG';
  return { TracedEntityId: entityId, LogType: logType, StartDate: s.toISOString(), ExpirationDate: new Date(s.getTime() + m * 60000).toISOString(), DebugLevelId: levelId };
}
