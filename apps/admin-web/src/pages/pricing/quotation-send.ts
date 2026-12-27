/** 发出报价要填的、送的，和答复怎么说。报价编号、发出人与时刻由服务端记。 */

import { dayEnd, dayStart, shiftDate } from '../party/agreement-period';
import type { QuotationListItem } from './quotation-api';
import type { QuotableCard } from './quote-book';

export type QuotationPriceLane = 'APPROVED_DRAFT' | 'REGISTERED_PRICE_CARD';

export interface QuotationSendDraft {
  customer: string;
  /** `编号@版本`。 */
  card: string;
  legalEntity: string;
  /** 从哪天起、最后一天（含），按显示时区的日历。 */
  from: string;
  to: string;
  /** 报价单上印的线路，可以空着。 */
  route: string;
  terms: string;
}

export interface QuotationSendPayload {
  lane: QuotationPriceLane;
  planId: string;
  planVersion: string;
  contentDigest: string;
  counterpartyPartyId: string;
  legalEntityId: string;
  validFrom: string;
  validUntil: string;
  route: string;
  terms: string;
}

export type QuotationSendIssues = Partial<Record<keyof QuotationSendDraft, string>>;

/** 逐格的问题；都填对了是空的。 */
export function quotationSendIssues(draft: QuotationSendDraft, today: string): QuotationSendIssues {
  return {
    ...(draft.customer ? {} : { customer: '选报给哪家客户' }),
    ...(draft.card ? {} : { card: '选报哪张价' }),
    ...(draft.legalEntity ? {} : { legalEntity: '选由哪家公司报价' }),
    ...(draft.from ? {} : { from: '填从哪天起' }),
    ...(!draft.to ? { to: '填最后一天' } : draft.from && draft.to < draft.from ? { to: '比开始那天还早' } : draft.to < today ? { to: '已经过了，客户答复不了' } : {}),
  };
}

/** 从哪天起算几天：7 天是含头含尾的七个整天。 */
export const lastOfDays = (from: string, days: number) => shiftDate(from, days - 1);

/** 条款里不能有换行，服务端不收：几行合成一行，行尾没标点的用分号隔开，免得两条读成一条。 */
export const oneLine = (terms: string) => terms.trim().replace(/([；;，,。、：:]?)\s*\n\s*/g, (_, mark: string) => mark || '；');

/**
 * 按天填，送的是那一天零点的时刻：止那一天整天都算，写成下一天的零点。日子按操作者看的时区算——上海的人写 12 月 5 日，说的是
 * 上海的 0 点；当成协调世界时，报价会晚八小时才生效。
 */
export function quotationSendPayload(draft: QuotationSendDraft, card: QuotableCard, timeZone: string): QuotationSendPayload {
  return {
    lane: card.lane,
    planId: card.planId,
    planVersion: card.planVersion,
    contentDigest: card.contentDigest,
    counterpartyPartyId: draft.customer,
    legalEntityId: draft.legalEntity,
    validFrom: dayStart(draft.from, timeZone),
    validUntil: dayEnd(draft.to, timeZone),
    route: draft.route.trim(),
    terms: oneLine(draft.terms),
  };
}

/** 早先报价上写过的线路，新写的在前；`latest` 是这张价卡（不论哪一版）最近一次报的那条。选了价卡先照它填上，都没写过就空着。 */
export function routesOf(items: readonly QuotationListItem[], planId: string): { known: string[]; latest: string } {
  const written = items.filter(({ route }) => route).sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  return { known: [...new Set(written.map(({ route }) => route!))], latest: written.find((item) => item.planId === planId)?.route ?? '' };
}

/** 上一次没等到答复的那一条其实记上了没有：发出口每送一次都多记一条，不先认一下，再按一次客户就有了两条。 */
export function alreadySent(payload: QuotationSendPayload, items: readonly QuotationListItem[], known: ReadonlySet<string>): QuotationListItem | undefined {
  const same = (item: QuotationListItem) =>
    item.planId === payload.planId &&
    item.planVersion === payload.planVersion &&
    item.counterpartyPartyId === payload.counterpartyPartyId &&
    item.legalEntityId === payload.legalEntityId &&
    Date.parse(item.validFrom) === Date.parse(payload.validFrom) &&
    Date.parse(item.validUntil) === Date.parse(payload.validUntil) &&
    (item.route ?? '') === payload.route &&
    item.terms === payload.terms;
  return items.find((item) => !known.has(item.quotationId) && same(item));
}

export const quotationSendOutcomeLabels: Record<string, string> = {
  SENT: '报价记下了。',
  ALREADY_RECORDED: '这条报价已经发出过，没有重复记。',
  CONTENT_CONFLICT: '这个报价编号已经用在另一份内容上，没有发出。',
  NOT_REGISTERED: '没找到这版价格，没有发出。',
  NOT_SELL: '这张不是售价卡，不能报给客户。',
  CONTENT_NOT_FIXED: '这版价格还没批准，不能报给客户。',
  WITHDRAWN: '这版价格已经撤下，不能报给客户。',
  ALREADY_REGISTERED: '这版价格刚刚发布了，刷新一下再发。',
  CONTENT_CHANGED: '价格内容和你看到的不一样了，刷新一下再发。',
  COUNTERPARTY_NOT_REGISTERED: '没找到这位客户，没有发出。',
  COUNTERPARTY_NOT_YET_EFFECTIVE: '这位客户的资料还没生效，没有发出。',
  COUNTERPARTY_DEACTIVATED: '这位客户已停用，没有发出。',
  LEGAL_ENTITY_NOT_REGISTERED: '没找到报价公司，没有发出。',
  LEGAL_ENTITY_NOT_YET_EFFECTIVE: '报价公司的资料还没生效，没有发出。',
  LEGAL_ENTITY_DEACTIVATED: '报价公司已停用，没有发出。',
  NOT_ACCEPTED: '有效期、线路或条款没填对，没有发出。',
  NOT_REPRESENTABLE: '这份价格有内容放不进给客户的报价单，没有发出。',
};
