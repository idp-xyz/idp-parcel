// 登记答复行里折进「技术详情」的那几行（票 party-commercial-uiux/18）。抽成纯函数是因为 RegistrationPanel 引 @idpxyz/*，
// node:test 里钉不到；这里只引类型，钉得到。

import type { TechnicalRow } from '../states/technical-details';

/** 答复码、拒绝理由码、在等的原因码；没有的那一格留空，折叠件不显空行。 */
export function outcomeTechnicalRows(outcome: string, refusalReason?: string, undecidedReason?: string): TechnicalRow[] {
  return [
    { label: '答复码', value: outcome },
    { label: '拒绝理由码', value: refusalReason ?? '' },
    { label: '在等的原因码', value: undecidedReason ?? '' },
  ];
}

/**
 * 光秃秃的「未受理」让人猜（INPUT_NOT_ACCEPTED、SOURCE_NOT_ACCEPTED 之类，凡以 NOT_ACCEPTED 收尾的答复码）：答复里带了哪一格
 * （`field`）、拒绝的原话（`refusal`）或细节（`detail`，页面没给词表、上面那句没译出它时）就说出来。格名按表单上的名字说，对不上
 * 原样示出。都没带答 undefined，那一句不摆。只看这几格在不在，不据它们的内容分支。
 */
export function notAcceptedWords(
  body: { outcome: string; field?: string; refusal?: string; detail?: string },
  fieldLabels: Record<string, string> = {},
  detailShown = false,
): string | undefined {
  if (!body.outcome.endsWith('NOT_ACCEPTED')) return undefined;
  const parts: string[] = [];
  const field = body.field?.trim();
  if (field) parts.push(`不成立的那一格：${fieldLabels[field]?.trim() || field}`);
  if (body.refusal?.trim()) parts.push(`服务端说：${body.refusal.trim()}`);
  if (!detailShown && body.detail?.trim()) parts.push(`细节：${body.detail.trim()}`);
  return parts.length > 0 ? parts.join('；') : undefined;
}

/**
 * 表单上各格的名字（按请求里的路径），未受理点名的那一格按它说。没有表单（照提示填 JSON）时答 undefined，格名原样示出——那正是
 * 录入的人填的键。
 */
export function formFieldLabels(form: { fields: readonly { path: string; label: string }[] } | undefined): Record<string, string> | undefined {
  return form ? Object.fromEntries(form.fields.map((field) => [field.path, field.label])) : undefined;
}

/**
 * 跟在页面自己那句未受理之后的补充：服务端说的原因（`cause`）在前，再接 notAcceptedWords 那几格。与登记面板摆的是同一份内容，
 * 给不走登记面板的自家对话框用。都没带答 undefined。
 */
export function notAcceptedTail(
  body: { outcome: string; cause?: string; field?: string; refusal?: string; detail?: string },
  fieldLabels: Record<string, string> = {},
): string | undefined {
  if (!body.outcome.endsWith('NOT_ACCEPTED')) return undefined;
  const parts: string[] = [];
  if (body.cause?.trim()) parts.push(`原因：${body.cause.trim()}`);
  const words = notAcceptedWords(body, fieldLabels);
  if (words) parts.push(words);
  return parts.length > 0 ? parts.join('；') : undefined;
}

/** 页面那句在前、notAcceptedTail 接在后；没有可补的就只是页面那句。 */
export function withNotAcceptedTail(
  lead: string,
  body: { outcome: string; cause?: string; field?: string; refusal?: string; detail?: string },
  fieldLabels?: Record<string, string>,
): string {
  const tail = notAcceptedTail(body, fieldLabels);
  return tail ? `${lead}${tail}。` : lead;
}
