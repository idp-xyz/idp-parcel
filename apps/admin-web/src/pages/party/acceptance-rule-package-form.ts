// 接单规则包发布表单的纯逻辑（票 admin-write-faces/12）：草稿形状、草稿 → 载荷、「某一节留空了没」、表单认领的
// JSON 路径、各封闭集下拉的选项来源判读。全部是纯函数，node:test 钉着；组件 AcceptanceRulePackagePublicationForm.tsx
// 只负责摆。写法照 customer-contract-form.ts 与 authorization-rule-form.ts。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 07 硬句）。一版规则包是一次提交：正文与全部声明在同一份载荷、
// 同一个摘要下（票 12「声明随发布怎么表达」）。**某一节整节留空 = 该通道未声明**：载荷里不带那一节，消费方照旧译
// `未配置`；节里只要有一格有字或有一行，整节照原样上送——没选的码、空的行、同一判断两条时点锚、空组、只有有效期
// 没有终局行、未封闭零格，都由服务端答（逐格问题或预览上的`未受理`带成因），表单不代判也不静默补齐、不给默认不预选。
// 各节封闭集的码从服务端词表读口取（票 20），这里没有任何一份内置的码；下面几张表只是码 → 本页中文，缺词原样示出。

import { isOperatorRefusal, type OperatorRefusal } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone } from '../moment';
import type { RulePackageRecord } from './api';
import { finalOutcomeLabels, intakeSourceLabels } from './presentation';
import {
  vocabularyOptions,
  type AcceptanceRulePackageBodyPayload,
  type CommercialPublicationPayload,
  type PublicationVocabularyResponseBody,
  type SourceDataAmendmentPayload,
  type VocabularyOption,
} from './publication-draft-api';
import { wallMomentOf, wallMomentProblem } from './publication-form-shared';

// ——草稿形状。每格都是操作者手里的字：封闭集格存原词（`''` = 还没选），行是几格一组，组是选中的原词列表。

export interface AssembledRuleDraft {
  category: string;
  reference: string;
}

export interface RulePackageBodyDraft {
  serviceProduct: string;
  contract: string;
  legalEntity: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  rules: AssembledRuleDraft[];
}

export interface AsOfPolicyDraft {
  judgment: string;
  semantics: string;
  policyVersion: string;
}

export interface AcceptanceContentDraft {
  applicableGroups: string[];
  manualReview: string;
}

export interface IntakeQualificationDraft {
  sources: string[];
  qualifications: string[];
}

export interface FinalRuleDraft {
  outcome: string;
  finalKind: string;
}

export interface FinalRuleValidityDraft {
  anchor: string;
  duration: string;
}

/** `closed` 的三态：`''` = 还没选。它不是布尔——「没选」必须与 false 分得开，false 是登记方说出的一句话。 */
export type ClosedDraft = '' | 'true' | 'false';

export interface AmendmentRuleDraft {
  dataGroup: string;
  stage: string;
  intent: string;
  allowance: string;
}

export interface SourceDataAmendmentDraft {
  closed: ClosedDraft;
  rules: AmendmentRuleDraft[];
}

export interface AcceptanceRulePackageDraft {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
  body: RulePackageBodyDraft;
  asOfPolicies: AsOfPolicyDraft[];
  acceptanceContent: AcceptanceContentDraft;
  intakeQualification: IntakeQualificationDraft;
  finalRules: FinalRuleDraft[];
  finalRuleValidity: FinalRuleValidityDraft;
  sourceDataAmendment: SourceDataAmendmentDraft;
}

export function emptyAssembledRuleDraft(): AssembledRuleDraft {
  return { category: '', reference: '' };
}

export function emptyAsOfPolicyDraft(): AsOfPolicyDraft {
  return { judgment: '', semantics: '', policyVersion: '' };
}

export function emptyFinalRuleDraft(): FinalRuleDraft {
  return { outcome: '', finalKind: '' };
}

export function emptyAmendmentRuleDraft(): AmendmentRuleDraft {
  return { dataGroup: '', stage: '', intent: '', allowance: '' };
}

/**
 * 空草稿。正文一节永远在场，所以它带一行空规则等人填（零行由领域拒，正文表达不了「无条件接受」）；六节声明
 * 一格不填、一行不带——那正是「留空即未声明」的起点，带一行空行会让一节在操作者没碰它之前就被送上去。
 */
export function emptyAcceptanceRulePackageDraft(): AcceptanceRulePackageDraft {
  return {
    objectId: '',
    version: '',
    scope: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    body: {
      serviceProduct: '',
      contract: '',
      legalEntity: '',
      scope: '',
      effectiveStartsAt: '',
      effectiveEndsAt: '',
      rules: [emptyAssembledRuleDraft()],
    },
    asOfPolicies: [],
    acceptanceContent: { applicableGroups: [], manualReview: '' },
    intakeQualification: { sources: [], qualifications: [] },
    finalRules: [],
    finalRuleValidity: { anchor: '', duration: '' },
    sourceDataAmendment: { closed: '', rules: [] },
  };
}

/**
 * 「基于此版本发新版本」的预填（票 party-commercial-uiux/14）：同一个规则包对象，正文五维（服务产品、客户合同、责任法人、
 * 正文适用范围、规则引用表）与读面带得出的两节声明（收寄资格、终局规则）照抄；版本号与版本、正文的生效区间一律留空——
 * 版本号要人起，抄上一版的区间会让新旧两版区间重叠、解析时答「适用冲突」。目录行上的 `scope` 是正文的适用范围，读面没有
 * 版本壳自己的适用范围，壳上那一格留空由人填。
 *
 * 两个 `*Declared` 布尔决定那一节在不在：未声明就整节留空（草稿里「本节留空」即未声明），哪怕数组里有东西也不还原；已声明
 * 就还原其内容。收寄资格的「已声明但为空」是资格引用为空数组而来源非空——草稿里该节来源有字，所以仍是已声明，资格列表
 * 为零项；它与「整节留空」分得开。终局规则在领域里有行才算声明，已声明而无行不是合法状态，不还原。
 *
 * 读面不带 asOfPolicies、acceptanceContent、finalRuleValidity、sourceDataAmendment 这几节，它们留空，等于新版本没有声明
 * 这些通道。有这几节的一版发新版本要靠人补，补不补由发布人定；这里不假装抄到了。
 */
export function acceptanceRulePackageDraftFromRecord(record: RulePackageRecord): AcceptanceRulePackageDraft {
  const empty = emptyAcceptanceRulePackageDraft();
  return {
    ...empty,
    objectId: record.objectId,
    body: {
      ...empty.body,
      serviceProduct: record.serviceProduct,
      contract: record.contract,
      legalEntity: record.legalEntity,
      scope: record.scope,
      // 正文一节永远在场，零行由领域拒；响应若给了空数组，沿用空草稿预开的那一行空规则。
      rules:
        record.rules.length > 0
          ? record.rules.map((rule) => ({ category: rule.category, reference: rule.reference }))
          : empty.body.rules,
    },
    intakeQualification: record.intakeQualificationDeclared
      ? {
          sources: [...record.allowedIntakeSources],
          qualifications: [...record.intakeQualificationRefs],
        }
      : empty.intakeQualification,
    finalRules: record.finalRulesDeclared
      ? record.finalRules.map((rule) => ({ outcome: rule.outcome, finalKind: rule.finalKind }))
      : empty.finalRules,
  };
}

// ——六节声明各自「留空了没」。判据只有一条：节里有没有任何一格有字或任何一行——不看填得对不对，那是服务端的事。

export const declarationSections = [
  'asOfPolicies',
  'acceptanceContent',
  'intakeQualification',
  'finalRules',
  'finalRuleValidity',
  'sourceDataAmendment',
] as const;

export type DeclarationSection = (typeof declarationSections)[number];

export function sectionDeclared(draft: AcceptanceRulePackageDraft, section: DeclarationSection): boolean {
  switch (section) {
    case 'asOfPolicies':
      return draft.asOfPolicies.length > 0;
    case 'acceptanceContent':
      return draft.acceptanceContent.applicableGroups.length > 0 || draft.acceptanceContent.manualReview !== '';
    case 'intakeQualification':
      return draft.intakeQualification.sources.length > 0 || draft.intakeQualification.qualifications.length > 0;
    case 'finalRules':
      return draft.finalRules.length > 0;
    case 'finalRuleValidity':
      return draft.finalRuleValidity.anchor !== '' || draft.finalRuleValidity.duration !== '';
    case 'sourceDataAmendment':
      return draft.sourceDataAmendment.closed !== '' || draft.sourceDataAmendment.rules.length > 0;
  }
}

/**
 * 草稿 → 载荷。可缺的壳格与正文区间上界留空即不进载荷（Go 侧 omitempty 同义）；正文一节永远在场、行照原样；六节
 * 声明按 sectionDeclared 决定在不在场，在场的节整节原样送——空数组也送，「一行都没有」由服务端答。`closed` 没选就
 * 不送那一格。时刻格是日期时间控件交出的本地墙钟，按显示时区换成 UTC（wallMomentOf）。载荷里没有身份也没有摘要，
 * 壳上也没有指名引用（本册的引用都在正文五维里）。
 */
export function payloadOf(
  draft: AcceptanceRulePackageDraft,
  timeZone: string = currentDisplayTimeZone(),
): CommercialPublicationPayload {
  const body: AcceptanceRulePackageBodyPayload = {
    rulePackageBody: {
      serviceProduct: draft.body.serviceProduct,
      legalEntity: draft.body.legalEntity,
      scope: draft.body.scope,
      effectiveStartsAt: wallMomentOf(draft.body.effectiveStartsAt, timeZone),
      rules: draft.body.rules.map((rule) => ({ category: rule.category, reference: rule.reference })),
    },
  };
  // 合同不选即本产品默认，载荷里不带这一格。
  if (draft.body.contract !== '') body.rulePackageBody.contract = draft.body.contract;
  if (draft.body.effectiveEndsAt.trim() !== '') {
    body.rulePackageBody.effectiveEndsAt = wallMomentOf(draft.body.effectiveEndsAt, timeZone);
  }
  if (sectionDeclared(draft, 'asOfPolicies')) {
    body.asOfPolicies = draft.asOfPolicies.map((row) => ({
      judgment: row.judgment,
      semantics: row.semantics,
      policyVersion: row.policyVersion,
    }));
  }
  if (sectionDeclared(draft, 'acceptanceContent')) {
    body.acceptanceContent = {
      applicableGroups: [...draft.acceptanceContent.applicableGroups],
      manualReview: draft.acceptanceContent.manualReview,
    };
  }
  if (sectionDeclared(draft, 'intakeQualification')) {
    body.intakeQualification = {
      sources: [...draft.intakeQualification.sources],
      qualifications: [...draft.intakeQualification.qualifications],
    };
  }
  if (sectionDeclared(draft, 'finalRules')) {
    body.finalRules = draft.finalRules.map((row) => ({ outcome: row.outcome, finalKind: row.finalKind }));
  }
  if (sectionDeclared(draft, 'finalRuleValidity')) {
    body.finalRuleValidity = { anchor: draft.finalRuleValidity.anchor, duration: draft.finalRuleValidity.duration };
  }
  if (sectionDeclared(draft, 'sourceDataAmendment')) {
    const amendment: SourceDataAmendmentPayload = {
      rules: draft.sourceDataAmendment.rules.map((row) => ({
        dataGroup: row.dataGroup,
        stage: row.stage,
        intent: row.intent,
        allowance: row.allowance,
      })),
    };
    if (draft.sourceDataAmendment.closed !== '') amendment.closed = draft.sourceDataAmendment.closed === 'true';
    body.sourceDataAmendment = amendment;
  }

  const payload: CommercialPublicationPayload = {
    kind: 'ACCEPTANCE_RULE_PACKAGE',
    objectId: draft.objectId,
    version: draft.version,
    scope: draft.scope,
    effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
    acceptanceRulePackage: body,
  };
  if (draft.effectiveEndsAt.trim() !== '') payload.effectiveEndsAt = wallMomentOf(draft.effectiveEndsAt, timeZone);
  return payload;
}

const shellPaths = ['objectId', 'version', 'scope', 'effectiveStartsAt', 'effectiveEndsAt'] as const;
const root = 'acceptanceRulePackage';

/**
 * 本地组不出载荷的格，按 JSON 路径归组；空对象即可送预览。**只有版本信息与正文的时刻格**：墙钟换不成时刻
 * 就没有那一格可送，这不是校验——空着照送，由服务端点名。
 */
export function acceptanceRulePackageLocalProblems(
  draft: AcceptanceRulePackageDraft,
  timeZone: string = currentDisplayTimeZone(),
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [path, raw] of [
    ['effectiveStartsAt', draft.effectiveStartsAt],
    ['effectiveEndsAt', draft.effectiveEndsAt],
    [`${root}.rulePackageBody.effectiveStartsAt`, draft.body.effectiveStartsAt],
    [`${root}.rulePackageBody.effectiveEndsAt`, draft.body.effectiveEndsAt],
  ] as const) {
    const moment = wallMomentProblem(raw, timeZone);
    if (moment !== null) problems[path] = [moment];
  }
  return problems;
}

/**
 * 表单渲染了哪几条 JSON 路径（流程组件把服务端点名的其余路径单独列出）。行按行数长、组按选中数长：服务端对整节、
 * 整行与行里每一格都可能点名。这里认领的每一条组件都真的渲染了问题——认领而不显示会把服务端的话吞掉。
 */
export function acceptanceRulePackageFieldPaths(draft: AcceptanceRulePackageDraft): string[] {
  const bodyPath = `${root}.rulePackageBody`;
  const paths: string[] = [
    ...shellPaths,
    bodyPath,
    `${bodyPath}.serviceProduct`,
    `${bodyPath}.contract`,
    `${bodyPath}.legalEntity`,
    `${bodyPath}.scope`,
    `${bodyPath}.effectiveStartsAt`,
    `${bodyPath}.effectiveEndsAt`,
  ];
  draft.body.rules.forEach((_, index) => {
    const row = `${bodyPath}.rules[${index}]`;
    paths.push(row, `${row}.category`, `${row}.reference`);
  });
  draft.asOfPolicies.forEach((_, index) => {
    const row = `${root}.asOfPolicies[${index}]`;
    paths.push(row, `${row}.judgment`, `${row}.semantics`, `${row}.policyVersion`);
  });
  paths.push(`${root}.acceptanceContent`, `${root}.acceptanceContent.manualReview`);
  draft.acceptanceContent.applicableGroups.forEach((_, index) => {
    paths.push(`${root}.acceptanceContent.applicableGroups[${index}]`);
  });
  paths.push(`${root}.intakeQualification`);
  draft.intakeQualification.sources.forEach((_, index) => {
    paths.push(`${root}.intakeQualification.sources[${index}]`);
  });
  draft.intakeQualification.qualifications.forEach((_, index) => {
    paths.push(`${root}.intakeQualification.qualifications[${index}]`);
  });
  draft.finalRules.forEach((_, index) => {
    const row = `${root}.finalRules[${index}]`;
    paths.push(row, `${row}.outcome`, `${row}.finalKind`);
  });
  paths.push(`${root}.finalRuleValidity`, `${root}.finalRuleValidity.anchor`, `${root}.finalRuleValidity.duration`);
  paths.push(`${root}.sourceDataAmendment`, `${root}.sourceDataAmendment.closed`);
  draft.sourceDataAmendment.rules.forEach((_, index) => {
    const row = `${root}.sourceDataAmendment.rules[${index}]`;
    paths.push(row, `${row}.dataGroup`, `${row}.stage`, `${row}.intent`, `${row}.allowance`);
  });
  return paths;
}

/**
 * 组件里显 Problems 的路径表，按 RuleSheet 与 RulePackageFields 的 JSX 逐处抄：编号、业务范围、起止由 RuleSheet 摆，正文的范围
 * 与起止不单摆、问题显在外面那几格上；
 * 正文、接受内容、收寄资格、面单有效期、资料修订五个节根各一 Problems 挂在节标题下（时点锚与终局规则两节没有节根路径，
 * 认领表也没认领）；各行 RowFrame 显行本身，行里各格一 Field；校验组与来源两组勾选是一 Field 以 alsoPaths 带全组各项；
 * 硬资格一项即一行，行框显它。右栏真摆着的格（shownPaths）由 publication-form-rendered-paths.test.ts 与它比对——改 JSX 里的 path 要同步改这里。
 */
export function acceptanceRulePackageRenderedPaths(draft: AcceptanceRulePackageDraft): string[] {
  const bodyPath = `${root}.rulePackageBody`;
  const paths: string[] = [
    ...shellPaths,
    bodyPath,
    `${bodyPath}.serviceProduct`,
    `${bodyPath}.contract`,
    `${bodyPath}.legalEntity`,
    `${bodyPath}.scope`,
    `${bodyPath}.effectiveStartsAt`,
    `${bodyPath}.effectiveEndsAt`,
  ];
  draft.body.rules.forEach((_, index) => {
    const row = `${bodyPath}.rules[${index}]`;
    paths.push(row, `${row}.category`, `${row}.reference`);
  });
  draft.asOfPolicies.forEach((_, index) => {
    const row = `${root}.asOfPolicies[${index}]`;
    paths.push(row, `${row}.judgment`, `${row}.semantics`, `${row}.policyVersion`);
  });
  paths.push(`${root}.acceptanceContent`);
  draft.acceptanceContent.applicableGroups.forEach((_, index) => {
    paths.push(`${root}.acceptanceContent.applicableGroups[${index}]`);
  });
  paths.push(`${root}.acceptanceContent.manualReview`, `${root}.intakeQualification`);
  draft.intakeQualification.sources.forEach((_, index) => {
    paths.push(`${root}.intakeQualification.sources[${index}]`);
  });
  draft.intakeQualification.qualifications.forEach((_, index) => {
    paths.push(`${root}.intakeQualification.qualifications[${index}]`);
  });
  draft.finalRules.forEach((_, index) => {
    const row = `${root}.finalRules[${index}]`;
    paths.push(row, `${row}.outcome`, `${row}.finalKind`);
  });
  paths.push(`${root}.finalRuleValidity`, `${root}.finalRuleValidity.anchor`, `${root}.finalRuleValidity.duration`);
  paths.push(`${root}.sourceDataAmendment`, `${root}.sourceDataAmendment.closed`);
  draft.sourceDataAmendment.rules.forEach((_, index) => {
    const row = `${root}.sourceDataAmendment.rules[${index}]`;
    paths.push(row, `${row}.dataGroup`, `${row}.stage`, `${row}.intent`, `${row}.allowance`);
  });
  return paths;
}

// ——词表：一口读回本册全部封闭集，各下拉各取自己那一集。码只从这里来；下面的表只给中文。

/** 本册词表里各集的键名（与 Go `PublicationVocabulary` 对 ACCEPTANCE_RULE_PACKAGE 答的集名同词）。 */
export type VocabularySetName =
  | 'category'
  | 'judgment'
  | 'applicableGroups'
  | 'manualReview'
  | 'sources'
  | 'outcome'
  | 'anchor'
  | 'stage'
  | 'intent'
  | 'allowance';

export type VocabularyState =
  | { kind: 'loading' }
  | { kind: 'listed'; sets: Record<string, string[]> }
  | { kind: 'unconfigured' }
  | OperatorRefusal
  | { kind: 'unavailable' };

/**
 * 词表读口的答复判读：读到了按集名成表；403 是可辨的「未配置」——下拉显占位、不内置任何码顶替；需要登录与没有授予
 * 同样可辨、各成一格（票 operator-channel/07）；别的失败是读不到，同样只显占位。
 */
export function vocabularyStateOf(answer: ApiResult<PublicationVocabularyResponseBody> | null): VocabularyState {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind === 'unconfigured') return { kind: 'unconfigured' };
  if (isOperatorRefusal(answer)) return { kind: answer.kind };
  if (answer.kind !== 'outcome') return { kind: 'unavailable' };
  const sets: Record<string, string[]> = {};
  for (const set of answer.body.sets) sets[set.name] = [...set.codes];
  return { kind: 'listed', sets };
}

export type SetOptionsState =
  | { kind: 'loading' }
  | { kind: 'options'; options: VocabularyOption[] }
  | { kind: 'unconfigured' }
  | OperatorRefusal
  | { kind: 'unavailable' };

/**
 * 某一集的下拉选项：服务端码 × 本页中文（vocabularyOptions，集外原样）。答复里没有这一集就是读不到——不拿别的集
 * 顶、不拿内置码顶。选项里没有任何一项带「选中」：不给默认、不预选归表单硬句。
 */
export function setOptionsOf(state: VocabularyState, name: VocabularySetName): SetOptionsState {
  if (state.kind !== 'listed') return state;
  const codes = state.sets[name];
  if (!codes) return { kind: 'unavailable' };
  return { kind: 'options', options: vocabularyOptions(codes, vocabularyLabels[name]) };
}

// ——码 → 本页中文。收寄来源与责任结果沿用读面既有的两张表（presentation.ts）：同一个词不因换到写签而换名；其余
// 几集今天只有这张表单在用，中文取 PC CONTEXT / 各 ADR 原词。集外的码由 vocabularyOptions 原样示出，不在这里猜格。

export const ruleCategoryLabels: Record<string, string> = {
  MINIMUM_INGRESS_IDENTITY: '最小入口身份',
  SHIPMENT_INVARIANT: '运单基本校验',
  PRODUCT_AND_CONTRACT_DOCUMENT: '产品与合同单证',
  REGULATORY_SOURCE_DOCUMENT: '监管原始资料',
  CROSS_FIELD_CONDITION: '跨字段条件',
};

export const judgmentTypeLabels: Record<string, string> = {
  NETWORK_REACHABILITY: '网络可达性',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL: '接受前财务控制',
};

export const checkGroupLabels: Record<string, string> = {
  CUSTOMER_RELATIONSHIP: '客户关系',
  LEGAL_ENTITY_AND_CONTRACT: '法人与合同',
  PRODUCT_AND_SERVICE: '产品与服务',
  MEMBER_BASELINE: '成员基线',
  REQUIRED_DOCUMENT: '必要单证',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL: '接受前财务控制',
  NETWORK_REACHABILITY: '网络可达性',
};

// 答的是「要不要人工复核」（接单规则正文），不是「谁有权复核」——中文把「人工复核」点全，免得与授权那一问混读。
export const manualReviewLabels: Record<string, string> = {
  REQUIRED: '要求人工复核',
  NOT_REQUIRED: '不要求人工复核',
};

export const validityAnchorLabels: Record<string, string> = {
  CHANNEL_RESULT_OBSERVED: '渠道结果业务时间',
};

// 六格原词的权威在 parcel-shipment（PS CONTEXT「资料修订阶段」），这里只给中文。
export const amendmentStageLabels: Record<string, string> = {
  ACCEPTED_NOT_YET_RECEIVED: '已接受、尚未收件',
  RECEIVED_OR_MEASURED: '已收件或已量方',
  LABELLED_OR_BAGGED: '已贴标或已装袋',
  CUSTOMS_DATA_FORMING_NOT_SUBMITTED: '关务资料形成中、尚未申报',
  CUSTOMS_SUBMITTED: '已申报',
  CASE_CLOSED_OR_SERVICE_COMPLETED: '已结案或服务完成',
};

export const amendmentIntentLabels: Record<string, string> = {
  SUPPLEMENT: '补充',
  CORRECTION: '更正',
  EXPLICIT_CLEAR: '显式清空',
};

// 只有两值：「未声明」是缺格的读法（由 closed 决定），不是一行能选的值（ADR-0120 Decision 三），词表不会答它。
export const amendmentAllowanceLabels: Record<string, string> = {
  ALLOWED: '允许',
  DISALLOWED: '不允许',
};

const vocabularyLabels: Record<VocabularySetName, Record<string, string>> = {
  category: ruleCategoryLabels,
  judgment: judgmentTypeLabels,
  applicableGroups: checkGroupLabels,
  manualReview: manualReviewLabels,
  sources: intakeSourceLabels,
  outcome: finalOutcomeLabels,
  anchor: validityAnchorLabels,
  stage: amendmentStageLabels,
  intent: amendmentIntentLabels,
  allowance: amendmentAllowanceLabels,
};

/** 有效期拆成几天几小时；带着分、秒的或写得不认识的答 null，照原文改。 */
export function durationParts(raw: string): { days: string; hours: string } | null {
  if (!raw.trim()) return { days: '', hours: '' };
  const found = /^P(?:(\d+)D)?(?:T(\d+)H)?$/.exec(raw.trim());
  return found && (found[1] || found[2]) ? { days: found[1] ?? '', hours: found[2] ?? '' } : null;
}
/** 几天几小时合成有效期；写的不是整数就原样留着，让本地问题点出来。 */
export function durationOf(days: string, hours: string): string {
  const [d, h] = [days.trim(), hours.trim()];
  return d || h ? `P${d ? `${d}D` : ''}${h ? `T${h}H` : ''}` : '';
}
export function durationText(raw: string): string {
  const parts = durationParts(raw);
  return parts ? [parts.days && `${Number(parts.days)} 天`, parts.hours && `${Number(parts.hours)} 小时`].filter(Boolean).join(' ') : raw;
}
