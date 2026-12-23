// 试算表单的纯逻辑（票 operator-workspace-gaps/06；UC-PP-001「试算声明」；载荷键逐字取传输层 EstimatePayload 的 json 标签）。
// 全部是纯函数，node:test 钉着；组件 PricingEstimatePage.tsx 只负责摆。
//
// **本文件不裁领域规则。** 范围是否为空、方向认不认识、重量单位是否在领域词表里、哪张卡要分区哪张要邮编路线，一律原样送上去让
// 服务端逐格答；这里只做编码层的事：墙钟时刻换 RFC 3339、可缺的格留空即缺席、成组的格（尺寸三边与单位、邮编路线两端）不许半填。
// **载荷不带租户格**：租户从操作者信封来，传输层按未知键拒。

import { wallTimeToRfc3339 } from '../moment';
import { priceDirectionLabels } from '../../vocabulary/price-card';
import type { EstimatePayload, PriceCardRecord } from './api';
import { priceCardStatus, priceCardStatusLabel } from './price-card-content';
import { declaresServiceProducts, estimateWithoutProductNote, estimateWithProductNote } from './service-products';

export interface EstimateDraft {
  /** 指名的价卡 `标识@版本`；空即按范围找卡。指名时范围、方向与服务产品不发：取卡上的，传输层按另带拒。 */
  card: string;
  scope: string;
  direction: string;
  /** `datetime-local` 原值（操作者本地墙钟）。 */
  basisAt: string;
  weightValue: string;
  weightUnit: string;
  length: string;
  width: string;
  height: string;
  lengthUnit: string;
  zone: string;
  origin: string;
  destination: string;
  settlementCurrency: string;
  /** 收件地址性质：空即不选（未声明，读它的卡点名缺项，不套默认）；否则是 ADDRESS_NATURE_CODES 里的原词。 */
  addressNature: string;
  /** 服务产品对象标识：空即不选，选卡只看不声明产品的卡（ADR-0382 决定二）。 */
  serviceProduct: string;
}

/** 收件地址性质的封闭词（传输层 domain.NewAddressNature 同一张表）；页面不自造取值。 */
export const ADDRESS_NATURE_CODES = ['COMMERCIAL', 'RESIDENTIAL'] as const;

/** 空草稿：一格不预填。时间与单位由页面照此刻、照上一次的填上给人看着，不在这里定。 */
export function emptyEstimateDraft(): EstimateDraft {
  return {
    card: '',
    scope: '',
    direction: '',
    basisAt: '',
    weightValue: '',
    weightUnit: '',
    length: '',
    width: '',
    height: '',
    lengthUnit: '',
    zone: '',
    origin: '',
    destination: '',
    settlementCurrency: '',
    addressNature: '',
    serviceProduct: '',
  };
}

const filled = (value: string) => value.trim() !== '';

/** `标识@版本` → 引用。版本取最后一个 @ 之后：标识里本就可能有 @，版本里没有。 */
export function namedCardOf(card: string): { id: string; version: string } | null {
  const at = card.lastIndexOf('@');
  if (at <= 0 || at === card.length - 1) return null;
  return { id: card.slice(0, at), version: card.slice(at + 1) };
}

export interface EstimateCardOption {
  value: string;
  label: string;
}

/**
 * 可指名的价卡，按标识与版本排，已退役的不列（不再参与任何选卡）。现在用不上的几版——已被新版接替、已过期、还没到日子——另放一组并写明
 * 状态：核对以前或以后的价格时要选它们，但混在一起会让人拿停用的那一版报价。
 */
export function estimateCardOptions(cards: readonly PriceCardRecord[], now: Date, scopeName: (scope: string) => string = (scope) => scope): { inForce: EstimateCardOption[]; others: EstimateCardOption[] } {
  const inForce: EstimateCardOption[] = [];
  const others: EstimateCardOption[] = [];
  for (const card of cards) {
    const status = priceCardStatus(card, now);
    if (status === 'RETIRED') continue;
    const value = `${card.planId}@${card.planVersion}`;
    const label = `${card.planId} ${card.planVersion} · ${priceDirectionLabels[card.direction] ?? card.direction} · ${scopeName(card.scope)}`;
    if (status === 'IN_FORCE') inForce.push({ value, label });
    else others.push({ value, label: `${label} · ${priceCardStatusLabel(status).label}` });
  }
  const byValue = (left: EstimateCardOption, right: EstimateCardOption) => left.value.localeCompare(right.value);
  return { inForce: inForce.sort(byValue), others: others.sort(byValue) };
}

/**
 * 标 * 的几格里还空着哪些，照表单次序。空着时试算只会换回同一张缺项清单，所以在按钮旁直接说，不让人多按一次。哪张卡另外还要分区、
 * 邮编或地址性质，仍由服务端逐卡答。
 */
export function estimateMissingFields(draft: EstimateDraft): string[] {
  const missing: string[] = [];
  if (namedCardOf(draft.card) === null) {
    if (!filled(draft.scope)) missing.push('业务范围');
    if (!filled(draft.direction)) missing.push('算哪边的价');
  }
  if (!filled(draft.basisAt)) missing.push('按哪个时间计价');
  if (!filled(draft.weightValue)) missing.push('实重');
  else if (!filled(draft.weightUnit)) missing.push('实重的单位');
  return missing;
}

/** 草稿 → 载荷。时刻换不出来时该键缺席，由 estimateLocalProblems 在送之前拦；可缺的格留空即缺席。 */
export function estimatePayloadOf(draft: EstimateDraft, timeZone: string): EstimatePayload {
  const named = namedCardOf(draft.card);
  const weight = { value: draft.weightValue.trim(), unit: draft.weightUnit };
  const payload: EstimatePayload = named ? { plan: named, weight } : { scope: draft.scope, direction: draft.direction, weight };
  const basisAt = filled(draft.basisAt) ? wallTimeToRfc3339(draft.basisAt, timeZone) : null;
  if (basisAt !== null) payload.basisAt = basisAt;
  if ([draft.length, draft.width, draft.height].some(filled)) {
    payload.dimensions = { length: draft.length.trim(), width: draft.width.trim(), height: draft.height.trim(), unit: draft.lengthUnit };
  }
  if (filled(draft.zone)) payload.zone = draft.zone.trim();
  if (filled(draft.origin) || filled(draft.destination)) {
    payload.postalRoute = { origin: draft.origin.trim(), destination: draft.destination.trim() };
  }
  if (filled(draft.settlementCurrency)) payload.settlementCurrency = draft.settlementCurrency;
  if (filled(draft.addressNature)) payload.addressNature = draft.addressNature;
  // 只有售价卡分产品选卡（ADR-0382 决定一）；方向不是售价时这一格不出现，草稿里留着的旧值也不发。手填的标识去掉首尾空白。
  if (!named && declaresServiceProducts(draft.direction) && filled(draft.serviceProduct)) payload.serviceProduct = draft.serviceProduct.trim();
  return payload;
}

/** 服务产品一格下的说明：没选不是「不限产品」，是只看不声明产品的那一层卡，指名了产品的卡一张都不会算。 */
export function estimateServiceProductNote(draft: EstimateDraft): string {
  return filled(draft.serviceProduct) ? estimateWithProductNote : estimateWithoutProductNote;
}

export type EstimateProblemKey = 'basisAt' | 'weight' | 'dimensions' | 'postalRoute';
/** 大于 0 的十进制数。量是 0 的包裹服务端不收。 */
const positive = (value: string) => /^\d+(\.\d+)?$/.test(value.trim()) && Number(value) > 0;

/** 编码层问题，按格归组；空对象即可送。空的必需格不在这里拦——那是服务端要点名的格。 */
export function estimateLocalProblems(draft: EstimateDraft, timeZone: string): Partial<Record<EstimateProblemKey, string>> {
  const problems: Partial<Record<EstimateProblemKey, string>> = {};
  if (filled(draft.basisAt) && wallTimeToRfc3339(draft.basisAt, timeZone) === null) {
    problems.basisAt = '时刻格式应为本地日期与时间';
  }
  if (filled(draft.weightValue) && !positive(draft.weightValue)) problems.weight = '填大于 0 的数字';
  const sides = [draft.length, draft.width, draft.height];
  if (sides.some(filled)) {
    if (!sides.every(filled)) problems.dimensions = '长、宽、高要一起填，或都不填';
    else if (!sides.every(positive)) problems.dimensions = '长、宽、高填大于 0 的数字';
    else if (!filled(draft.lengthUnit)) problems.dimensions = '选尺寸的单位';
  }
  // 只有收件邮编也查得了分区；只有始发的查不了。
  if (filled(draft.origin) && !filled(draft.destination)) problems.postalRoute = '填了始发邮编，还要填收件邮编';
  return problems;
}
