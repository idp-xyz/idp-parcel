// 上线向导的判读：一项判据此刻是什么状态、一步算不算做完、下一步去哪。纯 TypeScript，node:test 钉着；各步的判据与取数在
// golive-steps.ts，页面在 GoLiveGuidePage.tsx。
//
// 判读只认服务端读口已经答出来的东西：读口答了才判「做到 / 没做到」。读不到不当没做到——未接通、无权查看、暂时读不到三种各说
// 各的，与工作台「今日待办」同一套（my-work/today-todo.ts），实施人员才分得清是没登，还是自己看不见。

import type { TodoAnswer } from '../my-work/today-todo';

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
      return state.fact ?? '已做到';
    case 'unmet':
      return state.fact ?? '还没做';
    case 'unconfigured':
      return '这项数据的接入还没配置好，判断不了';
    case 'denied':
      return '你的账号看不到这一项，判断不了；换有查看权限的账号再看';
    case 'unavailable':
      return '这次没有读到，稍后刷新再看';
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
  loading: '正在判断',
  done: '已完成',
  todo: '待做',
  unknown: '判断不了',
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

/** 下一步里该先去的那一页：第一项没做到（或判断不了）的必做判据所在的页；都没有就取这一步的头一页。 */
export function nextPageOf(checks: readonly (JudgedCheck & { page: string })[], fallback: string): string {
  const pending = checks.find((check) => !check.optional && check.state.kind === 'unmet');
  if (pending) return pending.page;
  const unknown = checks.find((check) => !check.optional && check.state.kind !== 'met');
  return unknown ? unknown.page : fallback;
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
      return `还差：${items.join('；')}。`;
    }
    case 'unknown': {
      const hidden = required.filter((check) => check.state.kind !== 'met').map((check) => check.label);
      return `这几项判断不了：${hidden.join('；')}。多半是你的账号看不到这些数据，换有查看权限的账号再看，或请管理员给你加上查阅授予。`;
    }
    case 'loading':
      return '正在判断这一步…';
    case 'done':
      return '这一步已经做完。';
  }
}
