import { exchangeMasterData, exchangeMasterDataFile, postMasterData } from '../catalogue-api';
import type { ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import type { QuotationSendPayload } from './quotation-send';
import type { QuotationReplyPayload } from './quotation-reply';

// 报价的各个口归商业那一族，登记之后 query/resources.ts 作废的是 party 域，读口得挂在同一域才会跟着重取。
export const quotationAnswersDomain = 'party';

export const quotationSendRegistrationPath = '/commercial-quotation-send-registrations';
export const quotationSendListPath = '/commercial-quotation-sends';
export const quotationPublicationRequirementPath = '/commercial-quotation-publication-requirement-registrations';

export interface QuotationSendResponseBody {
  outcome: string;
  conclusion?: string;
  quotationId?: string;
  sentAt?: string;
  deliveryRecorded: boolean;
}

export interface QuotationSendBody {
  quotationId: string;
  lane: string;
  planId: string;
  planVersion: string;
  canonicalization: string;
  contentDigest: string;
  counterpartyPartyId: string;
  counterpartyName: string;
  legalEntityId: string;
  legalEntityName: string;
  validFrom: string;
  validUntil: string;
  terms: string;
  /** 报价单上印的线路；没写时缺席。 */
  route?: string;
  sender: string;
  sentAt: string;
  method: string;
  deliveryRecorded: boolean;
}

/** 我方作废了这一条：为什么、谁、什么时候。有它就没有答复。 */
export interface QuotationVoidBody {
  reason: string;
  voidedBy: string;
  voidedAt: string;
}

/** 列表的一行：发出事实、此刻读出来的状态，与已经记下的答复或作废。 */
export interface QuotationListItem extends QuotationSendBody {
  reading: string;
  referencedDraftWithdrawn?: boolean;
  reply?: QuotationReplyBody;
  void?: QuotationVoidBody;
}

export interface QuotationSendListBody {
  outcome: string;
  deliveryNote: string;
  /** 派生这一页各行状态用的服务端时刻。 */
  asOf: string;
  items: QuotationListItem[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}

export interface QuotationReplyBody {
  quotationId: string;
  decision: string;
  repliedAt: string;
  evidenceIndex: string;
  rejectionReason?: string;
  recordedBy: string;
  recordedAt: string;
}

export interface QuotationReplyResponseBody {
  outcome: string;
  conclusion?: string;
  reply?: QuotationReplyBody;
}

export interface QuotationSendDetailBody {
  outcome: string;
  deliveryNote: string;
  deliveryRecorded: boolean;
  send?: QuotationSendBody;
  reading?: string;
  conclusion?: string;
  referencedDraftWithdrawn?: boolean;
  reply?: QuotationReplyBody;
  void?: QuotationVoidBody;
  priceOnRegister?: boolean;
  selectsNow?: boolean;
  pricingScope?: string;
  scopeNamed?: boolean;
  publicationRequirement?: string;
  validAcceptance?: boolean;
  recordedPublicationBasis?: boolean;
  effectivenessNextStep?: string;
}

export interface QuotationVoidResponseBody {
  outcome: string;
  conclusion?: string;
  void?: QuotationVoidBody;
}

export const quotationReplyRegistrationPath = '/commercial-quotation-reply-registrations';
export const quotationVoidRegistrationPath = '/commercial-quotation-void-registrations';

export function registerQuotationPublicationRequirement(requires: boolean): Promise<ApiResult<QuotationReplyResponseBody>> {
  return postMasterData<QuotationReplyResponseBody>(quotationPublicationRequirementPath, { requires });
}

export function recordQuotationReply(payload: QuotationReplyPayload): Promise<ApiResult<QuotationReplyResponseBody>> {
  return postMasterData<QuotationReplyResponseBody>(quotationReplyRegistrationPath, payload);
}

export function voidQuotation(payload: { quotationId: string; reason: string }): Promise<ApiResult<QuotationVoidResponseBody>> {
  return postMasterData<QuotationVoidResponseBody>(quotationVoidRegistrationPath, payload);
}

export function sendQuotation(payload: QuotationSendPayload): Promise<ApiResult<QuotationSendResponseBody>> {
  return postMasterData<QuotationSendResponseBody>(quotationSendRegistrationPath, payload);
}

export function listQuotationSends(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<QuotationSendListBody>> {
  return exchangeMasterData<QuotationSendListBody>(catalogueRequestPath(quotationSendListPath, conditions, after));
}

export function readQuotationSend(quotationId: string): Promise<ApiResult<QuotationSendDetailBody>> {
  return exchangeMasterData<QuotationSendDetailBody>(`${quotationSendListPath}/${encodeURIComponent(quotationId)}`);
}

/** 封面上的有效期按 `timeZone` 写日子；没有这一格的旧服务端照旧写协调世界时。 */
export function downloadQuotationWorkbook(quotationId: string, timeZone: string) {
  return exchangeMasterDataFile(`${quotationSendListPath}/${encodeURIComponent(quotationId)}/workbook?timeZone=${encodeURIComponent(timeZone)}`);
}
