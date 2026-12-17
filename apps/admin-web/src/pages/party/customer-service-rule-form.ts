// 客户服务规则逐字段表单的纯逻辑（票 admin-write-faces/18；ADR-0101 决定八逐册裁形：逐字段表单，适用对象二选一控件 +
// 父行两格 + 三张子表可加行，期限种类与按什么价值赔的下拉由服务端词表读口供）。草稿形状、草稿 → 载荷、表单认领的 JSON 路径、
// 整数格与金额格的本地问题、词表取集、三张表的行增删改。全部是纯函数，node:test 钉着；组件只负责摆，五步由公共半边
// PublicationDraftFlow 走。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。空字段、种类在不在集内、引用在不在册一律送上去让
// 服务端答——预览口逐格 problems 回来挂到对应格旁；适用对象恰一、几张表合起来至少一行、每一种期限与每一种索赔类型
// 至多一行都是服务端的门（前者判成 applicability 一格问题，后两条由构造门在预览上答成成因）。本地只拦根本组不出载荷
// 的格，不算裁：时长格填了编不进 JSON 整数的文本（判据同 pre-acceptance-financial-control-policy-form 的顺序格），
// 时刻格的墙钟换不成时刻，百分数与金额换不成万分比与最小币单位。
//
// 本册特有的一句：起算事件、日历、索赔类型与材料在载荷里都是引用串（解释权在 visibility-exception），候选从哪里来、一行怎么念在
// claim-deadline-terms.ts；系统算不算得出由服务端答，本文件不替它判。

import { currentDisplayTimeZone } from '../moment';
import type { CustomerServiceRuleRecord } from './api';
import {
  amountInputOf,
  amountMinorOf,
  amountTextProblem,
  basisPointsOf,
  noGoodsValue,
  percentProblem,
  type CompensationTermsView,
  type ScaleOf,
} from './claim-compensation-terms';
import { firstClaimKind, lossClaimKind, naturalDaysZoneOf, startEventDirectoryOf, type ClaimDeadlineTerms } from './claim-deadline-terms';
import { linesOf } from './picked-lines';
import { integerOf, integerProblem, wallMomentOf, wallMomentProblem } from './publication-form-shared';
import type {
  ClaimCompensationRulePayload,
  ClaimDeadlineRulePayload,
  CommercialPublicationPayload,
  CustomerServiceRuleBodyPayload,
  MinimumMaterialsRulePayload,
  VocabularySetRecord,
} from './publication-draft-api';

/**
 * 适用对象二选一控件的取值，存的是载荷键名原词；空串即未选。恰一在场由服务端裁（票 18「选形与理由」），控件只让
 * 操作者一次只能说一种——那是呈现，不是裁门：两格都填在这个控件上根本表达不出来，服务端那一格问题留给 JSON 镜像口。
 */
export type ServiceRuleAppliesTo = '' | 'serviceProduct' | 'customerContract';

/** 一行索赔期限的草稿，各格全是文本：期限种类的码（空即未选）、索赔类型（空即管全部类型）、两个引用串、一个整数文本。 */
export interface ClaimDeadlineDraft {
  kind: string;
  claimKind: string;
  startEvent: string;
  days: string;
  calendar: string;
}

/** 一行最低材料的草稿：索赔类型引用串，加多行文本的材料清单——一行一项。 */
export interface MinimumMaterialsDraft {
  claimKind: string;
  materials: string;
}

/** 一行赔付规则的草稿：索赔类型（空即管全部类型）、按什么价值赔，比例与退运费填百分数，三格金额填主单位。 */
export interface ClaimCompensationDraft {
  claimKind: string;
  basis: string;
  ratio: string;
  currency: string;
  deductible: string;
  parcelCap: string;
  kilogramCap: string;
  freightRefund: string;
}

/**
 * 草稿：版本壳五格 + 适用对象（控件取值 + 标识）+ 父行两格 + 三张子表。壳上的范围与区间是**版本**的（登记册逐列比对
 * 的项）；`ruleScope` 是正文自己的适用范围（0023 父行一格，CONTEXT「必须按服务产品和客户合同明确适用范围」）——两处
 * 各是各的格，表单不替操作者把一格抄进另一格。
 */
export interface ServiceRuleDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  appliesTo: ServiceRuleAppliesTo;
  appliesToId: string;
  responsible: string;
  ruleScope: string;
  claimDeadlines: ClaimDeadlineDraft[];
  minimumMaterials: MinimumMaterialsDraft[];
  claimCompensations: ClaimCompensationDraft[];
}

export function emptyClaimDeadlineDraft(): ClaimDeadlineDraft {
  return { kind: '', claimKind: '', startEvent: '', days: '', calendar: '' };
}

export function emptyMinimumMaterialsDraft(): MinimumMaterialsDraft {
  return { claimKind: '', materials: '' };
}

export function emptyClaimCompensationDraft(): ClaimCompensationDraft {
  return { claimKind: '', basis: '', ratio: '', currency: '', deductible: '', parcelCap: '', kilogramCap: '', freightRefund: '' };
}

/**
 * 一张子表零行时那一句提示。无行读作什么看适用对象（ADR-0176 决定二）：挂服务产品的那一版无行，索赔那一维答未登记；
 * 挂客户合同的那一版无行即继承同范围产品版的那一行，产品版也没有才答未登记。未选适用对象时两种都可能，照实说两种。
 * 几张表合起来至少一行由服务端答，这里只说一张表空着意味着什么，不拦。
 */
export function serviceRuleEmptyTableNote(appliesTo: ServiceRuleAppliesTo): string {
  const meaning =
    appliesTo === 'serviceProduct'
      ? '挂服务产品的这一版没有行，索赔时这一项按未登记处理。'
      : appliesTo === 'customerContract'
        ? '挂客户合同的这一版没有行即继承：索赔时取同一范围挂服务产品那一版的同一行，产品版也没有才按未登记处理。'
        : '挂服务产品时没有行即未登记；挂客户合同时没有行即继承同一范围产品版的同一行。';
  return `还没有行。${meaning}期限、材料、赔付三张表里有一张有内容就行。`;
}

/**
 * 挂客户合同时的「只收紧」提示（ADR-0176 决定三）：合同版的行只能是继承（无行）或收紧（有行且更严）；没有显式空行，
 * 删减表达不了。表单与服务端都不比对合同版与产品版孰严——底座读时才选，起算事件或日历不同的两行也比不出严宽——收紧是
 * 商务纪律，由发布人负责。挂产品或未选时没有底座可言，不显。
 *
 * 赔付规则不在只收紧之列：它是谈成的价码，合同上赔得比产品多或少都是常事，有行就整行照合同的。
 */
export function serviceRuleTightenOnlyNote(appliesTo: ServiceRuleAppliesTo): string | null {
  if (appliesTo !== 'customerContract') return null;
  return '合同版只写与产品版不同的行。期限与材料只收紧：期限更严、材料要求更严；没有「删去某一行」的写法，空着就是继承产品版那一行，系统不比对两版孰严，放宽与否由发布人负责。赔付规则照合同谈成的写，可以比产品版多赔也可以少赔；产品版给某种索赔单列过一行的，合同版也要给它单列，写一行全部类型盖不住它。';
}

/**
 * 空草稿：适用对象未选，几张表零行。与 pre-acceptance-financial-control-policy-form 预开一行空行不同：那一册的表至少要
 * 一项，预开的是可填的格；这里几张表各自都可以是空的（无行是正文说出的真话，读法见 serviceRuleEmptyTableNote），预开
 * 一行就替操作者预设了「这张表有内容」，要表达空表还得先删行。
 */
export function emptyServiceRuleDraft(): ServiceRuleDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    appliesTo: '',
    appliesToId: '',
    responsible: '',
    ruleScope: '',
    claimDeadlines: [],
    minimumMaterials: [],
    claimCompensations: [],
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一个规则对象，版本适用范围，以及正文（适用对象、责任方、
 * 正文适用范围、三张子表）照抄；版本号与版本的生效区间一律留空——版本号要人起，抄上一版的区间会让新旧两版区间重叠、
 * 解析时答「适用冲突」。
 *
 * 正文是否在册只认 `contentRegistered`：为假时目录行没有正文，只还原壳那几格，适用对象留作未选、几张表零行。适用对象
 * 只在记录上服务产品与客户合同恰一在场时还原，控件取值只看在场的那一键、不从标识的形状去猜；两键皆无或皆有是响应
 * 不合契约，不替人挑，留作未选。材料清单草稿是一行一项的多行文本，记录上的材料各是一条引用，按行拼回即可靠地拆回同
 * 一组。几张表在记录上一律在场，无行（空数组）还原成零行，不预开空行。赔付规则的比例与金额还原成人填的百分数与主单位金额。
 */
export function customerServiceRuleDraftFromRecord(record: CustomerServiceRuleRecord, scaleOf?: ScaleOf): ServiceRuleDraft {
  const draft: ServiceRuleDraft = {
    ...emptyServiceRuleDraft(),
    objectId: record.objectId,
    scope: record.scope,
  };
  const content = record.contentRegistered ? record.content : undefined;
  if (content === undefined) return draft;
  const product = content.serviceProduct ?? '';
  const contract = content.customerContract ?? '';
  if (product !== '' && contract === '') {
    draft.appliesTo = 'serviceProduct';
    draft.appliesToId = product;
  } else if (contract !== '' && product === '') {
    draft.appliesTo = 'customerContract';
    draft.appliesToId = contract;
  }
  draft.responsible = content.responsibleParty;
  draft.ruleScope = content.scope;
  draft.claimDeadlines = content.claimDeadlines.map((row) => ({
    kind: row.kind,
    claimKind: row.claimKind ?? '',
    startEvent: row.startEvent,
    days: String(row.durationDays),
    calendar: row.calendar,
  }));
  draft.minimumMaterials = content.minimumMaterials.map((row) => ({
    claimKind: row.claimKind,
    materials: row.materials.join('\n'),
  }));
  draft.claimCompensations = content.claimCompensations.map((row) => ({
    claimKind: row.claimKind ?? '',
    basis: row.basis,
    ratio: row.ratioBasisPoints ? String(row.ratioBasisPoints / 100) : '',
    currency: row.currency ?? '',
    deductible: amountInputOf(row.deductibleMinor, row.currency, scaleOf),
    parcelCap: amountInputOf(row.parcelCapMinor, row.currency, scaleOf),
    kilogramCap: amountInputOf(row.kilogramCapMinor, row.currency, scaleOf),
    freightRefund: row.freightRefundBasisPoints ? String(row.freightRefundBasisPoints / 100) : '',
  }));
  return draft;
}

const bodyPath = 'customerServiceRule';
const deadlineRowPath = (index: number) => `${bodyPath}.claimDeadlines[${index}]`;
const materialsRowPath = (index: number) => `${bodyPath}.minimumMaterials[${index}]`;
const compensationRowPath = (index: number) => `${bodyPath}.claimCompensations[${index}]`;

/** 这一行摆不摆货值那几格：选了按什么价值赔才有比例、免赔与上限可言，不赔货值的行只剩退运费。 */
export function compensationRowCoversGoods(row: Pick<ClaimCompensationDraft, 'basis'>): boolean {
  return row.basis !== '' && row.basis !== noGoodsValue;
}

const goodsTermKeys = ['ratioBasisPoints', 'currency', 'deductibleMinor', 'parcelCapMinor', 'kilogramCapMinor'] as const;

function compensationRowPaths(row: ClaimCompensationDraft, index: number): string[] {
  const path = compensationRowPath(index);
  const goods = compensationRowCoversGoods(row) ? goodsTermKeys.map((key) => `${path}.${key}`) : [];
  return [path, `${path}.claimKind`, `${path}.basis`, ...goods, `${path}.freightRefundBasisPoints`];
}

/** 这一行摆不摆「索赔类型」一格：只有首次索赔期限分类型；别的种类带着一个类型时也摆出来，好让人看见并去掉。 */
export function deadlineRowNamesClaimKind(row: Pick<ClaimDeadlineDraft, 'kind' | 'claimKind'>): boolean {
  return row.kind === firstClaimKind || row.claimKind !== '';
}

/** 壳上指名引用的键：与正文里的适用对象是同一个值（判据同 customer-contract-form 的规则包一格）。 */
const shellReferenceKeyOf: Record<Exclude<ServiceRuleAppliesTo, ''>, 'SERVICE_PRODUCT' | 'CUSTOMER_CONTRACT'> = {
  serviceProduct: 'SERVICE_PRODUCT',
  customerContract: 'CUSTOMER_CONTRACT',
};

/**
 * 表单渲染的 JSON 路径（载荷键名原词），随控件取值与行数走。公共半边拿它分「本表单的格」与「未认领的路径」：服务端
 * 点名的路径不在这张表里就单列出来，不静默丢。适用对象一格同时认领正文那一键与壳上那条引用（页面上是同一格）；
 * `applicability` 是服务端对「两键恰一」的合成路径，载荷里没有这个键，也认领——那条问题要显在适用对象格旁。子表按行
 * 展开，材料按项展开；行本身（claimDeadlines[i] / minimumMaterials[i]）也认领——各格立得住而行拼不成时服务端点名整行。
 */
export function serviceRuleFieldPaths(draft: ServiceRuleDraft): string[] {
  const paths = ['objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt', `${bodyPath}.applicability`];
  if (draft.appliesTo !== '') {
    paths.push(`references.${shellReferenceKeyOf[draft.appliesTo]}`, `${bodyPath}.${draft.appliesTo}`);
  }
  paths.push(`${bodyPath}.responsible`, `${bodyPath}.scope`);
  draft.claimDeadlines.forEach((item, index) => {
    const row = deadlineRowPath(index);
    paths.push(row, `${row}.kind`);
    if (deadlineRowNamesClaimKind(item)) paths.push(`${row}.claimKind`);
    paths.push(`${row}.startEvent`, `${row}.days`, `${row}.calendar`);
  });
  // 材料清单只认领到项（materials[j]），不认领 `materials` 这一键本身：服务端对整张清单（空、重复）的话记在行上，
  // 对某一项的话记在那一项上，没有一条会落在键本身。
  draft.minimumMaterials.forEach((row, index) => {
    const path = materialsRowPath(index);
    paths.push(path, `${path}.claimKind`);
    linesOf(row.materials).forEach((_, item) => paths.push(`${path}.materials[${item}]`));
  });
  draft.claimCompensations.forEach((row, index) => paths.push(...compensationRowPaths(row, index)));
  return paths;
}

/**
 * 组件里显 Problems 的路径表（票 22 判据 3），按 CustomerServiceRulePublicationForm 的 JSX 逐处抄：壳五格与正文四格各一
 * Field；选定适用对象后，壳上引用 `references.<键>` 的问题带前缀显在对象标识格下；期限行与材料行各自显行本身，行里各格
 * 一 Field，材料清单某一项（materials[j]）的问题点名那一种材料、汇到勾选框下；赔付行照 ClaimCompensationRow 的 JSX。与上面的认领表由
 * publication-form-rendered-paths.test.ts 比对——改 JSX 里的 path 要同步改这里。
 */
export function serviceRuleRenderedPaths(draft: ServiceRuleDraft): string[] {
  const paths = ['objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt', `${bodyPath}.applicability`];
  if (draft.appliesTo !== '') {
    paths.push(`${bodyPath}.${draft.appliesTo}`, `references.${shellReferenceKeyOf[draft.appliesTo]}`);
  }
  paths.push(`${bodyPath}.responsible`, `${bodyPath}.scope`);
  draft.claimDeadlines.forEach((item, index) => {
    const row = deadlineRowPath(index);
    paths.push(row, `${row}.kind`);
    if (deadlineRowNamesClaimKind(item)) paths.push(`${row}.claimKind`);
    paths.push(`${row}.startEvent`, `${row}.days`, `${row}.calendar`);
  });
  draft.minimumMaterials.forEach((row, index) => {
    const path = materialsRowPath(index);
    paths.push(path, `${path}.claimKind`);
    linesOf(row.materials).forEach((_, item) => paths.push(`${path}.materials[${item}]`));
  });
  draft.claimCompensations.forEach((row, index) => paths.push(...compensationRowPaths(row, index)));
  return paths;
}

/**
 * 本地编不进 JSON 类型的格，按 JSON 路径归组；空对象即可送预览。**只有版本信息的时刻格、各行的时长一格与赔付行的百分数和金额**——
 * 这不是校验，是组不出载荷：时刻空着照送、时长零与负数照发，让服务端点名、说「须为正整数天」。
 */
export function serviceRuleLocalProblems(
  draft: ServiceRuleDraft,
  timeZone: string = currentDisplayTimeZone(),
  scaleOf?: ScaleOf,
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
  ] as const) {
    const moment = wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  draft.claimDeadlines.forEach((row, index) => {
    const problem = integerProblem(row.days);
    if (problem !== null) problems[`${deadlineRowPath(index)}.days`] = [problem];
  });
  draft.claimCompensations.forEach((row, index) => {
    const path = compensationRowPath(index);
    const found: [string, string | null][] = [['freightRefundBasisPoints', percentProblem(row.freightRefund)]];
    if (compensationRowCoversGoods(row)) {
      found.push(
        ['ratioBasisPoints', percentProblem(row.ratio)],
        ['deductibleMinor', amountTextProblem(row.deductible, row.currency, scaleOf)],
        ['parcelCapMinor', amountTextProblem(row.parcelCap, row.currency, scaleOf)],
        ['kilogramCapMinor', amountTextProblem(row.kilogramCap, row.currency, scaleOf)],
      );
    }
    for (const [key, problem] of found) if (problem !== null) problems[`${path}.${key}`] = [problem];
  });
  return problems;
}

/**
 * 草稿 → 产品定义的载荷。可缺的上界缺席而不是空串：服务端按键在场与否分辨「没有上界」；时刻格是日期时间控件交出的
 * 本地墙钟，按显示时区换成 UTC（wallMomentOf）。适用对象按控件取值只送两键之一（未选两键皆缺席），同一个标识同时
 * 进壳上的指名引用——标识留空时壳上不带一个空引用，正文那一键照送空串让服务端点名。码与引用原样送（只去首尾
 * 空白）：集内不集内由服务端答，改大小写或查表就是本地在裁。行序原样送、不按种类重排——文档按种类序与索赔类型序
 * 归一是服务端规范化的事。期限与材料零行仍送 `[]`，赔付规则零行不送这一键（理由见载荷类型）：「几张表合起来至少一行」由构造门答。**载荷里没有身份也没有摘要**：
 * 租户与录入者由接入渠道的操作者信封给，摘要只有服务端算。
 */
export function serviceRulePayloadOf(
  draft: ServiceRuleDraft,
  timeZone: string = currentDisplayTimeZone(),
  scaleOf?: ScaleOf,
): CommercialPublicationPayload {
  const body: CustomerServiceRuleBodyPayload = {
    responsible: draft.responsible.trim(),
    scope: draft.ruleScope.trim(),
    claimDeadlines: draft.claimDeadlines.map((row) => {
      const item: ClaimDeadlineRulePayload = {
        kind: row.kind.trim(),
        startEvent: row.startEvent.trim(),
        calendar: row.calendar.trim(),
      };
      const claimKind = row.claimKind.trim();
      if (claimKind !== '') item.claimKind = claimKind;
      const days = integerOf(row.days);
      if (days !== undefined) item.days = days;
      return item;
    }),
    minimumMaterials: draft.minimumMaterials.map((row) => {
      const item: MinimumMaterialsRulePayload = {
        claimKind: row.claimKind.trim(),
        materials: linesOf(row.materials),
      };
      return item;
    }),
  };
  if (draft.claimCompensations.length > 0) {
    body.claimCompensations = draft.claimCompensations.map((row) => claimCompensationPayloadOf(row, scaleOf));
  }
  const payload: CommercialPublicationPayload = {
    kind: 'CUSTOMER_SERVICE_RULE',
    objectId: draft.objectId.trim(),
    version: draft.version.trim(),
    scope: draft.scope.trim(),
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
  };
  if (draft.effectiveEndsAt.trim() !== '') {
    payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  }
  if (draft.appliesTo !== '') {
    const target = draft.appliesToId.trim();
    body[draft.appliesTo] = target;
    if (target !== '') payload.references = { [shellReferenceKeyOf[draft.appliesTo]]: target };
  }
  payload.customerServiceRule = body;
  return payload;
}

/** 一行赔付草稿 → 载荷：没填的格不送；不赔货值的行不带货值那几格，草稿里留着的旧值不跟着出去。 */
export function claimCompensationPayloadOf(row: ClaimCompensationDraft, scaleOf?: ScaleOf): ClaimCompensationRulePayload {
  const item: ClaimCompensationRulePayload = { basis: row.basis.trim() };
  const put = <Key extends keyof ClaimCompensationRulePayload>(key: Key, value: ClaimCompensationRulePayload[Key] | '') => {
    if (value !== undefined && value !== '') item[key] = value;
  };
  put('claimKind', row.claimKind.trim());
  if (compensationRowCoversGoods(row)) {
    put('ratioBasisPoints', basisPointsOf(row.ratio));
    put('currency', row.currency.trim());
    put('deductibleMinor', amountMinorOf(row.deductible, row.currency, scaleOf));
    put('parcelCapMinor', amountMinorOf(row.parcelCap, row.currency, scaleOf));
    put('kilogramCapMinor', amountMinorOf(row.kilogramCap, row.currency, scaleOf));
  }
  put('freightRefundBasisPoints', basisPointsOf(row.freightRefund));
  return item;
}

/** 一行赔付草稿的说法，给例子用；还没选按什么赔时没有例子可举。 */
export function claimCompensationTermsOf(row: ClaimCompensationDraft, scaleOf?: ScaleOf): CompensationTermsView {
  return claimCompensationPayloadOf(row, scaleOf);
}

/**
 * 从词表答复里按名取一集的码（票 20：集合名就是载荷里那格的键名——本册有 `kind` 与 `basis` 两集）。没有那一集交回 null——
 * 本文件不内置 FIRST_CLAIM / MATERIAL_SUPPLEMENT / CONCLUSION_REVIEW 作回退，表单据 null 显占位；空数组是「有这一集
 * 但服务端今天没给码」，与缺席分开。
 */
export function serviceRuleCodesOf(sets: readonly VocabularySetRecord[], name: string): string[] | null {
  const set = sets.find((candidate) => candidate.name === name);
  return set ? [...set.codes] : null;
}

/** 一行草稿的说法，给 claim-deadline-terms 的例子与提示用。 */
export function claimDeadlineTermsOf(row: ClaimDeadlineDraft): ClaimDeadlineTerms {
  return { kind: row.kind, claimKind: row.claimKind.trim(), startEvent: row.startEvent, days: integerOf(row.days), calendar: row.calendar };
}

/** 新的一行照上一行的时区：一份规则里各条期限按不同时区数天是少见的事，要不同再改。上一行的日历系统算不了就不抄。 */
export function withClaimDeadlineRowAdded(draft: ServiceRuleDraft): ServiceRuleDraft {
  const last = draft.claimDeadlines[draft.claimDeadlines.length - 1];
  const calendar = last !== undefined && naturalDaysZoneOf(last.calendar) !== null ? last.calendar : '';
  return { ...draft, claimDeadlines: [...draft.claimDeadlines, { ...emptyClaimDeadlineDraft(), calendar }] };
}

/** 在第 `index` 行后面给丢失单列一行首次索赔期限，时区照那一行；从哪件事起算、给几天留着让人填。 */
export function withLossDeadlineRowAdded(draft: ServiceRuleDraft, index: number): ServiceRuleDraft {
  const row = { ...emptyClaimDeadlineDraft(), kind: firstClaimKind, claimKind: lossClaimKind, calendar: draft.claimDeadlines[index]?.calendar ?? '' };
  return { ...draft, claimDeadlines: [...draft.claimDeadlines.slice(0, index + 1), row, ...draft.claimDeadlines.slice(index + 1)] };
}

export function withClaimDeadlineRowRemoved(draft: ServiceRuleDraft, index: number): ServiceRuleDraft {
  return { ...draft, claimDeadlines: draft.claimDeadlines.filter((_, candidate) => candidate !== index) };
}

/** 换了期限种类，只对原来那一种说得通的两格跟着清掉：起算事件各种期限各有各的候选，索赔类型只有首次索赔期限分。 */
export function withClaimDeadlineRowPatched(
  draft: ServiceRuleDraft,
  index: number,
  patch: Partial<ClaimDeadlineDraft>,
): ServiceRuleDraft {
  const patched = (row: ClaimDeadlineDraft): ClaimDeadlineDraft => {
    if (patch.kind === undefined || patch.kind === row.kind) return { ...row, ...patch };
    const directory = startEventDirectoryOf(patch.kind);
    const keepsStart = directory !== null && row.startEvent.startsWith(`REFCFG-1:${directory}`);
    return {
      ...row,
      claimKind: patch.kind === firstClaimKind ? row.claimKind : '',
      startEvent: keepsStart ? row.startEvent : '',
      ...patch,
    };
  };
  return {
    ...draft,
    claimDeadlines: draft.claimDeadlines.map((row, candidate) => (candidate === index ? patched(row) : row)),
  };
}

export function withMinimumMaterialsRowAdded(draft: ServiceRuleDraft): ServiceRuleDraft {
  return { ...draft, minimumMaterials: [...draft.minimumMaterials, emptyMinimumMaterialsDraft()] };
}

export function withMinimumMaterialsRowRemoved(draft: ServiceRuleDraft, index: number): ServiceRuleDraft {
  return { ...draft, minimumMaterials: draft.minimumMaterials.filter((_, candidate) => candidate !== index) };
}

export function withMinimumMaterialsRowPatched(
  draft: ServiceRuleDraft,
  index: number,
  patch: Partial<MinimumMaterialsDraft>,
): ServiceRuleDraft {
  return {
    ...draft,
    minimumMaterials: draft.minimumMaterials.map((row, candidate) => (candidate === index ? { ...row, ...patch } : row)),
  };
}

/** 新的一行照上一行的币种：一份规则的上限多半用同一种币。 */
export function withClaimCompensationRowAdded(draft: ServiceRuleDraft): ServiceRuleDraft {
  const currency = draft.claimCompensations[draft.claimCompensations.length - 1]?.currency ?? '';
  return { ...draft, claimCompensations: [...draft.claimCompensations, { ...emptyClaimCompensationDraft(), currency }] };
}

export function withClaimCompensationRowRemoved(draft: ServiceRuleDraft, index: number): ServiceRuleDraft {
  return { ...draft, claimCompensations: draft.claimCompensations.filter((_, candidate) => candidate !== index) };
}

export function withClaimCompensationRowPatched(
  draft: ServiceRuleDraft,
  index: number,
  patch: Partial<ClaimCompensationDraft>,
): ServiceRuleDraft {
  return {
    ...draft,
    claimCompensations: draft.claimCompensations.map((row, candidate) => (candidate === index ? { ...row, ...patch } : row)),
  };
}
