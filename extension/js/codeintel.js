// Code suggestions for the file types the Apex / SOQL engine in suggest.js doesn't cover:
// LWC templates, LWC JavaScript (this., imports), Aura markup, Visualforce and CSS.
// Each provider: (text, pos, info) -> { prefix, start, items: [{label, insert?, detail?, kind}] } or null.

export const LIGHTNING_TAGS = ['lightning-card', 'lightning-button', 'lightning-button-icon', 'lightning-button-group', 'lightning-button-menu', 'lightning-menu-item', 'lightning-input', 'lightning-textarea', 'lightning-combobox', 'lightning-checkbox-group', 'lightning-radio-group', 'lightning-dual-listbox', 'lightning-slider', 'lightning-datatable', 'lightning-tree-grid', 'lightning-record-form', 'lightning-record-edit-form', 'lightning-record-view-form', 'lightning-input-field', 'lightning-output-field', 'lightning-messages', 'lightning-layout', 'lightning-layout-item', 'lightning-tabset', 'lightning-tab', 'lightning-accordion', 'lightning-accordion-section', 'lightning-modal-header', 'lightning-modal-body', 'lightning-modal-footer', 'lightning-spinner', 'lightning-icon', 'lightning-badge', 'lightning-pill', 'lightning-avatar', 'lightning-formatted-text', 'lightning-formatted-number', 'lightning-formatted-date-time', 'lightning-formatted-email', 'lightning-formatted-phone', 'lightning-formatted-url', 'lightning-formatted-rich-text', 'lightning-relative-date-time', 'lightning-progress-indicator', 'lightning-progress-step', 'lightning-progress-bar', 'lightning-helptext', 'lightning-file-upload', 'lightning-map', 'lightning-tile', 'lightning-vertical-navigation', 'lightning-breadcrumbs', 'lightning-breadcrumb', 'lightning-quick-action-panel', 'lightning-flow'];
const TEMPLATE_TAGS = ['template if:true={$0}', 'template lwc:if={$0}', 'template lwc:elseif={$0}', 'template lwc:else', 'template for:each={$0} for:item="item"', 'template iterator:it={$0}', 'div', 'span', 'p', 'ul', 'li', 'slot', 'table', 'tr', 'td', 'a', 'img', 'button'];
const TAG_ATTRS = {
  'lightning-button': ['label', 'variant', 'icon-name', 'onclick', 'disabled', 'title', 'type', 'name'],
  'lightning-input': ['label', 'type', 'value', 'onchange', 'required', 'placeholder', 'name', 'disabled', 'max-length', 'variant', 'checked'],
  'lightning-combobox': ['label', 'options', 'value', 'onchange', 'placeholder', 'required', 'name'],
  'lightning-datatable': ['key-field', 'data', 'columns', 'onrowaction', 'onrowselection', 'hide-checkbox-column', 'draft-values', 'onsave', 'sorted-by', 'sorted-direction', 'onsort'],
  'lightning-card': ['title', 'icon-name', 'variant'],
  'lightning-record-form': ['record-id', 'object-api-name', 'fields', 'layout-type', 'mode', 'columns', 'onsuccess'],
  'lightning-record-edit-form': ['record-id', 'object-api-name', 'onsuccess', 'onerror', 'onsubmit'],
  'lightning-input-field': ['field-name', 'value', 'required', 'disabled', 'onchange'],
  'lightning-output-field': ['field-name'],
  'lightning-icon': ['icon-name', 'size', 'alternative-text', 'variant', 'title'],
  'lightning-layout': ['multiple-rows', 'horizontal-align', 'vertical-align', 'pull-to-boundary'],
  'lightning-layout-item': ['size', 'small-device-size', 'medium-device-size', 'large-device-size', 'padding', 'flexibility'],
  'lightning-tab': ['label', 'value', 'onactive', 'icon-name'],
  'lightning-spinner': ['alternative-text', 'size', 'variant'],
};
const COMMON_ATTRS = ['class', 'onclick', 'key', 'data-id', 'title', 'lwc:ref', 'lwc:spread={$0}'];
export const AURA_TAGS = ['aura:attribute name="$0" type="String"', 'aura:handler name="init" value="{!this}" action="{!c.doInit}"', 'aura:if isTrue="{!$0}"', 'aura:iteration items="{!$0}" var="item"', 'aura:registerEvent name="$0" type=""', 'aura:method name="$0" action=""', 'aura:set attribute="$0"', 'aura:html tag="$0"',
  'lightning:card title="$0"', 'lightning:button label="$0" onclick="{!c.}"', 'lightning:input label="$0" value="{!v.}"', 'lightning:datatable keyField="Id" data="{!v.$0}" columns="{!v.columns}"', 'lightning:recordForm recordId="{!v.recordId}" objectApiName="$0"', 'lightning:layout', 'lightning:layoutItem size="$0"', 'lightning:spinner', 'lightning:icon iconName="$0"', 'force:recordData recordId="{!v.recordId}" targetFields="{!v.$0}"'];
export const VF_TAGS = ['apex:page', 'apex:form', 'apex:pageBlock title="$0"', 'apex:pageBlockSection', 'apex:pageBlockTable value="{!$0}" var="r"', 'apex:column value="{!$0}"', 'apex:outputText value="{!$0}"', 'apex:outputField value="{!$0}"', 'apex:inputField value="{!$0}"', 'apex:inputText value="{!$0}"', 'apex:commandButton value="$0" action="{!}"', 'apex:commandLink value="$0" action="{!}"', 'apex:pageMessages', 'apex:repeat value="{!$0}" var="r"', 'apex:actionFunction name="$0" action="{!}"', 'apex:actionStatus id="$0"', 'apex:outputPanel id="$0"', 'apex:variable var="$0" value=""', 'apex:includeScript value="{!$0}"', 'apex:stylesheet value="{!$0}"', 'apex:slds', 'apex:param name="$0" value=""', 'apex:selectList value="{!$0}" size="1"', 'apex:selectOptions value="{!$0}"'];
export const SLDS_CLASSES = ['slds-p-around_small', 'slds-p-around_medium', 'slds-p-around_large', 'slds-m-around_small', 'slds-m-around_medium', 'slds-m-bottom_small', 'slds-m-top_small', 'slds-p-horizontal_small', 'slds-grid', 'slds-wrap', 'slds-col', 'slds-size_1-of-2', 'slds-size_1-of-3', 'slds-gutters', 'slds-text-heading_small', 'slds-text-heading_medium', 'slds-text-title_caps', 'slds-text-color_weak', 'slds-text-color_error', 'slds-truncate', 'slds-box', 'slds-theme_default', 'slds-align_absolute-center', 'slds-hide', 'slds-show', 'slds-is-relative', 'slds-scrollable_y', 'slds-badge', 'slds-border_bottom'];
const CSS_PROPS = ['display', 'flex', 'flex-direction', 'justify-content', 'align-items', 'gap', 'grid-template-columns', 'margin', 'padding', 'width', 'height', 'max-width', 'min-height', 'color', 'background', 'background-color', 'border', 'border-radius', 'box-shadow', 'font-size', 'font-weight', 'line-height', 'text-align', 'overflow', 'position', 'top', 'left', 'z-index', 'cursor', 'opacity', 'transition'];
const CSS_HOOKS = ['--slds-c-button-brand-color-background', '--slds-c-card-color-background', '--slds-c-card-radius-border', '--lwc-colorTextDefault', '--lwc-spacingSmall', '--lwc-spacingMedium', '--lwc-brandPrimary'];

const word = (before, re = /[\w-]*$/) => before.match(re)[0];
const items = (arr, kind, detail) => arr.map((x) => ({ label: x.replace(/\$0/g, '').replace(/\s.*$/, ''), insert: x, detail: detail || (x.includes(' ') ? x.replace(/\$0/g, '…').slice(x.indexOf(' ') + 1) : ''), kind }));

/** JS properties and methods of an LWC file: what `this.` and a template's {} can use. */
export function jsMembers(js) {
  const s = String(js || ''); const out = new Map();
  for (const m of s.matchAll(/^\s*(?:@(api|track|wire)[^\n]*?\s)?(\w+)\s*(?:=|;)/gm)) if (!/^(import|export|const|let|var|return)$/.test(m[2])) out.set(m[2], m[1] ? `@${m[1]}` : 'property');
  for (const m of s.matchAll(/^\s*@(api|track|wire)\b[^\n]*?\b(\w+)\s*[;=]/gm)) out.set(m[2], `@${m[1]}`);
  for (const m of s.matchAll(/^\s*(?:async\s+)?(get|set)?\s*(\w+)\s*\([^)]*\)\s*\{/gm)) if (!/^(if|for|while|switch|catch|function|constructor)$/.test(m[2])) out.set(m[2], m[1] ? 'getter' : 'method');
  return [...out].map(([name, detail]) => ({ name, detail }));
}

/** LWC template (.html). info: { js, customs: ['c-my-cmp'] } */
export function htmlProvider(text, pos, info = {}) {
  const before = text.slice(0, pos);
  const curly = before.match(/\{([\w.]*)$/);
  if (curly) return { prefix: curly[1], start: pos - curly[1].length, items: jsMembers(info.js).map((m) => ({ label: m.name, detail: m.detail, kind: m.detail === 'method' ? 'fn' : 'field' })) };
  const tag = before.match(/<([\w:-]*)$/);
  if (tag) return { prefix: tag[1], start: pos - tag[1].length, items: [...items(LIGHTNING_TAGS, 'type', 'base component'), ...(info.customs || []).map((c) => ({ label: c, kind: 'type', detail: 'your component' })), ...items(TEMPLATE_TAGS, 'kw')] };
  const cls = before.match(/class="([^"]*\s)?([\w-]*)$/);
  if (cls) return { prefix: cls[2], start: pos - cls[2].length, items: SLDS_CLASSES.map((c) => ({ label: c, kind: 'kw', detail: 'SLDS' })) };
  const open = before.lastIndexOf('<'); const close = before.lastIndexOf('>');
  if (open > close) {
    const name = (before.slice(open + 1).match(/^[\w:-]+/) || [''])[0];
    const w = word(before);
    if (/\s[\w-]*$/.test(before.slice(open))) return { prefix: w, start: pos - w.length, items: [...(TAG_ATTRS[name] || []), ...COMMON_ATTRS].map((a) => ({ label: a.replace(/=.*/, ''), insert: a.includes('=') ? a : `${a}="$0"`, kind: 'field', detail: name })) };
  }
  return null;
}

/** LWC JavaScript: this.<member>, imports from @salesforce/apex and @salesforce/schema. info: { js, classes: () => Promise<[name]>, auraMethods: (cls) => Promise<[name]>, objects, fields } */
export async function jsProvider(text, pos, info = {}) {
  const before = text.slice(0, pos);
  const self = before.match(/this\.(\w*)$/);
  if (self) return { prefix: self[1], start: pos - self[1].length, items: [...jsMembers(text).map((m) => ({ label: m.name, detail: m.detail, kind: m.detail === 'method' ? 'fn' : 'field' })), ...['template', 'dispatchEvent($0)', 'template.querySelector($0)'].map((x) => ({ label: x.replace(/\(.*$/, ''), insert: x, kind: 'fn', detail: 'LightningElement' }))] };
  const apex = before.match(/['"]@salesforce\/apex\/([\w]*)(?:\.(\w*))?$/);
  if (apex && info.classes) {
    if (apex[2] === undefined) { const p = apex[1]; return { prefix: p, start: pos - p.length, items: (await info.classes()).map((c) => ({ label: c, kind: 'type', detail: 'Apex class', keepOpen: true })) }; }
    const p = apex[2]; return { prefix: p, start: pos - p.length, items: (await info.auraMethods(apex[1])).map((m) => ({ label: m, kind: 'fn', detail: '@AuraEnabled' })) };
  }
  const schema = before.match(/['"]@salesforce\/schema\/([\w]*)(?:\.(\w*))?$/);
  if (schema && info.objects) {
    if (schema[2] === undefined) { const p = schema[1]; return { prefix: p, start: pos - p.length, items: (await info.objects()).map((o) => ({ label: o.name, detail: o.label, kind: 'object' })) }; }
    const p = schema[2]; return { prefix: p, start: pos - p.length, items: (await info.fields(schema[1])).map((f) => ({ label: f.name, detail: `${f.label} · ${f.type}`, kind: 'field' })) };
  }
  return null;
}

/** Aura markup: <aura:…>, <lightning:…>, {!v.attribute} and {!c.action}. info: { controller } */
export function auraProvider(text, pos, info = {}) {
  const before = text.slice(0, pos);
  const v = before.match(/\{!v\.(\w*)$/);
  if (v) { const attrs = [...String(text).matchAll(/<aura:attribute\s+name="(\w+)"(?:\s+type="([^"]*)")?/g)].map((m) => ({ label: m[1], detail: m[2] || 'attribute', kind: 'field' })); return { prefix: v[1], start: pos - v[1].length, items: [...attrs, { label: 'recordId', kind: 'field', detail: 'force:hasRecordId' }] }; }
  const c = before.match(/\{!c\.(\w*)$/);
  if (c) return { prefix: c[1], start: pos - c[1].length, items: [...String(info.controller || '').matchAll(/(\w+)\s*:\s*function/g)].map((m) => ({ label: m[1], kind: 'fn', detail: 'controller' })) };
  const tag = before.match(/<([\w:]*)$/);
  if (tag) return { prefix: tag[1], start: pos - tag[1].length, items: items(AURA_TAGS, 'type') };
  return null;
}

/** Visualforce: <apex:…> and {!$…} globals. */
export function vfProvider(text, pos) {
  const before = text.slice(0, pos);
  const g = before.match(/\{!(\$?[\w.]*)$/);
  if (g) return { prefix: g[1], start: pos - g[1].length, items: ['$User.Id', '$User.FirstName', '$Profile.Name', '$CurrentPage.parameters.', '$Resource.', '$Label.', '$ObjectType.', '$Site.', '$Api.Session_ID', 'URLFOR($0)', 'IF($0, , )', 'TEXT($0)', 'NOW()', 'TODAY()'].map((x) => ({ label: x.replace('$0', ''), insert: x, kind: x.startsWith('$') ? 'gl' : 'fn' })) };
  const tag = before.match(/<([\w:]*)$/);
  if (tag) return { prefix: tag[1], start: pos - tag[1].length, items: items(VF_TAGS, 'type') };
  return null;
}

/** CSS: properties, SLDS styling hooks and :host. */
export function cssProvider(text, pos) {
  const before = text.slice(0, pos);
  const w = word(before, /[\w-:]*$/);
  const inBlock = before.lastIndexOf('{') > before.lastIndexOf('}');
  if (!inBlock) return { prefix: w, start: pos - w.length, items: [':host', '.slds-'].map((x) => ({ label: x, kind: 'kw' })) };
  if (before.slice(before.lastIndexOf('\n') + 1).includes(':')) return null;
  return { prefix: w, start: pos - w.length, items: [...CSS_PROPS.map((p) => ({ label: p, insert: `${p}: $0;`, kind: 'field' })), ...CSS_HOOKS.map((h) => ({ label: h, insert: `${h}: $0;`, kind: 'gl', detail: 'styling hook' }))] };
}
