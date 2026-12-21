/** 发出报价的载荷。不带租户、发出人、时刻或报价号：那些由服务端从信封和时钟取。 */

import { wallTimeToRfc3339 } from '../moment';

export type QuotationPriceLane = 'APPROVED_DRAFT' | 'REGISTERED_PRICE_CARD';

export interface QuotationSendDraft {
  lane: QuotationPriceLane;
  planId: string;
  planVersion: string;
  contentDigest: string;
  counterpartyPartyId: string;
  legalEntityId: string;
  validFrom: string;
  validUntil: string;
  terms: string;
}

export interface QuotationSendPayload {
  lane: QuotationPriceLane;
  planId: string;
  planVersion: string;
  contentDigest: string;
  counterpartyPartyId: string;
  legalEntityId: string;
  validFrom?: string;
  validUntil?: string;
  terms: string;
}

export const quotationSendOutcomeLabels: Record<string, string> = {
  SENT: '报价已发出。',
  ALREADY_RECORDED: '这条报价已经发出过，没有重复记。',
  CONTENT_CONFLICT: '这个报价编号已经用在另一份内容上，没有发出。',
  NOT_REGISTERED: '没找到这版价格，没有发出。',
  NOT_SELL: '这张不是售价卡，不能报给客户。',
  CONTENT_NOT_FIXED: '这版价格还没批准，不能报给客户。',
  WITHDRAWN: '这版价格已经撤下，不能报给客户。',
  ALREADY_REGISTERED: '这版价格刚刚发布了，请到「全部价卡」里从这张价格表发出。',
  CONTENT_CHANGED: '价格内容和你看到的不一样了，刷新后再发。',
  COUNTERPARTY_NOT_REGISTERED: '没找到这位客户，没有发出。',
  COUNTERPARTY_NOT_YET_EFFECTIVE: '这位客户的资料还没生效，没有发出。',
  COUNTERPARTY_DEACTIVATED: '这位客户已停用，没有发出。',
  LEGAL_ENTITY_NOT_REGISTERED: '没找到报价公司，没有发出。',
  LEGAL_ENTITY_NOT_YET_EFFECTIVE: '报价公司的资料还没生效，没有发出。',
  LEGAL_ENTITY_DEACTIVATED: '报价公司已停用，没有发出。',
  NOT_ACCEPTED: '有效期或条款没填对，没有发出。',
  NOT_REPRESENTABLE: '这份价格有内容放不进给客户的报价单，没有发出。',
};

/** 「发出」只是记下报过价：系统不替人把文件发给客户，不说这一句，按下按钮的人会以为客户已经收到了。 */
export const quotationHandOverNote = '系统不会自动发给客户，请下载报价单后自行发送。';

/**
 * 有效期两格按操作者所在时区的钟点读：上海的运营写下 12 月 5 日 0 点，说的是上海的 0 点，不是协调世界时的 0 点——当作后者，
 * 报价会晚八小时才生效。空着或换不出来就缺席，交给服务端答未受理。
 */
export function quotationSendPayload(draft: QuotationSendDraft, timeZone: string): QuotationSendPayload {
  const instant = (local: string) => (local.trim() === '' ? undefined : (wallTimeToRfc3339(local, timeZone) ?? undefined));
  return {
    lane: draft.lane,
    planId: draft.planId,
    planVersion: draft.planVersion,
    contentDigest: draft.contentDigest,
    counterpartyPartyId: draft.counterpartyPartyId,
    legalEntityId: draft.legalEntityId,
    validFrom: instant(draft.validFrom),
    validUntil: instant(draft.validUntil),
    terms: draft.terms,
  };
}
