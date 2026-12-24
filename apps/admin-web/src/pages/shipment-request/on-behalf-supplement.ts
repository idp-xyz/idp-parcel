// 运单代录的补充在页面这一侧的纯逻辑（dox/decisions.md「运单代录」）：委托停在等客户补充时，运营照客户的指令原件替客户把
// 缺的那几格补上。只送客户这次补的那几格——没提到的由服务端照当前提交版本原样带过来，页面不把查阅面读回的内容再抄一遍
// 送回去（查阅面不带关系、目的范围这几格，抄一个来回会把它们抄丢）。

import type { AddressPlaceRecord, DeclaredParcelRecord, OnBehalfParcelPatch, OnBehalfPlacePatch, OnBehalfSupplementDraft } from './api';
import { positiveDecimal } from './form-shapes';
import { emptyGoodsLine, goodsDraftOfLines, validateGoodsLines, type GoodsLineForm } from './goods-form';
import { packingDraftsOf, packingErrorsOf, type PackingMatrix } from './packing-form';

/** 寄件或收件一段要补的地址要素。 */
export interface PlacePatchForm {
  name: string;
  phone: string;
  countryCode: string;
  postalCode: string;
  region: string;
  city: string;
  address: string;
  /** 只在收件一段有意义,只有收件那一段摆这一格;空即不改。 */
  addressNature: '' | 'COMMERCIAL' | 'RESIDENTIAL';
}

/** 一件包裹要补的格。毛重两格是一组、外廓四格是一组：服务端按组整换，所以要填就填全。 */
export interface ParcelPatchForm {
  weight: string;
  weightUnit: string;
  length: string;
  width: string;
  height: string;
  dimensionsUnit: string;
  platformBoxLabel: string;
}

export interface SupplementForm {
  original: string;
  /**
   * 资料一格没变，只请系统重新判断。付款检查没过而定了让客户补的，那一版不会再判：钱到账以后也要交来新的一版才重判。
   */
  unchanged: boolean;
  requestedServiceProduct: string;
  sender: PlacePatchForm;
  recipient: PlacePatchForm;
  /** 按运单上包裹的次序，一件一格。 */
  parcels: ParcelPatchForm[];
  platform: string;
  shipmentId: string;
  referenceId: string;
  /** 货物明细连同装箱分配整段重报：勾了才送，送了就整段换掉现有的。 */
  redeclareGoods: boolean;
  lines: GoodsLineForm[];
  contentCategory: string;
  contentCategoryNote: string;
  packing: PackingMatrix;
}

export const emptyPlacePatch: PlacePatchForm = {
  name: '',
  phone: '',
  countryCode: '',
  postalCode: '',
  region: '',
  city: '',
  address: '',
  addressNature: '',
};

export const emptyParcelPatch: ParcelPatchForm = {
  weight: '',
  weightUnit: '',
  length: '',
  width: '',
  height: '',
  dimensionsUnit: '',
  platformBoxLabel: '',
};

export function emptySupplementForm(parcelCount: number): SupplementForm {
  return {
    original: '',
    unchanged: false,
    requestedServiceProduct: '',
    sender: emptyPlacePatch,
    recipient: emptyPlacePatch,
    parcels: Array.from({ length: parcelCount }, () => emptyParcelPatch),
    platform: '',
    shipmentId: '',
    referenceId: '',
    redeclareGoods: false,
    lines: [emptyGoodsLine],
    contentCategory: '',
    contentCategoryNote: '',
    packing: [],
  };
}

/** 地址要素各格在屏上的叫法，按表单上的次序。 */
export const placeFieldWords: ReadonlyArray<[Exclude<keyof PlacePatchForm, 'addressNature'>, string]> = [
  ['countryCode', '国家或地区'],
  ['postalCode', '邮编'],
  ['region', '省或州'],
  ['city', '城市'],
  ['name', '联系人'],
  ['phone', '电话'],
  ['address', '街道地址'],
];

const filled = (value: string) => value.trim() !== '';

const namesWeight = (parcel: ParcelPatchForm) => filled(parcel.weight) || filled(parcel.weightUnit);
const namesDimensions = (parcel: ParcelPatchForm) =>
  filled(parcel.length) || filled(parcel.width) || filled(parcel.height) || filled(parcel.dimensionsUnit);

/** 运单上摆不摆「补充资料」：只有还没决定的运单能补。补不补得成照旧由服务端裁决。 */
export function mayOfferSupplement(view: { state: string }): boolean {
  return view.state === 'SUBMITTED';
}

/**
 * 这次补了哪几样，写成确认时念给人听的那一串。一样都没提到是空数组。包裹用 parcelWord 给的叫法（屏上的包裹号）。
 */
export function supplementSummaryOf(form: SupplementForm, parcels: readonly DeclaredParcelRecord[], parcelWord: (parcelId: string) => string): string[] {
  const named: string[] = [];
  for (const [side, place] of [
    ['寄件', form.sender],
    ['收件', form.recipient],
  ] as const) {
    for (const [field, word] of placeFieldWords) if (filled(place[field])) named.push(`${side}${word}`);
    if (place.addressNature !== '') named.push(`${side}地址性质`);
  }
  form.parcels.forEach((parcel, index) => {
    const record = parcels[index];
    if (!record) return;
    const what = [
      ...(namesWeight(parcel) ? ['毛重'] : []),
      ...(namesDimensions(parcel) ? ['尺寸'] : []),
      ...(filled(parcel.platformBoxLabel) ? ['平台箱标号'] : []),
    ];
    if (what.length > 0) named.push(`包裹 ${parcelWord(record.parcelId)} 的${what.join('、')}`);
  });
  if (filled(form.requestedServiceProduct)) named.push('服务产品');
  if (filled(form.platform) || filled(form.shipmentId) || filled(form.referenceId)) named.push('平台货件');
  if (form.redeclareGoods) named.push('货物明细与装箱分配（整段重报）');
  return named;
}

/**
 * 只拦服务端必拒的形状。键：original；nothing（一格都没提到）；包裹 `p{下标}.{字段}`；platform、shipmentId；goods；
 * 货物行与装箱格沿用 goods-form、packing-form 的键。
 */
export function supplementProblems(form: SupplementForm, parcels: readonly DeclaredParcelRecord[]): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!filled(form.original)) problems.original = '请填写客户指令的原件：没有原件的代录不受理。';

  form.parcels.forEach((parcel, index) => {
    const key = (field: keyof ParcelPatchForm) => `p${index}.${field}`;
    if (namesWeight(parcel)) {
      if (!filled(parcel.weight)) problems[key('weight')] = '毛重与单位一起填';
      else if (!positiveDecimal(parcel.weight.trim())) problems[key('weight')] = '大于 0 的数';
      if (!filled(parcel.weightUnit)) problems[key('weightUnit')] = '毛重与单位一起填';
    }
    if (namesDimensions(parcel)) {
      for (const field of ['length', 'width', 'height'] as const) {
        if (!filled(parcel[field])) problems[key(field)] = '长宽高与单位一起填';
        else if (!positiveDecimal(parcel[field].trim())) problems[key(field)] = '大于 0 的数';
      }
      if (!filled(parcel.dimensionsUnit)) problems[key('dimensionsUnit')] = '长宽高与单位一起填';
      // 外廓不能脱离毛重单报：这一件运单上没报过毛重，这次也没补，服务端立不出它的测量。
      if (!namesWeight(parcel) && !parcels[index]?.declaredWeightValue) problems[key('weight')] = '这一件还没报毛重，尺寸要和毛重一起补';
    }
  });

  // 平台货件带了就整个换：平台与平台货件号同在同缺，参考号只能随它们来。
  if (filled(form.platform) || filled(form.shipmentId) || filled(form.referenceId)) {
    if (!filled(form.platform)) problems.platform = '平台与平台货件号要一起填';
    if (!filled(form.shipmentId)) problems.shipmentId = '平台与平台货件号要一起填';
  }

  if (form.redeclareGoods) {
    Object.assign(problems, validateGoodsLines(form.lines, form.contentCategory), packingErrorsOf(form.lines, form.packing, form.parcels.length));
    if (goodsDraftOfLines(form.lines, form.contentCategory, form.contentCategoryNote) === undefined) {
      problems.goods = '勾了重报就要填内件性质或至少一行货；不重报就把勾去掉。';
    }
  }

  if (!form.unchanged && supplementSummaryOf(form, parcels, (parcelId) => parcelId).length === 0) problems.nothing = '一格都没填：客户这次补了什么，就填什么。';
  return problems;
}

function placePatchOf(place: PlacePatchForm): OnBehalfPlacePatch | undefined {
  const patch: OnBehalfPlacePatch = {};
  for (const [field] of placeFieldWords) {
    const value = place[field].trim();
    if (value !== '') patch[field] = value;
  }
  if (place.addressNature !== '') patch.addressNature = place.addressNature;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

export interface SupplementTarget {
  shipmentRequestId: string;
  submissionVersionId: string;
  declaredParcels: readonly DeclaredParcelRecord[];
  destination?: AddressPlaceRecord;
  requestedServiceProduct?: string;
}

/**
 * 组装代录补充的草案。各格两端空白去掉；没填的格与没提到的段整键缺席——缺席即「不改」。基准版本是打开表单那一刻运单上的
 * 当前提交版本：之后运单又换了版，服务端答基准过期，不会把这次的内容盖到没看过的版本上。先过 supplementProblems。
 */
export function supplementDraftOf(
  target: SupplementTarget,
  form: SupplementForm,
): OnBehalfSupplementDraft {
  const draft: OnBehalfSupplementDraft = {
    shipmentRequestId: target.shipmentRequestId,
    basisSubmissionVersionId: target.submissionVersionId,
    original: form.original.trim(),
  };
  if (filled(form.requestedServiceProduct)) draft.requestedServiceProduct = form.requestedServiceProduct.trim();
  const sender = placePatchOf(form.sender);
  if (sender) draft.sender = sender;
  const recipient = placePatchOf(form.recipient);
  if (recipient) draft.recipient = recipient;

  const packing = form.redeclareGoods ? packingDraftsOf(form.lines, form.packing, form.parcels.length) : undefined;
  const parcels: OnBehalfParcelPatch[] = [];
  form.parcels.forEach((parcel, index) => {
    const record = target.declaredParcels[index];
    if (!record) return;
    const patch: OnBehalfParcelPatch = { parcelId: record.parcelId };
    if (namesWeight(parcel)) {
      patch.declaredWeightValue = parcel.weight.trim();
      patch.declaredWeightUnit = parcel.weightUnit.trim();
    }
    if (namesDimensions(parcel)) {
      patch.declaredLength = parcel.length.trim();
      patch.declaredWidth = parcel.width.trim();
      patch.declaredHeight = parcel.height.trim();
      patch.declaredDimensionsUnit = parcel.dimensionsUnit.trim();
    }
    if (filled(parcel.platformBoxLabel)) patch.platformBoxLabel = parcel.platformBoxLabel.trim();
    if (packing && packing[index] && packing[index].length > 0) patch.packing = packing[index];
    if (Object.keys(patch).length > 1) parcels.push(patch);
  });
  if (parcels.length > 0) draft.parcels = parcels;

  if (form.redeclareGoods) {
    const goods = goodsDraftOfLines(form.lines, form.contentCategory, form.contentCategoryNote);
    if (goods) draft.goods = goods;
  }
  if (filled(form.platform) && filled(form.shipmentId)) {
    draft.platformShipment = { platform: form.platform.trim(), shipmentId: form.shipmentId.trim() };
    if (filled(form.referenceId)) draft.platformShipment.referenceId = form.referenceId.trim();
  }
  const nothing = supplementSummaryOf(form, target.declaredParcels, (parcelId) => parcelId).length === 0;
  return form.unchanged && nothing ? { ...draft, ...restated(target) } : draft;
}

/** 服务端要看到提了哪一格才立新的一版：照运单上现在的值原样重报一格，内容不变。运单上一格都没有可报的就交不了。 */
function restated({ destination, declaredParcels, requestedServiceProduct }: SupplementTarget): Pick<OnBehalfSupplementDraft, 'recipient' | 'parcels' | 'requestedServiceProduct'> {
  if (destination?.countryCode) return { recipient: { countryCode: destination.countryCode } };
  const weighed = declaredParcels.find((parcel) => parcel.declaredWeightValue && parcel.declaredWeightUnit);
  if (weighed) return { parcels: [{ parcelId: weighed.parcelId, declaredWeightValue: weighed.declaredWeightValue, declaredWeightUnit: weighed.declaredWeightUnit }] };
  return requestedServiceProduct ? { requestedServiceProduct } : {};
}

/** 只为重判交的那一版：定了让客户补的那一票才摆，别的停法补的是资料。 */
export const mayRestate = (view: { acceptanceTask: { disposition?: { choice: string } } } & SupplementTarget): boolean =>
  view.acceptanceTask.disposition?.choice === 'CUSTOMER_SUPPLEMENT' && Object.keys(restated(view)).length > 0;
