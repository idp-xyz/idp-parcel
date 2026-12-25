import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { instantNowText } from '../../components/guided-form/instant-input';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { recoveryClosureDecision, recoveryHandlingDecision } from '../operator-grants';
import { fundsHash } from '../settlement/funds-address';
import { formatMoney } from '../settlement/money';
import type { PartyNames } from '../settlement/party-names';
import { Field, inputClass } from '../shipment-request/controls';
import { commandNoteOf, type OperatorNote } from '../shipment-request/words';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { RecoveryMatterRecord } from './case-api';
import type { ClaimWords } from './claim-handling';
import { claimNumberedHash } from './claims-address';
import { Block, Blocked, NotYours, card } from './ClaimDetailParts';
import { caseNumberName, claimNumberName } from './document-number';
import { minorFromInput } from './entered-loss';
import { exceptionsHash } from '../exceptions/exceptions-address';
import { ExceptionDetailPanel, type DetailFact } from './ExceptionDetailPanel';
import {
  closeRecovery,
  describeRecovery,
  recordRecoveryAction,
  recordRecoveryResponse,
  setRecoveryDeadline,
  type AgreedDeadlinesRecord,
  type RecoveryDecisionAnswer,
  type RecoveryDescriptionRecord,
  type RecoveryDescriptionResponseBody,
  type RecoveryResponseRecord,
  type RecoveryStepReference,
} from './recovery-api';
import {
  agreedNote,
  answerBlockedReason,
  assertionStep,
  collectionText,
  deadlineBasisText,
  deadlineLines,
  deadlinesToCompute,
  dueStanding,
  dueText,
  firstSubmittedAt,
  followUpBlockedReason,
  followUpLabels,
  noticeStep,
  recoveryAnswerCodes,
  recoveryAnswerScope,
  receiptOwed,
  recoveryAttempts,
  recoveryDecisionText,
  recoveryMilestoneScope,
  recoveryReceiptOptions,
  recoveryRecorded,
  recoveryStepLabel,
  recoverySteps,
  stillOwed,
  submissionBlockedReason,
  type RecoveryAttempt,
} from './recovery-handling';
import { recoveryStageScope } from './recovery-stages';
import { RecoveryAmountBlock } from './RecoveryAmountBlock';

// 一项追偿的办理详情：最晚哪天、该要多少、通知与索赔提过几次、对方怎么答、钱收回多少。每一段只在用得上的时候摆出动作；动作按授予收起，
// 收起的地方说归谁办。判读与措辞在 recovery-handling.ts，这里只摆。
//
// 往下记一步要带着页面看到的是它的第几笔：两个人同时在办时，后按的那一下不会盖掉先按的，答复里会说已经变了。

/** done 是办成了的那一句。 */
type Run = (label: string, send: (step: RecoveryStepReference) => Promise<RecoveryDecisionAnswer>, done: string) => Promise<boolean>;

interface BlockProps {
  matter: RecoveryDescriptionRecord;
  words: ClaimWords;
  busy: boolean;
  mayHandle: boolean;
  run: Run;
}

function Trace({ words, by, at, verb }: { words: ClaimWords; by: string | undefined; at: string | undefined; verb: string }) {
  if (!by || !at) return null;
  return (
    <p className="type-caption leading-4 text-idpxyz-breadcrumb">
      {words.operator(by)} {verb}，<time dateTime={at}>{formatInstant(at)}</time>
    </p>
  );
}

function FormActions({ label, busy, onSubmit, onCancel }: { label: string; busy: boolean; onSubmit: () => void; onCancel: () => void }) {
  return (
    <div className="flex gap-2">
      <Button type="button" className={primaryActionClass} size="sm" disabled={busy} onClick={onSubmit}>
        {label}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
        取消
      </Button>
    </div>
  );
}

function TextField({ label, hint, required, value, busy, onChange }: {
  label: string;
  hint?: string;
  required?: boolean;
  value: string;
  busy: boolean;
  onChange: (next: string) => void;
}) {
  return (
    <Field label={label} hint={hint} required={required}>
      <input className={inputClass} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

// ---- 期限 ----

/** 还没提出索赔的几步：此时期限还管得着下一步。 */
const beforeClaiming: readonly string[] = ['AMOUNT_PENDING', 'TO_CLAIM', 'MATERIALS_WANTED'];

function DeadlinesBlock({ matter, words, busy, mayHandle, run, agreed, open }: BlockProps & { agreed: AgreedDeadlinesRecord | undefined; open: boolean }) {
  const [entering, setEntering] = useState(false);
  const [extending, setExtending] = useState<string | null>(null);
  const lines = deadlineLines(matter.deadlines);
  const now = new Date();
  const claiming = open && beforeClaiming.includes(matter.stage);
  const computable = claiming ? deadlinesToCompute(matter, agreed) : [];
  const unset = recoverySteps.filter((kind) => !lines.some((line) => line.kind === kind) && !computable.some((deadline) => deadline.kind === kind));
  const attempts = recoveryAttempts(matter.actions);
  const note = claiming && lines.length === 0 ? agreedNote(agreed, matter.agreement !== undefined) : null;
  if (lines.length === 0 && !claiming) return null;
  const computeAll = async (step: RecoveryStepReference): Promise<RecoveryDecisionAnswer> => {
    let reply = await setRecoveryDeadline(step, { kind: computable[0].kind, source: 'AGREEMENT', at: '', metBy: '', basis: '' });
    for (const deadline of computable.slice(1)) {
      if (reply.kind !== 'outcome' || reply.body.outcome !== recoveryRecorded || !reply.body.matter) return reply;
      reply = await setRecoveryDeadline({ ...step, revision: reply.body.matter.revision }, { kind: deadline.kind, source: 'AGREEMENT', at: '', metBy: '', basis: '' });
    }
    return reply;
  };
  return (
    <Block title="期限">
      {lines.map(({ kind, current, earlier }) => {
        const standing = dueStanding(current.at, now);
        const owed = open ? receiptOwed(current, attempts) : null;
        return (
          <div key={kind} className={`${card} space-y-1`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="type-body font-medium text-idpxyz-textBright">
                {current.met ? `${formatInstant(current.at, { precision: 'minute' })} 前${recoveryStepLabel(kind)}` : dueText(current, now)}
              </span>
              {current.met ? (
                <StatusPill label="赶上了" tone="good" />
              ) : standing === 'OVERDUE' ? (
                <StatusPill label="没赶上" tone="bad" />
              ) : standing === 'SOON' ? (
                <StatusPill label="快到了" tone="warn" />
              ) : null}
            </div>
            <p className="break-words type-body leading-5 text-idpxyz-text">{deadlineBasisText(current)}。</p>
            {owed ? <p className="type-body leading-5 text-idpxyz-text">{owed}</p> : null}
            {!current.met && !owed && standing === 'OVERDUE' && open ? (
              <p className="type-body leading-5 text-idpxyz-text">期限过了也可以照样提，认不认由对方答；对方同意延期的，把它的确认登进来。</p>
            ) : null}
            {earlier.map((version) => (
              <p key={`${version.at}-${version.recordedAt}`} className="type-caption leading-4 text-idpxyz-breadcrumb">
                先前是 {formatInstant(version.at, { precision: 'minute' })}：{deadlineBasisText(version)}
              </p>
            ))}
            <Trace words={words} by={current.recordedBy} at={current.recordedAt} verb="记下" />
            {!open || !mayHandle || current.met ? null : extending === kind ? (
              <DeadlineForm
                busy={busy}
                extends={current.at}
                onCancel={() => setExtending(null)}
                onSubmit={({ at, basis }) =>
                  void run('登记延期', (step) => setRecoveryDeadline(step, { kind, source: 'EXTENDED', at, metBy: current.metBy, basis }), `${recoveryStepLabel(kind)}的期限已延后。`).then((done) => {
                    if (done) setExtending(null);
                  })
                }
              />
            ) : (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setExtending(kind)}>
                对方同意延期…
              </Button>
            )}
          </div>
        );
      })}
      {note ? <p className="text-idpxyz-text">{note}</p> : null}
      {!mayHandle ? null : computable.length > 0 ? (
        <div className={`${card} space-y-2`}>
          <p className="text-idpxyz-text">照协议现在算得出：{computable.map((deadline) => dueText(deadline, now)).join('；')}。</p>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run('算期限', computeAll, '期限已照协议记下。')}>
            照协议记下期限
          </Button>
        </div>
      ) : null}
      {!mayHandle || !claiming || unset.length === 0 ? null : entering ? (
        <div className={card}>
          <DeadlineForm
            busy={busy}
            kinds={unset}
            onCancel={() => setEntering(false)}
            onSubmit={({ kind, at, metBy, basis }) =>
              void run('登记期限', (step) => setRecoveryDeadline(step, { kind, source: 'ENTERED', at, metBy, basis }), `${recoveryStepLabel(kind)}的期限已登记。`).then((done) => {
                if (done) setEntering(false);
              })
            }
          />
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEntering(true)}>
          登一个期限…
        </Button>
      )}
    </Block>
  );
}

/** 登一个期限，或把已有的往后延。延期不改哪一步、做到什么算数，只改哪一天，所以给了 extends 就不摆那两格。 */
function DeadlineForm({ kinds, extends: current, busy, onSubmit, onCancel }: {
  kinds?: readonly string[];
  extends?: string;
  busy: boolean;
  onSubmit: (deadline: { kind: string; at: string; metBy: string; basis: string }) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState(kinds?.[kinds.length - 1] ?? '');
  const [at, setAt] = useState('');
  const [metBy, setMetBy] = useState(recoveryReceiptOptions[0].value);
  const [basis, setBasis] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const submit = () => {
    if (at === '') return setBlocked(current ? '请填延到什么时候。' : '请填最晚到什么时候。');
    if (current && Date.parse(at) <= Date.parse(current)) return setBlocked(`要晚于现在的期限 ${formatInstant(current, { precision: 'minute' })}。`);
    if (basis.trim() === '') return setBlocked(current ? '请写对方在哪里确认的，例如邮件主题、来函编号。' : '请写期限凭什么定的，例如保单条款、对方来函。');
    setBlocked(null);
    onSubmit({ kind, at, metBy, basis: basis.trim() });
  };
  return (
    <div className="space-y-2">
      {kinds ? (
        <Field label="哪一步的期限" required>
          <select className={inputClass} value={kind} disabled={busy} onChange={(event) => setKind(event.target.value)}>
            {kinds.map((code) => (
              <option key={code} value={code}>
                {recoveryStepLabel(code)}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label={current ? '延到什么时候' : '最晚到什么时候'} required>
        <InstantInput future value={at} onChange={setAt} />
      </Field>
      {current ? null : (
        <Field label="做到哪一步算赶上" required>
          <select className={inputClass} value={metBy} disabled={busy} onChange={(event) => setMetBy(event.target.value)}>
            {recoveryReceiptOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      <TextField
        label={current ? '对方的确认' : '凭什么'}
        required
        hint={current ? '我方自己延不算数，要有对方确认的原件：邮件主题、来函编号。' : '保单条款、对方来函这一类。'}
        value={basis}
        busy={busy}
        onChange={setBasis}
      />
      <Blocked text={blocked} />
      <FormActions label={current ? '记下延期' : '登记期限'} busy={busy} onSubmit={submit} onCancel={onCancel} />
    </div>
  );
}

// ---- 通知与索赔 ----

/** 一段里可能有几个动作，只把眼下该按的那个摆成主按钮。 */
function emphasis(primary: boolean): { className: string } | { variant: 'outline' } {
  return primary ? { className: primaryActionClass } : { variant: 'outline' };
}

function ActionsBlock({ matter, words, busy, mayHandle, run, open }: BlockProps & { open: boolean }) {
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [following, setFollowing] = useState<string | null>(null);
  const attempts = recoveryAttempts(matter.actions);
  // 对方已经认可就不再提了；要反悔的，它会另给答复。
  const mayClaim = open && matter.stage !== 'AWAITING_PAYMENT' && matter.stage !== 'RECOVERED';
  const notified = attempts.some((attempt) => attempt.kind === noticeStep);
  // 眼下该按的只有一个：定了金额就提索赔，提过了等的是对方答复，主按钮让给「对方答复」那一段。金额没定时该按的是上面的核定，
  // 除非约定了要先通知、还没通知：那个期限不等人算完金额。
  const noticeOwed = !notified && deadlineLines(matter.deadlines).some((line) => line.kind === noticeStep && !line.current.met);
  const next = matter.stage === 'AWAITING_ANSWER' ? null : matter.amount ? assertionStep : noticeOwed ? noticeStep : null;
  if (attempts.length === 0 && !mayClaim) return null;
  return (
    <Block title="通知与索赔">
      {attempts.map((attempt) => {
        const key = `${attempt.kind}/${attempt.attempt}`;
        const first = attempt.steps[0];
        const last = attempt.steps[attempt.steps.length - 1];
        return (
          <div key={key} className={`${card} space-y-1`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="type-body font-medium text-idpxyz-textBright">
                {recoveryStepLabel(attempt.kind)}，第 {attempt.attempt} 次
              </span>
              <StatusPill code={last.milestone} scope={recoveryMilestoneScope} />
            </div>
            <p className="break-words type-body leading-5 text-idpxyz-text">
              {first.channel}：{first.content}
            </p>
            <ul className="space-y-0.5">
              {attempt.steps.map((step) => (
                <li key={step.milestone} className="break-words type-caption leading-4 text-idpxyz-breadcrumb">
                  <time dateTime={step.occurredAt}>{formatInstant(step.occurredAt)}</time> {labelFor(step.milestone, recoveryMilestoneScope)}
                  {step.reference ? `，凭据 ${step.reference}` : ''}，{words.operator(step.recordedBy)} 记下
                </li>
              ))}
            </ul>
            {!mayClaim || !mayHandle || attempt.followUps.length === 0 ? null : following === key ? (
              <FollowUpForm
                attempt={attempt}
                busy={busy}
                onCancel={() => setFollowing(null)}
                onSubmit={({ milestone, occurredAt, reference }) =>
                  void run(
                    '记下进展',
                    (step) => recordRecoveryAction(step, { kind: attempt.kind, attempt: attempt.attempt, milestone, occurredAt, reference, channel: '', content: '' }),
                    `已记下：${followUpLabels[milestone]}。`,
                  ).then((done) => {
                    if (done) setFollowing(null);
                  })
                }
              />
            ) : (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setFollowing(key)}>
                后来怎么样了…
              </Button>
            )}
          </div>
        );
      })}
      {attempts.length === 0 ? <p>还没有通知过对方，也没有提出索赔。</p> : null}
      {!mayClaim ? null : !mayHandle ? (
        <NotYours action="追偿" decision={recoveryHandlingDecision} />
      ) : submitting ? (
        <SubmissionForm
          key={submitting}
          kind={submitting}
          amount={matter.amount ? formatMoney(matter.amount.totalMinor, matter.amount.currency) : null}
          busy={busy}
          onCancel={() => setSubmitting(null)}
          onSubmit={(form) =>
            void run(
              `记下${recoveryStepLabel(submitting)}`,
              (step) =>
                recordRecoveryAction(step, {
                  kind: submitting,
                  attempt: 0,
                  milestone: form.sent ? 'SUBMITTED' : 'SUBMISSION_FAILED',
                  channel: form.channel.trim(),
                  content: form.content.trim(),
                  reference: form.reference.trim(),
                  occurredAt: form.occurredAt,
                }),
              `${recoveryStepLabel(submitting)}已记下。`,
            ).then((done) => {
              if (done) setSubmitting(null);
            })
          }
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" {...emphasis(next === assertionStep)} size="sm" disabled={busy} onClick={() => setSubmitting(assertionStep)}>
            {attempts.some((attempt) => attempt.kind === assertionStep) ? '又提了一次索赔…' : '提出了索赔…'}
          </Button>
          {/* 正式索赔提过之后不再摆：它本身就告诉了对方，通知的期限也照它算。 */}
          {attempts.some((attempt) => attempt.kind === assertionStep) ? null : (
            <Button type="button" {...emphasis(next === noticeStep)} size="sm" disabled={busy} onClick={() => setSubmitting(noticeStep)}>
              {notified ? '又通知了一次…' : '先通知了对方…'}
            </Button>
          )}
        </div>
      )}
    </Block>
  );
}

interface SubmissionForm {
  sent: boolean;
  channel: string;
  content: string;
  reference: string;
  occurredAt: string;
}

function SubmissionForm({ kind, amount, busy, onSubmit, onCancel }: {
  kind: string;
  amount: string | null;
  busy: boolean;
  onSubmit: (form: SubmissionForm) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<SubmissionForm>(() => ({ sent: true, channel: '', content: '', reference: '', occurredAt: instantNowText() }));
  const [blocked, setBlocked] = useState<string | null>(null);
  const change = (patch: Partial<SubmissionForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setBlocked(null);
  };
  const submit = () => {
    const reason = submissionBlockedReason(form, new Date());
    setBlocked(reason);
    if (reason === null) onSubmit(form);
  };
  const claiming = kind === assertionStep;
  return (
    <div className={`${card} space-y-2`}>
      <p className="type-body font-medium text-idpxyz-textBright">{recoveryStepLabel(kind)}</p>
      <p className="text-idpxyz-text">
        {claiming
          ? `系统不替你发信：在外面向对方提出之后，到这里记下来。${amount ? `核定要追的是 ${amount}，索赔函上写这个数。` : '应追偿金额还没有核定，先核定再提，索赔函上才写得出数。'}`
          : '先告诉对方出了事、保留追偿的权利。通知不算提出索赔，金额定下来之后还要正式提。'}
      </p>
      <Field label="发出去了没有" required>
        <select className={inputClass} value={form.sent ? 'sent' : 'failed'} disabled={busy} onChange={(event) => change({ sent: event.target.value === 'sent' })}>
          <option value="sent">发出去了</option>
          <option value="failed">没发出去，被退回或系统报错</option>
        </select>
      </Field>
      <TextField label="怎么发的" required hint="邮件、对方的索赔系统、快递函件。" value={form.channel} busy={busy} onChange={(channel) => change({ channel })} />
      <TextField label="发了什么" required hint="索赔函，和随附的面单、签收记录、照片、货值凭据。" value={form.content} busy={busy} onChange={(content) => change({ content })} />
      <TextField label="凭据编号" hint="邮件主题、对方系统给的受理号、快递单号；没有可以不填。" value={form.reference} busy={busy} onChange={(reference) => change({ reference })} />
      <Field label={form.sent ? '什么时候发出的' : '什么时候的事'} required hint="赶没赶上期限按这个时间算，不按登记的时间算。">
        <InstantInput value={form.occurredAt} onChange={(occurredAt) => change({ occurredAt })} />
      </Field>
      <Blocked text={blocked} />
      <FormActions label={`记下${recoveryStepLabel(kind)}`} busy={busy} onSubmit={submit} onCancel={onCancel} />
    </div>
  );
}

function FollowUpForm({ attempt, busy, onSubmit, onCancel }: {
  attempt: RecoveryAttempt;
  busy: boolean;
  onSubmit: (step: { milestone: string; occurredAt: string; reference: string }) => void;
  onCancel: () => void;
}) {
  const [milestone, setMilestone] = useState(attempt.followUps[0]);
  const [occurredAt, setOccurredAt] = useState(() => instantNowText());
  const [reference, setReference] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const submit = () => {
    const reason = followUpBlockedReason(attempt, occurredAt, new Date());
    setBlocked(reason);
    if (reason === null) onSubmit({ milestone, occurredAt, reference: reference.trim() });
  };
  return (
    <div className="mt-2 space-y-2 border-t border-idpxyz-border pt-2">
      <Field label="后来怎么样了" required>
        <select className={inputClass} value={milestone} disabled={busy} onChange={(event) => setMilestone(event.target.value)}>
          {attempt.followUps.map((code) => (
            <option key={code} value={code}>
              {followUpLabels[code] ?? code}
            </option>
          ))}
        </select>
      </Field>
      <Field label="什么时候" required>
        <InstantInput
          value={occurredAt}
          onChange={(next) => {
            setOccurredAt(next);
            setBlocked(null);
          }}
        />
      </Field>
      <TextField label="凭据编号" hint="妥投记录、对方回执的编号；没有可以不填。" value={reference} busy={busy} onChange={setReference} />
      <Blocked text={blocked} />
      <FormActions label="记下" busy={busy} onSubmit={submit} onCancel={onCancel} />
    </div>
  );
}

// ---- 对方答复 ----

function ResponseCard({ response, words }: { response: RecoveryResponseRecord; words: ClaimWords }) {
  return (
    <div className={`${card} space-y-1`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusPill code={response.answer} scope={recoveryAnswerScope} />
        {response.acceptedMinor && response.currency ? (
          <span className="whitespace-nowrap font-mono type-body font-semibold text-idpxyz-textBright">认可 {formatMoney(response.acceptedMinor, response.currency)}</span>
        ) : null}
      </div>
      {response.note ? <p className="break-words type-body leading-5 text-idpxyz-text">{response.note}</p> : null}
      {response.replyBy ? <p className="type-body leading-5 text-idpxyz-text">对方要我方在 {formatInstant(response.replyBy, { precision: 'minute' })} 前补齐。</p> : null}
      <p className="break-words type-caption leading-4 text-idpxyz-breadcrumb">
        <time dateTime={response.respondedAt}>{formatInstant(response.respondedAt)}</time> 答复，原件 {response.reference}，{words.operator(response.recordedBy)} 记下
      </p>
    </div>
  );
}

function ResponsesBlock({ matter, words, busy, mayHandle, run, open }: BlockProps & { open: boolean }) {
  const [answering, setAnswering] = useState(false);
  const submitted = firstSubmittedAt(matter.actions) !== undefined;
  if (!submitted && matter.responses.length === 0) return null;
  return (
    <Block title="对方答复">
      {[...matter.responses].reverse().map((response) => (
        <ResponseCard key={`${response.recordedAt}-${response.answer}`} response={response} words={words} />
      ))}
      {matter.responses.length === 0 ? <p>还没有答复。没答复不等于拒赔，到期照样可以再催、再提。</p> : null}
      {!open || !mayHandle || !submitted ? null : answering ? (
        <AnswerForm
          matter={matter}
          busy={busy}
          onCancel={() => setAnswering(false)}
          onSubmit={(response) =>
            void run('记下对方答复', (step) => recordRecoveryResponse(step, response), `对方答复已记下：${labelFor(response.answer, recoveryAnswerScope)}。`).then((done) => {
              if (done) setAnswering(false);
            })
          }
        />
      ) : (
        <Button type="button" {...emphasis(matter.stage === 'AWAITING_ANSWER')} size="sm" disabled={busy} onClick={() => setAnswering(true)}>
          {matter.responses.length > 0 ? '对方又答复了…' : '对方答复了…'}
        </Button>
      )}
    </Block>
  );
}

function AnswerForm({ matter, busy, onSubmit, onCancel }: {
  matter: RecoveryDescriptionRecord;
  busy: boolean;
  onSubmit: (response: { answer: string; reference: string; note: string; acceptedMinor: string; replyBy: string; respondedAt: string }) => void;
  onCancel: () => void;
}) {
  const [answer, setAnswer] = useState('');
  const [accepted, setAccepted] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [replyBy, setReplyBy] = useState('');
  const [respondedAt, setRespondedAt] = useState(() => instantNowText());
  const [blocked, setBlocked] = useState<string | null>(null);
  const partial = answer === 'PARTIALLY_ACCEPTED';
  const wantsMore = answer === 'MORE_INFORMATION';
  const currency = matter.amount?.currency ?? '';
  const acceptedMinor = partial ? minorFromInput(accepted, currency) : null;
  const submit = () => {
    const reason = answerBlockedReason({ answer, acceptedMinor, reference, respondedAt, replyBy: wantsMore ? replyBy : '' }, matter, new Date());
    setBlocked(reason);
    if (reason !== null) return;
    onSubmit({ answer, reference: reference.trim(), note: note.trim(), acceptedMinor: acceptedMinor?.toString() ?? '', replyBy: wantsMore ? replyBy : '', respondedAt });
  };
  return (
    <div className={`${card} space-y-2`}>
      <Field label="对方怎么答的" required>
        <select
          className={inputClass}
          value={answer}
          disabled={busy}
          onChange={(event) => {
            setAnswer(event.target.value);
            setBlocked(null);
          }}
        >
          <option value="">请选择</option>
          {recoveryAnswerCodes.map((code) => (
            <option key={code} value={code}>
              {labelFor(code, recoveryAnswerScope)}
            </option>
          ))}
        </select>
      </Field>
      {partial && matter.amount ? (
        <Field label={`认可多少（${currency}）`} required hint={`应追偿 ${formatMoney(matter.amount.totalMinor, currency)}。没认可的部分不会自动放弃，可以再提。`}>
          <input
            className={`${inputClass} font-mono`}
            inputMode="decimal"
            aria-label="认可多少"
            value={accepted}
            disabled={busy}
            onChange={(event) => {
              setAccepted(event.target.value);
              setBlocked(null);
            }}
          />
        </Field>
      ) : null}
      {wantsMore ? (
        <Field label="对方要我方在什么时候前补齐" hint="对方没说的不填。">
          <InstantInput future value={replyBy} onChange={setReplyBy} />
        </Field>
      ) : null}
      <TextField
        label={wantsMore ? '要补什么' : '对方说了什么'}
        hint={answer === 'REJECTED' ? '写下拒赔的理由，定要不要再提时用得上。' : undefined}
        value={note}
        busy={busy}
        onChange={setNote}
      />
      <TextField label="答复的原件" required hint="邮件主题、来函编号或存档编号。" value={reference} busy={busy} onChange={setReference} />
      <Field label="对方什么时候答的" required>
        <InstantInput
          value={respondedAt}
          onChange={(next) => {
            setRespondedAt(next);
            setBlocked(null);
          }}
        />
      </Field>
      <Blocked text={blocked} />
      <FormActions label="记下对方答复" busy={busy} onSubmit={submit} onCancel={onCancel} />
    </div>
  );
}

// ---- 收款 ----

function CollectionBlock({ matter, open }: { matter: RecoveryDescriptionRecord; open: boolean }) {
  const text = collectionText(matter);
  if (text === null) return null;
  return (
    <Block title="收款">
      <p className="text-idpxyz-text">
        对方认可 {formatMoney(matter.acceptedMinor, matter.amount?.currency ?? '')}，{text}。
      </p>
      {open && stillOwed(matter) ? (
        <p className="text-idpxyz-text">
          对方付来的钱，或从它的账单里扣下来的，都到
          <a className="mx-0.5 text-[color:var(--ds-text-link-hover)] hover:underline" href={fundsHash(matter.matterId)}>
            收付款核销
          </a>
          登记，核到这一项。核了几次、收了多少，会回到这里。
        </p>
      ) : null}
    </Block>
  );
}

// ---- 结束 ----

function ClosureBlock({ matter, busy, run }: { matter: RecoveryDescriptionRecord; busy: boolean; run: Run }) {
  const mayClose = useMayMakeDecision(recoveryClosureDecision);
  const collected = matter.stage === 'RECOVERED';
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(collected ? '钱已收齐' : '');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // 没有这一种授予的人不必在每项追偿底下读一句说明；对方认可的钱还没收齐时也不能结束。
  if (!mayClose || stillOwed(matter)) return null;
  const close = () => {
    setConfirming(false);
    void run('结束追偿', (step) => closeRecovery(step, reason.trim()), '这一项追偿已结束。');
  };
  return (
    <Block title="结束追偿">
      {open ? (
        <div className={`${card} space-y-2`}>
          <TextField
            label="为什么结束"
            required
            hint={collected ? undefined : '例如金额太小不值得追、对方拒赔且理由成立。'}
            value={reason}
            busy={busy}
            onChange={(next) => {
              setReason(next);
              setBlocked(null);
            }}
          />
          <Blocked text={blocked} />
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (reason.trim() === '') setBlocked('请写为什么结束。');
                else if (collected) close();
                else setConfirming(true);
              }}
            >
              结束追偿
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          {collected ? '收齐了，结束…' : '不追了…'}
        </Button>
      )}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title="不追了，结束这一项"
        message="钱还没有收回来。结束之后不再往下记，也不能恢复；又要追的，另外立一项，期限照原来的算。"
        confirmLabel="结束追偿"
        cancelLabel="再看看"
        onConfirm={close}
        onCancel={() => setConfirming(false)}
      />
    </Block>
  );
}

// ---- 整张 ----

/** 核定金额在结算那边落定，隔一两秒才记到追偿项上：每隔这么久重读一次，读到了就停；读了几次还没到就算了，人可以自己刷新。 */
const amountArrivesMs = 1000;
const amountReads = 8;

const moneyOr = (minor: string | undefined, currency: string | undefined, otherwise: string): string =>
  minor === undefined || currency === undefined ? otherwise : formatMoney(minor, currency);

export function RecoveryDetail({ row, names, words, entityName, onClose, onChanged }: {
  row: RecoveryMatterRecord;
  names: PartyNames;
  words: ClaimWords;
  entityName: (legalEntity: string) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  useRefdataNames();
  const { addToast } = useToast();
  const mayHandle = useMayMakeDecision(recoveryHandlingDecision);
  const [answer, setAnswer] = useState<ApiResult<RecoveryDescriptionResponseBody> | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  const asked = useRef(0);
  const { matterId } = row;

  const load = useCallback(() => {
    const turn = ++asked.current;
    return describeRecovery(matterId).then((next) => {
      // 连着办两步时先发的那一问可能后到，只认最后一问。
      if (turn === asked.current) setAnswer(next);
    });
  }, [matterId]);
  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [load]);

  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const awaitAmount = async (before: number | undefined) => {
    for (let read = 0; read < amountReads && live.current; read += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, amountArrivesMs));
      const next = await describeRecovery(matterId);
      if (!live.current) return;
      if (next.kind === 'outcome' && next.body.matter?.amount !== undefined && next.body.matter.amount.sequence !== before) {
        asked.current += 1;
        setAnswer(next);
        onChanged();
        return;
      }
    }
  };

  const described = answer?.kind === 'outcome' ? answer.body.matter : undefined;
  // 列表那一行可能比详情旧一步，以详情为准。
  const matter = described ?? row;
  const counterparty = names.party(matter.counterparty) ?? matter.counterparty;
  const about = `${counterparty} · ${matter.parcel}`;

  const run: Run = async (label, send, done) => {
    if (!described) return false;
    setPending(true);
    setNote(null);
    const reply = await send({ matter: matterId, revision: described.revision });
    const moved = reply.kind === 'outcome' && reply.body.outcome === recoveryRecorded;
    const said = commandNoteOf(label, reply, (body) => recoveryDecisionText(body, done), (body) => body.outcome);
    // 往前走了一步的，行可能随即离开当前的筛选、详情跟着收起：结果用浮条说，不留在会消失的地方。没办成的留在原处，人要照着改。
    if (moved) addToast({ type: 'success', title: said.text, message: about });
    else setNote(said);
    await load();
    setPending(false);
    if (moved) onChanged();
    return moved;
  };

  const open = described !== undefined && described.closure === undefined;
  const currency = matter.amount?.currency;
  const facts: DetailFact[] = [
    { label: '向谁追', value: counterparty },
    { label: objectNouns.parcelNumber, value: matter.parcel },
    { label: '凭什么追', value: matter.agreement ? `供应商协议 ${matter.agreement}` : (matter.grounds ?? '—') },
    { label: '追回来归', value: entityName(matter.legalEntity) },
    { label: '应追偿', value: moneyOr(matter.amount?.totalMinor, currency, '还没核定') },
    { label: '已收回', value: moneyOr(matter.amount ? matter.collectedMinor : undefined, currency, '—') },
    ...sourceFacts(row),
  ];
  const props = described ? { matter: described, words, busy: pending, mayHandle, run, open } : null;
  return (
    <ExceptionDetailPanel
      ariaLabel={`向${counterparty}追偿`}
      title={counterparty}
      titleIsName
      status={{ code: matter.stage, scope: recoveryStageScope, label: labelFor(matter.stage, recoveryStageScope), tone: 'muted' }}
      subtitle={`${words.kind(matter.kind)} · ${words.operator(matter.openedBy)} ${formatInstant(matter.openedAt)} 立项`}
      facts={facts}
      technical={[
        { label: '追偿编号', value: matter.matterId },
        { label: '责任方编码', value: matter.counterparty },
        { label: '包裹标识', value: matter.parcel },
        { label: '损失类型码', value: matter.kind },
        { label: objectNouns.companyEntity, value: matter.legalEntity },
        { label: '案件内部标识', value: matter.caseId ?? '' },
        { label: '索赔项标识', value: matter.claimItem ?? '' },
      ]}
      onClose={onClose}
    >
      {note ? (
        <div role="status" className={`${card} ${note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
          {note.text}
          <TechnicalDetails rows={note.technical} />
        </div>
      ) : null}
      {answer === null ? (
        <p>正在读取办理情况…</p>
      ) : !props ? (
        <div className="space-y-2">
          <p>
            {answer.kind === 'outcome'
              ? '没有找到这一项追偿，刷新列表后再看。'
              : commandNoteOf('读取办理情况', answer, () => '', () => '').text}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
            再读一次
          </Button>
        </div>
      ) : (
        <>
          {props.matter.closure ? (
            <Block title="已结束">
              <p className="break-words text-idpxyz-text">{props.matter.closure.reason}</p>
              <Trace words={words} by={props.matter.closure.closedBy} at={props.matter.closure.closedAt} verb="结束" />
            </Block>
          ) : null}
          <DeadlinesBlock {...props} agreed={answer.kind === 'outcome' ? answer.body.agreed : undefined} />
          <RecoveryAmountBlock
            matter={matterId}
            revision={props.matter.revision}
            words={words}
            onDecided={(text) => {
              addToast({ type: 'success', title: text, message: about });
              void awaitAmount(props.matter.amount?.sequence);
            }}
          />
          <ActionsBlock {...props} />
          <ResponsesBlock {...props} />
          <CollectionBlock matter={props.matter} open={open} />
          {open ? <ClosureBlock key={props.matter.stage} matter={props.matter} busy={pending} run={run} /> : null}
        </>
      )}
    </ExceptionDetailPanel>
  );
}

/** 从哪项索赔、哪件案件来的：有号的给号、能点过去；都没有时不摆。 */
function sourceFacts(row: RecoveryMatterRecord): DetailFact[] {
  const link = (href: string, text: string): ReactNode => (
    <a className="text-[color:var(--ds-text-link-hover)] hover:underline" href={href}>
      {text}
    </a>
  );
  const claim = row.claimDocumentNumber ?? row.claimItem;
  const exceptionCase = row.caseDocumentNumber ?? row.caseId;
  return [
    ...(claim ? [{ label: claimNumberName, value: link(claimNumberedHash(claim), claim) }] : []),
    ...(exceptionCase ? [{ label: caseNumberName, value: link(exceptionsHash({ keyword: row.caseDocumentNumber, open: row.caseId }), exceptionCase) }] : []),
  ];
}
