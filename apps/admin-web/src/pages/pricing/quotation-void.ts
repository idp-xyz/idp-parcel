/** 作废一条报价的词。能不能作废由服务端判；这里只决定页面上给不给这个口。 */

export const quotationVoidOutcomeLabels: Record<string, string> = {
  RECORDED: '已作废。',
  ALREADY_RECORDED: '这条已经作废过了。',
  ALREADY_VOIDED: '这条已经作废过了，原来写的原因没有改。',
  ALREADY_REPLIED: '客户刚有了答复，不能作废。',
  NOT_ACCEPTED: '没有作废：原因要填，不能含换行等特殊字符。',
  NOT_FOUND: '没有这条报价。',
};

/** 客户还没答复、也没作废过的才有得作废。过期的也算：它还能补记答复，作废就是不让再补。 */
export function quotationCanVoid(detail: { reading?: string; reply?: unknown; void?: unknown }): boolean {
  return detail.reading !== undefined && detail.reply === undefined && detail.void === undefined;
}
