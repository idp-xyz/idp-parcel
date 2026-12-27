import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, Circle, CircleCheck, CircleDot, FileText } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { instantNowText } from '../../components/guided-form/instant-input';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { DetailRow } from '../party/detail-primitives';
import { dayText } from '../party/party-network';
import { inputClass, linkClass, Sheet, useCopy } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { technicalRows } from '../settlement/ops-ui';
import { publishPriceCardDraft } from './api';
import { priceCardHash } from './price-card-address';
import { PriceCardViewSections } from './price-card-parts';
import { priceCardPublicationOutcomeLabels } from './price-card-import';
import { quotationAnswersDomain, readQuotationSend, recordQuotationReply, registerQuotationPublicationRequirement, voidQuotation } from './quotation-api';
import { quotationPublicationRequirementOutcomeLabels, quotationPublicationRequirementText, stepsOf, type UseStepLine } from './quotation-effectiveness';
import { quotationReplyBlockedNote, quotationValidityText, quoteStandingOf } from './quotation-reading';
import { quotationReplyIssues, quotationReplyOutcomeLabels, quotationReplyPayload, type QuotationReplyDraft } from './quotation-reply';
import { quotationCanVoid, quotationVoidOutcomeLabels } from './quotation-void';
import { cardRef, type QuoteLine } from './quote-book';
import { writeIssue } from './RateForm';
import { useCardWorkbook } from './use-card-workbook';

export type QuoteErrand = 'reply' | 'void' | '';
const icons = { done: CircleCheck, now: CircleDot, wait: Circle };

/** 一条报价：报了什么、客户怎么答复、接受以后还差哪几步，差的那一步就地办或送过去办。 */
export function QuoteSheet({
  line,
  asOf,
  errand,
  mayWrite,
  scopeName,
  person,
  digest,
  rivals,
  use,
  onErrand,
  onAgain,
  onPaper,
  onDirty,
  onClose,
}: {
  line: QuoteLine;
  asOf: string;
  /** 打开就要办的一件：记答复，或作废。 */
  errand: QuoteErrand;
  mayWrite: boolean;
  scopeName: (scope: string) => string;
  person: (reference: string) => string;
  /** 那一版价卡现在的内容摘要；没读到是空串。 */
  digest: string;
  /** 发布以后会和它撞上的别的价卡。 */
  rivals: readonly string[];
  /** 接受以后差的那一步去哪办；没有要办的、办不了的是 null。发布在这里就地办。 */
  use: { label: string; run: () => void } | null;
  onErrand: (errand: QuoteErrand) => void;
  /** 停用了的客户、手上没有能报的价时是 null。 */
  onAgain: (() => void) | null;
  onPaper: () => void;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
}) {
  const { addToast } = useToast();
  const copy = useCopy();
  const { item } = line;
  const standing = quoteStandingOf(line, asOf);
  const [running, setRunning] = useState(false);
  const [alarm, setAlarm] = useState('');
  const publish = async () => {
    setRunning(true);
    setAlarm('');
    const answer = await publishPriceCardDraft({ planId: item.planId, planVersion: item.planVersion, publicationBasis: item.quotationId });
    setRunning(false);
    const issue = writeIssue(answer, ['DRAFT_PUBLISHED', 'DRAFT_ALREADY_PUBLISHED'], priceCardPublicationOutcomeLabels, '发布');
    if (issue) return setAlarm(issue);
    const overlaps = answer.kind === 'outcome' ? (answer.body.overlaps ?? []) : [];
    const from = Date.parse(line.startsAt) > Date.now() ? `${dayText(line.startsAt)} 起按它算` : '新运单就按它算';
    const stuck = overlaps.some((o) => o.samePlan) ? '旧版还没让位，算价时选不出一版，接着办' : overlaps.length ? `和 ${overlaps.map((o) => `${o.plan.id} ${o.plan.version}`).join('、')} 撞上了，算价时选不出一张，接着办` : '';
    addToast({ type: stuck ? 'warning' : 'success', title: `${item.planId} ${item.planVersion} 发布了`, message: stuck || from });
  };
  const publishing = line.use?.step === 'publish' && mayWrite;
  const blocked = quotationReplyBlockedNote(item);
  const open = quotationCanVoid(item);
  const canReply = mayWrite && open && !blocked;
  const answering = errand === 'reply' ? canReply : errand === 'void' ? mayWrite && open : false;
  const again = onAgain && (['EXPIRED', 'REFERENCED_PRICE_WITHDRAWN', 'REJECTED', 'VOIDED'].includes(item.reading) || line.use?.step === 'stopped');
  return (
    <>
      <Sheet
        icon={FileText}
        title={item.counterpartyName}
        intro={
          <span className="flex flex-wrap items-center gap-2">
            {item.planId} {item.planVersion}
            <StatusPill label={standing.label} tone={standing.tone} />
            {standing.note && !line.use ? <span>{standing.note}</span> : null}
          </span>
        }
        onClose={onClose}
      >
        <div className="space-y-6 pb-5">
          {line.use?.step === 'replaced' ? <p className="type-body text-idpxyz-text">{line.use.why}。</p> : line.use ? <Progress steps={stepsOf(line)} why={line.use.why} /> : null}
          {open && blocked ? <p className="type-body text-idpxyz-text">{blocked}</p> : null}
          <section aria-label="报了什么">
            <dl className="rounded-lg border border-idpxyz-border px-3">
              <DetailRow label="价格编号">
                <a className={linkClass} href={priceCardHash(item.planId)} title="去价格表看这张">
                  {item.planId} {item.planVersion}
                </a>
              </DetailRow>
              <DetailRow label="计价范围">{line.scope ? scopeName(line.scope) : '没有读到'}</DetailRow>
              <DetailRow label="有效期">{quotationValidityText(item.validFrom, item.validUntil)}</DetailRow>
              <DetailRow label="报价公司">{item.legalEntityName}</DetailRow>
              {item.route ? <DetailRow label="线路">{item.route}</DetailRow> : null}
              <DetailRow label="附加条款">{item.terms || '没有'}</DetailRow>
              <DetailRow label="发出">
                {person(item.sender)}，{formatInstant(item.sentAt, { precision: 'minute' })}
              </DetailRow>
              <DetailRow label="报价编号" onCopy={() => copy('报价编号', item.quotationId)}>
                {item.quotationId}
              </DetailRow>
            </dl>
          </section>
          <Content line={line} digest={digest} />
          {item.reply ? (
            <section aria-label="客户答复">
              <h3 className="mb-2 type-section font-semibold text-idpxyz-textBright">客户{item.reply.decision === 'ACCEPTED' ? '接受了' : '拒绝了'}</h3>
              <dl className="rounded-lg border border-idpxyz-border px-3">
                <DetailRow label="答复时间">{formatInstant(item.reply.repliedAt, { precision: 'minute' })}</DetailRow>
                {item.reply.decision === 'REJECTED' ? <DetailRow label="拒绝原因">{item.reply.rejectionReason || '没写原因'}</DetailRow> : null}
                <DetailRow label="凭据编号">{item.reply.evidenceIndex}</DetailRow>
                <DetailRow label="谁记的">
                  {person(item.reply.recordedBy)}，{formatInstant(item.reply.recordedAt, { precision: 'minute' })}
                </DetailRow>
              </dl>
            </section>
          ) : null}
          {item.void ? (
            <section aria-label="作废">
              <dl className="rounded-lg border border-idpxyz-border px-3">
                <DetailRow label="作废原因">{item.void.reason}</DetailRow>
                <DetailRow label="谁作废的">
                  {person(item.void.voidedBy)}，{formatInstant(item.void.voidedAt, { precision: 'minute' })}
                </DetailRow>
              </dl>
            </section>
          ) : null}
          {['PENDING', 'NOT_YET_VALID', 'ACCEPTED'].includes(item.reading) ? <PublicationRule quotationId={item.quotationId} mayWrite={mayWrite} /> : null}
          <TechnicalDetails
            rows={technicalRows([
              { label: '客户标识', value: item.counterpartyPartyId },
              { label: '报价公司标识', value: item.legalEntityId },
              { label: '价格来源', value: item.lane },
              { label: '内容摘要', value: item.contentDigest },
              { label: '规范化版本', value: item.canonicalization },
              { label: '发出方式', value: item.method },
            ])}
          />
        </div>
      </Sheet>
      {answering ? (
        errand === 'reply' ? (
          <ReplyForm key={item.quotationId} line={line} asOf={asOf} onDirty={onDirty} onClose={() => onErrand('')} />
        ) : (
          <VoidForm key={item.quotationId} line={line} onDirty={onDirty} onClose={() => onErrand('')} />
        )
      ) : (
        <div className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3">
          {alarm ? (
            <p role="alert" className="type-body text-idpxyz-danger">
              {alarm}
            </p>
          ) : null}
          {publishing && rivals.length ? (
            <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
              现在不能发布：同一个业务范围里 {rivals.join('、')} 也在用，两张都在时一张也选不出来，用到它们的客户都算不出价。先各写明只用于哪几个产品，或者给这家客户单开一个业务范围重新录价。
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {mayWrite && open ? (
              <Button type="button" variant="ghost" size="sm" className="mr-auto" title="发错了、重复发出，或要改价重报" onClick={() => onErrand('void')}>
                作废
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" title={item.void ? '只供留底，写明已作废' : '打印、存成 PDF 或下载 Excel，再发给客户'} onClick={onPaper}>
              看报价单
            </Button>
            {again && item.reading === 'EXPIRED' && canReply ? (
              <Button type="button" variant="outline" size="sm" title="客户其实在有效期内答复过" onClick={() => onErrand('reply')}>
                补记答复
              </Button>
            ) : null}
            {again && onAgain ? (
              <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={onAgain}>
                再报一次
              </Button>
            ) : canReply ? (
              <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={() => onErrand('reply')}>
                记客户答复
              </Button>
            ) : publishing ? (
              <Button type="button" variant="default" size="sm" className={primaryActionClass} disabled={running || rivals.length > 0} onClick={() => void publish()}>
                {running ? '发布中…' : '发布这版价格'}
              </Button>
            ) : use ? (
              <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={use.run}>
                {use.label}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}

function Progress({ steps, why }: { steps: readonly UseStepLine[]; why: string }) {
  return (
    <section aria-label="用到新运单上还差几步">
      <ol className="space-y-1.5">
        {steps.map((step) => {
          const Icon = icons[step.state];
          return (
            <li key={step.label} className="flex items-start gap-2 type-body">
              <Icon aria-hidden className={'mt-0.5 h-3.5 w-3.5 shrink-0 ' + (step.state === 'done' ? 'text-[color:var(--ds-status-success-fg)]' : step.state === 'now' ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb')} />
              <span className={step.state === 'now' ? 'font-medium text-idpxyz-textBright' : step.state === 'done' ? 'text-idpxyz-text' : 'text-idpxyz-breadcrumb'}>
                {step.label}
                {step.state === 'now' ? <span className="block font-normal text-idpxyz-text">{why}</span> : null}
                <span className="sr-only">{step.state === 'done' ? '，办好了' : step.state === 'now' ? '，正差这一步' : '，还没轮到'}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Content({ line, digest }: { line: QuoteLine; digest: string }) {
  const [open, setOpen] = useState(false);
  const { item } = line;
  const same = digest === '' || digest === item.contentDigest;
  const { asked, view } = useCardWorkbook(item.planId, item.planVersion, item.contentDigest, open && same);
  return (
    <details className="group rounded-lg border border-idpxyz-border px-3 py-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 type-body text-idpxyz-text">
        <ChevronRight aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb transition-transform group-open:rotate-90" />
        收哪些费
      </summary>
      <div className="pb-2 pt-3 type-body text-idpxyz-text">{!same ? '这版价格的内容和报的时候不一样了。' : view ? <PriceCardViewSections view={view} /> : asked ? `${cardRef(item).replace('@', ' ')} 的内容没有读到。` : '正在读…'}</div>
    </details>
  );
}

const footer = 'shrink-0 space-y-3 border-t border-idpxyz-border px-5 py-3';
function Ends({ alarm, busy, label, danger, onClose }: { alarm: string; busy: boolean; label: string; danger?: string; onClose: () => void }) {
  return (
    <>
      {alarm ? (
        <p role="alert" className="type-body text-idpxyz-danger">
          {alarm}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto type-body text-idpxyz-breadcrumb">{danger}</span>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="default" size="sm" className={primaryActionClass} disabled={busy}>
          {busy ? '正在记…' : label}
        </Button>
      </div>
    </>
  );
}

/** 一条报价只有一个答复，记了不能改：接受还是拒绝不替人先选。 */
function ReplyForm({ line, asOf, onDirty, onClose }: { line: QuoteLine; asOf: string; onDirty: (dirty: boolean, running: boolean) => void; onClose: () => void }) {
  const { addToast } = useToast();
  const { item } = line;
  // 还在有效期里的多半刚收到答复；过期补记的说不准是哪天，留给人填。
  const [initial] = useState<QuotationReplyDraft>(() => ({ quotationId: item.quotationId, decision: '', repliedAt: item.reading === 'PENDING' ? instantNowText() : '', evidenceIndex: '', rejectionReason: '', contentDigest: item.contentDigest }));
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const { form, live, point, finish } = useSheetForm(registrationGroup('quotation-reply'), { unsaved: JSON.stringify(draft) !== JSON.stringify(initial), running: busy, onDirty });
  const issues = quotationReplyIssues(draft, item, Math.max(Date.parse(asOf), Date.now()));
  const shown = tried ? issues : {};
  const patch = (change: Partial<QuotationReplyDraft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.keys(issues).length) return point();
    setBusy(true);
    const answer = await recordQuotationReply(quotationReplyPayload(draft));
    if (!live.current) return;
    setBusy(false);
    const issue = writeIssue(answer, ['RECORDED', 'ALREADY_RECORDED'], quotationReplyOutcomeLabels, '记下');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `记下了：${item.counterpartyName}${draft.decision === 'ACCEPTED' ? '接受' : '拒绝'}了 ${item.planId} ${item.planVersion}`, message: draft.decision === 'ACCEPTED' ? '接着把它用到新运单上，还差哪一步写在右边' : '' });
    finish();
    onClose();
  };
  return (
    <form ref={form} className={footer} noValidate aria-label="记客户答复" onSubmit={(e) => void submit(e)}>
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-3 border-0 p-0">
        <Slot label="客户怎么说" must as="div" issue={shown.decision}>
          <span role="group" aria-label="客户怎么说" className="bp-seg w-fit type-body" data-wrong={shown.decision ? '' : undefined}>
            {(['ACCEPTED', 'REJECTED'] as const).map((decision) => (
              <button key={decision} type="button" aria-pressed={draft.decision === decision} onClick={() => patch({ decision })}>
                {decision === 'ACCEPTED' ? '接受' : '拒绝'}
              </button>
            ))}
          </span>
        </Slot>
        <div className="grid grid-cols-2 gap-3">
          <Slot label="什么时候答复的" must as="div" issue={shown.repliedAt}>
            <span data-wrong={shown.repliedAt ? '' : undefined}>
              <InstantInput value={draft.repliedAt} onChange={(repliedAt) => patch({ repliedAt })} />
            </span>
          </Slot>
          <Slot label="凭据编号" must issue={shown.evidenceIndex}>
            <input className={inputClass} value={draft.evidenceIndex} placeholder="客户邮件、聊天记录的存档编号" data-wrong={shown.evidenceIndex ? '' : undefined} onChange={(e) => patch({ evidenceIndex: e.target.value })} />
          </Slot>
        </div>
        {draft.decision === 'REJECTED' ? (
          <Slot label="为什么拒绝">
            <input className={inputClass} value={draft.rejectionReason} placeholder="如 偏远附加费偏高；再报的时候用得上" onChange={(e) => patch({ rejectionReason: e.target.value })} />
          </Slot>
        ) : null}
      </fieldset>
      <Ends {...{ alarm, busy, onClose }} danger="记下后不能改" label={draft.decision === 'REJECTED' ? '记下客户拒绝' : draft.decision === 'ACCEPTED' ? '记下客户接受' : '记下'} />
    </form>
  );
}

function VoidForm({ line, onDirty, onClose }: { line: QuoteLine; onDirty: (dirty: boolean, running: boolean) => void; onClose: () => void }) {
  const { addToast } = useToast();
  const { item } = line;
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const { form, live, point, finish } = useSheetForm(registrationGroup('quotation-void'), { unsaved: reason.trim() !== '', running: busy, onDirty });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (!reason.trim()) return point();
    setBusy(true);
    const answer = await voidQuotation({ quotationId: item.quotationId, reason: reason.trim() });
    if (!live.current) return;
    setBusy(false);
    const issue = writeIssue(answer, ['RECORDED', 'ALREADY_RECORDED'], quotationVoidOutcomeLabels, '作废');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: `作废了报给${item.counterpartyName}的 ${item.planId} ${item.planVersion}`, message: '报价单已经发出去的，请告诉客户这一份不算数了' });
    finish();
    onClose();
  };
  return (
    <form ref={form} className={footer} noValidate aria-label="作废这条报价" onSubmit={(e) => void submit(e)}>
      <Slot label="为什么作废" must issue={tried && !reason.trim() ? '写一句原因' : undefined}>
        <input autoFocus className={inputClass} disabled={busy} value={reason} placeholder="如 有效期填错，已经重新报" data-wrong={tried && !reason.trim() ? '' : undefined} onChange={(e) => (setAlarm(''), setReason(e.target.value))} />
        <Hint>{quotationReplyBlockedNote(item) ? '' : '客户已经答复了的先记答复，不要作废。'}系统不会替你通知客户。</Hint>
      </Slot>
      <Ends {...{ alarm, busy, onClose }} danger="作废后不能恢复" label="作废这条报价" />
    </form>
  );
}

/** 全公司一条规则，定了不能改：平时只说现在怎么定的，要定时才展开。 */
function PublicationRule({ quotationId, mayWrite }: { quotationId: string; mayWrite: boolean }) {
  const { addToast } = useToast();
  const { answer } = useAnswer([quotationAnswersDomain, 'quotation', quotationId], () => readQuotationSend(quotationId), { fresh: true });
  const [held, setHeld] = useState<string | undefined>(undefined);
  const read = answer?.kind === 'outcome' ? answer.body.publicationRequirement : undefined;
  useEffect(() => {
    if (read) setHeld(read);
  }, [read]);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const quit = () => {
    setOpen(false);
    setChoice(null);
    setAlarm('');
  };
  const save = async () => {
    if (choice === null) return;
    setBusy(true);
    const reply = await registerQuotationPublicationRequirement(choice);
    setBusy(false);
    const issue = writeIssue(reply, ['RECORDED', 'ALREADY_RECORDED'], quotationPublicationRequirementOutcomeLabels, '保存');
    if (issue) return setAlarm(issue);
    addToast({ type: 'success', title: '定好了', message: choice ? '报过价的价格，要先有客户接受才能发布' : '客户没接受也可以先发布价格' });
    quit();
  };
  if (!held) return null;
  const settled = held === 'REQUIRED' || held === 'NOT_REQUIRED';
  const options: [boolean, ReactNode][] = [
    [true, '要先有客户接受'],
    [false, '不用等客户接受'],
  ];
  return (
    <section aria-label="发布前要不要先有客户接受" className="space-y-2 type-body text-idpxyz-text">
      <p>
        <span className="text-idpxyz-breadcrumb">{quotationPublicationRequirementText(held)}</span>
        {!settled && mayWrite && !open ? (
          <button type="button" className={linkClass + ' ml-2'} onClick={() => setOpen(true)}>
            定一个
          </button>
        ) : null}
      </p>
      {open && !settled ? (
        <div className="space-y-3 rounded-lg border border-idpxyz-border px-3 py-3">
          <span role="group" aria-label="发布前要不要先有客户接受" className="bp-seg w-fit type-body">
            {options.map(([requires, label]) => (
              <button key={String(requires)} type="button" aria-pressed={choice === requires} onClick={() => setChoice(requires)}>
                {label}
              </button>
            ))}
          </span>
          {alarm ? (
            <p role="alert" className="text-idpxyz-danger">
              {alarm}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <span className="mr-auto text-idpxyz-breadcrumb">对全公司生效，定了不能改</span>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={quit}>
              取消
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={choice === null || busy} onClick={() => void save()}>
              {busy ? '保存中…' : '定下来'}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
