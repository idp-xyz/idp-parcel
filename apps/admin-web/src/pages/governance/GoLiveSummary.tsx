import { Button } from '@idpxyz/ui-primitives';
import { pageTitleById } from '../../navigation';
import { goLiveSteps } from '../golive/golive-steps';
import { useGoLiveProgress } from '../golive/use-golive-progress';
import { goLiveTally } from './registration-forms';

/**
 * 提议阶段评审时摆在表单旁边的上线向导机检：16 步里系统判得出的做完了几步、下一步是哪一步。只供参考，不挡评审——评审评的是
 * 证据包，机检只是其中能自动看的那一小部分。
 */
export function GoLiveSummary() {
  const progress = useGoLiveProgress('all');
  const tally = goLiveTally(progress.steps.map((step) => step.state));
  const next = progress.next === null ? null : progress.steps[progress.next];
  return (
    <section className="space-y-1 rounded border border-idpxyz-border px-3 py-2">
      <p className="type-body font-semibold text-idpxyz-textBright">上线向导的自动判断（仅供参考，不影响评审）</p>
      <p className="type-caption text-idpxyz-textMuted">
        {progress.settled
          ? `共 ${goLiveSteps.length} 步：已完成 ${tally.done}，未完成 ${tally.todo}，当前账号无法判断 ${tally.unknown}。`
          : '正在判断各步骤…'}
      </p>
      {next && next.state === 'todo' ? (
        <p className="type-body text-idpxyz-text">
          接下来：第 {next.step.number} 步　{next.step.title}
        </p>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={() => (window.location.hash = '#/golive-guide')}>
        打开{pageTitleById['golive-guide'] ?? '上线向导'}
      </Button>
    </section>
  );
}
