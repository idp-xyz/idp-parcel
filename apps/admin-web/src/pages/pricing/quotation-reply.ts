import { quotationValidityText } from './quotation-reading';

/** 代录报价答复的载荷。不带租户、代录人或登记时刻：那些由服务端从信封和时钟取。 */

export interface QuotationReplyDraft {
  quotationId: string;
  /** 空串是还没选。 */
  decision: 'ACCEPTED' | 'REJECTED' | '';
  repliedAt: string;
  evidenceIndex: string;
  rejectionReason: string;
  contentDigest: string;
}

export interface QuotationReplyPayload {
  quotationId: string;
  decision: string;
  repliedAt?: string;
  evidenceIndex: string;
  rejectionReason: string;
  contentDigest: string;
}

export const quotationReplyOutcomeLabels: Record<string, string> = {
  RECORDED: '已记下。',
  ALREADY_RECORDED: '这条答复已经记过了。',
  ALREADY_REPLIED: '这条报价已经有别的答复，没有替换。',
  EXPIRED: '客户答复的时间不在有效期内，没有记下。',
  WITHDRAWN: '这版价格已经撤下，没有记下。',
  VOIDED: '这条报价刚被作废，没有记下。',
  CONTENT_CHANGED: '价格内容和发出时不一样了，没有记下。',
  NOT_ACCEPTED: '没有记下：答复时间和凭据编号都要填，不能含换行等特殊字符。',
  NOT_FOUND: '没有这条报价。',
};

/** 逐格的问题；都填对了是空的。答复要落在有效期里，不然服务端不收；还没到的时刻多半是填错了。 */
export function quotationReplyIssues(draft: QuotationReplyDraft, send: { validFrom: string; validUntil: string }, now: number): Partial<Record<'decision' | 'repliedAt' | 'evidenceIndex', string>> {
  const at = Date.parse(draft.repliedAt);
  return {
    ...(draft.decision ? {} : { decision: '选一个' }),
    ...(Number.isNaN(at)
      ? { repliedAt: '填客户答复的时间' }
      : at < Date.parse(send.validFrom) || at >= Date.parse(send.validUntil)
        ? { repliedAt: `要在有效期内：${quotationValidityText(send.validFrom, send.validUntil)}` }
        : at > now + 60_000
          ? { repliedAt: '还没到这个时候' }
          : {}),
    ...(draft.evidenceIndex.trim() ? {} : { evidenceIndex: '填凭据的存档编号' }),
  };
}

/** 答复时刻由 InstantInput 按页面时区换成带时区的写法交进来；空着就缺席，交给服务端答未受理。 */
export function quotationReplyPayload(draft: QuotationReplyDraft): QuotationReplyPayload {
  return {
    quotationId: draft.quotationId,
    decision: draft.decision,
    repliedAt: draft.repliedAt.trim() === '' ? undefined : draft.repliedAt.trim(),
    evidenceIndex: draft.evidenceIndex.trim(),
    rejectionReason: draft.decision === 'ACCEPTED' ? '' : draft.rejectionReason.trim(),
    contentDigest: draft.contentDigest,
  };
}
