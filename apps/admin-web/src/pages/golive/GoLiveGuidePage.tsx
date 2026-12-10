import { ArrowRight, CheckCircle2, Circle, CircleHelp, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById, pageTitleById } from '../../navigation';
import { statusToneBanner, statusToneSurface, statusToneText } from '../../components/status-tone';
import { checkStateText, nextStepSentence, progressOf, stepStateLabels, type CheckState, type StepState } from './golive-judge';
import { useGoLiveProgress, type JudgedStep } from './use-golive-progress';

// 上线向导页：16 步各一行，每步列出做完的标志与此刻的判断，顶上一块写下一步去哪一页。判读在 golive-judge.ts，各步的判据与
// 取数在 golive-steps.ts；本页只画。页名一律取导航（pageTitleById），不另起一套名字。

const info = moduleInfoById['golive-guide'];

function go(page: string) {
  // 与工作台「我的工作」行点同一条路：写 hash，外壳经 hashchange 回流开签。
  window.location.hash = `#/${page}`;
}

function StepIcon({ state }: { state: StepState }) {
  switch (state) {
    case 'done':
      return <CheckCircle2 className={`h-4 w-4 shrink-0 ${statusToneText.success}`} aria-hidden />;
    case 'todo':
      return <Circle className={`h-4 w-4 shrink-0 ${statusToneText.warning}`} aria-hidden />;
    case 'unknown':
      return <CircleHelp className="h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />;
    case 'loading':
      return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-idpxyz-textMuted" aria-hidden />;
  }
}

function checkTone(state: CheckState): string {
  if (state.kind === 'met') return statusToneText.success;
  if (state.kind === 'unmet') return statusToneText.warning;
  return 'text-idpxyz-textMuted';
}

function checkMark(state: CheckState): string {
  if (state.kind === 'met') return '✓';
  if (state.kind === 'unmet') return '○';
  if (state.kind === 'loading') return '…';
  return '?';
}

function StepRow({ judged, isNext }: { judged: JudgedStep; isNext: boolean }) {
  const { step, checks, state } = judged;
  return (
    <li className={`rounded border ${isNext ? 'border-[color:var(--ds-status-warning-border)]' : 'border-idpxyz-border'}`}>
      <details open={state !== 'done'}>
        <summary className="flex cursor-pointer items-center gap-2 px-3 py-2">
          <StepIcon state={state} />
          <span className="type-body font-bold text-idpxyz-textBright">
            第 {step.number} 步　{step.title}
          </span>
          <span className="ml-auto shrink-0 type-caption text-idpxyz-textMuted">{stepStateLabels[state]}</span>
        </summary>
        <div className="border-t border-idpxyz-border px-3 py-2">
          <p className="mb-2 type-body text-idpxyz-textMuted">{step.goal}</p>
          {checks.length > 0 ? (
            <ul className="space-y-1">
              {checks.map((check) => (
                <li key={check.label} className="flex items-start gap-2 type-body">
                  <span className={`w-4 shrink-0 text-center ${checkTone(check.state)}`} aria-hidden>
                    {checkMark(check.state)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-idpxyz-text">{check.label}</span>
                    {check.optional ? <span className="ml-1 type-caption text-idpxyz-textMuted">（可选）</span> : null}
                    <span className="ml-2 type-caption text-idpxyz-textMuted">{checkStateText(check.state)}</span>
                  </span>
                  <button
                    type="button"
                    className="shrink-0 type-caption text-idpxyz-accent underline"
                    onClick={() => go(check.page)}
                  >
                    {pageTitleById[check.page] ?? check.page}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {step.manual && step.manual.length > 0 ? (
            <div className="mt-2">
              <p className="type-caption text-idpxyz-textMuted">系统判断不了、要人核对的：</p>
              <ul className="ml-6 list-disc type-caption text-idpxyz-textMuted">
                {step.manual.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </details>
    </li>
  );
}

export function GoLiveGuidePage() {
  const progress = useGoLiveProgress('all');
  const { done, total } = progressOf(progress.steps.map((step) => step.state));
  const next = progress.next === null ? null : progress.steps[progress.next];

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-[1080px] mx-auto px-6 py-6">
        <header className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="type-title font-bold text-idpxyz-textBright">{info.title}</h1>
            <p className="type-body leading-5 text-idpxyz-textMuted mt-1">
              新租户从开通到上线的 16 步。每步做完的标志由系统照各页此刻的数据判断；没做完的那一步，点后面的页名过去补。
              看不到的数据不当没做——换有查看权限的账号再看。
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={progress.reload}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重新判断
          </Button>
        </header>

        <div className="mb-4">
          <div className="mb-1 flex items-baseline justify-between type-caption text-idpxyz-textMuted">
            <span>
              已完成 {done} / {total} 步
            </span>
            {!progress.settled ? <span>正在判断…</span> : null}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded bg-idpxyz-border" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
            <div className={`h-full ${statusToneSurface.success}`} style={{ width: `${total === 0 ? 0 : (done / total) * 100}%` }} />
          </div>
        </div>

        {next ? (
          <section className={`mb-5 rounded border px-4 py-3 ${statusToneBanner[next.state === 'unknown' ? 'info' : 'warning']}`}>
            <p className="type-body font-bold">
              {next.state === 'unknown'
                ? `能判断的步都做完了；第 ${next.step.number} 步　${next.step.title}　判断不了`
                : `下一步：第 ${next.step.number} 步　${next.step.title}`}
            </p>
            <p className="mt-1 type-body">{nextStepSentence(next)}</p>
            <Button type="button" size="sm" className="mt-2" onClick={() => go(next.page)}>
              去{pageTitleById[next.page] ?? next.page}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </section>
        ) : progress.settled ? (
          <section className={`mb-5 rounded border px-4 py-3 ${statusToneBanner.success}`}>
            <p className="type-body font-bold">16 步都做完了</p>
            <p className="mt-1 type-body">
              系统能判断的标志都已做到。各步下面「要人核对」的几条照单核一遍，再到
              <button type="button" className="mx-1 text-idpxyz-accent underline" onClick={() => go('stage-admission')}>
                {pageTitleById['stage-admission']}
              </button>
              看本公司的生产写入放了几项。
            </p>
          </section>
        ) : null}

        <ol className="space-y-2">
          {progress.steps.map((judged, index) => (
            <StepRow key={judged.step.number} judged={judged} isNext={index === progress.next} />
          ))}
        </ol>
      </div>
    </div>
  );
}
