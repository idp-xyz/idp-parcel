import { ArrowRight, ListChecks } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { pageTitleById } from '../../navigation';
import { statusToneSurface, statusToneText } from '../../components/status-tone';
import { useHeldGrants } from '../use-operator-grants';
import { mayAdministerAccess, mayWriteRegistry } from '../operator-grants';
import { nextStepSentence } from './golive-judge';
import { goLiveSteps } from './golive-steps';
import { useGoLiveProgress } from './use-golive-progress';

// 工作台右栏的上线进度：只给登配置、管账号的人看（实施人员就是这两种人），有一步确知待做时摆一行「下一步去哪」。按步的次序读，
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
    <section className="rounded border border-idpxyz-border bg-idpxyz-bg">
      <h2 className="flex h-10 items-center gap-2 border-b border-idpxyz-border px-4 type-body font-bold text-idpxyz-textBright">
        <ListChecks className={`h-4 w-4 shrink-0 ${statusToneText.warning}`} aria-hidden />
        {pageTitleById['golive-guide']}
        <span className="ml-auto type-caption font-normal tabular-nums text-idpxyz-textMuted">
          {done} / {goLiveSteps.length} 步
        </span>
      </h2>
      <div className="px-4 py-3">
        <div className="h-1 overflow-hidden rounded-full bg-idpxyz-border" aria-hidden>
          <div className={`h-full rounded-full ${statusToneSurface.success}`} style={{ width: `${(done / goLiveSteps.length) * 100}%` }} />
        </div>
        <p className="mt-2.5 type-body font-bold text-idpxyz-textBright">
          下一步：第 {next.step.number} 步　{next.step.title}
        </p>
        {done !== progress.next ? (
          <p className="type-caption leading-4 text-idpxyz-textMuted">前 {progress.next} 步里有 {progress.next - done} 步当前账号无法判断</p>
        ) : null}
        <p className="mt-1 type-caption leading-5 text-idpxyz-text">{nextStepSentence(next)}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => open(next.page)}>
            前往{pageTitleById[next.page] ?? next.page}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => open('golive-guide')}>
            打开{pageTitleById['golive-guide']}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function GoLiveCard({ onNavigate }: { onNavigate?: (id: string) => void }) {
  const held = useHeldGrants();
  if (held === undefined || !(mayWriteRegistry(held) || mayAdministerAccess(held))) return null;
  return <GoLiveProgressLine onNavigate={onNavigate} />;
}
