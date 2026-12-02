import type { SupplementGapRecord } from './api';

// 受理停在等客户补充时缺的各项(ADR-0376 决定一,票 declared-goods-lines/09)的屏上写法。原因码取服务端的原词;认得的译成
// 「缺什么」,认不得的照原码显示——页面落后于服务端时宁可露出原码,也不把它并进某个认识的说法。

const missingWords: Record<string, string> = {
  PLATFORM_SHIPMENT_DECLARED: '平台货件(销售平台与平台货件号)',
  EVERY_PARCEL_HAS_PLATFORM_BOX_LABEL: '平台箱标号',
  PACKING_DECLARED: '装箱分配',
  // 直发小包的提交条件(dox/decisions.md「寄收件人资料」):前四码委托级,毛重指名包裹,货物明细委托级。
  DELIVERY_COUNTRY_DECLARED: '收件国家或地区',
  DELIVERY_POSTAL_CODE_DECLARED: '收件邮编',
  DELIVERY_ADDRESS_DECLARED: '收件城市与街道地址',
  RECIPIENT_CONTACT_DECLARED: '收件人姓名与电话',
  EVERY_PARCEL_HAS_DECLARED_WEIGHT: '毛重',
  GOODS_LINES_DECLARED: '货物明细(每行要有品名、数量、币种与价值)',
  // 受理前估价申报不全、客户可补的缺项(ADR-0381 决定四,票 declared-goods-lines/27):前两码指名申报包裹,后两码委托级
  // (收寄邮编在申报里本就是委托级要素)。屏上统一前缀「缺」,这里只写缺的是什么。
  ESTIMATE_MEASUREMENT_MISSING: '重量或量纲',
  ESTIMATE_DIMENSIONS_MISSING: '尺寸',
  ESTIMATE_RECIPIENT_POSTAL_MISSING: '收件邮编',
  ESTIMATE_ORIGIN_POSTAL_MISSING: '寄件邮编',
  // 网络可达性判成资料不足(不是不可达):指名申报包裹。缺的是哪一格判断不带,实际撞上的是寄收两头的国家或地区、邮编没报全。
  REACHABILITY_INSUFFICIENT_EVIDENCE: '判断能否送达所需的资料(通常是寄收两头的国家或地区与邮编)',
};

/** 词表里受理前估价那一族的缺口码,给契约测试对着 Go 源核两边字面是否一致。 */
export const knownEstimateSupplementGapCodes: readonly string[] = Object.keys(missingWords).filter((code) =>
  code.startsWith('ESTIMATE_'),
);

export interface SupplementGapLine {
  /** 包裹号;委托级的缺口为空串。 */
  parcelId: string;
  missing: string;
}

/** 把缺口摊成屏上的行:委托级的排在前面,逐件的按包裹号排,同一件的几项并成一行。 */
export function supplementGapLinesOf(gaps: SupplementGapRecord[] | undefined): SupplementGapLine[] {
  const byParcel = new Map<string, string[]>();
  for (const gap of gaps ?? []) {
    const parcel = gap.parcelId ?? '';
    const words = byParcel.get(parcel) ?? [];
    words.push(missingWords[gap.reason] ?? gap.reason);
    byParcel.set(parcel, words);
  }
  return [...byParcel.entries()]
    .sort(([left], [right]) => (left === '' ? -1 : right === '' ? 1 : left.localeCompare(right)))
    .map(([parcelId, words]) => ({ parcelId, missing: words.join('、') }));
}
