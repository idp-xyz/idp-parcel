import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { SupplierExpectedCostRecord } from './api';
import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';
import { majorAmountProblem, minorOfMajor } from './money';

/**
 * 承运商调整成本：承运商按它的实测改了计费依据、或加了一项附加费时，那笔钱评价算不出来，由人照承运商的通知登一笔。
 * 登了之后它与预期成本同在一个版本名字空间里（标识前带 ADJ/），供应商账单的行可以点名它，审核通过即成应付。
 * 已经凭它形成应付的撤不下；撤下之后账单行再点名它，审核答这一行不可审。
 */

export const supplierCostAdjustmentPaths = {
  list: '/settlement-supplier-cost-adjustments',
  registration: '/settlement-supplier-cost-adjustment-registrations',
  withdrawal: '/settlement-supplier-cost-adjustment-withdrawals',
} as const;

/** 调整成本在预期成本版本名字空间里的前缀（domain.SupplierCostAdjustmentVersionPrefix）。 */
export const adjustmentVersionPrefix = 'ADJ/';

export interface SupplierCostAdjustmentRecord {
  /** 账单行点名它时写的版本标识：前缀加登记时起的标识。 */
  version: string;
  supplier: string;
  parcel: string;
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

/** 查看口的地址：带包裹号就只看那一件的，带供应商就只看那一家的。 */
export function supplierCostAdjustmentListPath(parcel = '', supplier = ''): string {
  const conditions = new URLSearchParams();
  if (parcel.trim() !== '') conditions.set('parcel', parcel.trim());
  if (supplier.trim() !== '') conditions.set('supplier', supplier.trim());
  const query = conditions.toString();
  return query === '' ? supplierCostAdjustmentPaths.list : `${supplierCostAdjustmentPaths.list}?${query}`;
}

/** 查看口：按登记时刻从新到旧交回近的那些；筛选见 supplierCostAdjustmentListPath。 */
export function listSupplierCostAdjustments(parcel = '', supplier = ''): Promise<ApiResult<SupplierCostAdjustmentsResponseBody>> {
  return exchangeMasterData<SupplierCostAdjustmentsResponseBody>(supplierCostAdjustmentListPath(parcel, supplier));
}

export const adjustmentKindLabels: Record<string, string> = {
  MEASUREMENT_CORRECTION: '实测更正',
  SURCHARGE: '附加费',
};

/** 登记时起的那个标识：撤下口收的是它，不带前缀。 */
export function adjustmentNameOf(version: string): string {
  return version.startsWith(adjustmentVersionPrefix) ? version.slice(adjustmentVersionPrefix.length) : version;
}

export const supplierCostAdjustmentOutcomeLabels: Record<string, string> = {
  ADJUSTMENT_REGISTERED: '调整成本已登记；供应商账单的行可以点名它了',
  ALREADY_REGISTERED: '这个标识先前已经登过同样的内容（交回的是原来那一笔）',
  CONTENT_CONFLICT: '这个标识先前登过的内容与这一次不同，没有覆盖；要改请撤下原来那笔，换一个标识重登',
  INPUT_NOT_ACCEPTED: '内容不成立，没有受理；哪一格不对在答复的 refusal 里',
  ADJUSTMENT_WITHDRAWN: '调整成本已撤下；账单行再点名它，审核会答这一行不可审',
  ALREADY_WITHDRAWN: '这笔调整成本先前已经撤下',
  ADJUSTMENT_NOT_FOUND: '没有这笔调整成本；请核对标识（不带 ADJ/ 前缀）',
  PAYABLE_ALREADY_FORMED: '已经凭这笔调整成本审核出了应付，撤不下',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });

const forms = {
  registration: {
    fields: [
      text('adjustment', '调整标识', { autoIdPrefix: 'CADJ', hint: '给这笔调整起的标识；账单行点名它时写 ADJ/ 加这个标识' }),
      text('supplier', '供应商', { hint: '供应商在往来单位里的编码' }),
      text('parcel', '包裹号', { hint: '这笔调整是哪一件包裹的' }),
      text('feeItem', '费用项目', { hint: '照承运商通知上的收费项填' }),
      {
        path: 'kind',
        label: '调整的种类',
        kind: 'select',
        required: true,
        options: Object.entries(adjustmentKindLabels).map(([value, label]) => ({ value, label })),
      },
      text('basis', '承运商给的理由', { hint: '例如：复称 1.8 kg，按 2 kg 档计' }),
      text('currency', '币种', { placeholder: 'USD' }),
      // 照承运商通知按元填，提交前换成最小单位的 amountMinor（adjustmentRegistrationSnapshot）。
      { path: 'amount', label: '金额', kind: 'decimal', required: true, hint: '照承运商通知上的金额写，例如 2.50' },
      text('original', '所凭原件', { hint: '承运商调整通知、账单明细或邮件的编号或存档引用' }),
    ],
    validate: (_values, payload) => {
      const currency = String(payload.currency ?? '');
      const amountProblem = majorAmountProblem(String(payload.amount ?? ''), currencyMinorScale(currency, currentRefdataNames()), '金额');
      if (amountProblem !== null) return amountProblem;
      if (String(payload.adjustment ?? '').startsWith(adjustmentVersionPrefix)) return '调整标识不带 ADJ/ 前缀，前缀由系统加';
      return null;
    },
  },
  withdrawal: {
    fields: [
      text('adjustment', '调整标识', { hint: '登记时起的那个，不带 ADJ/ 前缀；从「调整成本」签点「撤下」会带过来' }),
      text('reason', '为什么撤', { hint: '例如：承运商撤回了这笔调整' }),
    ],
    validate: (_values, payload) =>
      String(payload.adjustment ?? '').startsWith(adjustmentVersionPrefix) ? '调整标识不带 ADJ/ 前缀' : null,
  },
} satisfies Record<string, GuidedFormDefinition>;

/**
 * 表单交的是主单位的 `amount`，登记口收的是最小单位的 `amountMinor`：按币种目录的小数位换过去。JSON 口直接写了 amountMinor 的原样交，
 * 换不成的也原样交，由服务端答格式不对。
 */
export function adjustmentRegistrationSnapshot(snapshot: unknown, names: RefdataNames = currentRefdataNames()): unknown {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return snapshot;
  if (!('amount' in snapshot) || 'amountMinor' in snapshot) return snapshot;
  const { amount, ...rest } = snapshot as Record<string, unknown>;
  const scale = currencyMinorScale(String(rest.currency ?? ''), names);
  const minor = scale === undefined ? null : minorOfMajor(String(amount ?? ''), scale);
  return { ...rest, amountMinor: minor === null ? String(amount ?? '') : minor.toString() };
}

export function supplierCostAdjustmentForm(id: keyof typeof forms): GuidedFormDefinition {
  return forms[id];
}

export const supplierCostAdjustmentRegistrationTarget: RegistrationTarget = {
  id: 'registration',
  label: '登记调整成本',
  title: '照承运商的通知登一笔调整成本',
  endpoint: `POST ${supplierCostAdjustmentPaths.registration}`,
  snapshotHint:
    '请填 adjustment（给这笔调整起的标识）、supplier、parcel、feeItem、kind（MEASUREMENT_CORRECTION 实测更正 / SURCHARGE 附加费）、basis（承运商给的理由）、' +
    'currency、amountMinor（最小币单位的正整数，写成字符串）、original（所凭原件）。每一格都必填。登记的人与时刻由系统记下；需要持有「登记承运商调整成本」的授予。',
  form: forms.registration,
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(supplierCostAdjustmentPaths.registration, adjustmentRegistrationSnapshot(snapshot)),
  outcomeLabels: supplierCostAdjustmentOutcomeLabels,
};

export const supplierCostAdjustmentWithdrawalTarget: RegistrationTarget = {
  id: 'withdrawal',
  label: '撤下调整成本',
  title: '撤下一笔还没形成应付的调整成本',
  endpoint: `POST ${supplierCostAdjustmentPaths.withdrawal}`,
  snapshotHint: '请填 adjustment（登记时起的标识，不带 ADJ/ 前缀）与 reason（为什么撤）。已经凭它形成应付的撤不下。需要持有「登记承运商调整成本」的授予。',
  form: forms.withdrawal,
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(supplierCostAdjustmentPaths.withdrawal, snapshot),
  outcomeLabels: supplierCostAdjustmentOutcomeLabels,
};

export function supplierCostAdjustmentProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') return '内容格式不对：请核对每一格是否填了，金额是否是最小币单位的正整数。';
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「登记承运商调整成本」的授予。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下调整标识联系系统管理员。`;
}

/** 从「调整成本」签的一行带给撤下表单的那一格。 */
export function withdrawalPrefill(row: Pick<SupplierCostAdjustmentRecord, 'version'>): GuidedFormValues {
  return { adjustment: adjustmentNameOf(row.version) };
}

/**
 * 把调整成本摆成账单登记表单里「对的是哪一笔预期成本」那一格能选的样子。账单行按版本标识点名预期成本，调整成本的版本标识
 * 就在同一个名字空间里，所以选它与选一版预期成本交上去的是同一格。表单只用得到版本、供应商、币种、金额、费用项目、时刻与
 * 一句来历；来历写进 agreement 那一格（下拉里摆的最后一段），其余评价上才有的格留空。撤下的标成 withdrawn，表单不列。
 */
export function adjustmentsAsExpectedCosts(rows: readonly SupplierCostAdjustmentRecord[]): SupplierExpectedCostRecord[] {
  return rows.map((row) => ({
    version: row.version,
    occurrence: row.parcel,
    occurrenceReason: row.kind,
    occurrenceVersion: '',
    occurredAt: row.registeredAt,
    feeItem: row.feeItem,
    purchaseRuleVersion: '',
    agreement: `调整成本（${adjustmentKindLabels[row.kind] ?? row.kind}）· 包裹 ${row.parcel}`,
    supplier: row.supplier,
    evaluation: '',
    originalCurrency: row.currency,
    originalAmount: row.amountMinor,
    settlementCurrency: row.currency,
    settlementAmount: row.amountMinor,
    ...(row.withdrawnAt ? { withdrawn: true } : {}),
    recordedAt: row.registeredAt,
    occurrenceMembers: [row.parcel],
  }));
}

/** 把按供应商取回的那几笔并进表单已有的那张成本表：同一版本只留一份，已有的留下。 */
export function mergeCostsByVersion(
  base: readonly SupplierExpectedCostRecord[],
  extra: readonly SupplierExpectedCostRecord[],
): SupplierExpectedCostRecord[] {
  const seen = new Set(base.map((cost) => cost.version));
  return [...base, ...extra.filter((cost) => !seen.has(cost.version))];
}
