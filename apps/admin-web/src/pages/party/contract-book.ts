// 签合同那张表单的规矩：哪几格必填、问题显在哪一格、怎样算和别的合同撞上，和从一版合同或一份审批稿还原成草稿。载荷与路径在
// customer-contract-form.ts，表单骨架在 rule-form.ts。
import { localClock } from './agreement-period';
import type { CustomerContractRecord, PreAcceptanceControlRecord } from './api';
import { productsApart } from './contract-products';
import {
  contractProductsPath,
  controlBindingsApply,
  customerContractDraftFromRecord,
  customerContractFieldPaths,
  customerContractLocalProblems,
  emptyCustomerContractDraft,
  payloadOf,
  type CustomerContractDraft,
} from './customer-contract-form';
import type { CommercialPublicationPayload } from './publication-draft-api';
import { keyOf, need, repeated } from './rule-books';
import type { RuleBook } from './rule-form';

export const CONTENT = 'customerContract.contractContent';
export const CONTROL = 'customerContract.preAcceptanceControl';
export const PRICING = 'customerContract.sellPriceArrangement';

export const contractBook: RuleBook<CustomerContractDraft> = {
  kind: 'CUSTOMER_CONTRACT',
  // 接单时按范围与客户账户找合同，同时有两份就选不出来。
  slot: (d) => keyOf(d.scope, d.customerAccount),
  apart: (a, b) => a.productsLimited && b.productsLimited && productsApart(a.serviceProducts, b.serviceProducts),
  payload: payloadOf,
  local: customerContractLocalProblems,
  paths: customerContractFieldPaths,
  alias: { 'references.ACCEPTANCE_RULE_PACKAGE': `${CONTENT}.rulePackage`, [CONTENT]: `${CONTENT}.rulePackage` },
  missing: (d) => {
    const rows = controlBindingsApply(d) ? d.bindings : [];
    const row = (i: number) => `${CONTENT}.bindings[${i}]`;
    const source = (i: number) => `${PRICING}.sources[${i}].pricingScope`;
    return {
      ...need(d.customerAccount, `${CONTENT}.customerAccount`, '选和哪个客户账户签'),
      ...need(d.controlRequirement, `${CONTROL}.requirement`, '选要不要做'),
      ...(d.controlRequirement === 'NOT_APPLICABLE' ? need(d.controlNotApplicableBasis, `${CONTROL}.notApplicableBasis`, '写明凭什么不用做') : {}),
      ...(d.productsLimited && !d.serviceProducts.length ? { [contractProductsPath]: '至少勾一个产品；不限产品就选「不限」' } : {}),
      ...repeated(rows.map((r) => keyOf(r.chargeScope)), row, '行'),
      ...Object.assign(
        {},
        ...rows.map((r, i) => ({
          ...need(r.chargeScope, `${row(i)}.chargeScope`, '写明管哪项费用'),
          ...(r.mode === 'inapplicable' ? need(r.inapplicabilityBasis, `${row(i)}.inapplicabilityBasis`, '写明凭什么不做') : need(r.mode && r.policy, `${row(i)}.policy`, '选按哪份控制策略做')),
        })),
      ),
      ...(d.sellPriceMode === 'sources'
        ? {
            ...(d.sellPriceSources.length ? {} : { [PRICING]: '至少写一个计价范围' }),
            ...repeated(d.sellPriceSources.map((s) => keyOf(s)), source, '行'),
            ...Object.assign({}, ...d.sellPriceSources.map((s, i) => need(s, source(i), '写明用哪个计价范围'))),
          }
        : {}),
      ...(d.sellPriceMode === 'notPriced' ? need(d.noSellPriceBasis, `${PRICING}.noSellPriceBasis`, '写明为什么不计价') : {}),
    };
  },
};

/** 新签一份：约定行从零行起，合同没有单独约定的费用不逼人先填一行。 */
export const newContract = (of: Partial<CustomerContractDraft>): CustomerContractDraft => ({ ...emptyCustomerContractDraft(), bindings: [], ...of });
/** 照册上一版带；没登过正文的一版没有约定可抄，也从零行起。 */
export function contractDraftOfRecord(record: CustomerContractRecord, control?: PreAcceptanceControlRecord): CustomerContractDraft {
  const draft = customerContractDraftFromRecord(record, control);
  return record.contentRegistered ? draft : { ...draft, bindings: [] };
}
/** 存着的审批稿还原成草稿：先转成册上那一行的样子，再走照册上一版带的同一个函数。 */
export function contractDraftOfPayload(payload: CommercialPublicationPayload, zone: string): CustomerContractDraft | null {
  const body = payload.customerContract;
  if (!body) return null;
  const { contractContent: content, preAcceptanceControl, deliveryConditions, sellPriceArrangement } = body;
  const record = {
    objectId: payload.objectId,
    version: payload.version,
    scope: payload.scope,
    contentRegistered: true,
    customerAccountId: content.customerAccount,
    rulePackageId: content.rulePackage,
    serviceProductIds: content.serviceProducts,
    bindings: (content.bindings ?? []).map((b) => ({ chargeScope: b.chargeScope, policyId: b.policy, inapplicabilityBasis: b.inapplicabilityBasis })),
    deliveryConditions,
    sellPriceArrangement: sellPriceArrangement && { sources: sellPriceArrangement.sources ?? [], noSellPriceBasis: sellPriceArrangement.noSellPriceBasis },
  } as unknown as CustomerContractRecord;
  return {
    ...customerContractDraftFromRecord(record, preAcceptanceControl as unknown as PreAcceptanceControlRecord | undefined),
    version: payload.version,
    effectiveStartsAt: localClock(payload.effectiveStartsAt, zone),
    effectiveEndsAt: payload.effectiveEndsAt ? localClock(payload.effectiveEndsAt, zone) : '',
  };
}
