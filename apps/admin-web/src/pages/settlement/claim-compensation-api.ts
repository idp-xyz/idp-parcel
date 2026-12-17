// 索赔的赔付核定：看一项索赔该赔多少、核定、按进展列出各笔。形状以 internal/settlementaccounting/adapters/http 的
// claim_compensation.go 与 compensationjson 为准。金额一律是最小币单位的整数串。
//
// 怎么算只在服务端有一份：改了货损就再问一次，这里不在页面上另算一遍。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';

export interface CompensationMoney {
  currency: string;
  amountMinor: string;
}

export interface CompensationTermsRecord {
  ruleVersion: string;
  basis: string;
  ratioBasisPoints: number;
  currency?: string;
  deductibleMinor?: string;
  parcelCapMinor?: string;
  kilogramCapMinor?: string;
  freightRefundBasisPoints: number;
}

export interface CompensationFreightRecord {
  charge: string;
  feeItem: string;
  currency: string;
  netMinor: string;
  confirmed: boolean;
  /** 这笔费用由几件共担；一或缺席即只属这一件。 */
  sharedWith?: number;
}

/** 一次计算的展开。goodsMinor 与 freightMinor 为空就是那一部分算不出来，停在哪见 blocks。 */
export interface CompensationComputationRecord {
  currency: string;
  terms: CompensationTermsRecord | null;
  loss: CompensationMoney | null;
  /** DECLARED 整件按申报货值，ENTERED 由核定的人填。 */
  lossSource?: string;
  weight: { kilograms: string; source: string } | null;
  rates: { currency: string; series: string; seriesVersion: string; rate: string }[];
  /** 规则币种下的逐步结果。 */
  goods: { loss: CompensationMoney; afterDeductibleMinor: string; afterRatioMinor: string; capMinor?: string; capByWeight?: boolean } | null;
  freight: CompensationFreightRecord[];
  goodsMinor: string | null;
  freightMinor: string | null;
  blocks: string[];
}

/** 一次核定。entryMinor 是这一次记进账的差额：改定只记与先前已给出去的之差，为负就是从客户收回。 */
export interface CompensationDecisionRecord {
  compensation: string;
  batch: string;
  item: string;
  /** 索赔的单据号；没有号的是项标识。 */
  reference: string;
  customer: string;
  parcel: string;
  conclusionVersion: number;
  sequence: number;
  legalEntity: string;
  account: string;
  currency: string;
  goodsMinor: string;
  freightMinor: string;
  totalMinor: string;
  entryMinor: string;
  method: string;
  reason?: string;
  decidedBy: string;
  decidedAt: string;
  progress: string;
  statement?: string;
  paidMinor: string;
  /** 已经给出去：记进了对账单，或对上了一笔付款。 */
  delivered: boolean;
  supersededBy?: string;
  computation: CompensationComputationRecord;
}

export interface CompensationStandingRecord {
  claim: {
    batch: string;
    item: string;
    reference: string;
    customer: string;
    kind: string;
    target: string;
    liability: string;
    conclusionVersion: number;
  };
  /** 此刻为什么核定不了；在场时 account 与 computation 缺席。 */
  hold?: string;
  account?: { legalEntity: string; account: string; currency: string };
  declaredValue?: CompensationMoney;
  declaredValueAbsence?: string;
  computation?: CompensationComputationRecord;
  decisions: CompensationDecisionRecord[];
}

export interface CompensationStandingResponseBody {
  outcome: string;
  /** 填的货损哪里不成立；在场时 standing 是按规则默认算的那一份。 */
  lossRefusal?: string;
  standing: CompensationStandingRecord;
}

export interface CompensationDecisionPayload {
  claimBatch: string;
  claimItem: string;
  conclusionVersion: number;
  priorDecisions: number;
  loss: CompensationMoney | null;
  goodsMinor: string;
  freightMinor: string;
  method: string;
  reason: string;
}

export interface CompensationDecisionResponseBody {
  outcome: string;
  refusal?: string;
  standing?: CompensationStandingRecord;
}

export interface CompensationListResponseBody {
  outcome: string;
  compensations: CompensationDecisionRecord[];
  page: CataloguePage;
  /** 走到每一步的各有几笔（progress）。 */
  facets?: CatalogueFacets;
}

export function readClaimCompensation(
  claim: { batch: string; item: string },
  loss?: CompensationMoney,
): Promise<ApiResult<CompensationStandingResponseBody>> {
  const query = new URLSearchParams({ batch: claim.batch, item: claim.item });
  if (loss) {
    query.set('lossCurrency', loss.currency);
    query.set('lossMinor', loss.amountMinor);
  }
  return exchangeMasterData<CompensationStandingResponseBody>(`/settlement-claim-compensation?${query.toString()}`);
}

export function decideClaimCompensation(payload: CompensationDecisionPayload): Promise<ApiResult<CompensationDecisionResponseBody>> {
  return postMasterData<CompensationDecisionResponseBody>('/settlement-claim-compensation-decisions', payload);
}

export function listClaimCompensations(
  conditions: CatalogueConditions = {},
  after: string | null = null,
): Promise<ApiResult<CompensationListResponseBody>> {
  return exchangeMasterData<CompensationListResponseBody>(catalogueRequestPath('/settlement-claim-compensations', conditions, after));
}
