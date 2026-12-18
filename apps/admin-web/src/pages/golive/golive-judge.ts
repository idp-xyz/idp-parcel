// 上线向导的判读：一项判据此刻是什么状态、一步算不算做完、下一步去哪。纯 TypeScript，node:test 钉着；各步的判据与取数在
// golive-steps.ts，页面在 GoLiveGuidePage.tsx。
//
// 判读只认服务端读口已经答出来的东西：读口答了才判「做到 / 没做到」。读不到不当没做到——未接通、无权查看、暂时读不到三种各说
// 各的，与工作台的队列读数同一套（my-work/work-queues.ts），实施人员才分得清是没登，还是自己看不见。

import type { QueueAnswer as TodoAnswer } from '../my-work/work-queues';

/** 判据对读口答复的结论：做到没有，外加一句此刻的事实（「已登 3 家，1 家可开票」），给人核对用。 */
export interface CheckVerdict {
  met: boolean;
  fact?: string;
}

export type CheckState =
  | { kind: 'loading' }
  | { kind: 'met'; fact?: string }
  | { kind: 'unmet'; fact?: string }
  | { kind: 'unconfigured' }
  | { kind: 'denied' }
  | { kind: 'unavailable' };

export function checkStateOf<Body>(answer: TodoAnswer<Body> | null, judge: (body: Body) => CheckVerdict): CheckState {
  if (answer === null) return { kind: 'loading' };
  switch (answer.kind) {
    case 'outcome': {
      const verdict = judge(answer.body);
      return verdict.met ? { kind: 'met', fact: verdict.fact } : { kind: 'unmet', fact: verdict.fact };
    }
    case 'unconfigured':
      return { kind: 'unconfigured' };
    case 'loginRequired':
    case 'notGranted':
      return { kind: 'denied' };
    default:
      return { kind: 'unavailable' };
  }
}

/** 判据那一行后面的说明：做到了写事实；读不到时说为什么，不写「没做」。 */
export function checkStateText(state: CheckState): string {
  switch (state.kind) {
    case 'loading':
      return '正在读取…';
    case 'met':
      return state.fact ?? '已完成';
    case 'unmet':
      return state.fact ?? '未完成';
    case 'unconfigured':
      return '该项数据的接入尚未配置，无法判断';
    case 'denied':
      return '当前账号无权查看此项，无法判断；请换用有查看权限的账号';
    case 'unavailable':
      return '本次未读取到，请稍后重新判断';
  }
}

/**
 * 一步的状态。只看必做的判据：全做到才算做完；有一项读口答了「没做到」就是待做；都没答「没做到」、但有读不到的，是判断不了
 * ——不算做完，也不催人去做，页面照实说看不到哪几项。可选判据只作提醒，不挡这一步。
 */
export type StepState = 'loading' | 'done' | 'todo' | 'unknown';

export interface JudgedCheck {
  optional?: boolean;
  state: CheckState;
}

export function stepStateOf(checks: readonly JudgedCheck[]): StepState {
  const required = checks.filter((check) => !check.optional);
  if (required.some((check) => check.state.kind === 'unmet')) return 'todo';
  if (required.some((check) => check.state.kind === 'loading')) return 'loading';
  if (required.every((check) => check.state.kind === 'met')) return 'done';
  return 'unknown';
}

export const stepStateLabels: Record<StepState, string> = {
  loading: '判断中',
  done: '已完成',
  todo: '未完成',
  unknown: '无法判断',
};

/**
 * 下一步：按步的次序第一个待做（或还在判断）的。步的先后就是配置的依赖（后面的步要用前面登的东西），所以前一步没做完时不跳过它
 * 去推后面的。判断不了的步不挡在前面：它不是「没做完」，而是这个账号看不到——配置员看不到操作者册、管理员看不到运营数据，
 * 停在那里，主力实施人员的下一步就永远是「换账号」。没有待做的步、只剩判断不了的，答第一个判断不了的；全部做完答 null。
 */
export function nextStepIndex(states: readonly StepState[]): number | null {
  const pending = states.findIndex((state) => state === 'todo' || state === 'loading');
  if (pending !== -1) return pending;
  const unknown = states.findIndex((state) => state === 'unknown');
  return unknown === -1 ? null : unknown;
}

export interface GoLiveTarget {
  /** 用导航 id 取页名和判断访问权限。 */
  page: string;
  /** 同一页内需要定位具体业务时，给出完整地址。 */
  hash?: string;
}

/** 先去第一项未完成的必做判据，保留页内业务定位。其次是无法判断的必做判据，最后才是步骤首页。 */
export function nextTargetOf(checks: readonly (JudgedCheck & GoLiveTarget)[], fallback: string): GoLiveTarget {
  const target = checks.find((check) => !check.optional && check.state.kind === 'unmet')
    ?? checks.find((check) => !check.optional && check.state.kind !== 'met');
  return target ? { page: target.page, hash: target.hash } : { page: fallback };
}

export function progressOf(states: readonly StepState[]): { done: number; total: number } {
  return { done: states.filter((state) => state === 'done').length, total: states.length };
}

/**
 * 下一步那块的一句话：待做时说还差哪几项（读口答了的事实一并带上）；判断不了时说哪几项看不到、该怎么办。只数必做的判据。
 */
export function nextStepSentence(step: {
  state: StepState;
  checks: readonly (JudgedCheck & { label: string })[];
}): string {
  const required = step.checks.filter((check) => !check.optional);
  switch (step.state) {
    case 'todo': {
      const missing = required.filter((check) => check.state.kind === 'unmet');
      const items = missing.map((check) => {
        const fact = check.state.kind === 'unmet' ? check.state.fact : undefined;
        return fact ? `${check.label}（${fact}）` : check.label;
      });
      return `未完成：${items.join('；')}。`;
    }
    case 'unknown': {
      const hidden = required.filter((check) => check.state.kind !== 'met').map((check) => check.label);
      return `以下各项无法判断：${hidden.join('；')}。通常是当前账号无权查看这些数据，请换用有查看权限的账号，或请管理员添加查阅授予。`;
    }
    case 'loading':
      return '正在判断此步骤…';
    case 'done':
      return '此步骤已完成。';
  }
}

/** 一步里必做判据的点数：做到、读口答了没做到、读不到、还在读各几项。可选的不数。 */
export interface CheckTally {
  required: number;
  met: number;
  unmet: number;
  hidden: number;
  loading: number;
}

export function checkTallyOf(checks: readonly JudgedCheck[]): CheckTally {
  const tally: CheckTally = { required: 0, met: 0, unmet: 0, hidden: 0, loading: 0 };
  for (const check of checks) {
    if (check.optional) continue;
    tally.required += 1;
    if (check.state.kind === 'met') tally.met += 1;
    else if (check.state.kind === 'unmet') tally.unmet += 1;
    else if (check.state.kind === 'loading') tally.loading += 1;
    else tally.hidden += 1;
  }
  return tally;
}

/** 各步合计还有几项必做的没做到。只数读口答了「没做到」的；读不到的不是没做，不数进来催人。 */
export function outstandingOf(steps: readonly { checks: readonly JudgedCheck[] }[]): number {
  return steps.reduce((sum, step) => sum + checkTallyOf(step.checks).unmet, 0);
}

const openers = '（(【[';
const closers = '）)】]';

/** 判据没做到时列得出逐项的几种句式：句首的引子 → 页面上的说法。写法出自 golive-verdicts.ts。 */
const listLeads: readonly (readonly [string, string])[] = [
  ['缺：', '缺少'],
  ['重叠：', '版本重叠'],
  ['多个版本同时在用：', '多个版本同时在用'],
];

/**
 * 把判据没做到时那一句「缺：A、B 等 7 个」拆成逐项，页面一项一行地列——缺的常是带括注的长编码，挤在一句里读不下来。
 * 括号里的顿号不拆（「甲（应付账户、审核授权）」是一项）；句尾的「等 N 个」是总数，列出来的只是前几个。不是 listLeads
 * 那几种引子开头的事实（「已登记 0 项」「暂无」）答 null，原样显示。
 */
export function missingItemsOf(fact: string | undefined): { lead: string; items: string[]; total: number } | null {
  const matched = fact === undefined ? undefined : listLeads.find(([opener]) => fact.startsWith(opener));
  if (fact === undefined || matched === undefined) return null;
  let body = fact.slice(matched[0].length);
  let total: number | null = null;
  const tail = /^(.*) 等 (\d+) 个$/s.exec(body);
  if (tail) {
    body = tail[1] ?? '';
    total = Number(tail[2]);
  }
  const items: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of body) {
    if (openers.includes(char)) depth += 1;
    else if (closers.includes(char)) depth = Math.max(0, depth - 1);
    if (char === '、' && depth === 0) {
      if (current.trim() !== '') items.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim() !== '') items.push(current.trim());
  if (items.length === 0) return null;
  return { lead: matched[1], items, total: total ?? items.length };
}

/**
 * 缺的那一项常是「对象（缺什么或为什么）」：拆成两格，页面把对象与括注分两栏排。括注只认句尾那一对、且配得上对的括号；
 * 没有括注、或整项就是一对括号的，detail 答 null。
 */
export function missingItemParts(item: string): { subject: string; detail: string | null } {
  const last = item[item.length - 1];
  if (last === undefined || !closers.includes(last)) return { subject: item, detail: null };
  let depth = 0;
  for (let at = item.length - 1; at >= 0; at -= 1) {
    const char = item[at] ?? '';
    if (closers.includes(char)) depth += 1;
    else if (openers.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        const subject = item.slice(0, at).trim();
        const detail = item.slice(at + 1, -1).trim();
        return subject === '' || detail === '' ? { subject: item, detail: null } : { subject, detail };
      }
    }
  }
  return { subject: item, detail: null };
}
