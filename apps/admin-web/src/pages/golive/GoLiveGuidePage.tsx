import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, Circle, CircleHelp, ClipboardCheck, Loader2, RefreshCw, UserRound } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById, pageTitleById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner, statusToneSurface, statusToneText, type StatusTone } from '../../components/status-tone';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { checkStateText, checkTallyOf, missingItemParts, missingItemsOf, outstandingOf, progressOf, stepStateLabels, type CheckState, type StepState } from './golive-judge';
import { goLivePhases, phaseOfStep } from './golive-phases';
import { goLiveSteps } from './golive-steps';
import { useGoLiveProgress, type JudgedCheck, type JudgedStep } from './use-golive-progress';

// 上线向导页。左边是按阶段分组的步骤栏，右边一次只摆一步：没做到的排在最前，各写明影响与操作路径、带一枚前往的按钮，做到
// 的收在后面。十几步全摊在一列时，待做的几步同时展开成一面墙，差的那一项埋在十几行已做到的中间；分成「栏 + 一步」之后，
// 走到哪一段看左边，这一步还差什么看右边。判读在 golive-judge.ts，各步的判据与取数在 golive-steps.ts，阶段在 golive-phases.ts；本页只画。
// 页名一律取导航（pageTitleById），不另起一套名字。

const info = moduleInfoById['golive-guide'];

/** 选中的步记在地址上：刷新、把链接发给同事，看到的是同一步。 */
const STEP_PARAM = 'step';

function go(page: string, hash?: string) {
  // 与工作台「我的工作」行点同一条路：写 hash，外壳经 hashchange 回流开签。
  window.location.hash = hash ?? `#/${page}`;
}

function stepInAddress(): number | null {
  // 外壳把各张标签都留在挂载态，别的页的地址上同名的键不是给本页的。
  if (!window.location.hash.startsWith('#/golive-guide')) return null;
  const raw = hashQueryValue(window.location.hash, STEP_PARAM);
  if (raw === '') return null;
  const number = Number(raw);
  return goLiveSteps.some((step) => step.number === number) ? number : null;
}

function StepIcon({ state, className = 'h-4 w-4' }: { state: StepState; className?: string }) {
  switch (state) {
    case 'done':
      return <CheckCircle2 className={`${className} shrink-0 ${statusToneText.success}`} aria-hidden />;
    case 'todo':
      return <Circle className={`${className} shrink-0 ${statusToneText.warning}`} aria-hidden />;
    case 'unknown':
      return <CircleHelp className={`${className} shrink-0 text-idpxyz-textMuted`} aria-hidden />;
    case 'loading':
      return <Loader2 className={`${className} shrink-0 animate-spin text-idpxyz-textMuted`} aria-hidden />;
  }
}

function StateTag({ state }: { state: StepState }) {
  const tone = state === 'done' ? statusToneBanner.success : state === 'todo' ? statusToneBanner.warning : 'border-idpxyz-border text-idpxyz-textMuted';
  return <span className={`shrink-0 rounded-full border px-2 py-0.5 type-caption ${tone}`}>{stepStateLabels[state]}</span>;
}

/** 总进度的圆环：做完几步占一圈的几分之几。 */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const radius = 20;
  const around = 2 * Math.PI * radius;
  const share = total === 0 ? 0 : done / total;
  return (
    <svg viewBox="0 0 48 48" className="h-12 w-12 shrink-0 -rotate-90" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="已完成的步数">
      <circle cx="24" cy="24" r={radius} fill="none" strokeWidth="5" stroke="currentColor" className="text-idpxyz-border" />
      <circle
        cx="24"
        cy="24"
        r={radius}
        fill="none"
        strokeWidth="5"
        strokeLinecap="round"
        stroke="currentColor"
        strokeDasharray={`${around * share} ${around}`}
        className={statusToneText.success}
      />
    </svg>
  );
}

function StepRail({ steps, selected, next, onSelect }: { steps: readonly JudgedStep[]; selected: number; next: number | null; onSelect: (number: number) => void }) {
  return (
    <nav aria-label="上线步骤" className="rounded border border-idpxyz-border bg-idpxyz-editor p-2 lg:sticky lg:top-4 lg:self-start">
      {goLivePhases.map((phase) => {
        const members = steps.filter((judged) => phase.steps.includes(judged.step.number));
        const done = members.filter((judged) => judged.state === 'done').length;
        return (
          <section key={phase.title} className="mb-1 last:mb-0">
            <h2 className="flex items-baseline justify-between gap-2 px-2 pb-1 pt-2 type-caption text-idpxyz-textMuted" title={phase.note}>
              <span className="font-bold">{phase.title}</span>
              <span className="tabular-nums">
                {done}/{members.length}
              </span>
            </h2>
            <ul>
              {members.map((judged) => {
                const { number, title } = judged.step;
                const tally = checkTallyOf(judged.checks);
                const isSelected = number === selected;
                return (
                  <li key={number}>
                    <button
                      type="button"
                      aria-current={isSelected ? 'step' : undefined}
                      onClick={() => onSelect(number)}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left type-body ${
                        isSelected ? 'bg-idpxyz-activeItem font-bold text-idpxyz-textBright' : 'text-idpxyz-text hover:bg-idpxyz-hover'
                      }`}
                    >
                      <StepIcon state={judged.state} />
                      <span className="w-5 shrink-0 text-right font-normal tabular-nums text-idpxyz-textMuted">{number}</span>
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      {number === next ? <span className={`shrink-0 rounded-full border px-1.5 type-caption font-normal ${statusToneBanner.warning}`}>接下来</span> : null}
                      {judged.state !== 'done' && tally.required > 0 ? (
                        <span className="shrink-0 type-caption font-normal tabular-nums text-idpxyz-textMuted" title={`必做 ${tally.required} 项，已完成 ${tally.met} 项`}>
                          {tally.met}/{tally.required}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-idpxyz-border px-2 pb-1 pt-2 type-caption text-idpxyz-textMuted">
        {(['done', 'todo', 'unknown'] as const).map((state) => (
          <span key={state} className="flex items-center gap-1">
            <StepIcon state={state} className="h-3.5 w-3.5" />
            {stepStateLabels[state]}
          </span>
        ))}
      </p>
    </nav>
  );
}

function PageLink({ check }: { check: JudgedCheck }) {
  const { page, hash, canOpen } = check;
  if (!canOpen) return <span className="shrink-0 type-caption text-idpxyz-textMuted">{pageTitleById[page] ?? page}</span>;
  return (
    <button type="button" className="shrink-0 type-caption text-idpxyz-accent hover:underline" onClick={() => go(page, hash)}>
      {pageTitleById[page] ?? page}
    </button>
  );
}

/**
 * 没做到那一项的现状。缺哪几个就列出来：都是单个编码时排成一排标签；带括注（缺什么、为什么）时排成两栏的表，左栏对象、
 * 右栏括注。列不成逐项的事实原样写一句。
 */
function UnmetItems({ state }: { state: CheckState }) {
  const missing = state.kind === 'unmet' ? missingItemsOf(state.fact) : null;
  if (missing === null) {
    return (
      <p className="mt-2.5 flex items-baseline gap-2">
        <span className="shrink-0 type-caption text-idpxyz-textMuted">现状</span>
        <span className="type-body text-idpxyz-text">{checkStateText(state)}</span>
      </p>
    );
  }
  const rows = missing.items.map(missingItemParts);
  return (
    <div className="mt-2.5">
      {rows.every((row) => row.detail === null) ? (
        <ul className="flex flex-wrap gap-1.5">
          {rows.map((row) => (
            <li key={row.subject} className="break-all rounded border border-idpxyz-border bg-idpxyz-editor px-2 py-0.5 type-body text-idpxyz-text">
              {row.subject}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-idpxyz-border overflow-hidden rounded border border-idpxyz-border bg-idpxyz-editor">
          {rows.map((row) => (
            <li key={`${row.subject}:${row.detail ?? ''}`} className="grid gap-x-4 gap-y-0.5 px-3 py-1.5 sm:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
              <span className="break-all type-body text-idpxyz-textBright">{row.subject}</span>
              <span className="break-words type-body text-idpxyz-textMuted">{row.detail ?? ''}</span>
            </li>
          ))}
        </ul>
      )}
      {missing.total > missing.items.length ? (
        <p className="mt-1.5 type-caption text-idpxyz-textMuted">另有 {missing.total - missing.items.length} 项未列出，请到对应页面查看。</p>
      ) : null}
    </div>
  );
}

/** 操作路径「页 › 页签 › 动作」画成一串面包屑：各级之间一枚箭头，读起来是一条路而不是一句话。 */
function HowPath({ how }: { how: string }) {
  const parts = how.split(' › ');
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 type-body text-idpxyz-text">
      {parts.map((part, index) => (
        <span key={`${index}:${part}`} className="flex min-w-0 items-center gap-1">
          {index > 0 ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-idpxyz-textMuted" aria-hidden /> : null}
          <span className={index === 0 ? 'font-bold text-idpxyz-textBright' : ''}>{part}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * 没做到的一项。上半张说事：要做到什么、缺几项、不做会怎样、现在缺的是哪几个；下半条说路：到哪一页的哪一处去做，连同前往
 * 的按钮——路与按钮摆在一起，读完路径手就在按钮上。
 */
function UnmetCard({ check, primary }: { check: JudgedCheck; primary: boolean }) {
  const missing = check.state.kind === 'unmet' ? missingItemsOf(check.state.fact) : null;
  return (
    <li className="overflow-hidden rounded-md border border-idpxyz-border bg-idpxyz-sidebar">
      <div className="flex items-start gap-2.5 px-4 py-3.5">
        <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${statusToneText.warning}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-3">
            <h4 className="min-w-0 flex-1 type-body font-bold text-idpxyz-textBright">{check.label}</h4>
            {missing ? (
              <span className={`shrink-0 rounded-full border px-2 py-px type-caption tabular-nums ${statusToneBanner.warning}`}>
                {missing.lead} {missing.total} 项
              </span>
            ) : null}
          </div>
          {check.why ? <p className="mt-1 type-body leading-6 text-idpxyz-textMuted">{check.why}</p> : null}
          <UnmetItems state={check.state} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-idpxyz-border bg-idpxyz-editor px-4 py-2.5">
        <span className="shrink-0 type-caption text-idpxyz-textMuted">操作路径</span>
        <div className="min-w-0 flex-1">{check.how ? <HowPath how={check.how} /> : null}</div>
        {check.canOpen ? (
          <Button type="button" size="sm" variant={primary ? 'default' : 'outline'} className={`shrink-0 ${primary ? primaryActionClass : ''}`} onClick={() => go(check.page, check.hash)}>
            前往{pageTitleById[check.page] ?? check.page}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
        ) : <span className="type-caption text-idpxyz-textMuted">请联系管理员处理</span>}
      </div>
    </li>
  );
}

function CheckGroup({ title, count, note, tone, children }: { title: string; count: number; note?: string; tone?: StatusTone; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2.5 flex items-center gap-2 type-body font-bold text-idpxyz-textBright">
        <span className={`h-2 w-2 shrink-0 rounded-full ${tone ? statusToneSurface[tone] : 'bg-idpxyz-border'}`} aria-hidden />
        {title}
        <span className="type-caption font-normal text-idpxyz-textMuted">
          {count} 项{note ? `　${note}` : ''}
        </span>
      </h3>
      {children}
    </section>
  );
}

function StepDetail({ judged, prev, next, onSelect }: { judged: JudgedStep; prev?: JudgedStep; next?: JudgedStep; onSelect: (number: number) => void }) {
  const { step, checks, state } = judged;
  const phase = phaseOfStep(step.number);
  const tally = checkTallyOf(checks);
  const required = checks.filter((check) => !check.optional);
  const unmet = required.filter((check) => check.state.kind === 'unmet');
  const hidden = required.filter((check) => check.state.kind !== 'met' && check.state.kind !== 'unmet' && check.state.kind !== 'loading');
  const reading = checks.filter((check) => check.state.kind === 'loading');
  const optionalOpen = checks.filter((check) => check.optional && check.state.kind !== 'met' && check.state.kind !== 'loading');
  const met = checks.filter((check) => check.state.kind === 'met');
  const key = (check: JudgedCheck) => `${check.page}:${check.label}`;

  return (
    <article className="min-w-0 rounded border border-idpxyz-border bg-idpxyz-editor p-5">
      <header>
        <p className="type-caption text-idpxyz-textMuted">
          {phase ? `${phase.title} · ` : ''}第 {step.number} 步
        </p>
        <div className="mt-1 flex items-center gap-3">
          <h2 className="min-w-0 flex-1 type-title font-bold text-idpxyz-textBright">{step.title}</h2>
          <StateTag state={state} />
        </div>
        <p className="mt-2 type-body leading-6 text-idpxyz-text">{step.goal}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-idpxyz-border pt-3">
          <span className="flex shrink-0 items-center gap-1.5 type-caption text-idpxyz-textMuted">
            <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
            建议负责
            <span className="type-body text-idpxyz-text">{step.owner}</span>
          </span>
          {tally.required > 0 ? (
            <span className="flex min-w-[240px] flex-1 items-center gap-3">
              <span className="shrink-0 type-caption text-idpxyz-textMuted">
                必做项
                <span className="ml-1.5 type-body font-bold tabular-nums text-idpxyz-textBright">{tally.met}</span>
                <span className="type-body tabular-nums text-idpxyz-text"> / {tally.required}</span>
              </span>
              <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-idpxyz-border" role="progressbar" aria-valuemin={0} aria-valuemax={tally.required} aria-valuenow={tally.met} aria-label="本步骤已完成的必做项">
                <span className={`block h-full rounded-full ${statusToneSurface.success}`} style={{ width: `${(tally.met / tally.required) * 100}%` }} />
              </span>
            </span>
          ) : null}
        </div>
      </header>

      {unmet.length > 0 ? (
        <CheckGroup title="未完成" count={unmet.length} tone="warning">
          <ul className="space-y-3">
            {unmet.map((check, index) => (
              <UnmetCard key={key(check)} check={check} primary={index === 0} />
            ))}
          </ul>
        </CheckGroup>
      ) : null}

      {hidden.length > 0 ? (
        <CheckGroup title="无法判断" count={hidden.length}>
          <p className="mb-2 type-caption text-idpxyz-textMuted">未读取到数据不等于未完成。通常是当前账号无权查看：请换用有查看权限的账号，或请管理员添加查阅授予。</p>
          <ul className="divide-y divide-idpxyz-border rounded border border-idpxyz-border">
            {hidden.map((check) => (
              <li key={key(check)} className="flex items-start gap-2 px-3 py-2">
                <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="type-body text-idpxyz-text">{check.label}</p>
                  <p className="type-caption text-idpxyz-textMuted">{checkStateText(check.state)}</p>
                </div>
                <PageLink check={check} />
              </li>
            ))}
          </ul>
        </CheckGroup>
      ) : null}

      {reading.length > 0 ? (
        <p className="mt-5 flex items-center gap-2 type-body text-idpxyz-textMuted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          另有 {reading.length} 项正在读取…
        </p>
      ) : null}

      {optionalOpen.length > 0 ? (
        <CheckGroup title="可选项" count={optionalOpen.length} note="不影响本步骤的完成状态">
          <ul className="divide-y divide-idpxyz-border rounded border border-idpxyz-border">
            {optionalOpen.map((check) => (
              <li key={key(check)} className="flex items-start gap-2 px-3 py-2">
                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="type-body text-idpxyz-text">{check.label}</p>
                  {check.why ? <p className="type-caption text-idpxyz-textMuted">{check.why}</p> : null}
                  <p className="type-caption text-idpxyz-textMuted">现状：{checkStateText(check.state)}</p>
                </div>
                <PageLink check={check} />
              </li>
            ))}
          </ul>
        </CheckGroup>
      ) : null}

      {met.length > 0 ? (
        <CheckGroup title="已完成" count={met.length} tone="success">
          <ul className="divide-y divide-idpxyz-border rounded border border-idpxyz-border">
            {met.map((check) => (
              <li key={key(check)} className="flex items-baseline gap-2 px-3 py-1.5">
                <CheckCircle2 className={`h-3.5 w-3.5 shrink-0 translate-y-0.5 ${statusToneText.success}`} aria-hidden />
                <span className="type-body text-idpxyz-text">
                  {check.label}
                  {check.optional ? <span className="ml-1 type-caption text-idpxyz-textMuted">（可选）</span> : null}
                </span>
                <span className="min-w-0 flex-1 truncate text-right type-caption text-idpxyz-textMuted">{checkStateText(check.state)}</span>
                <PageLink check={check} />
              </li>
            ))}
          </ul>
        </CheckGroup>
      ) : null}

      {step.manual && step.manual.length > 0 ? (
        <section className="mt-5 rounded border border-dashed border-idpxyz-border p-3">
          <h3 className="flex items-center gap-2 type-body font-bold text-idpxyz-textBright">
            <ClipboardCheck className="h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />
            需人工确认
            <span className="type-caption font-normal text-idpxyz-textMuted">系统无法自动判断，不影响本步骤的完成状态</span>
          </h3>
          <ul className="ml-6 mt-1 list-disc space-y-0.5 type-body text-idpxyz-text">
            {step.manual.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <footer className="mt-6 flex items-center justify-between border-t border-idpxyz-border pt-3">
        {prev ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(prev.step.number)}>
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
            第 {prev.step.number} 步　{prev.step.title}
          </Button>
        ) : (
          <span />
        )}
        {next ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(next.step.number)}>
            第 {next.step.number} 步　{next.step.title}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
        ) : (
          <span />
        )}
      </footer>
    </article>
  );
}

export function GoLiveGuidePage() {
  const progress = useGoLiveProgress('all');
  const [picked, setPicked] = useState<number | null>(stepInAddress);
  // 这一轮判断是几点出齐的：向导看的是那一刻的数据，隔了一阵要让人知道该重新判断。
  const [judgedAt, setJudgedAt] = useState<Date | null>(null);
  useEffect(() => {
    setJudgedAt(progress.settled ? new Date() : null);
  }, [progress.settled]);
  // 页面已经开着时，从别处点进一条带步号的链接（或手改地址）也要跟过去；本页自己换步走 replaceState，不会绕回这里。
  useEffect(() => {
    const follow = () => {
      const number = stepInAddress();
      if (number !== null) setPicked(number);
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const { done, total } = progressOf(progress.steps.map((step) => step.state));
  const next = progress.next === null ? null : (progress.steps[progress.next] ?? null);
  const outstanding = outstandingOf(progress.steps);
  const todoSteps = progress.steps.filter((step) => step.state === 'todo').length;
  const unknownSteps = progress.steps.filter((step) => step.state === 'unknown').length;

  // 没点过哪一步时跟着「接下来」那一步走；判断还没出齐时下一步会随读口陆续答出而挪动，先不摆详情，免得右边跳来跳去。
  const selectedNumber = picked ?? (progress.settled ? (next?.step.number ?? goLiveSteps[0]?.number ?? 0) : null);
  const selectedIndex = selectedNumber === null ? -1 : progress.steps.findIndex((judged) => judged.step.number === selectedNumber);
  const selected = selectedIndex === -1 ? null : (progress.steps[selectedIndex] ?? null);

  const select = (number: number) => {
    setPicked(number);
    // replaceState：换步不压后退记录，也不触发外壳的 hashchange（做法同商业规则页换册）。
    window.history.replaceState(null, '', hashWithQueryValue(window.location.hash, STEP_PARAM, String(number)));
  };

  const summary = !progress.settled
    ? '正在判断各步骤…'
    : todoSteps === 0 && unknownSteps === 0
      ? '系统可判断的各项均已完成'
      : [todoSteps > 0 ? `${todoSteps} 步未完成，共 ${outstanding} 项待处理` : null, unknownSteps > 0 ? `${unknownSteps} 步当前账号无法判断` : null]
          .filter((part) => part !== null)
          .join('；');

  return (
    // 滚动条的位置一直留着：各步长短不一，短的一步不出滚动条、长的一步出，不留位时换步整页宽度跟着变，内容左右跳。
    <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <div className="mx-auto max-w-[1240px] px-6 py-6">
        <header className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="type-title font-bold text-idpxyz-textBright">{info.title}</h1>
            <p className="mt-1 type-body leading-5 text-idpxyz-textMuted">
              从租户开通到正式上线，共 {total} 步。各步骤是否完成，由系统根据当前数据自动判断，无需手工勾选；未完成的事项均写明影响与操作路径。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {judgedAt ? (
              <span className="type-caption text-idpxyz-textMuted">判断于 {judgedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
            ) : null}
            <Button type="button" variant="ghost" size="sm" onClick={progress.reload}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              重新判断
            </Button>
          </div>
        </header>

        <section className="mb-4 flex flex-wrap items-center gap-4 rounded border border-idpxyz-border bg-idpxyz-editor px-4 py-3">
          <ProgressRing done={done} total={total} />
          <div className="min-w-0 flex-1">
            <p className="type-value font-bold text-idpxyz-textBright">
              已完成 {done} / {total} 步
            </p>
            <p className="type-body text-idpxyz-textMuted">{summary}</p>
          </div>
          {next && progress.settled ? (
            <div className="flex items-center gap-3">
              <div className="text-right">
                <p className="type-caption text-idpxyz-textMuted">{next.state === 'unknown' ? '可判断的步骤均已完成，此步骤无法判断' : '接下来'}</p>
                <button type="button" className="type-body font-bold text-idpxyz-textBright hover:underline" onClick={() => select(next.step.number)}>
                  第 {next.step.number} 步　{next.step.title}
                </button>
              </div>
              {next.canOpen && (
                <Button type="button" size="sm" className={primaryActionClass} onClick={() => go(next.page, next.hash)}>
                  前往{pageTitleById[next.page] ?? next.page}
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Button>
              )}
            </div>
          ) : null}
        </section>

        {next === null && progress.settled ? (
          <section className={`mb-4 rounded border px-4 py-3 ${statusToneBanner.success}`}>
            <p className="type-body font-bold">{total} 步均已完成</p>
            <p className="mt-1 type-body">
              系统可判断的各项均已完成。请逐条核对各步骤中「需人工确认」的事项，再到
              <button type="button" className="mx-1 text-idpxyz-accent underline" onClick={() => go('stage-admission')}>
                {pageTitleById['stage-admission']}
              </button>
              查看本公司已放行的生产写入。
            </p>
          </section>
        ) : null}

        <div className="grid items-start gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
          <StepRail steps={progress.steps} selected={selectedNumber ?? -1} next={progress.settled ? (next?.step.number ?? null) : null} onSelect={select} />
          {selected ? (
            <StepDetail key={selected.step.number} judged={selected} prev={progress.steps[selectedIndex - 1]} next={progress.steps[selectedIndex + 1]} onSelect={select} />
          ) : (
            <div className="flex items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-editor p-5 type-body text-idpxyz-textMuted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              正在判断各步骤，完成后在此显示接下来要办理的步骤…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
