// 🧩 LWC Preview: a small Aura page component (sfdkPreview, URL-addressable) that creates any LWC by name with the
// attributes in its URL, so a component can be opened on its own: /lightning/cmp/c__sfdkPreview?c__name=myComp
import { buildPackageXml } from './zip.js';

export const HELPER = 'sfdkPreview';

/** Deploy files for the preview helper. Pure. */
export function helperFiles(apiVersion) {
  const cmp = `<aura:component implements="lightning:isUrlAddressable" access="global" description="SF DevKit: shows one LWC on its own for testing">
    <aura:attribute name="content" type="Aura.Component[]"/>
    <aura:attribute name="err" type="String"/>
    <aura:attribute name="title" type="String"/>
    <aura:handler name="init" value="{!this}" action="{!c.init}"/>
    <aura:handler name="change" value="{!v.pageReference}" action="{!c.init}"/>
    <lightning:card title="{!v.title}" iconName="utility:preview">
        <div class="slds-p-horizontal_medium">
            <aura:if isTrue="{!v.err}"><div class="slds-text-color_error">{!v.err}</div></aura:if>
            {!v.content}
        </div>
    </lightning:card>
</aura:component>`;
  const ctrl = `({
    init: function (cmp) {
        var st = (cmp.get('v.pageReference') || {}).state || {};
        var name = st.c__name || '';
        cmp.set('v.err', ''); cmp.set('v.content', []);
        if (!/^[A-Za-z]\\w*$/.test(name)) { cmp.set('v.err', 'Add ?c__name=yourComponent to the URL.'); return; }
        var attrs = {};
        try { attrs = JSON.parse(st.c__attrs || '{}'); } catch (e) { cmp.set('v.err', 'c__attrs is not valid JSON.'); return; }
        if (st.c__recordId) { attrs.recordId = st.c__recordId; }
        if (st.c__objectApiName) { attrs.objectApiName = st.c__objectApiName; }
        cmp.set('v.title', 'Preview: c:' + name);
        $A.createComponent('c:' + name, attrs, function (c, status, error) {
            if (status === 'SUCCESS') { cmp.set('v.content', [c]); }
            else { cmp.set('v.err', 'Could not create c:' + name + ': ' + (error || status)); }
        });
    }
})`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?>\n<AuraDefinitionBundle xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>${Number(apiVersion).toFixed(1)}</apiVersion>\n    <description>SF DevKit LWC preview helper (safe to delete)</description>\n</AuraDefinitionBundle>\n`;
  return [
    { name: `aura/${HELPER}/${HELPER}.cmp`, data: cmp },
    { name: `aura/${HELPER}/${HELPER}.cmp-meta.xml`, data: meta },
    { name: `aura/${HELPER}/${HELPER}Controller.js`, data: ctrl },
    { name: 'package.xml', data: buildPackageXml({ AuraDefinitionBundle: [HELPER] }, apiVersion) },
  ];
}

/** Deploy files that delete the helper. Pure. */
export function removeHelperFiles(apiVersion) {
  return [
    { name: 'package.xml', data: buildPackageXml({}, apiVersion) },
    { name: 'destructiveChanges.xml', data: buildPackageXml({ AuraDefinitionBundle: [HELPER] }, apiVersion) },
  ];
}

/** The preview URL. attrs: object of @api values. Pure. */
export function previewUrl(base, name, { recordId = '', objectApiName = '', attrs = {} } = {}) {
  const p = new URLSearchParams({ c__name: name });
  if (recordId) p.set('c__recordId', recordId);
  if (objectApiName) p.set('c__objectApiName', objectApiName);
  if (attrs && Object.keys(attrs).length) p.set('c__attrs', JSON.stringify(attrs));
  return `${base}/lightning/cmp/c__${HELPER}?${p}`;
}
