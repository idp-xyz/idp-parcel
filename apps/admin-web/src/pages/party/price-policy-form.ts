// 价格规则版本逐字段表单的纯逻辑（票 admin-write-faces/14；ADR-0101 决定八本册选形：逐字段表单，方案从价卡目录选，
// 口径作条件节）：草稿形状、封闭集选项、条件格显隐、草稿 → 载荷、表单认领的 JSON 路径。全部是纯函数，node:test 钉着；
// 组件 PricePolicyPublicationForm.tsx 只负责摆，五步由公共半边 PublicationDraftFlow 走。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。空字段、区间先后、引用在不在册、方向 × 方案方向 × 转换
// 的绑定矩阵、口径条件格的在场规则，一律送上去让服务端答——预览口逐格 problems 回来挂到对应格旁，跨格的绑定矩阵以
// 成因一句回来。连「必填」都不拦，免得两处口径；本地只拦换不成时刻的时刻格（pricePolicyLocalProblems）——那是组不出
// 载荷，不是校验。
//
// **显隐是呈现，不是裁门。** 税务分类只在含税 / 未税时显；隐掉的格草稿里的值**不清、照送**——「隐了却传了」由服务端
// 按 CHECK 同形的构造门答在那一格上，组件把隐格上的值与问题如实显出来，不替人静默丢。
//
// **口径节没有体积系数一格。** 体积系数与金额取整是价卡内容、不分方向（ADR-0260 决定二），在价卡上登，不在价格政策上登；
// 本表单因此不给这一格，载荷里永远不带它。
//
// **口径随正文同笔登记。** 本表单送出的载荷永远带口径节（CONTEXT「商业价格规则必须声明含税、未税或税务不适用」），
// 不给「先发正文、回头补口径」的两步；汇率一节可缺——不涉及外币的政策没有汇率口径，三格全空即不送这一节，填了任一格
// 就整节送、缺的由服务端点名（三格同在同缺）。

import { currentDisplayTimeZone } from '../moment';
import type { PricePolicyRecord } from './api';
import { commercialDirectionLabels, planBindingConversionLabels, taxDispositionLabels } from './presentation';
import { planReferenceOf, wallMomentOf, wallMomentProblem } from './publication-form-shared';
import type {
  CommercialPublicationPayload,
  FxCaliberPayload,
  PricePolicyBodyPayload,
  PricePolicyCaliberPayload,
} from './publication-draft-api';

/**
 * 草稿：版本壳五格 + 政策正文七格 + 口径节（税务两格、汇率三格），全是文本。壳上的范围与区间是**版本**的
 * （SaveVersion 逐列比对的项），正文里的是**政策**自己的（0010 的 policy_scope_ref 与区间），两样分开给。
 * 封闭集四格（方向、方案方向、转换、税务口径）空串即「未选」——不预选（伞票硬句），服务端按集合外点名。
 */
export interface PricePolicyDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  direction: string;
  pricingPlan: string;
  planDirection: string;
  conversion: string;
  policyScope: string;
  policyEffectiveStartsAt: string;
  policyEffectiveEndsAt: string;
  taxDisposition: string;
  taxClassification: string;
  fxQuoteType: string;
  fxAsOfSemantics: string;
  fxAsOfPolicyVersion: string;
}

export function emptyPricePolicyDraft(): PricePolicyDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    direction: '',
    pricingPlan: '',
    planDirection: '',
    conversion: '',
    policyScope: '',
    policyEffectiveStartsAt: '',
    policyEffectiveEndsAt: '',
    taxDisposition: '',
    taxClassification: '',
    fxQuoteType: '',
    fxAsOfSemantics: '',
    fxAsOfPolicyVersion: '',
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一个政策对象，政策方向、定价方案引用、方案方向、绑定转换、
 * 政策适用范围，以及口径节里的税务口径、税务分类与汇率三格照抄；版本号、版本的适用范围（读面没有）与两对生效区间一律留空。
 *
 * 定价方案引用读面与草稿是同一个串（`planId@planVersion` 整串存、整串读），原样抄，不拆。口径节只抄记录上在场的：没登记口径的
 * 历史行（口径节缺席）三类格都留空，由人填——本表单的载荷永远带口径，空着就是让服务端点名；税务分类、汇率缺键是口径说出的
 * 真话（不适用、不涉外币），留空即「没有」，不凭空塞值。**体积系数不抄**：那是价卡内容，历史行上残留的
 * historicalVolumetricFactor 原样留册、不参与计价，草稿里本来就没有这一格。
 */
export function pricePolicyDraftFromRecord(record: PricePolicyRecord): PricePolicyDraft {
  const caliber = record.caliber;
  return {
    ...emptyPricePolicyDraft(),
    objectId: record.objectId,
    direction: record.direction,
    pricingPlan: record.planRef,
    planDirection: record.planDirection,
    conversion: record.bindingConversion,
    policyScope: record.policyScope,
    taxDisposition: caliber?.taxDisposition ?? '',
    taxClassification: caliber?.taxClassification ?? '',
    fxQuoteType: caliber?.fx?.quoteType ?? '',
    fxAsOfSemantics: caliber?.fx?.asOfSemantics ?? '',
    fxAsOfPolicyVersion: caliber?.fx?.asOfPolicyVersion ?? '',
  };
}

/** 封闭集一格的选项：码是送上去的原词，选项上只显中文——码是给系统认的，摆在选项上要人先读一串英文（集外照原样示出，由服务端点名）。 */
export interface ClosedSetOption {
  value: string;
  label: string;
}

function optionsOf(table: Record<string, string>): ClosedSetOption[] {
  return Object.entries(table).map(([value, label]) => ({ value, label }));
}

/** 价格方向三格（domain PriceDirection 的 String() 原词），中文与政策册读面同词。 */
export const priceDirectionOptions: readonly ClosedSetOption[] = optionsOf(commercialDirectionLabels);
/** 方案绑定转换两格（domain PlanBindingConversion）。 */
/**
 * 选中的方案在价卡目录上的方向；目录上没有这一版就答 undefined，由人填。
 * 方案方向本来就是价卡那边对这一版的答复（ADR-0057），照目录行取不是替人推断；让人照抄只会抄错，而抄错时发布照样过。
 */
export function planDirectionOnCard(
  cards: readonly { planId: string; planVersion: string; direction: string }[],
  reference: string,
): string | undefined {
  return cards.find((card) => planReferenceOf(card) === reference)?.direction;
}

export const planBindingConversionOptions: readonly ClosedSetOption[] = optionsOf(planBindingConversionLabels);
/** 税务口径三格（domain TaxDisposition）。 */
export const taxDispositionOptions: readonly ClosedSetOption[] = optionsOf(taxDispositionLabels);

/**
 * 税务分类那一格显不显：只在含税 / 未税时显。**显隐是呈现**——不适用却填了分类照样送上去，由服务端答在这一格。
 * 未选税务口径时也显：操作者先填哪格由他定，服务端点名时这一格得在场。
 */
export function showsTaxClassification(draft: Pick<PricePolicyDraft, 'taxDisposition'>): boolean {
  return draft.taxDisposition !== 'TAX_NOT_APPLICABLE';
}

/**
 * 表单渲染的 JSON 路径（载荷键名原词）。公共半边拿它分「本表单的格」与「未认领的路径」：服务端点名的路径不在这张表里
 * 就单列出来，不静默丢。`pricePolicy.caliber.fx` 是汇率整节的路径（三格各自立得住却仍构造不出时服务端记在节上）。
 * 这张表与 pricePolicyPayloadOf 能产出的键一一对应（外加节级那一条），测试钉着。
 */
export const pricePolicyFieldPaths: readonly string[] = [
  'kind',
  'objectId',
  'version',
  'scope',
  'effectiveStartsAt',
  'effectiveEndsAt',
  'pricePolicy.direction',
  'pricePolicy.pricingPlan',
  'pricePolicy.planDirection',
  'pricePolicy.conversion',
  'pricePolicy.scope',
  'pricePolicy.effectiveStartsAt',
  'pricePolicy.effectiveEndsAt',
  'pricePolicy.caliber.taxDisposition',
  'pricePolicy.caliber.taxClassification',
  'pricePolicy.caliber.fx',
  'pricePolicy.caliber.fx.quoteType',
  'pricePolicy.caliber.fx.asOfSemantics',
  'pricePolicy.caliber.fx.asOfPolicyVersion',
];

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 PricePolicyPublicationForm 的 JSX 逐处抄：`kind` 一处 Problems 挂在版本壳
 * 标题下；税务分类是条件格，隐着时也显自己那条路径的问题（ConditionalField）；汇率节根一处 Problems 挂在三格
 * 下；其余各一 Field（定价方案经 ReferencePicker 也是一 Field）。与上面的认领表由 publication-form-rendered-paths.test.ts
 * 比对——改 JSX 里的 path 要同步改这里。
 */
export const pricePolicyRenderedPaths: readonly string[] = [
  'kind',
  'objectId',
  'version',
  'scope',
  'effectiveStartsAt',
  'effectiveEndsAt',
  'pricePolicy.direction',
  'pricePolicy.pricingPlan',
  'pricePolicy.planDirection',
  'pricePolicy.conversion',
  'pricePolicy.scope',
  'pricePolicy.effectiveStartsAt',
  'pricePolicy.effectiveEndsAt',
  'pricePolicy.caliber.taxDisposition',
  'pricePolicy.caliber.taxClassification',
  'pricePolicy.caliber.fx.quoteType',
  'pricePolicy.caliber.fx.asOfSemantics',
  'pricePolicy.caliber.fx.asOfPolicyVersion',
  'pricePolicy.caliber.fx',
];

/** 汇率三格是否有任一格填了：填了就整节送（缺的由服务端点名），全空即「不声明汇率口径」，整节缺席。 */
export function declaresFx(draft: Pick<PricePolicyDraft, 'fxQuoteType' | 'fxAsOfSemantics' | 'fxAsOfPolicyVersion'>): boolean {
  return draft.fxQuoteType.trim() !== '' || draft.fxAsOfSemantics.trim() !== '' || draft.fxAsOfPolicyVersion.trim() !== '';
}

/**
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。本册其余格全是文本、都编得进载荷类型，只有时刻格是日期
 * 时间控件的墙钟：换不成时刻就组不出那份载荷（票 party-commercial-uiux/10）。这与「必填」「区间先后」不是一回事，
 * 后两样仍送上去让服务端答。
 */
export function pricePolicyLocalProblems(
  draft: PricePolicyDraft,
  timeZone: string = currentDisplayTimeZone(),
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
    ['pricePolicy.effectiveStartsAt', draft.policyEffectiveStartsAt],
    ['pricePolicy.effectiveEndsAt', draft.policyEffectiveEndsAt],
  ] as const) {
    const moment = wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  return problems;
}

/**
 * 草稿 → 产品定义的载荷。可缺的键缺席而不是空串：两个区间上界、税务分类、汇率节——服务端按键在场与否分辨
 * 「没有」，空串会被当成填了空的值送进构造门。封闭集四格照原样送（含空串「未选」，服务端按集合外点名，不代填 NONE）。
 * 隐掉的条件格若草稿里有值**照送**（显隐是呈现不是裁门）。**载荷里没有身份也没有摘要**：租户与录入者由接入渠道的操作者
 * 信封给，摘要只有服务端算。
 */
export function pricePolicyPayloadOf(
  draft: PricePolicyDraft,
  timeZone: string = currentDisplayTimeZone(),
): CommercialPublicationPayload {
  const caliber: PricePolicyCaliberPayload = { taxDisposition: draft.taxDisposition.trim() };
  if (draft.taxClassification.trim() !== '') caliber.taxClassification = draft.taxClassification.trim();
  if (declaresFx(draft)) {
    const fx: FxCaliberPayload = {
      quoteType: draft.fxQuoteType.trim(),
      asOfSemantics: draft.fxAsOfSemantics.trim(),
      asOfPolicyVersion: draft.fxAsOfPolicyVersion.trim(),
    };
    caliber.fx = fx;
  }
  const body: PricePolicyBodyPayload = {
    direction: draft.direction.trim(),
    pricingPlan: draft.pricingPlan.trim(),
    planDirection: draft.planDirection.trim(),
    conversion: draft.conversion.trim(),
    scope: draft.policyScope.trim(),
    effectiveStartsAt: wallMomentOf(draft.policyEffectiveStartsAt, timeZone),
    caliber,
  };
  if (draft.policyEffectiveEndsAt.trim() !== '') body.effectiveEndsAt = wallMomentOf(draft.policyEffectiveEndsAt, timeZone);

  const payload: CommercialPublicationPayload = {
    kind: 'PRICE_RULE',
    objectId: draft.objectId.trim(),
    version: draft.version.trim(),
    scope: draft.scope.trim(),
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
    pricePolicy: body,
  };
  if (draft.effectiveEndsAt.trim() !== '') payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  return payload;
}

/** 「从版本壳带入」：把壳上的适用范围与区间抄进政策正文那三格，其余不动。抄的是文本，仍由服务端逐格判；不是默认。 */
export function withShellCopiedIntoPolicy(draft: PricePolicyDraft): PricePolicyDraft {
  return {
    ...draft,
    policyScope: draft.scope,
    policyEffectiveStartsAt: draft.effectiveStartsAt,
    policyEffectiveEndsAt: draft.effectiveEndsAt,
  };
}
