// 新的一版和上一版差在哪：两边都从工作簿读成同一种说法再逐项比，免得同一个数写法不同被当成改过。
import type { FeeItem, PriceCardContentView } from './price-card-content';

export interface CardChange {
  label: string;
  /** 没有是新加的。 */
  was?: string;
  /** 没有是去掉的。 */
  now?: string;
}

const saidOf = (item: FeeItem) => [item.how.join('；'), item.when.join('；'), item.notes.join('；')].filter(Boolean).join('　');
/** 同名的费用可以有几条（各分区一条），按出现的先后对。 */
const feesOf = (view: PriceCardContentView) => {
  const seen = new Map<string, number>();
  return new Map(
    view.feeItems.map((item) => {
      const nth = (seen.get(item.name) ?? 0) + 1;
      seen.set(item.name, nth);
      return [nth > 1 ? `${item.name}（第 ${nth} 条）` : item.name, saidOf(item)];
    }),
  );
};
const linesOf = (view: PriceCardContentView): [string, string | null][] => [
  ['币种', view.header.currency],
  ['重量单位', view.header.weightUnit],
  ['计价口径', [view.header.aggregation, view.header.shipmentWeightAggregation, view.header.shipmentWeightRoundingPoint].filter(Boolean).join('，')],
  ['业务范围', view.header.scope],
  ['重量规则', view.weightRule],
  ['金额取整', view.amountRounding],
  ['不接收的情形', view.refusals.map((r) => r.when).join('；')],
  ['引用的参考数据', view.references.map((r) => `${r.kindLabel} ${r.name}`).join('；')],
];

/** `reach` 是两版各管哪些产品、管到哪天：它们在登记那一行上，不在收费内容里。 */
export function cardChanges(before: PriceCardContentView, after: PriceCardContentView, reach: readonly CardChange[] = []): CardChange[] {
  const compare = (was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>) =>
    [...new Set([...now.keys(), ...was.keys()])].flatMap((label): CardChange[] => (was.get(label) === now.get(label) ? [] : [{ label, was: was.get(label) || undefined, now: now.get(label) || undefined }]));
  const plain = (view: PriceCardContentView) => new Map(linesOf(view).map(([label, value]) => [label, value ?? '']));
  return [...reach.filter((c) => c.was !== c.now), ...compare(plain(before), plain(after)), ...compare(feesOf(before), feesOf(after))];
}
