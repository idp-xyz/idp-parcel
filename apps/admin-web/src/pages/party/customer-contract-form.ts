// 客户合同发布表单的纯逻辑（票 admin-write-faces/10）：草稿形状、草稿 → 载荷、表单认领的 JSON 路径。
// 全部是纯函数，node:test 钉着；组件 ContractFields.tsx 只负责摆。写法照
// pricing/series-form.ts 与 publication-draft-flow.ts。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句；票 10「恰一与『不适用必带依据』由服务端裁」）。
// 二选一控件（行的「按策略做 / 不做」、合同级的「要做 / 不用做」）只决定把哪一格放进载荷；没选、
// 选了没填，照样送上去——答回来的是构造门对那一行 / 那一节的拒绝，不是表单替人补的一句。本册的载荷全是
// 字符串格，本地问题只有时刻格的墙钟换不成时刻——没有那一格可送（customerContractLocalProblems）。
//
// 第三层：合同层交付条件一节（票 admin-write-faces/25，ADR-0133 决定四），纯逻辑在 delivery-condition-section.ts 与产品
// 版本表单共用；一格都没填即整节缺席（这一版没有合同层声明），填了任一格整节送、tightens 两格空着也送由服务端点名。
// 「只能收紧」由服务端写口答，预览看不出、发布那一步才拒——表单不自判。

import {
  deliveryConditionDeclared,
  deliveryConditionDraftFromRecord,
  deliveryConditionFieldPaths,
  deliveryConditionPayloadOf,
  deliveryConditionRenderedPaths,
  emptyDeliveryConditionDraft,
  type DeliveryConditionDraft,
} from './delivery-condition-section';
import { currentDisplayTimeZone } from '../moment';
import type { ControlBindingRecord, CustomerContractRecord, PreAcceptanceControlRecord, SellPriceArrangementRecord } from './api';
import type {
  CommercialPublicationPayload,
  ControlBindingPayload,
  PreAcceptanceControlPayload,
  SellPriceArrangementPayload,
} from './publication-draft-api';
import { wallMomentOf, wallMomentProblem } from './publication-form-shared';

/** 行的二选一：指名一份接受前财务控制策略，或显式不适用并写依据。`''` = 还没选。 */
export type BindingMode = '' | 'policy' | 'inapplicable';

export interface ControlBindingDraft {
  chargeScope: string;
  mode: BindingMode;
  policy: string;
  inapplicabilityBasis: string;
}

/** 合同级「要不要接受前财务控制」（Go `PreAcceptanceControlRequirement` 的 String() 原词）。`''` = 还没选。 */
export type ControlRequirementDraft = '' | 'REQUIRED' | 'NOT_APPLICABLE';

/** 销售价格约定的二选一。`''` = 还没选：这一格不进载荷，发出去的是没有销售价格约定的合同。 */
export type SellPriceMode = '' | 'sources' | 'notPriced';

export interface CustomerContractDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  /**
   * 货主客户账户标识（ADR-0177 决定一）：只进正文，不进壳上的指名引用——账户是参与方身份，不是商业对象。闭包按接单依据上的
   * 客户账户只让这一户的合同参选。签新合同时只在人从那一户过来时带上它，不从别处推；发新版本时照抄上一版的。
   */
  customerAccount: string;
  /**
   * 接单规则包对象标识，可留空（ADR-0376 决定三）：规则包随服务产品选，多产品合同不指名。填了同时进壳上的指名引用与正文，
   * 两处必须相等由服务端核（ErrRulePackageReferenceMismatch）；留空两处都不进载荷。
   */
  rulePackage: string;
  bindings: ControlBindingDraft[];
  /** 合同限不限产品。不限时下面那一组不进载荷，人勾过的留着，改回来不用重勾。 */
  productsLimited: boolean;
  serviceProducts: string[];
  controlRequirement: ControlRequirementDraft;
  controlNotApplicableBasis: string;
  /** 合同层交付条件一节（票 25）；一格都没填即整节不进载荷。 */
  deliveryConditions: DeliveryConditionDraft;
  /** 销售价格来源，按录入的顺序。只在 sellPriceMode 为 sources 时送。 */
  sellPriceSources: string[];
  sellPriceMode: SellPriceMode;
  /** 显式不计销售价的依据。只在 sellPriceMode 为 notPriced 时送。 */
  noSellPriceBasis: string;
}

/** 第三层在载荷里的根：这一节的各格路径都挂在它下面。 */
export const customerContractDeliveryConditionsPath = 'customerContract.deliveryConditions';

export function emptyBindingDraft(): ControlBindingDraft {
  return { chargeScope: '', mode: '', policy: '', inapplicabilityBasis: '' };
}

export function emptyCustomerContractDraft(): CustomerContractDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    customerAccount: '',
    rulePackage: '',
    bindings: [emptyBindingDraft()],
    productsLimited: false,
    serviceProducts: [],
    controlRequirement: '',
    controlNotApplicableBasis: '',
    deliveryConditions: emptyDeliveryConditionDraft(),
    sellPriceSources: [''],
    sellPriceMode: '',
    noSellPriceBasis: '',
  };
}

// 约定行还原：模式由记录上在场的是哪一格决定，与 bindingPayloadOf 反着对应。记录上恰在场一格才选模式；两格都缺或
// 两格都在（响应不合「恰一」）就不替人挑，留「未选」，只抄费用范围——抄了任一格的值而模式未选，那个值在页面上看不见，
// 人也就看不出它为何没送。
function bindingDraftFromRecord(binding: ControlBindingRecord): ControlBindingDraft {
  const row: ControlBindingDraft = { ...emptyBindingDraft(), chargeScope: binding.chargeScope };
  if (binding.policyId !== undefined && binding.inapplicabilityBasis === undefined) {
    return { ...row, mode: 'policy', policy: binding.policyId };
  }
  if (binding.inapplicabilityBasis !== undefined && binding.policyId === undefined) {
    return { ...row, mode: 'inapplicable', inapplicabilityBasis: binding.inapplicabilityBasis };
  }
  return row;
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一份合同，对象标识与版本信息里的适用范围照抄；正文只在记录
 * 登记过正文时才抄——客户账户、接单规则包与按费用范围的约定行；合同层交付条件与正文各自可缺，不看 `contentRegistered`，键在场
 * 就还原。合同级「要不要接受前财务控制」的声明不在合同目录行上（它在接受前财务控制册，按合同版本另记），由页面找出那一条递进来；
 * 没找到就留空由人选。版本号与生效区间一律留空（抄上一版的区间会让新旧两版重叠、解析时答「适用冲突」）。
 * 上一版登了正文而没有约定行，是它说了「没有约定」，照抄成零行；没登正文时照空草稿预开一行等人填，那一行不填就送，服务端会
 * 点名它，不会悄悄发出去。
 */
export function customerContractDraftFromRecord(
  record: CustomerContractRecord,
  control?: PreAcceptanceControlRecord,
): CustomerContractDraft {
  const base = emptyCustomerContractDraft();
  const shell = {
    ...base,
    objectId: record.objectId,
    scope: record.scope,
    deliveryConditions: deliveryConditionDraftFromRecord(record.deliveryConditions),
    ...sellPriceDraftFromRecord(record.sellPriceArrangement),
    ...controlDraftFromRecord(control),
  };
  if (!record.contentRegistered) return shell;
  return {
    ...shell,
    customerAccount: record.customerAccountId ?? '',
    rulePackage: record.rulePackageId ?? '',
    bindings: record.bindings.map(bindingDraftFromRecord),
    productsLimited: (record.serviceProductIds?.length ?? 0) > 0,
    serviceProducts: record.serviceProductIds ?? [],
  };
}

function controlDraftFromRecord(
  control: PreAcceptanceControlRecord | undefined,
): Pick<CustomerContractDraft, 'controlRequirement' | 'controlNotApplicableBasis'> {
  if (control?.requirement === 'REQUIRED') return { controlRequirement: 'REQUIRED', controlNotApplicableBasis: '' };
  if (control?.requirement === 'NOT_APPLICABLE') {
    return { controlRequirement: 'NOT_APPLICABLE', controlNotApplicableBasis: control.notApplicableBasis ?? '' };
  }
  return { controlRequirement: '', controlNotApplicableBasis: '' };
}

/**
 * 按费用范围的约定表这一版用不用得上。整份合同说了不做接受前财务控制，结算读到那一句就不再看约定表，所以那时表单不摆它、载荷
 * 不带它——带上去只是一段没有人读的约定，空着的那一行还会被服务端退回来。还没选时照摆。
 */
export function controlBindingsApply(draft: CustomerContractDraft): boolean {
  return draft.controlRequirement !== 'NOT_APPLICABLE';
}

// 一行只送被选的那一格：另一格是操作者切换模式前留下的旧值，送上去会让领域门拒一个页面上看不见的东西。
// 没选模式的行两格都不送——那一行的拒绝由服务端点名 bindings[i]。
function bindingPayloadOf(binding: ControlBindingDraft): ControlBindingPayload {
  const row: ControlBindingPayload = { chargeScope: binding.chargeScope };
  if (binding.mode === 'policy' && binding.policy !== '') row.policy = binding.policy;
  if (binding.mode === 'inapplicable' && binding.inapplicabilityBasis !== '') {
    row.inapplicabilityBasis = binding.inapplicabilityBasis;
  }
  return row;
}

// 合同级声明一节永远在场：没选要求就送空要求——「本版不作合同级声明」在受控批文里是合法的缺键，但在运营
// 主路径上它不是表单可以替人默认的一格，让服务端答「集合外的控制要求」把选择交回操作者。依据只随
// `不适用`送，理由同上面行的那一格。
function controlPayloadOf(draft: CustomerContractDraft): PreAcceptanceControlPayload {
  const control: PreAcceptanceControlPayload = { requirement: draft.controlRequirement };
  if (draft.controlRequirement === 'NOT_APPLICABLE' && draft.controlNotApplicableBasis !== '') {
    control.notApplicableBasis = draft.controlNotApplicableBasis;
  }
  return control;
}

/**
 * 草稿 → 载荷。可缺的格留空即不进载荷（Go 侧 omitempty 同义）；时刻格是日期时间控件交出的本地墙钟，按显示时区
 * 换成 UTC（wallMomentOf）。载荷里没有身份也没有摘要。
 */
export function payloadOf(
  draft: CustomerContractDraft,
  timeZone: string = currentDisplayTimeZone(),
): CommercialPublicationPayload {
  const payload: CommercialPublicationPayload = {
    kind: 'CUSTOMER_CONTRACT',
    objectId: draft.objectId,
    version: draft.version,
    scope: draft.scope,
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
    customerContract: {
      contractContent: { customerAccount: draft.customerAccount },
      preAcceptanceControl: controlPayloadOf(draft),
    },
  };
  if (draft.effectiveEndsAt.trim() !== '') payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  if (draft.rulePackage !== '') {
    payload.references = { ACCEPTANCE_RULE_PACKAGE: draft.rulePackage };
    payload.customerContract!.contractContent.rulePackage = draft.rulePackage;
  }
  if (controlBindingsApply(draft) && draft.bindings.length > 0) {
    payload.customerContract!.contractContent.bindings = draft.bindings.map(bindingPayloadOf);
  }
  if (draft.productsLimited) payload.customerContract!.contractContent.serviceProducts = draft.serviceProducts;
  if (deliveryConditionDeclared(draft.deliveryConditions, 'contract')) {
    payload.customerContract!.deliveryConditions = deliveryConditionPayloadOf(draft.deliveryConditions, 'contract');
  }
  const arrangement = sellPricePayloadOf(draft);
  if (arrangement) payload.customerContract!.sellPriceArrangement = arrangement;
  return payload;
}

/**
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。**只有时刻格**：墙钟换不成时刻就没有那一格可送，这不是
 * 校验——空着照送，由服务端点名。
 */
export function customerContractLocalProblems(
  draft: CustomerContractDraft,
  timeZone: string = currentDisplayTimeZone(),
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
  ] as const) {
    const moment = wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  return problems;
}

function bindingPaths(draft: CustomerContractDraft): string[] {
  return draft.bindings.flatMap((_, index) => {
    const row = `customerContract.contractContent.bindings[${index}]`;
    return [row, `${row}.chargeScope`, `${row}.policy`, `${row}.inapplicabilityBasis`];
  });
}

export const contractProductsPath = 'customerContract.contractContent.serviceProducts';

/** 可用产品是一组勾选，服务端点名其中某一个时也显在这一组下面。 */
const productPaths = (draft: CustomerContractDraft): string[] => [contractProductsPath, ...(draft.productsLimited ? draft.serviceProducts.map((_, index) => `${contractProductsPath}[${index}]`) : [])];

const shellPaths = ['objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt'] as const;

/**
 * 表单渲染了哪几条 JSON 路径（流程组件把服务端点名的其余路径单独列出）。约定行按行数长：服务端对整行
 * （恰一）与行里每一格都可能点名。壳上的规则包引用与正文里的规则包在页面上是同一格。
 */
export function customerContractFieldPaths(draft: CustomerContractDraft): string[] {
  const paths: string[] = [
    ...shellPaths,
    'references.ACCEPTANCE_RULE_PACKAGE',
    'customerContract.contractContent',
    'customerContract.contractContent.customerAccount',
    'customerContract.contractContent.rulePackage',
    'customerContract.preAcceptanceControl.requirement',
    'customerContract.preAcceptanceControl.notApplicableBasis',
    ...productPaths(draft),
  ];
  if (controlBindingsApply(draft)) paths.push(...bindingPaths(draft));
  paths.push(...deliveryConditionFieldPaths(customerContractDeliveryConditionsPath, draft.deliveryConditions, 'contract'));
  paths.push(...sellPriceFieldPaths(draft));
  return paths;
}

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 RuleSheet 与 ContractFields 的 JSX 逐处抄：外面五格在 RuleSheet；规则包
 * 一格连带壳上引用与正文根（contractBook.alias）；合同级声明的「要不要做」一格；约定表只在用得上时摆（controlBindingsApply），每条
 * 约定行显行本身，费用一格，「控制策略 / 为什么不做」两格只显一格——没摆出来的那几格，问题由表单底部代显；交付条件一节照
 * DeliveryConditionFields 的 JSX。与上面的认领表由
 * publication-form-rendered-paths.test.ts 比对。
 */
export function customerContractRenderedPaths(draft: CustomerContractDraft): string[] {
  const paths: string[] = [
    ...shellPaths,
    'customerContract.contractContent.customerAccount',
    'customerContract.contractContent.rulePackage',
    'references.ACCEPTANCE_RULE_PACKAGE',
    'customerContract.contractContent',
    'customerContract.preAcceptanceControl.requirement',
    'customerContract.preAcceptanceControl.notApplicableBasis',
    ...productPaths(draft),
  ];
  if (controlBindingsApply(draft)) paths.push(...bindingPaths(draft));
  paths.push(...deliveryConditionRenderedPaths(customerContractDeliveryConditionsPath, draft.deliveryConditions, 'contract'));
  paths.push(...sellPriceRenderedPaths(draft));
  return paths;
}

/** 合同能用哪些产品的一句。没写就是不限，不写成空白，免得读成漏登。 */
export function contractProductsText(products: readonly string[] | undefined, nameOf: (id: string) => string): string {
  return products?.length ? products.map(nameOf).join('、') : '不限产品';
}

export const noSellPriceArrangementNote = '合同上没写，按结算账户上登记的计价范围取价';

/** 详情上一个来源旁边的那句。cards 还没读到是另一句，不把没读到写成没有卡。 */
export function sellPriceScopeMark(cards: number | undefined): string {
  if (cards === undefined) return '在用的卡还没读到';
  if (cards <= 0) return '没有在用的卡';
  if (cards === 1) return '有在用的卡';
  return `有 ${cards} 张在用的卡`;
}

/** 详情与批准页用的一句。键缺席不是空列表。此刻有没有在用的卡不在这里判：价卡目录按页、按包含匹配，对不上一个范围名。 */
export function sellPriceArrangementText(arrangement: SellPriceArrangementRecord | SellPriceArrangementPayload | undefined): string {
  if (!arrangement) return noSellPriceArrangementNote;
  if (arrangement.noSellPriceBasis) return `不向客户计价（依据：${arrangement.noSellPriceBasis}）`;
  const sources = arrangement.sources ?? [];
  if (sources.length === 0) return '按价卡计价，还没有填计价范围';
  return sources.map((source, index) => `${index + 1}. ${source.pricingScope}`).join('；');
}

function sellPriceDraftFromRecord(arrangement: SellPriceArrangementRecord | undefined): Pick<CustomerContractDraft, 'sellPriceMode' | 'sellPriceSources' | 'noSellPriceBasis'> {
  if (!arrangement) return { sellPriceMode: '', sellPriceSources: [''], noSellPriceBasis: '' };
  if (arrangement.noSellPriceBasis) {
    return { sellPriceMode: 'notPriced', sellPriceSources: [''], noSellPriceBasis: arrangement.noSellPriceBasis };
  }
  return {
    sellPriceMode: 'sources',
    sellPriceSources: arrangement.sources.length > 0 ? arrangement.sources.map((source) => source.pricingScope) : [''],
    noSellPriceBasis: '',
  };
}

function sellPricePayloadOf(draft: CustomerContractDraft): SellPriceArrangementPayload | undefined {
  if (draft.sellPriceMode === 'sources') {
    return { sources: draft.sellPriceSources.map((pricingScope) => ({ pricingScope })) };
  }
  if (draft.sellPriceMode === 'notPriced') return { noSellPriceBasis: draft.noSellPriceBasis };
  return undefined;
}

export function moveSellPriceSource(sources: readonly string[], index: number, delta: -1 | 1): string[] {
  const next = index + delta;
  if (index < 0 || next < 0 || index >= sources.length || next >= sources.length) return [...sources];
  const copy = [...sources];
  const [moved] = copy.splice(index, 1);
  copy.splice(next, 0, moved!);
  return copy;
}

function sellPriceFieldPaths(draft: CustomerContractDraft): string[] {
  const root = 'customerContract.sellPriceArrangement';
  const paths = [root, `${root}.noSellPriceBasis`];
  draft.sellPriceSources.forEach((_, index) => paths.push(`${root}.sources[${index}].pricingScope`));
  return paths;
}

function sellPriceRenderedPaths(draft: CustomerContractDraft): string[] {
  return sellPriceFieldPaths(draft);
}
