import { useEffect, useState } from 'react';
import { mayOpenPage, type NavigationStanding } from '../../navigation-access';
import { approvalChanges } from '../operator-access/approval-changes';
import { useNavigationStanding } from '../use-navigation-standing';
import { nextTargetOf, type GoLiveTarget, nextStepIndex, stepStateOf, type CheckState, type StepState } from './golive-judge';
import { goLiveSteps, type GoLiveStep } from './golive-steps';

// 上线向导的取数：各步判据各读一次读口，读口按判据动态引入（golive-steps.ts），工作台引这只钩子也不把各域的 api 钉进入口块。
//
// 两种读法。向导页全读：16 步一眼看全。工作台只要「下一步是哪一步」，按步的次序读，读到第一个待做的那一步就停——下一步
// 本来就是按次序第一个待做的（golive-judge.ts 的 nextStepIndex），后面的步不必为首页读；判断不了的步照读过去，它不挡下一步。

export interface JudgedCheck extends GoLiveTarget {
  label: string;
  canOpen: boolean;
  optional?: boolean;
  why?: string;
  how?: string;
  state: CheckState;
}

export interface JudgedStep extends GoLiveTarget {
  step: GoLiveStep;
  checks: JudgedCheck[];
  state: StepState;
  canOpen: boolean;
}

export interface GoLiveProgress {
  steps: JudgedStep[];
  /** 下一步在 steps 里的下标；全部做完是 null。按次序读时，没读到的步不在 steps 里。 */
  next: number | null;
  /** 判完了：全读时每一项都答了；按次序读时读到了下一步（或全部做完）。 */
  settled: boolean;
  reload: () => void;
}

function judged(step: GoLiveStep, states: readonly CheckState[], standing: NavigationStanding): JudgedStep {
  const checks = step.checks.map((check, index) => ({
    label: check.label,
    page: check.page,
    hash: check.hash,
    canOpen: mayOpenPage(check.page, standing),
    optional: check.optional,
    why: check.why,
    how: check.how,
    state: states[index] ?? { kind: 'loading' as const },
  }));
  const target = nextTargetOf(checks, step.pages[0]);
  return { step, checks, state: stepStateOf(checks), ...target, canOpen: mayOpenPage(target.page, standing) };
}

async function judgeStep(step: GoLiveStep): Promise<CheckState[]> {
  return Promise.all(step.checks.map((check) => check.judge().catch((): CheckState => ({ kind: 'unavailable' }))));
}

export function useGoLiveProgress(mode: 'all' | 'untilNext'): GoLiveProgress {
  const { navigation } = useNavigationStanding();
  const [states, setStates] = useState<Record<number, CheckState[]>>({});
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStates({});
    const record = (index: number, value: CheckState[]) => {
      if (!cancelled) setStates((previous) => ({ ...previous, [index]: value }));
    };
    if (mode === 'all') {
      // 规则保存后只重查涉及审批规则的步骤。早先的慢请求不能覆盖新结果。
      const versions = new Map<number, number>();
      const refresh = (step: GoLiveStep, index: number) => {
        const version = (versions.get(index) ?? 0) + 1;
        versions.set(index, version);
        void judgeStep(step).then((value) => {
          if (versions.get(index) === version) record(index, value);
        });
      };
      goLiveSteps.forEach(refresh);
      const recheckRules = () =>
        goLiveSteps.forEach((step, index) => {
          if (step.pages.includes('approval-rules')) refresh(step, index);
        });
      approvalChanges.addEventListener('change', recheckRules);
      return () => {
        cancelled = true;
        approvalChanges.removeEventListener('change', recheckRules);
      };
    } else {
      void (async () => {
        for (const [index, step] of goLiveSteps.entries()) {
          const value = await judgeStep(step);
          record(index, value);
          const state = stepStateOf(step.checks.map((check, i) => ({ optional: check.optional, state: value[i] })));
          if (cancelled || (state !== 'done' && state !== 'unknown')) return;
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [mode, reloadKey]);

  const read = goLiveSteps.flatMap((step, index) => (states[index] ? [judged(step, states[index], navigation)] : []));
  const steps = mode === 'all' ? goLiveSteps.map((step, index) => judged(step, states[index] ?? [], navigation)) : read;
  const stateList = steps.map((step) => step.state);
  const next = nextStepIndex(stateList);
  const settled =
    mode === 'all'
      ? Object.keys(states).length === goLiveSteps.length
      : read.length === goLiveSteps.length || read.some((step) => step.state !== 'done' && step.state !== 'unknown');
  return { steps, next: settled || mode === 'all' ? next : null, settled, reload: () => setReloadKey((key) => key + 1) };
}
