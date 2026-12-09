// 供应商协议逐字段表单的纯逻辑（票 admin-write-faces/11；ADR-0101 决定八逐册裁形：逐字段表单，采购方案从
// 价卡目录选）。草稿形状、草稿 → 载荷、表单认领的 JSON 路径。全部是纯函数，node:test 钉着；组件只负责摆，
// 五步由公共半边 PublicationDraftFlow 走。写法照 pricing/series-form.ts。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。空字段、区间先后、引用是否在册一律送上去
// 让服务端答——预览口逐格 problems 回来挂到对应格旁；这里连「必填」都不拦，免得两处口径。

import { currentDisplayTimeZone } from '../moment';
import type { SupplierAgreementRecord } from './api';
import type { CommercialPublicationPayload, SupplierAgreementBodyPayload } from './publication-draft-api';
import { planReferenceOf, wallMomentOf, wallMomentProblem } from './publication-form-shared';
import {
  chargeConditionChoicesOf,
  chargeConditionsPayloadOf,
  emptyChargeConditionChoices,
  type ChargeConditionChoices,
} from './charge-conditions';

// 方案版本引用的拼法曾定义在本文件、被兄弟表单借用（票 22 抬到共享层）；这里保留导出只为既有调用点与测试不改一字，定义只在共享层。
export { planReferenceOf };

/**
 * 草稿：版本壳五格 + 协议正文六格，全是文本。壳与正文各有自己的适用范围与区间——壳上的是**版本**的
 * 适用范围与区间（SaveVersion 逐列比对的项），正文里的是**协议**的（0021 正文，随发布同笔登记进供应商协议册），
 * 领域把两样分开收，表单也分开给；「从版本壳带入」只是抄一次，不是把两样并成一样。
 */
export interface SupplierAgreementDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  supplier: string;
  legalEntity: string;
  agreementScope: string;
  purchasePlan: string;
  /** 采购价格表之外另约定的几张。全是空行就不送；有一张填了就按行原样送，空行由服务端逐行报在它那一格上。 */
  additionalPurchasePlans: string[];
  agreementEffectiveStartsAt: string;
  agreementEffectiveEndsAt: string;
  /** 收费发生条件，按原因一格；全是没声明就不送。 */
  chargeConditions: ChargeConditionChoices;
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
    agreementScope: '',
    purchasePlan: '',
    additionalPurchasePlans: [],
    agreementEffectiveStartsAt: '',
    agreementEffectiveEndsAt: '',
    chargeConditions: emptyChargeConditionChoices(),
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一份协议，对象标识与**版本**的适用范围照抄；正文里的供应商、
 * 责任法人、采购方案与**协议**的适用范围，在记录登记过正文（`contentRegistered`）时照抄——先看布尔，不拿正文键的有无去推。
 * 没抄的：版本号、版本的有效区间、协议的有效区间一律留空（版本号要人起，抄上一版的区间会让新旧两版重叠、解析时答
 * 「适用冲突」）。未登记正文时正文各格缺席，留空由人填。
 */
export function supplierAgreementDraftFromRecord(record: SupplierAgreementRecord): SupplierAgreementDraft {
  const shell = { ...emptySupplierAgreementDraft(), objectId: record.objectId, scope: record.scope };
  if (!record.contentRegistered) return shell;
  return {
    ...shell,
    supplier: record.supplier ?? '',
    legalEntity: record.legalEntity ?? '',
    agreementScope: record.agreementScope ?? '',
    purchasePlan: record.purchasePlan ?? '',
    additionalPurchasePlans: [...(record.additionalPurchasePlans ?? [])],
    // 收费发生条件是协议条款，照上一版抄：新版多半只改价卡或区间，条件漏抄会让段运完不再形成成本。
    chargeConditions: chargeConditionChoicesOf(record.chargeConditions),
  };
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
 * 组件里显 Problems 的路径表（票 22 判据 3），按 SupplierAgreementPublicationForm 的 JSX 逐处抄：十一格各一 Field（供应商、
 * 法人、采购方案三格经 ReferencePicker 也是一 Field）。与上面的认领表由 publication-form-rendered-paths.test.ts 比对——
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
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。本册其余格全是文本、都编得进载荷类型，只有时刻格是日期
 * 时间控件的墙钟：换不成时刻就组不出那份载荷（票 party-commercial-uiux/10）。这与「必填」「区间先后」不是一回事，
 * 后两样仍送上去让服务端答。
 */
export function supplierAgreementLocalProblems(
  draft: SupplierAgreementDraft,
  timeZone: string = currentDisplayTimeZone(),
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
    ['supplierAgreement.effectiveStartsAt', draft.agreementEffectiveStartsAt],
    ['supplierAgreement.effectiveEndsAt', draft.agreementEffectiveEndsAt],
  ] as const) {
    const moment = wallMomentProblem(raw, timeZone);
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
): CommercialPublicationPayload {
  const body: SupplierAgreementBodyPayload = {
    supplier: draft.supplier.trim(),
    legalEntity: draft.legalEntity.trim(),
    scope: draft.agreementScope.trim(),
    purchasePlan: draft.purchasePlan.trim(),
    effectiveStartsAt: wallMomentOf(draft.agreementEffectiveStartsAt, timeZone),
  };
  if (draft.agreementEffectiveEndsAt.trim() !== '') {
    body.effectiveEndsAt = wallMomentOf(draft.agreementEffectiveEndsAt, timeZone);
  }
  const additional = draft.additionalPurchasePlans.map((plan) => plan.trim());
  if (additional.some((plan) => plan !== '')) {
    body.additionalPurchasePlans = additional;
  }
  const conditions = chargeConditionsPayloadOf(draft.chargeConditions);
  if (conditions) body.chargeConditions = conditions;
  const payload: CommercialPublicationPayload = {
    kind: 'SUPPLIER_AGREEMENT',
    objectId: draft.objectId.trim(),
    version: draft.version.trim(),
    scope: draft.scope.trim(),
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
    supplierAgreement: body,
  };
  if (draft.effectiveEndsAt.trim() !== '') {
    payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  }
  return payload;
}

/** 「从版本壳带入」：把壳上的适用范围与区间抄进协议正文那三格，其余不动。抄的是文本，仍由服务端逐格判。 */
export function withShellCopiedIntoAgreement(draft: SupplierAgreementDraft): SupplierAgreementDraft {
  return {
    ...draft,
    agreementScope: draft.scope,
    agreementEffectiveStartsAt: draft.effectiveStartsAt,
    agreementEffectiveEndsAt: draft.effectiveEndsAt,
  };
}
