import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CommercialObjectKindName, CommercialPublicationPayload } from './publication-draft-api';
import { authorizationBook, controlBook, creditBook, packageBook, priceBook, serviceBook } from './rule-books';
import { authorizationDraftOf, controlDraftOf, creditDraftOf, packageDraftOf, priceDraftOf, serviceDraftOf } from './rule-drafts';
import type { RuleBook, RuleShell } from './rule-form';

const zone = 'Asia/Shanghai';
const start = '2025-12-31T16:00:00Z';
const end = '2026-12-31T16:00:00Z';
const shell = (kind: CommercialObjectKindName, body: Partial<CommercialPublicationPayload>): CommercialPublicationPayload => ({ kind, objectId: 'SYN-1', version: 'v1', scope: 'SYN-SC', effectiveStartsAt: start, effectiveEndsAt: end, ...body });
const range = { scope: 'SYN-SC', effectiveStartsAt: start, effectiveEndsAt: end };

/** 存着的稿 → 草稿 → 再交一次，一个字都不能丢：丢了哪一格，改一次稿就把它悄悄清掉。 */
function same<D extends RuleShell>(book: RuleBook<D>, payload: CommercialPublicationPayload, draft: D | null) {
  if (!draft) throw new Error('没有还原出草稿');
  deepEqual(book.payload(book.mirror ? book.mirror(draft) : draft, zone), payload);
}

test('六册审批稿还原成草稿再交，载荷一字不差', () => {
  const credit = shell('CREDIT_POLICY', { creditPolicy: { legalEntity: 'SYN-LE', authorityLevel: 'L1', chargeType: '运费', limitMinor: 0, effectiveStartsAt: start, effectiveEndsAt: end } });
  same(creditBook, credit, creditDraftOf(credit, zone));
  const price = shell('PRICE_RULE', {
    pricePolicy: { direction: 'SELL', pricingPlan: 'P@v1', planDirection: 'BUY', conversion: 'FROZEN_BUY_EVALUATION', ...range, caliber: { taxDisposition: 'TAX_INCLUSIVE', taxClassification: 'VAT6', fx: { quoteType: 'Q', asOfSemantics: 'S', asOfPolicyVersion: 'V' } } },
  } as Partial<CommercialPublicationPayload>);
  same(priceBook, price, priceDraftOf(price, zone));
  const control = shell('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', {
    preAcceptanceFinancialControlPolicy: {
      jointPassCondition: 'ALL_CONTROLS_PASS',
      controls: [
        { control: 'PREPAID_FREEZE', chargeScope: '运费', order: 1, onFailure: 'REJECT', responsibility: 'SYN-LE' },
        { control: 'CREDIT_CHECK', chargeScope: '运费', order: 2, onFailure: 'REJECT', responsibility: 'SYN-LE' },
      ],
    },
  });
  same(controlBook, control, controlDraftOf(control, zone));
  const grant = shell('AUTHORIZATION_RULE', { authorizationRule: { authorityGrant: { action: 'MANUAL_REVIEW', legalEntity: 'SYN-LE', level: 'OPERATION_DECISION_HOLDER', ...range } } });
  same(authorizationBook, grant, authorizationDraftOf(grant, zone));
  const cancel = shell('AUTHORIZATION_RULE', { references: { PRICE_RULE: 'SYN-PP' }, authorizationRule: { cancellationAuthority: [{ party: 'CUSTOMER', rule: 'R' }] } });
  same(authorizationBook, cancel, authorizationDraftOf(cancel, zone));
  const service = shell('CUSTOMER_SERVICE_RULE', {
    references: { SERVICE_PRODUCT: 'SYN-P' },
    customerServiceRule: {
      serviceProduct: 'SYN-P',
      responsible: 'SYN-LE',
      scope: 'SYN-SC',
      claimDeadlines: [{ kind: 'FIRST_CLAIM', claimKind: 'LOSS', startEvent: 'E', days: 14, calendar: 'C' }],
      minimumMaterials: [{ claimKind: 'LOSS', materials: ['A', 'B'] }],
    },
  } as Partial<CommercialPublicationPayload>);
  same(serviceBook, service, serviceDraftOf(service, zone));
});

test('接单规则包：册上那一行没有的几段，稿上都带得回来', () => {
  const pack = shell('ACCEPTANCE_RULE_PACKAGE', {
    acceptanceRulePackage: {
      rulePackageBody: { serviceProduct: 'SYN-P', contract: 'SYN-CC', legalEntity: 'SYN-LE', ...range, rules: [{ category: 'ROUTE', reference: 'R' }] },
      asOfPolicies: [{ judgment: 'J', semantics: 'S', policyVersion: 'V' }],
      acceptanceContent: { applicableGroups: ['G'], manualReview: 'NOT_REQUIRED' },
      intakeQualification: { sources: ['NODE_INTAKE'], qualifications: ['Q'] },
      finalRules: [{ outcome: 'EFFECTIVE_DELIVERY', finalKind: '签收' }],
      finalRuleValidity: { anchor: 'A', duration: 'P7D' },
      sourceDataAmendment: { closed: false, rules: [{ dataGroup: 'D', stage: 'S', intent: 'I', allowance: 'ALLOWED' }] },
    },
  } as Partial<CommercialPublicationPayload>);
  same(packageBook, pack, packageDraftOf(pack, zone));
});

test('稿上没有正文时答空，不还原成一张空表单', () => {
  equal(creditDraftOf(shell('CREDIT_POLICY', {}), zone), null);
  equal(packageDraftOf(shell('ACCEPTANCE_RULE_PACKAGE', {}), zone), null);
});
