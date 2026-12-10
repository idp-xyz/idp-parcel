import { ArrowRight, ListChecks } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { pageTitleById } from '../../navigation';
import { statusToneText } from '../../components/status-tone';
import { useHeldGrants } from '../use-operator-grants';
import { mayAdministerAccess, mayWriteRegistry } from '../operator-grants';
import { nextStepSentence } from './golive-judge';
import { goLiveSteps } from './golive-steps';
import { useGoLiveProgress } from './use-golive-progress';

// 工作台顶上的上线进度：只给登配置、管账号的人看（实施人员就是这两种人），有一步确知待做时摆一行「下一步去哪」。按步的次序读，
// 读到第一个待做的那一步就停（use-golive-progress.ts）。全部做完不摆；只剩这个账号判断不了的步也不摆——首页不催人去做看不见的
// 事，那几步在上线向导页上照实写着；判断还没出来时也不摆，免得一闪而过。

function GoLiveProgressLine({ onNavigate }: { onNavigate?: (id: string) => void }) {
  const progress = useGoLiveProgress('untilNext');
  if (!progress.settled || progress.next === null) return null;
  const next = progress.steps[progress.next];
  if (next.state !== 'todo') return null;
  const done = progress.steps.filter((step) => step.state === 'done').length;
  const open = (page: string) => (onNavigate ? onNavigate(page) : (window.location.hash = `#/${page}`));
  return (
    <section className="mb-4 rounded border border-[color:var(--ds-status-warning-border)] px-4 py-3">
      <div className="flex items-center gap-2">
        <ListChecks className={`h-4 w-4 shrink-0 ${statusToneText.warning}`} aria-hidden />
        <span className="type-body font-bold text-idpxyz-textBright">
          上线向导：下一步是第 {next.step.number} 步　{next.step.title}
        </span>
        <span className="ml-auto shrink-0 type-caption text-idpxyz-textMuted">
          {done === progress.next
            ? `共 ${goLiveSteps.length} 步，前面 ${done} 步都已完成`
            : `共 ${goLiveSteps.length} 步，前面 ${progress.next} 步里 ${done} 步已完成，其余你的账号判断不了`}
        </span>
      </div>
      <p className="mt-1 type-body text-idpxyz-text">{nextStepSentence(next)}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => open(next.page)}>
          去{pageTitleById[next.page] ?? next.page}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => open('golive-guide')}>
          打开{pageTitleById['golive-guide']}
        </Button>
      </div>
    </section>
  );
}

export function GoLiveCard({ onNavigate }: { onNavigate?: (id: string) => void }) {
  const held = useHeldGrants();
  if (held === undefined || !(mayWriteRegistry(held) || mayAdministerAccess(held))) return null;
  return <GoLiveProgressLine onNavigate={onNavigate} />;
}
