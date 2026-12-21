/** 代录报价答复的载荷。不带租户、代录人或登记时刻：那些由服务端从信封和时钟取。 */

export interface QuotationReplyDraft {
  quotationId: string;
  decision: 'ACCEPTED' | 'REJECTED';
  repliedAt: string;
  evidenceIndex: string;
  rejectionReason: string;
  contentDigest: string;
}

export interface QuotationReplyPayload {
  quotationId: string;
  decision: 'ACCEPTED' | 'REJECTED';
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

/** 还不能提交的缘由，照表单从上到下的次序说头一条；null 即可以提交。 */
export function quotationReplyGap(draft: Pick<QuotationReplyDraft, 'repliedAt' | 'evidenceIndex'> & { decision: string }): string | null {
  if (draft.decision === '') return '先选客户接受还是拒绝';
  if (draft.repliedAt.trim() === '') return '还差客户答复的时间';
  if (draft.evidenceIndex.trim() === '') return '还差凭据编号';
  return null;
}

/** 答复时刻由 InstantInput 按页面时区换成带时区的写法交进来；空着就缺席，交给服务端答未受理。 */
export function quotationReplyPayload(draft: QuotationReplyDraft): QuotationReplyPayload {
  return {
    quotationId: draft.quotationId,
    decision: draft.decision,
    repliedAt: draft.repliedAt.trim() === '' ? undefined : draft.repliedAt.trim(),
    evidenceIndex: draft.evidenceIndex,
    rejectionReason: draft.decision === 'ACCEPTED' ? '' : draft.rejectionReason,
    contentDigest: draft.contentDigest,
  };
}
