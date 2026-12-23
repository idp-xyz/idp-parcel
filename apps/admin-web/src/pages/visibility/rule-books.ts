// 七本规则册登过的每一条在「列表」看法里怎么写。纯函数，node:test 直接跑。
//
// 册子在领域里叫里程碑映射、分诊规则、披露策略……（代码与登记口照旧用）；翻册子的人认的是它管什么事，所以签名与列名按管的事说，册名原词、
// 版本号、批准人与原码收在技术详情里。码经用语词典（vocabulary/status.ts）译成中文，词典里没有的原样写。

import type { TechnicalRow } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { sourceContextLabels } from './presentation';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { cellWords, modeOf, modeWords } from './disclosure-rules';
import { spanText } from './rule-draft';
import { confidenceWords, factKey, factWords, outcomeWords, signalWords } from './tracking-rules';
import type {
  DisclosureCellRecord,
  VisibilityCatalogueKind,
  VisibilityCatalogueListResponseBody,
} from './catalogue-api';

/** 页上看得到的七本规则册；索赔那两本不在里面。 */
export type RuleBookKind = Exclude<VisibilityCatalogueKind, 'CLAIM_ELIGIBILITY' | 'CLAIM_AUTHORIZATION'>;

/** 领域里的册名原词，进技术详情，给对文档、对登记口的人。 */
export const ruleBookDomainNames: Record<RuleBookKind, string> = {
  MILESTONE_MAPPING: '里程碑映射',
  TRIAGE_RULE: '分诊规则',
  CONFLICT_SIGNAL_RULE: '冲突信号规则',
  DEPARTURE_GATE_SIGNAL_RULE: '出发门禁阻断信号规则',
  NOTIFICATION_POLICY: '通知策略',
  DISCLOSURE_POLICY: '披露策略',
  EXCEPTION_DISCLOSURE_RULE: '异常披露规则',
};

/** 一条规则当前生不生效：码取用语词典已有的三格（已生效 / 已到期 / 待生效），不另造词。 */
export type RuleLifecycle = 'EFFECTIVE' | 'EXPIRED' | 'REGISTERED';

export function lifecycleAt(effectiveFrom: string, effectiveTo: string | undefined, now: Date): RuleLifecycle {
  if (Date.parse(effectiveFrom) > now.getTime()) return 'REGISTERED';
  if (effectiveTo !== undefined && Date.parse(effectiveTo) <= now.getTime()) return 'EXPIRED';
  return 'EFFECTIVE';
}

/**
 * 相对时限的人话：读口给的是 PostgreSQL interval 文本（「72:00:00」「3 days 04:00:00」）或登记时的 Go 时长（「72h」）。
 * 认得的折成「72 小时」「3 天 4 小时」；认不得的原样显示，不猜。
 */
export function deadlineText(raw: string): string {
  const interval = /^(?:(\d+) days? ?)?(?:(\d+):(\d{2}):(\d{2}))?$/.exec(raw.trim());
  const goDuration = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw.trim());
  let days = 0;
  let hours = 0;
  let minutes = 0;
  if (raw.trim() !== '' && interval && (interval[1] !== undefined || interval[2] !== undefined)) {
    days = Number(interval[1] ?? 0);
    hours = Number(interval[2] ?? 0);
    minutes = Number(interval[3] ?? 0);
  } else if (raw.trim() !== '' && goDuration && (goDuration[1] !== undefined || goDuration[2] !== undefined)) {
    hours = Number(goDuration[1] ?? 0);
    minutes = Number(goDuration[2] ?? 0);
  } else {
    return raw;
  }
  // 整天的时限按小时说更贴近通知承诺的口径（「72 小时内」），只有 interval 本身带了天数才说天。
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分钟`);
  return parts.length > 0 ? `${parts.join(' ')}内` : raw;
}

/** 显示四项之一格只说态；显示时用的文案编号是一串引用，进技术详情（disclosureContentRows），不撑宽表格。 */
export function disclosureCellText(cell: DisclosureCellRecord): string {
  return cellWords[cell.state] ?? cell.state;
}

const disclosureItemNames = { milestones: '物流状态', eta: '预计送达', final: '最终结果', note: '备注' } as const;

function disclosureContentRows(entry: Record<keyof typeof disclosureItemNames, DisclosureCellRecord>): TechnicalRow[] {
  return (Object.keys(disclosureItemNames) as (keyof typeof disclosureItemNames)[]).map((item) => ({
    label: `${disclosureItemNames[item]}文案`,
    value: entry[item].content ?? '',
  }));
}

export interface RuleRow {
  key: string;
  /** 业务格：列 id → 已排好版的字。 */
  cells: Readonly<Record<string, string>>;
  /** 有生效期的册才有；信号规则与通知策略没有生效期，不给它补一个。 */
  lifecycle?: RuleLifecycle;
  /** 右栏「技术详情」的几格：册名、版本号、批准人、原码。 */
  audit: TechnicalRow[];
}

/** 行模型只看册种与记录；翻页那一格与行怎么摊开无关，不要求在场。 */
type ListBody<K extends VisibilityCatalogueKind> =
  Extract<VisibilityCatalogueListResponseBody, { kind: K }> extends infer Body
    ? Body extends unknown
      ? Omit<Body, 'page'>
      : never
    : never;

/**
 * 读口答复 → 行。版本随行重复：册子是拿来查「这类动态会判成什么」的，按版本折行会把要查的规则埋进折叠格。空版本不存在——
 * 登记口要求每版至少一条，行展开不会藏掉任何版本。
 */
export function ruleRowsOf(
  body: ListBody<RuleBookKind>,
  /** 客户账户叫什么；读不到名称的照编码。 */
  nameOf: (account: string) => string,
  now: Date,
): RuleRow[] {
  const book = ruleBookDomainNames[body.kind];
  switch (body.kind) {
    case 'MILESTONE_MAPPING':
      return body.catalogues.flatMap((catalogue) =>
        catalogue.entries.map((entry) => ({
          // 条目键取登记入口的防撞键（环节 + 动态类型）。
          key: `mapping:${catalogue.version}:${entry.source}:${entry.factKind}`,
          cells: {
            source: sourceContextLabels[entry.source] ?? entry.source,
            fact: factWords(factKey({ source: entry.source, kind: entry.factKind })),
            milestone: labelFor(entry.milestone),
            effective: spanText(catalogue.effectiveFrom, catalogue.effectiveTo),
            approvedBy: catalogue.approvedBy,
          },
          lifecycle: lifecycleAt(catalogue.effectiveFrom, catalogue.effectiveTo, now),
          audit: [
            { label: '规则册', value: book },
            { label: '版本号', value: catalogue.version },
            { label: '批准人', value: catalogue.approvedBy },
            { label: '环节码', value: entry.source },
            { label: '动态类型码', value: entry.factKind },
            { label: '状态码', value: entry.milestone },
          ],
        })),
      );
    case 'TRIAGE_RULE':
      return body.catalogues.flatMap((catalogue) =>
        catalogue.entries.map((entry) => ({
          key: `triage:${catalogue.version}:${entry.signalKind}:${entry.confidence}`,
          cells: {
            signal: signalWords(entry.signalKind),
            confidence: confidenceWords(entry.confidence),
            outcome: outcomeWords[entry.outcome] ?? entry.outcome,
            team: entry.team ?? '',
            effective: spanText(catalogue.effectiveFrom, catalogue.effectiveTo),
            approvedBy: catalogue.approvedBy,
          },
          lifecycle: lifecycleAt(catalogue.effectiveFrom, catalogue.effectiveTo, now),
          audit: [
            { label: '规则册', value: book },
            { label: '版本号', value: catalogue.version },
            { label: '批准人', value: catalogue.approvedBy },
            { label: '信号类型码', value: entry.signalKind },
            { label: '可信度码', value: entry.confidence },
            { label: '处理方式码', value: entry.outcome },
          ],
        })),
      );
    case 'CONFLICT_SIGNAL_RULE':
    case 'DEPARTURE_GATE_SIGNAL_RULE':
      return body.catalogues.map((record) => ({
        // 一家公司一条（0025、0027 键都只有租户），行键取册 + 信号类型 + 规则版本足以区分并存的历史版。
        key: `${body.kind}:${record.signalKind}:${record.version}`,
        cells: {
          signal: signalWords(record.signalKind),
          confidence: confidenceWords(record.confidence),
          registeredAt: formatInstant(record.registeredAt, { timeZone: currentDisplayTimeZone(), precision: 'minute' }),
          approvedBy: record.approvedBy,
        },
        audit: [
          { label: '规则册', value: book },
          { label: '识别规则版本', value: record.version },
          { label: '批准人', value: record.approvedBy },
          { label: '信号类型码', value: record.signalKind },
          { label: '可信度码', value: record.confidence },
        ],
      }));
    case 'NOTIFICATION_POLICY':
      return body.catalogues.map((record) => ({
        // 策略引用即租户内行键（版本化由引用承担），不再拼别的列。
        key: `notify:${record.policy}`,
        cells: {
          policy: record.policy,
          channel: labelFor(record.channel),
          deadline: deadlineText(record.deadlineAfter),
          obligation: labelFor(record.obligation),
          approvedBy: record.approvedBy,
        },
        audit: [
          { label: '规则册', value: book },
          { label: '跟着哪一版异常告不告诉', value: record.policy },
          { label: '批准人', value: record.approvedBy },
          { label: '渠道码', value: record.channel },
          { label: '时限原文', value: record.deadlineAfter },
          { label: '判据码', value: record.obligation },
        ],
      }));
    case 'DISCLOSURE_POLICY':
      return body.catalogues.flatMap((catalogue) =>
        catalogue.entries.map((entry) => ({
          // 条目键取登记入口的防撞键（客户）。
          key: `disclose:${catalogue.version}:${entry.customer}`,
          cells: {
            customer: nameOf(entry.customer),
            milestones: disclosureCellText(entry.milestones),
            eta: disclosureCellText(entry.eta),
            final: disclosureCellText(entry.final),
            note: disclosureCellText(entry.note),
            effective: spanText(catalogue.effectiveFrom, catalogue.effectiveTo),
            approvedBy: catalogue.approvedBy,
          },
          lifecycle: lifecycleAt(catalogue.effectiveFrom, catalogue.effectiveTo, now),
          audit: [
            { label: '规则册', value: book },
            { label: '版本号', value: catalogue.version },
            { label: '批准人', value: catalogue.approvedBy },
            { label: '客户编码', value: entry.customer },
            ...disclosureContentRows(entry),
          ],
        })),
      );
    case 'EXCEPTION_DISCLOSURE_RULE':
      return body.catalogues.flatMap((catalogue) =>
        catalogue.entries.map((entry) => ({
          // 条目键取 0023 的主键三维（客户 + 信号类型 + 可信度）。
          key: `disclose-rule:${catalogue.version}:${entry.customer}:${entry.signalKind}:${entry.confidence}`,
          cells: {
            customer: nameOf(entry.customer),
            signal: signalWords(entry.signalKind),
            confidence: confidenceWords(entry.confidence),
            told: modeWords[modeOf(entry)],
            effective: spanText(catalogue.effectiveFrom, catalogue.effectiveTo),
            approvedBy: catalogue.approvedBy,
          },
          lifecycle: lifecycleAt(catalogue.effectiveFrom, catalogue.effectiveTo, now),
          audit: [
            { label: '规则册', value: book },
            { label: '版本号', value: catalogue.version },
            { label: '批准人', value: catalogue.approvedBy },
            { label: '客户编码', value: entry.customer },
            { label: '信号类型码', value: entry.signalKind },
            { label: '可信度码', value: entry.confidence },
            // 文案只在要告诉客户时在场（0023 成对约束）；缺席时这一格不出现。
            { label: '文案编号', value: entry.content ?? '' },
          ],
        })),
      );
  }
}

/**
 * 检索框下推成 `q`，提示只写读口真认的列（ports 的 versionCataloguePages 与 keyedCataloguePages 两种册头注）：版本册认版本号与
 * 批准人，按键的两册认自己的键与版本或渠道。条目里的中文词、客户、状态不在其中，按它们找到别的看法里搜。
 */
export const ruleBookKeywordHints: Record<RuleBookKind, string> = {
  MILESTONE_MAPPING: '搜版本号、批准人',
  TRIAGE_RULE: '搜版本号、批准人',
  CONFLICT_SIGNAL_RULE: '搜信号类型码、版本号',
  DEPARTURE_GATE_SIGNAL_RULE: '搜信号类型码、版本号',
  NOTIFICATION_POLICY: '搜异常告不告诉的版本号、渠道码',
  DISCLOSURE_POLICY: '搜版本号、批准人',
  EXCEPTION_DISCLOSURE_RULE: '搜版本号、批准人',
};

