// 供应商协议逐字段表单的纯逻辑（票 admin-write-faces/11；ADR-0101 决定八逐册裁形：逐字段表单，采购方案从
// 价卡目录选）。草稿形状、草稿 → 载荷、表单认领的 JSON 路径。全部是纯函数，node:test 钉着；组件只负责摆，
// 五步由公共半边 PublicationDraftFlow 走。写法照 pricing/series-form.ts。
//
// 在此组装载荷并检查数据格式，签约资格和计价条件最终由服务端校验。

import { currentDisplayTimeZone } from '../moment';
import type { SupplierAgreementRecord } from './api';
import type { CommercialPublicationPayload, SupplierAgreementBodyPayload } from './publication-draft-api';
import {
  emptySupplierLiability,
  supplierLiabilityDraftOf,
  supplierLiabilityLocalProblems,
  supplierLiabilityPayloadOf,
  type SupplierLiabilityDraft,
} from './supplier-liability-form';
import type { ScaleOf } from './claim-compensation-terms';
import { agreementInstant } from './agreement-period';
import { planReferenceOf, wallMomentProblem } from './publication-form-shared';
import {
  chargeConditionChoicesOf,
  chargeConditionsPayloadOf,
  emptyChargeConditionChoices,
  type ChargeConditionChoices,
} from './charge-conditions';

// 方案版本引用的拼法曾定义在本文件、被兄弟表单借用（票 22 抬到共享层）；这里保留导出只为既有调用点与测试不改一字，定义只在共享层。
export { planReferenceOf };

/**
 * 草稿。适用范围与有效区间各只有一份，组载荷时同时写到版本上和协议正文里：发布与「在用」看的是版本上的，委托运输时能不能用、
 * 算成本按哪个范围找价卡，看的是正文里的。两处填得不一样，协议会显示在用却用不上，所以不给人填两遍的机会。受控批文仍可分开写。
 */
export interface SupplierAgreementDraft {
  /** 仅用于本地草稿，提交时转成明确的方案引用。 */
  deferPricing?: boolean;
  profile?: import('./agreement-management').AgreementProfile;
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  supplier: string;
  legalEntity: string;
  purchasePlan: string;
  /** 采购价格表之外另约定的几张。全是空行就不送；有一张填了就按行原样送，空行由服务端逐行报在它那一格上。 */
  additionalPurchasePlans: string[];
  /** 收费发生条件，按原因一格；全是没声明就不送。 */
  chargeConditions: ChargeConditionChoices;
  /** 责任条款：最晚哪天要向它提索赔、它赔多少。两张表都没有行就不送。 */
  liability: SupplierLiabilityDraft;
}

export function emptySupplierAgreementDraft(): SupplierAgreementDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    supplier: '',
    legalEntity: '',
    purchasePlan: '',
    additionalPurchasePlans: [],
    chargeConditions: emptyChargeConditionChoices(),
    liability: emptySupplierLiability(),
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一份协议，对象标识照抄；正文里的供应商、责任法人与采购方案，在
 * 记录登记过正文（`contentRegistered`）时照抄——先看布尔，不拿正文键的有无去推。适用范围取正文里的那一个，算成本认的是它；没有
 * 正文才取版本上的。没抄的：版本号与有效区间（抄上一版的区间会让新旧两版重叠、解析时答「适用冲突」）。
 */
export function supplierAgreementDraftFromRecord(record: SupplierAgreementRecord, scaleOf?: ScaleOf): SupplierAgreementDraft {
  const shell = { ...emptySupplierAgreementDraft(), objectId: record.objectId, scope: record.scope };
  if (!record.contentRegistered) return shell;
  return {
    ...shell,
    ...(record.profile ? { profile: { ...record.profile, documents: [] } } : {}),
    supplier: record.supplier ?? '',
    legalEntity: record.legalEntity ?? '',
    scope: record.agreementScope ?? record.scope,
    purchasePlan: record.purchasePlan ?? '',
    additionalPurchasePlans: [...(record.additionalPurchasePlans ?? [])],
    // 收费发生条件是协议条款，照上一版抄：新版多半只改价卡或区间，条件漏抄会让段运完不再形成成本。
    chargeConditions: chargeConditionChoicesOf(record.chargeConditions),
    liability: supplierLiabilityDraftOf(record.liability, scaleOf),
  };
}

/** 上一版的两个适用范围不一样（受控批文可以分开写）时，预填提示里点名带出来的是哪一个；一样就没有这句。 */
export function supplierAgreementScopeCaution(record: SupplierAgreementRecord, scopeName: (scope: string) => string): string | undefined {
  if (!record.contentRegistered || record.agreementScope === undefined || record.agreementScope === record.scope) return undefined;
  return `上一版登了两个适用范围：发布时用「${scopeName(record.scope)}」，算成本用「${scopeName(record.agreementScope)}」。这里带出的是算成本的那一个，新版两处都用它，请核对。`;
}

/** 协议约定的各张采购价格表，按先后。第一张在载荷里单独一个键，页面上不分主次。 */
export function purchasePlansOf(draft: Pick<SupplierAgreementDraft, 'purchasePlan' | 'additionalPurchasePlans'>): string[] {
  return [draft.purchasePlan, ...draft.additionalPurchasePlans];
}

export function withPurchasePlans(plans: readonly string[]): Pick<SupplierAgreementDraft, 'purchasePlan' | 'additionalPurchasePlans'> {
  const [first = '', ...rest] = plans;
  return { purchasePlan: first, additionalPurchasePlans: rest };
}

/** 第 index 张采购价格表的问题落在哪条路径上。 */
export function purchasePlanPath(index: number): string {
  return index === 0 ? 'supplierAgreement.purchasePlan' : additionalPurchasePlanPath(index - 1);
}

/** 另约定的第 index 张采购价格表在载荷与问题里的路径；行数随人增删，认领表按当时的行数现算。 */
export function additionalPurchasePlanPath(index: number): string {
  return `supplierAgreement.additionalPurchasePlans[${index}]`;
}

export function additionalPurchasePlanPaths(draft: Pick<SupplierAgreementDraft, 'additionalPurchasePlans'>): string[] {
  return draft.additionalPurchasePlans.map((_, index) => additionalPurchasePlanPath(index));
}

/**
 * 表单渲染的 JSON 路径（载荷键名原词）。公共半边拿它分「本表单的格」与「未认领的路径」：服务端点名的
 * 路径不在这张表里就单列出来，不静默丢。这张表与 supplierAgreementPayloadOf 能产出的键一一对应，测试钉着。
 */
export const supplierAgreementFieldPaths: readonly string[] = [
  'objectId',
  'version',
  'scope',
  'effectiveStartsAt',
  'effectiveEndsAt',
  'supplierAgreement.supplier',
  'supplierAgreement.legalEntity',
  'supplierAgreement.scope',
  'supplierAgreement.purchasePlan',
  'supplierAgreement.effectiveStartsAt',
  'supplierAgreement.effectiveEndsAt',
];

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 SupplierAgreementPublicationForm 的 JSX 逐处抄：适用范围与两个时刻一格认领版本与
 * 正文两条路径（alsoPaths），其余一格一条。与上面的认领表由 publication-form-rendered-paths.test.ts 比对——
 * 改 JSX 里的 path 要同步改这里。
 */
export const supplierAgreementRenderedPaths: readonly string[] = [
  'objectId',
  'version',
  'scope',
  'effectiveStartsAt',
  'effectiveEndsAt',
  'supplierAgreement.supplier',
  'supplierAgreement.legalEntity',
  'supplierAgreement.scope',
  'supplierAgreement.purchasePlan',
  'supplierAgreement.effectiveStartsAt',
  'supplierAgreement.effectiveEndsAt',
];

/**
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。只有时刻格（日期时间控件的墙钟换不成时刻，票 party-commercial-uiux/10）
 * 与责任条款里的天数、百分数和金额组不出来，其余格都是文本。这与「必填」「区间先后」不是一回事，后两样仍送上去让服务端答。
 */
export function supplierAgreementLocalProblems(
  draft: SupplierAgreementDraft,
  timeZone: string = currentDisplayTimeZone(),
  scaleOf?: ScaleOf,
): Record<string, string[]> {
  const problems: Record<string, string[]> = supplierLiabilityLocalProblems(draft.liability, scaleOf);
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
  ] as const) {
    const moment = agreementInstant(raw, timeZone) ? null : wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  return problems;
}

/**
 * 草稿 → 产品定义的载荷。可缺的上界缺席而不是空串：服务端按键在场与否分辨「没有上界」。壳上不带指名引用
 * （协议正文里的供应商、法人与方案已经是它的全部引用，0021 正文没有别的），不带方向。**载荷里没有身份也
 * 没有摘要**：租户与录入者由接入渠道的操作者信封给，摘要只有服务端算。
 */
export function supplierAgreementPayloadOf(
  draft: SupplierAgreementDraft,
  timeZone: string = currentDisplayTimeZone(),
  scaleOf?: ScaleOf,
): CommercialPublicationPayload {
  const scope = draft.scope.trim();
  const effectiveStartsAt = agreementInstant(draft.effectiveStartsAt, timeZone) ?? draft.effectiveStartsAt.trim();
  const body: SupplierAgreementBodyPayload = {
    ...(draft.profile
      ? { profile: { ...draft.profile, name: draft.profile.name.trim(), contractNumber: draft.profile.contractNumber?.trim() } }
      : {}),
    supplier: draft.supplier.trim(),
    legalEntity: draft.legalEntity.trim(),
    scope,
    purchasePlan: draft.purchasePlan.trim(),
    effectiveStartsAt,
  };
  const additional = draft.additionalPurchasePlans.map((plan) => plan.trim());
  if (additional.some((plan) => plan !== '')) {
    body.additionalPurchasePlans = additional;
  }
  const conditions = chargeConditionsPayloadOf(draft.chargeConditions);
  if (conditions) body.chargeConditions = conditions;
  const liability = supplierLiabilityPayloadOf(draft.liability, scaleOf);
  if (liability) body.liability = liability;
  const payload: CommercialPublicationPayload = {
    kind: 'SUPPLIER_AGREEMENT',
    objectId: draft.objectId.trim(),
    version: draft.version.trim(),
    scope,
    effectiveStartsAt,
    supplierAgreement: body,
  };
  if (draft.effectiveEndsAt.trim() !== '') {
    const effectiveEndsAt = agreementInstant(draft.effectiveEndsAt, timeZone) ?? draft.effectiveEndsAt.trim();
    payload.effectiveEndsAt = effectiveEndsAt;
    body.effectiveEndsAt = effectiveEndsAt;
  }
  return payload;
}
