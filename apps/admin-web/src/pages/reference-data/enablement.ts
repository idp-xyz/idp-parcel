// 启用范围的页面纯逻辑（ADR-0345）。node:test 钉着；页面只负责摆。
//
// 启用范围是租户取值：没登记就是“未配置”，不套默认。它管住新登记（用户 2026-12-03 定）：公司主体、往来单位、它们的资料与
// 注册号类型只收此刻启用着的国家和币种，未配置与已停用同样不收；已经登记的不受影响。裁决在服务端，这里只把话说对。

import { labelFor } from '../../vocabulary/status';
import type {
  ApiResult,
  EnablementAnswerBody,
  EnablementKind,
  EnablementRecord,
  EnablementRegistrationPayload,
  EnablementRevisionRecord,
  EnablementStanding,
} from './api';

/** 页头那一句：说清启用管什么——哪些登记只能用启用了的，未配置与已停用一样选不到。 */
export const enablementScopeNote = '登记公司主体、往来单位、它们的资料和注册号类型时，只能用这里已启用的；未配置和已停用的都选不到。';

/** 此刻状态的显示词；集外取值原样显示。 */
export function enablementLabel(standing: string): string {
  return labelFor(standing);
}

/** 读回的行按码索引。 */
export function enablementByCode(records: readonly EnablementRecord[]): Map<string, EnablementRecord> {
  return new Map(records.map((record) => [record.code, record]));
}

/** 某个码此刻的状态：册上没有行（或没有生效的行）就是未配置。 */
export function standingOf(byCode: ReadonlyMap<string, EnablementRecord>, code: string): EnablementStanding {
  return byCode.get(code)?.standing ?? 'NOT_CONFIGURED';
}

/** 启用状态筛：全部，或封闭三词里的一种。 */
export type EnablementStandingChoice = 'ALL' | EnablementStanding;

const standingChoiceOrder = ['ENABLED', 'DISABLED', 'NOT_CONFIGURED'] as const satisfies readonly EnablementStanding[];

/** 三种状态各一格，没出现的也留着、计数是 0。次序固定，不跟着谁多谁少换。 */
export function enablementStandingCounts(
  codes: readonly string[],
  byCode: ReadonlyMap<string, EnablementRecord>,
): { standing: EnablementStanding; label: string; count: number }[] {
  const counts = new Map<EnablementStanding, number>(standingChoiceOrder.map((standing) => [standing, 0]));
  for (const code of codes) {
    const standing = standingOf(byCode, code);
    counts.set(standing, (counts.get(standing) ?? 0) + 1);
  }
  return standingChoiceOrder.map((standing) => ({ standing, label: enablementLabel(standing), count: counts.get(standing) ?? 0 }));
}

/** 按启用状态留行。ALL 不动次序；其余只留此刻状态正好是那一种的。 */
export function filterByEnablementStanding<Row extends { code: string }>(
  rows: readonly Row[],
  choice: EnablementStandingChoice,
  byCode: ReadonlyMap<string, EnablementRecord>,
): Row[] {
  if (choice === 'ALL') return [...rows];
  return rows.filter((row) => standingOf(byCode, row.code) === choice);
}

/**
 * 启用状态这一维管得着的行：目录里已废止的码（ISO 撤销了的币种）不能新启用，「未配置」「已停用」对它没有意义，不进这三格；
 * 只有它此刻还启用着（废止之前启用的，等人来停）才算进「已启用」。retired 不给即没有废止这回事。
 */
export function rowsInEnablementScope<Row extends { code: string }>(
  rows: readonly Row[],
  byCode: ReadonlyMap<string, EnablementRecord>,
  retired?: (row: Row) => boolean,
): Row[] {
  if (retired === undefined) return [...rows];
  return rows.filter((row) => !retired(row) || standingOf(byCode, row.code) === 'ENABLED');
}

// 读口使用 RFC3339Nano。在同一毫秒内还须比较小数秒余下的六位，防止提前切换未来修订。
export function compareEnablementTimes(left: string, right: string): number {
  const difference = Date.parse(left) - Date.parse(right);
  if (difference !== 0) return difference;
  const fraction = (value: string) => Number((value.match(/\.(\d+)/)?.[1] ?? '').padEnd(9, '0').slice(3, 9));
  return fraction(left) - fraction(right);
}

/**
 * 此刻生效的那一笔，登记人在这一笔上。读回只把登记人放在各修订里，不放在码的汇总上；
 * 哪一笔说了算与 EnablementStandingAt 同一条：生效时点不晚于这份读回的 asOf，先比生效时点、再比修订。
 * 没有这样的一笔（没登记，或全是以后才生效）就没有登记人。asOf 解析不了时不猜是谁。
 */
export function currentEnablement(record: EnablementRecord | undefined, asOf: string): EnablementRevisionRecord | null {
  let standing: EnablementRevisionRecord | null = null;
  for (const row of record?.history ?? []) {
    const from = compareEnablementTimes(row.effectiveFrom, asOf);
    if (Number.isNaN(from) || from > 0) continue;
    const order = standing ? compareEnablementTimes(row.effectiveFrom, standing.effectiveFrom) : 1;
    if (standing === null || order > 0 || (order === 0 && row.revision > standing.revision)) standing = row;
  }
  return standing;
}

/** 这一行能做的动作：已启用的只能停用，其余（已停用、未配置）都是启用。 */
export type EnablementAction = 'ENABLE' | 'DISABLE';

export function actionFor(standing: EnablementStanding): EnablementAction {
  return standing === 'ENABLED' ? 'DISABLE' : 'ENABLE';
}

export function actionLabel(action: EnablementAction): string {
  return action === 'ENABLE' ? '启用' : '停用';
}

/**
 * 下一笔登记的载荷。修订号接册上最新的；生效时点取“此刻”与“册上最晚的生效时点”中较晚的一个——登记册不收早于前一笔的生效时点，
 * 本机的钟若比上一位登记者的慢，直接取本机此刻会被拒。来源单据去首尾空白，空就不带。
 */
export function nextRegistration(
  kind: EnablementKind,
  code: string,
  record: EnablementRecord | undefined,
  action: EnablementAction,
  source: string,
  now: Date,
): EnablementRegistrationPayload {
  const latestEffective = (record?.history ?? []).reduce<number>(
    (latest, row) => Math.max(latest, Date.parse(row.effectiveFrom)),
    Number.NEGATIVE_INFINITY,
  );
  const effective = new Date(Math.max(now.getTime(), Number.isNaN(latestEffective) ? now.getTime() : latestEffective));
  const trimmed = source.trim();
  return {
    kind,
    code,
    revision: (record?.latestRevision ?? 0) + 1,
    status: action === 'ENABLE' ? 'ENABLED' : 'DISABLED',
    effectiveFrom: effective.toISOString(),
    ...(trimmed === '' ? {} : { source: trimmed }),
  };
}

/** 来源单据的字数上限，与登记册的上限同一个数。 */
export const ENABLEMENT_SOURCE_LIMIT = 200;

/** 本地只拦来源单据过长；别的一律送上去让登记册答。 */
export function sourceProblem(source: string): string | null {
  return [...source.trim()].length > ENABLEMENT_SOURCE_LIMIT ? `来源单据最多 ${ENABLEMENT_SOURCE_LIMIT} 个字。` : null;
}

export type EnablementOutcomeNote = { landed: boolean; text: string };

const refusalText: Record<string, string> = {
  CODE_NOT_IN_CATALOGUE: '目录里没有这个码，请刷新页面后再试。',
  REVISION_OUT_OF_SEQUENCE: '这一行刚被别人改过，请刷新后再试。',
  EFFECTIVE_BEFORE_PRIOR: '生效时间早于上一次登记，请刷新后再试。',
  INPUT_NOT_WELL_FORMED: '填写的内容有误，请检查后再试。',
};

/**
 * 登记答复的人话。landed 为真表示“册上现在就是这一笔”（新登记，或同样的内容早已登过），页面据此关窗并重取；
 * 其余都不关窗，把原因摆在窗里。接入那几格（未配置、凭证被拒、未授予）和传输失败不在业务答复里，也走这里说人话。
 */
export function enablementOutcomeNote(answer: ApiResult<EnablementAnswerBody>, action: EnablementAction): EnablementOutcomeNote {
  const verb = actionLabel(action);
  switch (answer.kind) {
    case 'outcome': {
      const body = answer.body;
      if (body.outcome === 'REGISTERED') return { landed: true, text: `已${verb}。` };
      if (body.outcome === 'ALREADY_REGISTERED') return { landed: true, text: `这一次的${verb}早已登记过。` };
      if (body.outcome === 'CONTENT_CONFLICT') return { landed: false, text: '这一行刚被别人用不同的内容登记过，请刷新后再试。' };
      return { landed: false, text: refusalText[body.refusalReason ?? ''] ?? '没有登记成功，请刷新后再试。' };
    }
    case 'unconfigured':
      return { landed: false, text: '登记功能还没有开通，请联系管理员。' };
    case 'loginRequired':
      return { landed: false, text: '登录已过期，请重新登录后再试。' };
    case 'notGranted':
      return { landed: false, text: '你没有登记启用范围的权限，请联系管理员。' };
    case 'callerProblem':
      return { landed: false, text: answer.detail ?? '提交的内容有误，请检查后再试。' };
    case 'noAnswer':
      return { landed: false, text: '系统暂时没有给出答复，这一次是否登记上了还不清楚，请刷新后确认。' };
    case 'transport':
      return { landed: false, text: '没有连上系统，请稍后再试。' };
  }
}

/** 动作的确认语：说清楚这一步之后什么能做、什么不能做，以及已经登记的不受影响。 */
export function confirmMessage(action: EnablementAction, name: string): string {
  return action === 'ENABLE'
    ? `启用${name}。启用之后，登记公司主体、往来单位、它们的资料和注册号类型时才选得到它。`
    : `停用${name}。停用之后新的登记不能再用它；已经登记的公司主体、往来单位和资料不受影响。`;
}

/** 勾选的码里这一动作还用得着的那些：启用只对此刻没启用的，停用只对此刻启用着的。次序照 codes。 */
export function bulkTargets(codes: readonly string[], byCode: ReadonlyMap<string, EnablementRecord>, action: EnablementAction): string[] {
  return codes.filter((code) => (standingOf(byCode, code) === 'ENABLED') === (action === 'DISABLE'));
}

/** 成批动作的确认语：只说后果，与逐个做时同一句；是几个已经在窗口标题上。 */
export function bulkConfirmMessage(action: EnablementAction): string {
  return action === 'ENABLE'
    ? '启用之后，登记公司主体、往来单位、它们的资料和注册号类型时才选得到它们。'
    : '停用之后新的登记不能再用它们；已经登记的公司主体、往来单位和资料不受影响。';
}

/**
 * 成批登记完的那句话；全都登记上了是 null（页面关窗即可）。没登记上的逐个点名带原因：一批里常是个别几行刚被别人改过，
 * 人要知道是哪几行。
 */
export function bulkOutcomeNote(action: EnablementAction, landed: number, failed: readonly { name: string; text: string }[]): string | null {
  if (failed.length === 0) return null;
  const done = landed > 0 ? `${landed} 个已${actionLabel(action)}；` : '';
  return `${done}${failed.length} 个没登记上：${failed.map((row) => `${row.name}（${row.text}）`).join('；')}`;
}

/** 列表上的状态格怎么显示：没读到时不假装“未配置”。 */
export type StandingCell = { kind: 'standing'; standing: EnablementStanding } | { kind: 'loading' } | { kind: 'unreadable' };

export function standingCell(
  answer: ApiResult<{ enablements: EnablementRecord[] }> | null,
  byCode: ReadonlyMap<string, EnablementRecord>,
  code: string,
): StandingCell {
  if (answer === null) return { kind: 'loading' };
  if (answer.kind !== 'outcome') return { kind: 'unreadable' };
  return { kind: 'standing', standing: standingOf(byCode, code) };
}
