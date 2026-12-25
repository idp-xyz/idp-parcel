import type { RegistrationResponseBody } from '../../components/registration';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import { majorAmountProblem, minorOfMajor, majorOfMinor } from './money';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';

/**
 * 人工登记的供应商成本：系统照协议算不出来、却真要付的钱。两类来源——不跟着运输走的服务费（仓租、查验、操作、代办，以及协议算不出
 * 时的报关费），与承运商事后在账单上加的（按它的实测改了计费依据、加了附加费）。有授予的人凭原件登一笔，它就与系统算出的预期成本同在
 * 一个版本名字空间里（标识前带 ADJ/），供应商账单的行可以点名它，审核通过即成应付。
 *
 * 落在包裹上的进那几件的毛利，几件共担的按费用项目登的分法分；不落在包裹上的（整月仓租）只供核对账单。已经凭它形成应付的撤不下。
 */

export const supplierCostAdjustmentPaths = {
  list: '/settlement-supplier-cost-adjustments',
  registration: '/settlement-supplier-cost-adjustment-registrations',
  withdrawal: '/settlement-supplier-cost-adjustment-withdrawals',
} as const;

/** 人工登记的成本在预期成本版本名字空间里的前缀（domain.SupplierCostAdjustmentVersionPrefix）。 */
export const adjustmentVersionPrefix = 'ADJ/';

export interface SupplierCostAdjustmentRecord {
  /** 账单行点名它时写的版本标识：前缀加登记时起的标识。 */
  version: string;
  supplier: string;
  /** 落在哪几件上；不落在包裹上的为空。 */
  parcels: string[];
  /** 它指的报关批次；没指缺席。 */
  declaration?: string;
  /** 服务发生的时刻；承运商事后调整没有。 */
  incurredAt?: string;
  feeItem: string;
  kind: string;
  basis: string;
  currency: string;
  /** 最小货币单位的整数串。 */
  amountMinor: string;
  original: string;
  enteredBy: string;
  registeredAt: string;
  withdrawalReason?: string;
  withdrawnBy?: string;
  withdrawnAt?: string;
}

export interface SupplierCostAdjustmentsResponseBody {
  outcome: 'SUPPLIER_COST_ADJUSTMENTS_LISTED';
  rows: SupplierCostAdjustmentRecord[];
}

/**
 * 这几个报关批次当中哪几个已经有人登过报关费：批次 → 那一笔，撤下的不算。关务的报关批次列表用它，免得登过了还催人去登。
 * 读不到（只做关务的人可能没有查看结算的授予）答 null，那边照旧只说缺什么。
 */
export async function manualCustomsFeesOf(
  declarations: readonly string[],
  read: (path: string) => Promise<ApiResult<SupplierCostAdjustmentsResponseBody>> = exchangeMasterData,
): Promise<ReadonlyMap<string, SupplierCostAdjustmentRecord> | null> {
  if (declarations.length === 0) return new Map();
  const conditions = new URLSearchParams(declarations.map((declaration) => ['declaration', declaration]));
  const answer = await read(`${supplierCostAdjustmentPaths.list}?${conditions.toString()}`);
  if (answer.kind !== 'outcome') return null;
  return new Map(
    answer.body.rows.flatMap((row) => (row.kind === CUSTOMS_FEE && row.declaration && !row.withdrawnAt ? [[row.declaration, row] as const] : [])),
  );
}

export function registerSupplierCostAdjustment(payload: SupplierCostAdjustmentPayload): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(supplierCostAdjustmentPaths.registration, payload);
}

export function withdrawSupplierCostAdjustment(adjustment: string, reason: string): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(supplierCostAdjustmentPaths.withdrawal, { adjustment, reason });
}

export const SERVICE_FEE = 'SERVICE_FEE';
export const CUSTOMS_FEE = 'CUSTOMS_FEE';
export const SURCHARGE = 'SURCHARGE';
export const MEASUREMENT_CORRECTION = 'MEASUREMENT_CORRECTION';

/** 四种来源，表单按这个次序摆：常登的在前。 */
export const adjustmentKinds: readonly { value: string; label: string; hint: string }[] = [
  { value: SERVICE_FEE, label: '服务费', hint: '仓租、操作、查验、代办这类' },
  { value: CUSTOMS_FEE, label: '报关费', hint: '一个报关批次的报关费，系统照协议算不出来时登' },
  { value: SURCHARGE, label: '承运商附加费', hint: '住宅、偏远、燃油这类，事后加在一件包裹上' },
  { value: MEASUREMENT_CORRECTION, label: '承运商改了重量尺寸', hint: '承运商按它自己的实测补收一件包裹的差额' },
];

export const adjustmentKindLabels: Record<string, string> = Object.fromEntries(adjustmentKinds.map((kind) => [kind.value, kind.label]));

/** 承运商事后调整：恰指一件包裹，没有服务发生的时刻。 */
export function isCarrierAdjustment(kind: string): boolean {
  return kind === SURCHARGE || kind === MEASUREMENT_CORRECTION;
}

/** 登记时起的那个标识：撤下口收的是它，不带前缀。 */
export function adjustmentNameOf(version: string): string {
  return version.startsWith(adjustmentVersionPrefix) ? version.slice(adjustmentVersionPrefix.length) : version;
}

// —— 登记表单 ——

export type CostScope = 'PARCELS' | 'DECLARATION' | 'NONE';
export type CostPricing = 'AMOUNT' | 'UNIT_PRICE';

export interface SupplierCostAdjustmentDraft {
  /** 这一笔的标识，表单开出来时定下：网络断了再交落回同一笔。 */
  id: string;
  kind: string;
  supplier: string;
  scope: CostScope;
  /** 一行一个包裹号，逗号、空格隔开也认。 */
  parcels: string;
  declaration: string;
  /** 服务发生的时刻，带时区。 */
  incurredAt: string;
  feeItem: string;
  currency: string;
  pricing: CostPricing;
  amount: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  /** 怎么算的、承运商给的理由；按数量乘单价算时是补充说明，可空。 */
  note: string;
  original: string;
}

export function emptyAdjustmentDraft(id: string): SupplierCostAdjustmentDraft {
  return {
    id, kind: SERVICE_FEE, supplier: '', scope: 'PARCELS', parcels: '', declaration: '', incurredAt: '', feeItem: '', currency: '',
    pricing: 'AMOUNT', amount: '', quantity: '', unit: '', unitPrice: '', note: '', original: '',
  };
}

/** 换了种类之后落在哪里：报关费只落在报关批次上，承运商调整只落在包裹上，服务费三样都行。 */
export function scopeFor(kind: string, current: CostScope): CostScope {
  if (kind === CUSTOMS_FEE) return 'DECLARATION';
  return isCarrierAdjustment(kind) ? 'PARCELS' : current;
}

/** 承运商调整照通知上的金额登，不按数量乘单价算。 */
export function pricingFor(kind: string, current: CostPricing): CostPricing {
  return isCarrierAdjustment(kind) ? 'AMOUNT' : current;
}

/** 换了种类：落在哪里与怎么计价跟着换，报关费以外不留着上一种带出来的报关批次。 */
export function kindChanged(draft: SupplierCostAdjustmentDraft, kind: string): SupplierCostAdjustmentDraft {
  const scope = scopeFor(kind, draft.kind === CUSTOMS_FEE ? 'PARCELS' : draft.scope);
  return { ...draft, kind, scope, pricing: pricingFor(kind, draft.pricing), declaration: scope === 'DECLARATION' ? draft.declaration : '' };
}

/** 报关的成本触发上登的费用项目：系统算的报关费用的就是它，人工登的跟它一致才进同一种钱。没登为空串。 */
export function customsFeeItemOf(rows: readonly SettlementParameterRow[]): string {
  return rowsOfRegister([...rows], 'buy-evaluation-trigger').find((row) => row.fields.occurrence_reason === 'CUSTOMS_CLEARANCE')?.fields.fee_item_ref ?? '';
}

/** 粘进来的包裹号：去空、去重，次序照原样。 */
export function parcelsIn(text: string): string[] {
  return [...new Set(text.split(/[\s,，;；、]+/).filter((parcel) => parcel !== ''))];
}

const decimal = /^\d+(\.\d+)?$/;

/** 数量 × 单价，精确到最小货币单位；除不尽到分的答 null——进位规则是双方约定的，不替人舍入。 */
export function quantityTotalMinor(quantity: string, unitPrice: string, scale: number): bigint | null {
  const [count, price] = [quantity.trim().replace(/,/g, ''), unitPrice.trim().replace(/,/g, '')];
  if (!decimal.test(count) || !decimal.test(price)) return null;
  const digitsOf = (value: string) => value.split('.')[1]?.length ?? 0;
  const whole = (value: string) => BigInt(value.replace('.', ''));
  const product = whole(count) * whole(price);
  const extra = digitsOf(count) + digitsOf(price) - scale;
  if (extra <= 0) return product * 10n ** BigInt(-extra);
  const divisor = 10n ** BigInt(extra);
  return product % divisor === 0n ? product / divisor : null;
}

/** 这一笔的金额，最小货币单位；还填不全答 null。 */
export function draftAmountMinor(draft: SupplierCostAdjustmentDraft, scale: number | undefined): bigint | null {
  if (scale === undefined) return null;
  return draft.pricing === 'UNIT_PRICE' ? quantityTotalMinor(draft.quantity, draft.unitPrice, scale) : minorOfMajor(draft.amount, scale);
}

/** 记在册上的「怎么算的」：按数量乘单价算的先写算式，再接补充说明。 */
export function basisTextOf(draft: SupplierCostAdjustmentDraft): string {
  const note = draft.note.trim();
  if (draft.pricing !== 'UNIT_PRICE') return note;
  const formula = `${draft.quantity.trim()} ${draft.unit.trim()} × ${draft.unitPrice.trim()} ${draft.currency}`;
  return note === '' ? formula : `${formula}；${note}`;
}

export type AdjustmentDraftProblems = Partial<Record<keyof SupplierCostAdjustmentDraft, string>>;

/** 逐格哪里不对；空对象即可以交。scale 是这个币种的小数位，没读到就不替它猜。 */
export function adjustmentDraftProblems(draft: SupplierCostAdjustmentDraft, scale: number | undefined, now: Date): AdjustmentDraftProblems {
  const problems: AdjustmentDraftProblems = {};
  if (draft.supplier === '') problems.supplier = '选供应商';
  const parcels = parcelsIn(draft.parcels);
  if (draft.scope === 'PARCELS') {
    if (parcels.length === 0) problems.parcels = '填包裹号';
    else if (isCarrierAdjustment(draft.kind) && parcels.length > 1) problems.parcels = '承运商调整一件一笔，分开登';
    else if (parcels.length > 1000) problems.parcels = `一笔最多落在 1000 件上，这里有 ${parcels.length} 件；分不清是哪几件的选「不分到包裹」`;
  }
  if (draft.scope === 'DECLARATION' && draft.declaration.trim() === '') problems.declaration = '选报关批次';
  if (!isCarrierAdjustment(draft.kind)) {
    const at = Date.parse(draft.incurredAt);
    if (Number.isNaN(at)) problems.incurredAt = '填服务是什么时候发生的';
    else if (at > now.getTime()) problems.incurredAt = '还没到这个时间';
  }
  if (draft.feeItem.trim() === '') problems.feeItem = '选费用项目';
  if (draft.currency === '') problems.currency = '选币种';
  if (draft.pricing === 'AMOUNT') {
    const problem = majorAmountProblem(draft.amount, scale, '金额');
    if (problem !== null) problems.amount = problem;
    if (draft.note.trim() === '') problems.note = isCarrierAdjustment(draft.kind) ? '写承运商给的理由' : '写怎么算出来的';
  } else {
    if (!decimal.test(draft.quantity.trim().replace(/,/g, '')) || /^[0.,]+$/.test(draft.quantity.trim())) problems.quantity = '填数量，例如 12 或 3.5';
    if (draft.unit.trim() === '') problems.unit = '填单位，例如 板';
    if (!decimal.test(draft.unitPrice.trim().replace(/,/g, '')) || /^[0.,]+$/.test(draft.unitPrice.trim())) problems.unitPrice = '填单价，例如 35.00';
    if (!problems.quantity && !problems.unitPrice) {
      if (scale === undefined) problems.currency ??= '先选币种；币种的小数位还没读到时稍后再填';
      else if (quantityTotalMinor(draft.quantity, draft.unitPrice, scale) === null) {
        problems.unitPrice = `乘出来超过 ${scale} 位小数。照账单上的金额登，改选「直接填金额」`;
      }
    }
  }
  if (draft.original.trim() === '') problems.original = '填凭的是哪份单据';
  return problems;
}

export interface SupplierCostAdjustmentPayload {
  adjustment: string;
  supplier: string;
  parcels?: string[];
  declaration?: string;
  incurredAt?: string;
  feeItem: string;
  kind: string;
  basis: string;
  currency: string;
  amountMinor: string;
  original: string;
}

/** 草稿 → 载荷。指了报关批次就不列包裹：落在哪几件由那一批的成员定。只在 adjustmentDraftProblems 说没问题时调。 */
export function adjustmentPayloadOf(draft: SupplierCostAdjustmentDraft, scale: number): SupplierCostAdjustmentPayload {
  return {
    adjustment: draft.id,
    supplier: draft.supplier,
    ...(draft.scope === 'PARCELS' ? { parcels: parcelsIn(draft.parcels) } : {}),
    ...(draft.scope === 'DECLARATION' ? { declaration: draft.declaration.trim() } : {}),
    ...(isCarrierAdjustment(draft.kind) ? {} : { incurredAt: draft.incurredAt }),
    feeItem: draft.feeItem.trim(),
    kind: draft.kind,
    basis: basisTextOf(draft),
    currency: draft.currency,
    amountMinor: (draftAmountMinor(draft, scale) ?? 0n).toString(),
    original: draft.original.trim(),
  };
}

/** 表单上那一句合计：按数量乘单价算时把结果说出来。 */
export function draftTotalText(draft: SupplierCostAdjustmentDraft, scale: number | undefined): string | null {
  if (draft.pricing !== 'UNIT_PRICE' || scale === undefined) return null;
  const minor = quantityTotalMinor(draft.quantity, draft.unitPrice, scale);
  return minor === null || minor === 0n ? null : `合计 ${majorOfMinor(minor, scale)} ${draft.currency}`;
}

/** 落在不止一件上、费用项目又没登怎么分摊时，这几件的毛利出不来：登之前就说，不等去看毛利才发现。 */
export function sharedWithoutRule(members: number, feeItem: string, ruledFeeItems: ReadonlySet<string> | null): boolean {
  return members > 1 && feeItem.trim() !== '' && ruledFeeItems !== null && !ruledFeeItems.has(feeItem.trim());
}

// —— 答复 ——

const refusalWords: Record<string, string> = {
  CONTENT_CONFLICT: '这一笔登过，内容不一样，没有覆盖；关掉重开一张再登',
  INPUT_NOT_ACCEPTED: '内容不成立，没有办成',
  ADJUSTMENT_NOT_FOUND: '没有这一笔，可能别人已经处理了；刷新再看',
  PAYABLE_ALREADY_FORMED: '已经凭这一笔形成了应付，撤不下',
};

/** 没登成、没撤成时说的那一句：服务端给了中文原话就用它的，否则用这边的词。 */
export function adjustmentRefusalText(body: RegistrationResponseBody): string {
  if (body.refusal !== undefined && /[一-鿿]/.test(body.refusal)) return body.refusal;
  return refusalWords[body.outcome] ?? `系统答复 ${body.outcome}。`;
}
