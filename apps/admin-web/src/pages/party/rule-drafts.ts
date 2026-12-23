// 存着的审批稿还原成各册表单的草稿：改一份还没批的稿、照上一版出新版时用。正文键与提交时的载荷同一套，先转成册上那一行的样子，
// 再走各册「照册上一版预填」的同一个函数，免得两处各抄一遍。
import { acceptanceRulePackageDraftFromRecord, type AcceptanceRulePackageDraft, type ClosedDraft } from './acceptance-rule-package-form';
import { localClock } from './agreement-period';
import type { AuthorizationRuleRecord, CreditPolicyRecord, CustomerServiceRuleRecord, PreAcceptanceFinancialControlPolicyRecord, PricePolicyRecord, RulePackageRecord } from './api';
import { authorizationRuleDraftFromRecord, type AuthorizationRuleDraft } from './authorization-rule-form';
import { creditPolicyDraftFromRecord, type CreditPolicyDraft } from './credit-policy-form';
import { customerServiceRuleDraftFromRecord, type ServiceRuleDraft } from './customer-service-rule-form';
import { preAcceptanceFinancialControlPolicyDraftFromRecord, type ControlPolicyDraft } from './pre-acceptance-financial-control-policy-form';
import { pricePolicyDraftFromRecord, type PricePolicyDraft } from './price-policy-form';
import type { CommercialPublicationPayload } from './publication-draft-api';
import type { RuleShell } from './rule-form';

/** 外面几格照稿上的来，时刻换回显示时区的墙钟。 */
function shelled<D extends RuleShell>(draft: D, payload: CommercialPublicationPayload, zone: string): D {
  return {
    ...draft,
    objectId: payload.objectId,
    version: payload.version,
    scope: payload.scope,
    effectiveStartsAt: localClock(payload.effectiveStartsAt, zone),
    effectiveEndsAt: payload.effectiveEndsAt ? localClock(payload.effectiveEndsAt, zone) : '',
  };
}

export function creditDraftOf(payload: CommercialPublicationPayload, zone: string): CreditPolicyDraft | null {
  const body = payload.creditPolicy;
  return body ? shelled(creditPolicyDraftFromRecord({ ...body, objectId: payload.objectId, version: payload.version, registeredAt: '' } as CreditPolicyRecord), payload, zone) : null;
}
export function priceDraftOf(payload: CommercialPublicationPayload, zone: string): PricePolicyDraft | null {
  const body = payload.pricePolicy;
  if (!body) return null;
  const { pricingPlan: planRef, conversion: bindingConversion, scope: policyScope, caliber } = body;
  return shelled(pricePolicyDraftFromRecord({ ...body, objectId: payload.objectId, version: payload.version, planRef, bindingConversion, policyScope, caliber, caliberDeclared: !!caliber, registeredAt: '' } as unknown as PricePolicyRecord), payload, zone);
}
export function controlDraftOf(payload: CommercialPublicationPayload, zone: string): ControlPolicyDraft | null {
  const body = payload.preAcceptanceFinancialControlPolicy;
  return body
    ? shelled(preAcceptanceFinancialControlPolicyDraftFromRecord({ objectId: payload.objectId, scope: payload.scope, contentRegistered: true, content: { ...body, registeredAt: '' } } as unknown as PreAcceptanceFinancialControlPolicyRecord), payload, zone)
    : null;
}
/** 只指名价格政策、没有写正文的一版也是完整的一版。 */
export function authorizationDraftOf(payload: CommercialPublicationPayload, zone: string): AuthorizationRuleDraft {
  const body = payload.authorizationRule;
  return shelled(
    authorizationRuleDraftFromRecord({
      objectId: payload.objectId,
      scope: payload.scope,
      pricePolicy: payload.references?.PRICE_RULE,
      cancellationAuthorities: (body?.cancellationAuthority ?? []).map((row) => ({ party: row.party, ruleReference: row.rule })),
      authorityGrant: body?.authorityGrant,
    } as unknown as AuthorizationRuleRecord),
    payload,
    zone,
  );
}
export function serviceDraftOf(payload: CommercialPublicationPayload, zone: string): ServiceRuleDraft | null {
  const body = payload.customerServiceRule;
  if (!body) return null;
  const content = {
    ...body,
    responsibleParty: body.responsible,
    registeredAt: '',
    claimDeadlines: body.claimDeadlines.map((row) => ({ ...row, durationDays: row.days })),
    claimCompensations: body.claimCompensations ?? [],
  };
  return shelled(customerServiceRuleDraftFromRecord({ objectId: payload.objectId, scope: payload.scope, contentRegistered: true, content } as unknown as CustomerServiceRuleRecord), payload, zone);
}
/** 册上那一行不带时点、接单时查什么、面单有效期和资料修订；只有稿上是全的。 */
export function packageDraftOf(payload: CommercialPublicationPayload, zone: string): AcceptanceRulePackageDraft | null {
  const body = payload.acceptanceRulePackage;
  if (!body) return null;
  const { rulePackageBody: main, asOfPolicies, acceptanceContent, intakeQualification, finalRules, finalRuleValidity, sourceDataAmendment: amendment } = body;
  const draft = acceptanceRulePackageDraftFromRecord({
    objectId: payload.objectId,
    version: payload.version,
    ...main,
    contract: main.contract ?? '',
    intakeQualificationDeclared: !!intakeQualification,
    allowedIntakeSources: intakeQualification?.sources ?? [],
    intakeQualificationRefs: intakeQualification?.qualifications ?? [],
    finalRulesDeclared: !!finalRules,
    finalRules: finalRules ?? [],
  } as unknown as RulePackageRecord);
  const closed: ClosedDraft = amendment?.closed === undefined ? '' : amendment.closed ? 'true' : 'false';
  return shelled(
    {
      ...draft,
      asOfPolicies: (asOfPolicies ?? []).map((row) => ({ ...row })),
      acceptanceContent: acceptanceContent ? { applicableGroups: [...(acceptanceContent.applicableGroups ?? [])], manualReview: acceptanceContent.manualReview ?? '' } : draft.acceptanceContent,
      finalRuleValidity: finalRuleValidity ? { ...finalRuleValidity } : draft.finalRuleValidity,
      sourceDataAmendment: amendment ? { closed, rules: (amendment.rules ?? []).map((row) => ({ ...row })) } : draft.sourceDataAmendment,
    },
    payload,
    zone,
  );
}
