import { useEffect, useState } from 'react';
import { nextPageOf, nextStepIndex, stepStateOf, type CheckState, type StepState } from './golive-judge';
import { goLiveSteps, type GoLiveStep } from './golive-steps';

// 上线向导的取数：各步判据各读一次读口，读口按判据动态引入（golive-steps.ts），工作台引这只钩子也不把各域的 api 钉进入口块。
//
// 两种读法。向导页全读：16 步一眼看全。工作台只要「下一步是哪一步」，按步的次序读，读到第一个待做的那一步就停——下一步
// 本来就是按次序第一个待做的（golive-judge.ts 的 nextStepIndex），后面的步不必为首页读；判断不了的步照读过去，它不挡下一步。

export interface JudgedCheck {
  label: string;
  page: string;
  optional?: boolean;
  why?: string;
  how?: string;
  state: CheckState;
}

export interface JudgedStep {
  step: GoLiveStep;
  checks: JudgedCheck[];
  state: StepState;
  /** 这一步该先去的那一页。 */
  page: string;
}

export interface GoLiveProgress {
  steps: JudgedStep[];
  /** 下一步在 steps 里的下标；全部做完是 null。按次序读时，没读到的步不在 steps 里。 */
  next: number | null;
  /** 判完了：全读时每一项都答了；按次序读时读到了下一步（或全部做完）。 */
  settled: boolean;
  reload: () => void;
}

function judged(step: GoLiveStep, states: readonly CheckState[]): JudgedStep {
  const checks = step.checks.map((check, index) => ({
    label: check.label,
    page: check.page,
    optional: check.optional,
    why: check.why,
    how: check.how,
    state: states[index] ?? { kind: 'loading' as const },
  }));
  return { step, checks, state: stepStateOf(checks), page: nextPageOf(checks, step.pages[0]) };
}

async function judgeStep(step: GoLiveStep): Promise<CheckState[]> {
  return Promise.all(step.checks.map((check) => check.judge().catch((): CheckState => ({ kind: 'unavailable' }))));
}

export function useGoLiveProgress(mode: 'all' | 'untilNext'): GoLiveProgress {
  const [states, setStates] = useState<Record<number, CheckState[]>>({});
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStates({});
    const record = (index: number, value: CheckState[]) => {
      if (!cancelled) setStates((previous) => ({ ...previous, [index]: value }));
    };
    if (mode === 'all') {
      goLiveSteps.forEach((step, index) => void judgeStep(step).then((value) => record(index, value)));
    } else {
      void (async () => {
        for (const [index, step] of goLiveSteps.entries()) {
          const value = await judgeStep(step);
          record(index, value);
          const state = judged(step, value).state;
          if (cancelled || (state !== 'done' && state !== 'unknown')) return;
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [mode, reloadKey]);

  const read = goLiveSteps.flatMap((step, index) => (states[index] ? [judged(step, states[index])] : []));
  const steps = mode === 'all' ? goLiveSteps.map((step, index) => judged(step, states[index] ?? [])) : read;
  const stateList = steps.map((step) => step.state);
  const next = nextStepIndex(stateList);
  const settled =
    mode === 'all'
      ? Object.keys(states).length === goLiveSteps.length
      : read.length === goLiveSteps.length || read.some((step) => step.state !== 'done' && step.state !== 'unknown');
  return { steps, next: settled || mode === 'all' ? next : null, settled, reload: () => setReloadKey((key) => key + 1) };
}
