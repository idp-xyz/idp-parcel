import { feedbackFor } from '../../components/action-feedback';
import type { StatusTone } from '../../components/status-tone';
import { postMasterData, type ApiResult } from '../catalogue-api';
import {
  listSegmentRecords,
  segmentConditions,
  segmentProblemNote,
  type ActualFulfillmentSegmentRecord,
  type SegmentAutoClosureRuleRecord,
  type SegmentBodyByRegistry,
} from './segment-records';

/**
 * 自动关段（transport-fulfillment「自动关段规则」）：租户登一版「货离段满几小时就关」，派发进程照着关，不用一段一段关。
 *
 * 关段说的是「这一段不再接受新对象」，是一个决定，从状态推不出来；规则是租户预先作出的那个决定。等多久取决于这个租户补录交接与签收
 * 有多慢，产品不给默认，页面也不替人填一个数。能关段的人才能定规则，同一种授予。
 *
 * 纯 TypeScript，不引 React，node:test 直接跑。
 */

export const segmentAutoClosureEndpoint = '/transport-fulfillment-segment-auto-closure-rule-registrations';
export const segmentClosureDecision = 'SEGMENT_CLOSURE';

/** 时长收到一年为止，与后端 SegmentAutoClosureQuietHoursMax 同一个数。 */
export const quietHoursMax = 8760;

export interface SegmentAutoClosureRegistrationBody {
  outcome: string;
  /** 在册的最近一版。 */
  rule?: SegmentAutoClosureRuleRecord;
  cause?: string;
  field?: string;
}

/**
 * 读历次规则，最近一版在前；第一行就是此刻生效的。只取第一页：历次登记是给人回看的，规则改得不勤，够看。
 */
export function listSegmentAutoClosureRules(): Promise<ApiResult<SegmentBodyByRegistry['segment-auto-closure-rule']>> {
  return listSegmentRecords(segmentConditions('segment-auto-closure-rule'));
}

export interface SegmentAutoClosureState {
  /** 为假是还没读到或读不到：页面如实说，不当成没开。 */
  known: boolean;
  /** 在册最近一版的版次，没登记过是 0；改规则时带着它交，别人先改了服务端认得出来。 */
  version: number;
  /** 开着时的时长；没登记过与停用了都缺席。 */
  quietHours?: number;
  history: readonly SegmentAutoClosureRuleRecord[];
}

export function segmentAutoClosureStateOf(
  answer: ApiResult<SegmentBodyByRegistry['segment-auto-closure-rule']> | null,
): SegmentAutoClosureState {
  if (answer?.kind !== 'outcome') return { known: false, version: 0, history: [] };
  const history = answer.body.rules;
  const current = history[0];
  return {
    known: true,
    version: current?.version ?? 0,
    ...(current?.enabled && current.quietHours ? { quietHours: current.quietHours } : {}),
    history,
  };
}

/** 时长的说法：满整天的补上折成几天。 */
export function quietHoursText(hours: number): string {
  return hours >= 24 && hours % 24 === 0 ? `${hours} 小时（${hours / 24} 天）` : `${hours} 小时`;
}

/** 页头按钮上的一句：此刻开没开、多久。 */
export function segmentAutoClosureLabel(state: SegmentAutoClosureState): string {
  if (!state.known) return '自动关段';
  return state.quietHours ? `自动关段：离段满 ${state.quietHours} 小时` : '自动关段：没开';
}

/** 填的时长成不成立；成立答 null。 */
export function quietHoursProblem(typed: string): string | null {
  const trimmed = typed.trim();
  if (trimmed === '') return '填一个整小时数';
  if (!/^\d+$/.test(trimmed)) return '只收整小时数，例如三天填 72';
  const hours = Number(trimmed);
  return hours < 1 || hours > quietHoursMax ? `在 1 到 ${quietHoursMax} 小时之间` : null;
}

/**
 * 按这个时长，手里这些待关段里有几段已经满了。只按离段时刻数：离段是刚补登的，系统会从补登那一刻重新等，实际会少几段、不会多。
 */
export function dueSegmentCount(rows: readonly Pick<ActualFulfillmentSegmentRecord, 'awaitingClosureSince'>[], hours: number, now: number): number {
  return rows.filter((row) => row.awaitingClosureSince !== undefined && Date.parse(row.awaitingClosureSince) + hours * 3_600_000 <= now).length;
}

/** 开着自动关段时，一段最早几时会被关上；没开、或这一段说不出从哪一刻起等（货全部改判失效）即缺席，仍要人关。 */
export function autoClosureDueAt(awaitingClosureSince: string | undefined, quietHours: number | undefined): string | undefined {
  if (!awaitingClosureSince || !quietHours) return undefined;
  return new Date(Date.parse(awaitingClosureSince) + quietHours * 3_600_000).toISOString();
}

/** 待关段上接着说的那一句：几时自动关；时长已满的说稍后就关，不报一个过去的时刻。系统不关的段没有这一句。 */
export function autoClosureNote(dueAt: string | undefined, now: number, at: (instant: string) => string): string {
  if (!dueAt) return '';
  return Date.parse(dueAt) <= now ? '；已满自动关段的时长，稍后自动关' : `；最早 ${at(dueAt)} 自动关`;
}

export function registerSegmentAutoClosureRule(
  change: { enabled: true; quietHours: number } | { enabled: false },
  afterVersion: number,
): Promise<ApiResult<SegmentAutoClosureRegistrationBody>> {
  return postMasterData<SegmentAutoClosureRegistrationBody>(segmentAutoClosureEndpoint, {
    enabled: change.enabled,
    quietHours: change.enabled ? change.quietHours : 0,
    afterVersion,
  });
}

export interface SegmentAutoClosureAnswerView {
  /** 在册的已是答复里说的那样，该重读一次。`已被改过`也算：人手里那份旧了。 */
  reread: boolean;
  tone: StatusTone;
  words: string;
}

function ruleText(rule: SegmentAutoClosureRuleRecord | undefined): string {
  return rule?.enabled && rule.quietHours ? `离段满 ${quietHoursText(rule.quietHours)}自动关` : '不自动关';
}

export function segmentAutoClosureAnswerOf(result: ApiResult<SegmentAutoClosureRegistrationBody>): SegmentAutoClosureAnswerView {
  if (result.kind === 'callerProblem' || result.kind === 'noAnswer') {
    return { reread: false, tone: 'warning', words: segmentProblemNote(result.code) };
  }
  if (result.kind !== 'outcome') return { reread: false, tone: 'warning', words: feedbackFor(result, '登记').text };
  const { outcome, rule, cause } = result.body;
  switch (outcome) {
    case 'AUTO_CLOSURE_RULE_REGISTERED':
      return {
        reread: true,
        tone: 'success',
        words: rule?.enabled ? `已登记：${ruleText(rule)}。满了时长的段会陆续关上。` : '已停用：此后又由人逐段关，已经关了的段不变。',
      };
    case 'AUTO_CLOSURE_RULE_UNCHANGED':
      return { reread: true, tone: 'info', words: `在册的已经是${ruleText(rule)}，没有登新的一版。` };
    case 'AUTO_CLOSURE_RULE_CHANGED_MEANWHILE':
      return { reread: true, tone: 'warning', words: `别人刚刚改过：现在是${ruleText(rule)}。你这次没有生效，看过再定。` };
    case 'INPUT_NOT_ACCEPTED':
      return { reread: false, tone: 'warning', words: cause ? `没有受理：${cause}。` : '内容不成立，没有受理。' };
    case 'AUTO_CLOSURE_RULE_UNDECIDED':
      return { reread: false, tone: 'warning', words: '暂时定不了，稍后原样再交一次即可。' };
    default:
      return { reread: true, tone: 'warning', words: '服务端答了一个页面不认识的结果；刷新看在册的是哪一版。' };
  }
}
