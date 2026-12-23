// 服务产品详情上「这一版」的读法：只说这一行自己已经知道的三格，空着写后果。
// 渠道映射和客户合同是别的册来引用这一版，这里不数它们有几条。

export const serviceProductDeliveryAbsentNote = '这一版不约定末端交付，以后的合同没有可收紧的条件。';

/** 形态键缺席才是未登记。空串与缺席同一件事：目录不补一个默认形态。 */
export function serviceProductFormAbsent(form: string | undefined): boolean {
  return form === undefined || form.trim() === '';
}

/** 接着去的那一册；一句只说那边怎么用到这一版，不报条数。 */
export const serviceProductFollowOn = { hash: '#/party-contracts', label: '客户与合同', note: '合同引用已经发布的这一版。' } as const;
