// 「这条记录是人录的还是接口来的」的统一读法。
//
// 产品形态规定每个依赖外部系统的环节都先有手工口，且人工录入的事实必须与接口送来的分得开。后端读面的做法是：
// 人工录入的记录带一格留痕（谁、凭哪份原件），接口来的整格缺席。来源只看这一格，不由别的字段猜
// ——标识前缀是写口防撞用的，不是给页面判来源用的。

/** 后端读面的 manualEntry：整键缺席即接口送来的。enteredAt 只在该读面记了录入时刻时在场。 */
export interface ManualEntryRecord {
  enteredBy: string;
  original: string;
  enteredAt?: string;
}
