import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import { hiddenDecisionHint } from '../operator-grants';
import {
  dueSegmentCount,
  quietHoursProblem,
  quietHoursText,
  registerSegmentAutoClosureRule,
  segmentAutoClosureAnswerOf,
  segmentClosureDecision,
  type SegmentAutoClosureAnswerView,
  type SegmentAutoClosureState,
} from './segment-auto-closure';
import { listSegmentRecords, segmentConditions, type ActualFulfillmentSegmentRecord } from './segment-records';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="type-value font-semibold text-idpxyz-textBright">{title}</h3>
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

/** 此刻待关的段，数「开了会马上关几段」用。一页 200 段，多出来的只说「至少」。 */
interface AwaitingSegments {
  rows: ActualFulfillmentSegmentRecord[];
  more: boolean;
}

/**
 * 「自动关段」对话框：此刻开没开、历次登记，与开启、改时长、停用。关了的段不能重开，所以开启与改时长之前先说出按这个时长会马上关几
 * 段，再要人确认一次。时长是租户取值，空着让人填，不预填一个数。
 */
export function SegmentAutoClosureDialog({
  open,
  onOpenChange,
  state,
  mayWrite,
  operatorText,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: SegmentAutoClosureState;
  mayWrite: boolean;
  operatorText: (id: string) => string;
  onChanged: () => void;
}) {
  // 答复挂在窗口这一层：登成一版之后表单按新的版次整张重来，挂在表单里那一句会跟着没了。关掉窗口就不再留。
  const [answer, setAnswer] = useState<SegmentAutoClosureAnswerView | null>(null);
  const change = (next: boolean) => {
    if (!next) setAnswer(null);
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>自动关段</DialogTitle>
            <DialogDescription className="mt-1">
              货都离段之后还要关段，说明这一段不会再有货上来；没关的一直留在待办里。开了自动关段，系统按这里定的时长替你关，不用一段一段关。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => change(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-4 type-body leading-5 text-idpxyz-text">
          <Section title="此刻">
            {!state.known ? (
              <p className={`rounded border px-3 py-2 ${statusToneBanner.warning}`}>没读到自动关段的规则，关掉这个窗口再打开试一次。</p>
            ) : state.quietHours ? (
              <p>
                <span className="font-semibold text-idpxyz-textBright">开着：离段满 {quietHoursText(state.quietHours)}自动关。</span>
                按最后一件货离段、或最近一次补登进段离段里较晚的那一刻起算。
              </p>
            ) : (
              <p>
                <span className="font-semibold text-idpxyz-textBright">没开。</span>
                货都离段之后，要有人到每一段的单据页点关段。
              </p>
            )}
          </Section>
          {state.known && mayWrite ? (
            <Section title={state.quietHours ? '改时长或停用' : '开启'}>
              <AutoClosureForm
                key={state.version}
                state={state}
                onAnswer={(next) => {
                  setAnswer(next);
                  if (next?.reread) onChanged();
                }}
              />
              {answer ? (
                <p role="status" className={`mt-3 rounded border px-3 py-2 ${statusToneBanner[answer.tone]}`}>
                  {answer.words}
                </p>
              ) : null}
            </Section>
          ) : null}
          {state.known && !mayWrite ? (
            <p className="text-idpxyz-breadcrumb">{hiddenDecisionHint('开启与停用自动关段的', labelFor(segmentClosureDecision))}</p>
          ) : null}
          {state.history.length > 0 ? (
            <Section title="历次登记">
              <ol className="space-y-1.5">
                {state.history.map((rule) => (
                  <li key={rule.version} className="flex flex-wrap items-center gap-2 rounded border border-idpxyz-border px-3 py-1.5">
                    <span className="font-mono">第 {rule.version} 版</span>
                    <span className="font-medium text-idpxyz-textBright">
                      {rule.enabled && rule.quietHours ? `离段满 ${quietHoursText(rule.quietHours)}自动关` : '停用'}
                    </span>
                    <span className="text-idpxyz-breadcrumb">
                      {operatorText(rule.registeredBy)} 登记于 {formatInstant(rule.recordedAt)}
                    </span>
                  </li>
                ))}
              </ol>
            </Section>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

// 换了版次就整张重来（key 取版次）：填到一半的数是照着旧的那一版想的。
function AutoClosureForm({
  state,
  onAnswer,
}: {
  state: SegmentAutoClosureState;
  onAnswer: (answer: SegmentAutoClosureAnswerView | null) => void;
}) {
  const [typed, setTyped] = useState('');
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState<'enable' | 'stop' | null>(null);
  const [pending, setPending] = useState(false);
  const [awaiting, setAwaiting] = useState<AwaitingSegments | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listSegmentRecords(segmentConditions('actual-fulfillment-segment', { filters: { standing: ['AWAITING_CLOSURE'] }, pageSize: 200 })).then(
      (result) => {
        if (!cancelled && result.kind === 'outcome') setAwaiting({ rows: result.body.segments, more: result.body.page.next !== null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const problem = quietHoursProblem(typed);
  const hours = problem === null ? Number(typed.trim()) : undefined;
  const due = awaiting && hours ? dueSegmentCount(awaiting.rows, hours, Date.now()) : undefined;
  const atLeast = awaiting?.more ? '至少 ' : '';

  const submit = async (change: { enabled: true; quietHours: number } | { enabled: false }) => {
    setPending(true);
    const next = segmentAutoClosureAnswerOf(await registerSegmentAutoClosureRule(change, state.version));
    setPending(false);
    setConfirming(null);
    onAnswer(next);
  };

  return (
    <div className="space-y-3">
      <form
        aria-label="自动关段"
        onSubmit={(event) => {
          event.preventDefault();
          setTouched(true);
          if (problem === null) setConfirming('enable');
        }}
      >
        <label className="block">
          <span className="mb-0.5 block type-caption text-idpxyz-textMuted">货离段满多少小时关段</span>
          <span className="flex items-center gap-2">
            <input
              className="w-28 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none"
              inputMode="numeric"
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value);
                setConfirming(null);
                onAnswer(null);
              }}
              aria-invalid={touched && problem !== null}
            />
            小时
          </span>
        </label>
        {touched && problem ? <p className={`mt-0.5 type-caption ${statusToneText.warning}`}>{problem}</p> : null}
        <p className="mt-1.5 text-idpxyz-breadcrumb">
          定得比你们补录交接和签收最慢的那次再长一点：关了的段不能重开，不再进货，也不再改判承运商；关段之后才补登的货要另起一段。
        </p>
        {confirming === null ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="submit" size="sm" className={primaryActionClass} disabled={pending}>
              {state.quietHours ? '改成这个时长' : '开启自动关段'}
            </Button>
            {state.quietHours ? (
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setConfirming('stop')}>
                停用
              </Button>
            ) : null}
          </div>
        ) : null}
      </form>
      {confirming !== null ? (
        <div role="alertdialog" aria-label="确认自动关段" className={`rounded border px-3 py-2 ${statusToneBanner.warning}`}>
          <p>
            {confirming === 'stop'
              ? '停用之后，货都离段的运输段又要由人逐段关；已经关了的段不变。'
              : `离段满 ${quietHoursText(hours ?? 0)}就关。${
                  due === undefined
                    ? '这次没数出此刻有几段会关。'
                    : `此刻待关 ${atLeast}${awaiting?.rows.length ?? 0} 段，其中 ${atLeast}${due} 段已经满了，登记后会陆续关上，关了不能重开。`
                }`}
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              type="button"
              size="sm"
              className={primaryActionClass}
              disabled={pending}
              onClick={() => void submit(confirming === 'stop' ? { enabled: false } : { enabled: true, quietHours: hours ?? 0 })}
            >
              {pending ? '登记中…' : confirming === 'stop' ? '确认停用' : state.quietHours ? '确认改时长' : '确认开启'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(null)}>
              再看看
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
