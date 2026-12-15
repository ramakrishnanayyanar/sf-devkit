// Metadata type catalog for the package.xml Builder: groups, presets,
// folder handling, package.xml import and a resilient listMetadata runner.

export const GROUPS = [
  { id: 'ai', label: '🤖 Agentforce & AI', re: /^(GenAi|Bot|Ai[A-Z]|AI[A-Z]|Ml[A-Z]|ML[A-Z]|Einstein|Copilot|Agent|Planner)|Prompt|Planner|Agentforce/ },
  { id: 'code', label: '💻 Apex & Code', re: /^(Apex|LightningComponentBundle|AuraDefinitionBundle|StaticResource|LightningMessageChannel|LightningTypeBundle|LightningBolt|WaveTemplateBundle)/ },
  { id: 'data', label: '🗃 Objects & Fields', re: /^(CustomObject|CustomField|ValidationRule|RecordType|ListView|WebLink|CompactLayout|FieldSet|BusinessProcess|Index|SharingReason|GlobalValueSet|StandardValueSet|CustomMetadata|CustomLabel|Translations|CustomObjectTranslation|StandardValueSetTranslation|GlobalValueSetTranslation|PlatformEvent|BigObject|DuplicateRule|MatchingRule|TopicsForObjects|ExternalObject|FieldRestrictionRule|RestrictionRule)/ },
  { id: 'ui', label: '🖥 UI & Apps', re: /^(Layout|FlexiPage|CustomTab|CustomApplication|QuickAction|AppMenu|HomePage|Letterhead|PathAssistant|CustomPageWebLink|Brand|LightningExperienceTheme|LightningOnboarding|Prompt$|ActionLinkGroupTemplate|NavigationMenu|ContentAsset|IframeWhiteListUrl|UiFormatSpecification|Branding|ListViewFilter)/ },
  { id: 'auto', label: '⚡ Automation', re: /^(Flow|Workflow|ApprovalProcess|AssignmentRule|AutoResponseRule|EscalationRule|PlatformEventChannel|PlatformEventSubscriberConfig|ProcessFlow|Orchestration|EventRelay|EntitlementProcess|MilestoneType|ApexTestSuite$)/ },
  { id: 'sec', label: '🔐 Security & Access', re: /^(Profile|PermissionSet|MutingPermissionSet|CustomPermission|Role|Group|Queue|SharingRules|SharingCriteriaRule|SharingOwnerRule|SharingGuestRule|SharingTerritoryRule|SharingSet|DelegateGroup|Territory|ConnectedApp|ExternalClientApplication|ExtlClnt|Certificate|AuthProvider|SamlSsoConfig|TransactionSecurityPolicy|CustomNotificationType|UserAccessPolicy|PermissionSetLicense|LoginFlow|Oauth|ProfilePasswordPolicy|ProfileSessionSetting)/ },
  { id: 'int', label: '🔌 Integration', re: /^(NamedCredential|ExternalCredential|RemoteSiteSetting|CspTrustedSite|CorsWhitelistOrigin|ExternalServiceRegistration|ExternalDataSource|OutboundNetworkConnection|CallCenter|ConnectedSystem|DataSource|DataStream|DataConnector|MktDataTranObject|EventDelivery|EventSubscription|DataPackageKitDefinition|DataKit)/ },
  { id: 'exp', label: '🌐 Experience & Sites', re: /^(Network|Site|CustomSite|ExperienceBundle|DigitalExperience|Community|ManagedContent|CMS|Audience|ChatterExtension|ExperiencePropertyType|MobileApplication)/ },
  { id: 'svc', label: '💬 Service & Messaging', re: /^(EmbeddedService|Messaging|LiveChat|Skill|ServiceChannel|ServicePresenceStatus|QueueRoutingConfig|PresenceUserConfig|PresenceDeclineReason|CaseSubject|EntitlementTemplate|Chatbot|Omni(Channel|Supervisor)|ConversationVendor|ChannelLayout|KnowledgeSettings|Macro|QuickText|ServiceAISetup|WorkSkillRouting)/ },
  { id: 'rep', label: '📊 Reports, Docs & Email', re: /^(Report|Dashboard|Document|EmailTemplate|EmailFolder|EmailServicesFunction|AnalyticSnapshot|Wave|Letterhead|DashboardFolder|ReportFolder|DocumentFolder|EmailTemplateFolder)/ },
  { id: 'omni', label: '🧱 OmniStudio & Industries', re: /^(Omni(Script|Integration|UiCard|DataTransform|Process|Interaction)|Vlocity|Decision|Expression|BatchProcess|BatchCalc|Industries|Insurance|Fsc|Health|Loyalty|Program|CareProvider|Batch|IntegrationProcedure|DataMapper|FlexCard|Calculation)/ },
  { id: 'set', label: '⚙️ Settings', re: /Settings$/ },
  { id: 'other', label: '📦 Other', re: /./ },
];

export function groupOf(name) {
  for (const g of GROUPS) if (g.re.test(name)) return g.id;
  return 'other';
}

/** Types we know well, for when describeMetadata is not available. */
export const FALLBACK_TYPES = ['ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'ApexTestSuite', 'LightningComponentBundle', 'AuraDefinitionBundle',
  'LightningMessageChannel', 'StaticResource', 'CustomObject', 'CustomField', 'ValidationRule', 'RecordType', 'ListView', 'WebLink', 'CompactLayout', 'FieldSet',
  'BusinessProcess', 'GlobalValueSet', 'StandardValueSet', 'CustomMetadata', 'CustomLabel', 'Layout', 'FlexiPage', 'CustomTab', 'CustomApplication',
  'QuickAction', 'PathAssistant', 'Flow', 'FlowDefinition', 'WorkflowRule', 'ApprovalProcess', 'AssignmentRules', 'PlatformEventChannel', 'Profile',
  'PermissionSet', 'PermissionSetGroup', 'MutingPermissionSet', 'CustomPermission', 'Role', 'Group', 'Queue', 'SharingRules', 'ConnectedApp',
  'ExternalClientApplication', 'NamedCredential', 'ExternalCredential', 'RemoteSiteSetting', 'CspTrustedSite', 'ExternalServiceRegistration',
  'ExternalDataSource', 'CustomNotificationType', 'Report', 'Dashboard', 'Document', 'EmailTemplate', 'ReportType', 'Network', 'CustomSite',
  'ExperienceBundle', 'DigitalExperienceBundle', 'NavigationMenu', 'EmbeddedServiceConfig', 'MessagingChannel', 'Bot', 'BotVersion', 'GenAiPlanner',
  'GenAiPlannerBundle', 'GenAiPlugin', 'GenAiFunction', 'GenAiPromptTemplate', 'GenAiPromptTemplateActv', 'AiAuthoringBundle', 'AiEvaluationDefinition',
  'MLDataDefinition', 'MLPredictionDefinition', 'OmniScript', 'OmniIntegrationProcedure', 'OmniUiCard', 'OmniDataTransform'];

/** Folder types: the folder list type for each type stored in folders. */
export const FOLDER_TYPE = { Report: 'ReportFolder', Dashboard: 'DashboardFolder', Document: 'DocumentFolder', EmailTemplate: 'EmailFolder' };

/**
 * Builds the catalog from describeMetadata results: one entry per type
 * (top-level and child types), with group and parent.
 */
export function buildCatalog(described) {
  const map = new Map();
  for (const d of described || []) {
    if (!d.xmlName) continue;
    if (!map.has(d.xmlName)) map.set(d.xmlName, { name: d.xmlName, inFolder: !!d.inFolder, parent: '', group: groupOf(d.xmlName) });
    for (const c of d.children || []) {
      if (!map.has(c)) map.set(c, { name: c, inFolder: false, parent: d.xmlName, group: groupOf(c) });
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function fallbackCatalog() {
  return buildCatalog(FALLBACK_TYPES.map((n) => ({ xmlName: n, inFolder: !!FOLDER_TYPE[n] })));
}

export const PRESETS = {
  dev: { label: '⭐ Developer', types: ['ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'LightningComponentBundle', 'AuraDefinitionBundle', 'StaticResource', 'LightningMessageChannel', 'CustomObject', 'CustomField', 'Flow', 'CustomMetadata', 'CustomLabel'] },
  admin: { label: '🛠 Admin', types: ['CustomObject', 'CustomField', 'ValidationRule', 'RecordType', 'ListView', 'CompactLayout', 'Layout', 'FlexiPage', 'Flow', 'CustomTab', 'CustomApplication', 'QuickAction', 'GlobalValueSet', 'ReportType', 'Report', 'Dashboard', 'EmailTemplate', 'PathAssistant', 'DuplicateRule', 'MatchingRule'] },
  ai: { label: '🤖 Agentforce', group: 'ai', types: ['Flow', 'ApexClass', 'ExternalServiceRegistration', 'NamedCredential', 'ExternalCredential', 'EmbeddedServiceConfig', 'MessagingChannel'] },
  sec: { label: '🔐 Security', group: 'sec', types: ['NamedCredential', 'ExternalCredential', 'RemoteSiteSetting', 'CspTrustedSite'] },
  int: { label: '🔌 Integration', group: 'int', types: [] },
  exp: { label: '🌐 Experience', group: 'exp', types: ['NavigationMenu', 'FlexiPage', 'StaticResource', 'LightningComponentBundle'] },
};

/** Names of the catalog types that a preset selects. */
export function presetTypes(key, catalog) {
  const p = PRESETS[key];
  if (!p) return [];
  const have = new Set(catalog.map((t) => t.name));
  const out = new Set(p.types.filter((t) => have.has(t)));
  if (p.group) catalog.filter((t) => t.group === p.group).forEach((t) => out.add(t.name));
  return [...out];
}

/** Parses package.xml / destructiveChanges.xml text into {Type: [members]}. */
export function parsePackageXml(text) {
  const out = {};
  const types = String(text || '').match(/<types>[\s\S]*?<\/types>/g) || [];
  for (const block of types) {
    const name = (block.match(/<name>\s*([^<]+?)\s*<\/name>/) || [])[1];
    if (!name) continue;
    const members = [...block.matchAll(/<members>\s*([^<]*?)\s*<\/members>/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    out[name] = [...new Set([...(out[name] || []), ...members])];
  }
  return out;
}

/**
 * Lists components for many types, robustly:
 *  - 3 queries per call, a few calls at once
 *  - a failing batch is retried one type at a time, and failures are reported, not fatal
 *  - folder types list their folders first, then the items in each folder
 * conn needs listMetadataQueries(queries). Returns {items, errors:[{type, message}], stopped}.
 */
export async function listAll(conn, types, catalog, { onProgress, shouldStop, concurrency = 4 } = {}) {
  const byName = new Map(catalog.map((t) => [t.name, t]));
  const errors = [];
  const items = [];
  const seen = new Set();
  const push = (arr) => { for (const x of arr) { const k = `${x.type}|${x.fullName}`; if (!seen.has(k)) { seen.add(k); items.push(x); } } };

  const plain = types.filter((t) => !(byName.get(t)?.inFolder || FOLDER_TYPE[t]));
  const foldered = types.filter((t) => !plain.includes(t));
  const batches = [];
  for (let i = 0; i < plain.length; i += 3) batches.push(plain.slice(i, i + 3).map((type) => ({ type })));
  let done = 0;
  const total = () => batches.length + foldered.length;
  const tick = (label) => onProgress && onProgress({ done, total: total(), label });

  async function runBatch(qs) {
    try { push(await conn.listMetadataQueries(qs)); } catch (e) {
      if (qs.length === 1) { errors.push({ type: qs[0].type + (qs[0].folder ? ` (${qs[0].folder})` : ''), message: e.message }); return; }
      for (const q of qs) await runBatch([q]);
    }
  }

  // folder types: folders first
  for (const t of foldered) {
    if (shouldStop && shouldStop()) return { items, errors, stopped: true };
    const ft = FOLDER_TYPE[t] || `${t}Folder`;
    let folders = [];
    try {
      const fl = await conn.listMetadataQueries([{ type: ft }]);
      folders = fl.map((f) => f.fullName);
      push(fl.map((f) => ({ ...f, type: t, isFolder: true })));
    } catch (e) { errors.push({ type: ft, message: e.message }); }
    if (t === 'Report' || t === 'EmailTemplate') folders.push('unfiled$public');
    const qs = folders.map((folder) => ({ type: t, folder }));
    for (let i = 0; i < qs.length; i += 3) {
      if (shouldStop && shouldStop()) return { items, errors, stopped: true };
      await runBatch(qs.slice(i, i + 3));
    }
    done++; tick(t);
  }

  let next = 0;
  async function worker() {
    while (next < batches.length) {
      if (shouldStop && shouldStop()) return;
      const b = batches[next++];
      await runBatch(b);
      done++; tick(b.map((q) => q.type).join(', '));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  return { items, errors, stopped: !!(shouldStop && shouldStop()) };
}

/** {Type:[members]} from items marked _on. */
export function selectionMap(items) {
  const m = {};
  for (const x of items) if (x._on) (m[x.type] = m[x.type] || []).push(x.fullName);
  return m;
}
