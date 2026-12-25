import { useRef } from 'react';
import { CalendarClock, CircleCheck, MailCheck, MessageSquareReply, Send, Undo2 } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { goodsName, goodsNames } from '../exceptions/exception-words';
import { Small, useRows } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { listBusinessParties, listGroupLegalEntities } from '../party/api';
import { linkClass } from '../party/party-workspace-parts';
import { legalEntityPickerOptions, supplierPickerOptions } from '../party/party-registration-fields';
import { useLoaded } from '../party/PublicationFormFields';
import { Slot } from '../party/PublicationRun';
import { formatMoney } from '../settlement/money';
import { MomentField, ReadAgain } from '../shipment-request/label-fields';
import { Apart, Loading, PickOne, Reading, Unseen, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useRefdataNames } from '../use-refdata-names';
import type { ClaimReference } from '../visibility/claim-api';
import { claimKindOptions } from '../visibility/claim-terms';
import { listRecoveryOptions, type EnteredRecoveryDeadline, type RecoveryCandidateRecord, type RecoveryDescriptionRecord } from '../visibility/recovery-api';
import {
  agreedNote,
  assertionStep,
  deadlineLines,
  deadlinesToCompute,
  dueText,
  emptyOpeningForm,
  followUpLabels,
  noticeStep,
  otherParty,
  receiptOwed,
  recoveryAnswerCodes,
  recoveryAnswerScope,
  recoveryAttempts,
  recoveryReceiptOptions,
  recoveryStepLabel,
  recoverySteps,
  recoveryStepVerb,
  stillOwed,
  type RecoveryOpeningForm,
} from '../visibility/recovery-handling';
import { useClaimTerms } from '../visibility/use-claim-terms';
import { useClaimWords } from '../visibility/use-claim-words';
import { AmountSlot, FutureField, GoodsField, Spare } from './claim-fields';
import { answerIssues, deadlineIssues, followUpIssues, need, openingIssues, passedHint, submissionIssues, wrongIn } from './claim-issues';
import { instantNow, useLost } from './ClaimForms';
import { beforeClaiming, claimable, partyToWrite, submittedBefore } from './claims-acts';
import { loadMatters, useGoods, type MatterInHand } from './claims-books';
import { agreedDeadlinesJob, answerJob, closeJobs, deadlineJob, followUpJob, openingJob, submissionJobs, type MatterStep, type Opened } from './claims-run';
import { stagePill } from './claims-words';
import { minorFromInput } from './entered-loss';

// 向责任方追这一侧的几张表单。系统不替人发信：在外面向对方提了、对方答了，照原件记到这里。

type OwnForm = SheetForm & { names: TransportNames };
export interface RecoveryFormProps extends OwnForm {
  ids: readonly string[];
}
const useJobs = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '项', domain: 'visibility', onDirty: sheet.onDirty, onDone: sheet.onDone });
const what = '这几项追偿';
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const partyOf = (names: TransportNames, party: string) => names.parties.get(party) ?? party;

/** 办的是哪几项：哪件货、哪种损失、核定要追多少。 */
function Matters({ label, rows, names }: { label: string; rows: readonly RecoveryDescriptionRecord[]; names: TransportNames }) {
  const words = useClaimWords();
  const parcels = rows.map(({ parcel }) => parcel);
  const nameOf = goodsNames(parcels, useParcelNumbers(parcels));
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map((matter) => (
        <li key={matter.matterId} className="type-body text-idpxyz-text">
          <span className="break-all font-mono text-idpxyz-textBright">{nameOf(matter.parcel)}</span>
          <Small>{[`向${partyOf(names, matter.counterparty)}追`, words.kind(matter.kind), matter.amount ? `应追偿 ${formatMoney(matter.amount.totalMinor, matter.amount.currency)}` : '应追偿金额还没有核定'].join(' · ')}</Small>
        </li>
      ))}
    </ul>
  );
}
function useSteps(rows: readonly MatterInHand[]): (matter: RecoveryDescriptionRecord) => MatterStep {
  const parcels = rows.map(({ matter }) => matter.parcel);
  const nameOf = goodsNames(parcels, useParcelNumbers(parcels));
  return (matter) => ({ matter, name: nameOf(matter.parcel) });
}
const stageOf = (matter: RecoveryDescriptionRecord) => `现在是「${stagePill('recoveries', matter.stage).label}」`;

// ── 立项 ──

/** 从一项客户索赔或一件异常案件过来的，带着那边已经知道的几样。 */
export interface RecoverySeed {
  parcel: string;
  kind?: string;
  claim?: ClaimReference;
  caseId?: string;
}
/** 同一家可能凭两版协议经手过，两样合在一起才指得明是哪一行。 */
const candidateKey = ({ supplier, agreement }: RecoveryCandidateRecord) => JSON.stringify([supplier, agreement]);
function servedText({ services }: RecoveryCandidateRecord): string {
  const latest = services.map(({ at }) => at).sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  return `为这件货办过 ${services.length} 次${latest ? `，最近一次 ${formatInstant(latest, { precision: 'day' })}` : ''}`;
}
/** 异常页与索赔页都从这里立：先认货、说是哪种损失，再从经手过的各家里挑向谁追。 */
export function OpeningForm({ seed, onOpened, ...sheet }: OwnForm & { seed?: RecoverySeed; /** 立上了，或者早就在追：两种都交回那一项。 */ onOpened: (matter: string) => void }) {
  const { draft, touched, put } = useTouched<RecoveryOpeningForm & { goods: string; parcel: string }>(() => ({ ...emptyOpeningForm, kind: seed?.kind ?? '', goods: '', parcel: '' }));
  const opened = useRef<Opened>({}).current;
  const lost = useLost();
  const write = useJobs({ ...sheet, onDone: (said, results) => (sheet.onDone(said, results), opened.matter ? onOpened(opened.matter.matterId) : undefined) }, touched.current);
  const { terms } = useClaimTerms();
  const parties = useLoaded(listBusinessParties);
  const entities = useLoaded(listGroupLegalEntities);
  const found = useGoods(seed ? '' : draft.goods);
  const goods = seed ? [seed.parcel] : found.parcels;
  const parcel = goods.length === 1 ? goods[0] : goods.includes(draft.parcel) ? draft.parcel : '';
  const numberOf = useParcelNumbers(goods);
  const { answer, retry } = useAnswer(['visibility', 'recovery-options', parcel, draft.kind], () => listRecoveryOptions(parcel, draft.kind), { enabled: !!parcel && !!draft.kind });
  const options = parcel && draft.kind && answer?.kind === 'outcome' ? answer.body : null;
  const unknown = options?.outcome === 'PARCEL_NOT_FOUND';
  const candidates = options?.candidates ?? [];
  const pursued = (counterparty: string) => (options?.matters ?? []).find((matter) => matter.counterparty === counterparty && matter.kind === draft.kind && !matter.closure);
  const chosen = candidates.find((candidate) => candidateKey(candidate) === draft.candidate);
  const other = draft.candidate === otherParty;
  const entersDeadlines = other || chosen?.agreed.state === 'NOT_STATED';
  // 送出去没等到答复的，册上那一项多半就是自己立的：留着「立项」，再按一次认得出来。
  const pursuing = chosen ? pursued(chosen.supplier) : other && draft.counterparty ? pursued(draft.counterparty) : undefined;
  const standing = lost.size ? undefined : pursuing;
  const now = instantNow();
  const issues = {
    goods: seed ? undefined : !draft.goods.trim() ? '填是哪件货' : found.reading ? '等这个号认出来' : !found.parcels.length ? found.wrong || '没有认出这个号' : unknown ? '认不出这件货，确认运单已经受理' : undefined,
    parcel: goods.length > 1 && !parcel ? '选是哪一件' : undefined,
    ...openingIssues(draft, entersDeadlines),
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () => {
    const deadline = (kind: string, at: string): EnteredRecoveryDeadline[] => (entersDeadlines && at ? [{ kind, at, metBy: draft.metBy, basis: draft.deadlineBasis.trim() }] : []);
    const opening = {
      parcel,
      kind: draft.kind,
      counterparty: chosen?.supplier ?? draft.counterparty,
      agreement: chosen?.agreement ?? '',
      legalEntity: chosen ? '' : draft.legalEntity,
      grounds: chosen ? '' : draft.grounds.trim(),
      deadlines: [...deadline(noticeStep, draft.noticeBy), ...deadline(assertionStep, draft.claimBy)],
      claimBatch: seed?.claim?.batch ?? '',
      claimItem: seed?.claim?.item ?? '',
      case: seed?.caseId ?? '',
    };
    void write.write(wrongIn(issues) || !options || unknown, [openingJob(opening, lost, opened)]);
  };
  return (
    <FormFrame icon={Undo2} title="立项追偿" intro="责任在承运商或别人一方的，立一项向它追；不用等客户的索赔办完，对方的期限从它经手那天就在走" write={{ ...write, doing: '正在立…' }} submit={standing ? null : '立项'} onSubmit={send} onClose={sheet.onClose}>
      {seed ? (
        <p className="type-body text-idpxyz-text">
          哪件货：<span className="font-mono text-idpxyz-textBright">{goodsName(seed.parcel, numberOf)}</span>
        </p>
      ) : (
        <GoodsField value={draft.goods} goods={found} issue={shown.goods} hint="一件货立一项" onChange={(goods) => edit({ goods, parcel: '', candidate: '' })} />
      )}
      {goods.length > 1 ? <Pick label="是哪一件" options={goods.map((value) => ({ value, first: <span className="font-mono">{goodsName(value, numberOf)}</span>, second: parcelNoOf(value) }))} chosen={parcel ? [parcel] : []} issue={shown.parcel} onChange={([parcel = '']) => edit({ parcel, candidate: '' })} /> : null}
      <PickOne label="哪种损失" options={claimKindOptions(terms, draft.kind ? [draft.kind] : [])} value={draft.kind} issue={shown.kind} empty="选哪种损失" hint="协议按损失类型写赔多少、最晚哪天要提；同一件货有两种损失的，分开立" onChange={(kind) => edit({ kind, candidate: '' })} />
      {!parcel || !draft.kind ? null : answer && answer.kind !== 'outcome' ? (
        <ReadAgain what="经手过这件货的各家" retry={retry} />
      ) : !options ? (
        <Reading />
      ) : unknown ? null : (
        <Pick
          label="向谁追"
          options={[
            ...candidates.map((candidate) => {
              const going = pursued(candidate.supplier);
              const dates = going ? ['已经在向这一家追这种损失'] : [...(candidate.agreed.deadlines ?? []).map((deadline) => `照协议 ${dueText(deadline, new Date(now))}`), agreedNote(candidate.agreed, true) ?? ''];
              return { value: candidateKey(candidate), first: partyOf(sheet.names, candidate.supplier), second: [`${servedText(candidate)}，协议 ${candidate.agreement}`, ...dates].filter(Boolean).join('。') };
            }),
            { value: otherParty, first: candidates.length ? '别的责任方' : '写明是谁', second: `${candidates.length ? '' : '没有查到哪家承运商为这件货收过费用，成本登了以后会列在这里。'}不照系统里的供应商协议追的：保险公司、事故的肇事方` },
          ]}
          chosen={draft.candidate ? [draft.candidate] : []}
          issue={shown.candidate}
          onChange={([candidate = '']) => edit({ candidate })}
        />
      )}
      {options && other ? (
        <>
          <PickOne label="是哪一家" options={parties?.kind === 'outcome' ? supplierPickerOptions(parties.body) : []} value={draft.counterparty} issue={shown.counterparty} empty="选是哪一家" hint="名单里没有的，先到「往来单位」登记" onChange={(counterparty) => edit({ counterparty })} />
          <Line label="凭什么向它追" value={draft.grounds} issue={shown.grounds} hint="保单号、事故认定书编号、对方签过字的交接单" onChange={(grounds) => edit({ grounds })} />
          <PickOne label="追回来的钱归哪个公司主体" options={entities?.kind === 'outcome' ? legalEntityPickerOptions(entities.body) : []} value={draft.legalEntity} issue={shown.legalEntity} empty="选公司主体" onChange={(legalEntity) => edit({ legalEntity })} />
        </>
      ) : null}
      {standing ? (
        <Note>
          已经在向这一家追这种损失，不用再立一项：
          <button type="button" className={linkClass} onClick={() => onOpened(standing.matterId)}>
            去看那一项
          </button>
        </Note>
      ) : options && entersDeadlines ? (
        <>
          <FutureField label="最晚什么时候通知对方" value={draft.noticeBy} issue={shown.noticeBy} hint={passedHint(draft.noticeBy, now) ?? '没有约定的不填'} onChange={(noticeBy) => edit({ noticeBy })} />
          <FutureField label="最晚什么时候提出索赔" value={draft.claimBy} issue={shown.claimBy} hint={passedHint(draft.claimBy, now) ?? '没有约定的不填，以后也能补'} onChange={(claimBy) => edit({ claimBy })} />
          {draft.noticeBy || draft.claimBy ? (
            <>
              <MetBy value={draft.metBy} onChange={(metBy) => edit({ metBy })} />
              <Line label="期限凭什么定的" value={draft.deadlineBasis} issue={shown.deadlineBasis} placeholder="保单条款、对方来函" onChange={(deadlineBasis) => edit({ deadlineBasis })} />
            </>
          ) : null}
        </>
      ) : null}
    </FormFrame>
  );
}
const MetBy = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <Slot label="做到哪一步算赶上" must as="div">
    <Choice label="做到哪一步算赶上" options={recoveryReceiptOptions} value={value} onChange={onChange} />
  </Slot>
);

// ── 通知与提出 ──

export function SubmissionForm({ ids, claiming, onOne, onFollow, ...sheet }: RecoveryFormProps & { /** 提出索赔；不是就是先通知。 */ claiming: boolean; onOne: (id: string) => void; onFollow: (id: string) => void }) {
  useRefdataNames();
  const { rows, wait } = useRows(ids, loadMatters, what);
  return rows?.length ? (
    <SubmissionBody {...sheet} {...{ rows, claiming, onOne, onFollow }} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={Send} title={claiming ? '提出索赔' : '先通知对方'} onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function SubmissionBody({ rows, unseen, claiming, onOne, onFollow, ...sheet }: OwnForm & { rows: readonly MatterInHand[]; unseen: number; claiming: boolean; onOne: (id: string) => void; onFollow: (id: string) => void }) {
  const { draft, touched, put } = useTouched(() => ({ sent: 'yes' as 'yes' | 'no', channel: '', content: '', reference: '', occurredAt: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const stepOf = useSteps(rows);
  const several = rows.length > 1;
  const free = rows.filter(({ matter }) => claimable(matter));
  // 几项一起提的是同一封函：只收同一家的、金额都定了的。
  const lead = partyToWrite(free.map(({ matter }) => matter).filter(({ amount }) => !several || !claiming || amount));
  const why = ({ matter }: MatterInHand): string => {
    if (!claimable(matter)) return `${stageOf(matter)}，不用再提`;
    if (several && claiming && !matter.amount) return '应追偿金额还没有核定，先核定再提';
    return matter.counterparty !== lead ? `向${partyOf(sheet.names, matter.counterparty)}追的，另外发` : '';
  };
  const here = rows.filter((row) => !why(row));
  const [first] = here;
  const again = claiming && here.some(({ matter }) => submittedBefore(matter));
  const owed = here.length === 1 ? recoveryAttempts(first.matter.actions).filter(({ kind, followUps }) => followUps.length > 0 && kind === (claiming ? assertionStep : noticeStep)) : [];
  const issues = submissionIssues(draft, instantNow());
  const shown = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const sent = draft.sent === 'yes';
  const party = first ? partyOf(sheet.names, first.matter.counterparty) : '';
  const said = sent ? (claiming ? '等对方答复；答了以后回来记一笔' : '通知不算提出索赔，金额定下来以后还要正式提') : '没发出去也记下了，换个办法再发';
  return (
    <FormFrame
      icon={Send}
      title={claiming ? `${again ? '再提一次' : '提出索赔'}${here.length > 1 ? `，${here.length} 项` : ''}` : '先通知对方'}
      intro={claiming ? `系统不替你发信：在外面向${party || '对方'}提出以后，到这里记下来` : '先告诉对方出了事、保留追偿的权利'}
      write={{ ...write, doing: write.doing || '正在记…' }}
      submit={here.length ? (sent ? (claiming ? '记下：提出了' : '记下：通知了') : '记下：没发出去') : null}
      onSubmit={() => void write.write(wrongIn(issues), submissionJobs(here.map(({ matter }) => stepOf(matter)), { kind: claiming ? assertionStep : noticeStep, sent, channel: draft.channel, content: draft.content, reference: draft.reference, occurredAt: draft.occurredAt }, said, lost))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="项" />
      <Apart unit="项" rows={rows.flatMap((row) => (why(row) ? [{ key: row.matter.matterId, name: stepOf(row.matter).name, why: why(row), one: several && claimable(row.matter) ? () => onOne(row.matter.matterId) : undefined }] : []))} />
      {here.length ? (
        <>
          <Matters label="这次提的" rows={here.map(({ matter }) => matter)} names={sheet.names} />
          {owed.length ? (
            <Note>
              上一次发出去的还没记下送到没有。要的是记它送到没有的，
              <button type="button" className={linkClass} onClick={() => onFollow(first.matter.matterId)}>
                去那边记
              </button>
              ，不用再记一次发出。
            </Note>
          ) : null}
          {claiming && here.some(({ matter }) => !matter.amount) ? <Note>应追偿金额还没有核定。先核定再提，索赔函上才写得出数。</Note> : null}
          <Slot label="发出去了没有" must as="div">
            <Choice
              label="发出去了没有"
              options={[
                { value: 'yes', label: '发出去了' },
                { value: 'no', label: '没发出去' },
              ]}
              value={draft.sent}
              onChange={(sent) => edit({ sent })}
            />
          </Slot>
          <Line label="怎么发的" value={draft.channel} issue={shown.channel} placeholder="邮件、对方的索赔系统、快递函件" onChange={(channel) => edit({ channel })} />
          <Line label="发了什么" value={draft.content} issue={shown.content} placeholder={claiming ? '索赔函，附面单、签收记录、照片、货值凭据' : '出险通知，附照片'} onChange={(content) => edit({ content })} />
          <Spare label="凭据编号" value={draft.reference} hint="邮件主题、对方系统给的受理号、快递单号；没有可以不填" onChange={(reference) => edit({ reference })} />
          <MomentField label={sent ? '什么时候发出的' : '什么时候的事'} value={draft.occurredAt} issue={shown.occurredAt} hint="空着就按现在；赶没赶上期限按这个时间算，不按登记的时间算" onChange={(occurredAt) => edit({ occurredAt })} />
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 下面几张只办一项。 */
interface OneProps extends OwnForm {
  id: string;
}
export function FollowForm({ id, ...sheet }: OneProps) {
  const { rows, wait } = useRows([id], loadMatters, '这一项追偿');
  return rows?.length ? (
    <FollowBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={MailCheck} title="送到没有" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function FollowBody({ row, ...sheet }: OwnForm & { row: MatterInHand }) {
  const { matter } = row;
  const words = useClaimWords();
  const stepOf = useSteps([row]);
  const open = claimable(matter) ? recoveryAttempts(matter.actions).filter(({ followUps }) => followUps.length > 0) : [];
  const keyOf = ({ kind, attempt }: { kind: string; attempt: number }) => `${kind}|${attempt}`;
  const { draft, touched, put } = useTouched(() => ({ attempt: open[0] ? keyOf(open[0]) : '', milestone: '', reference: '', occurredAt: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const attempt = open.find((each) => keyOf(each) === draft.attempt);
  const issues = followUpIssues(draft, attempt, instantNow());
  const shown = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  return (
    <FormFrame
      icon={MailCheck}
      title="送到没有"
      intro="发出去的那一次，后来怎么样了"
      write={{ ...write, doing: '正在记…' }}
      submit={open.length ? '记下' : null}
      onSubmit={() => void write.write(wrongIn(issues) || !attempt, attempt ? [followUpJob(stepOf(matter), { kind: attempt.kind, attempt: attempt.attempt, milestone: draft.milestone, reference: draft.reference, occurredAt: draft.occurredAt }, followUpLabels[draft.milestone] ?? '记下了', lost)] : [])}
      onClose={sheet.onClose}
    >
      <Matters label="哪一项" rows={[matter]} names={sheet.names} />
      {attempt ? (
        <>
          <Pick
            label="哪一次"
            options={open.map((each) => ({ value: keyOf(each), first: `${recoveryStepLabel(each.kind)}，第 ${each.attempt} 次`, second: `${formatInstant(each.steps[0].occurredAt)} 发的，${each.steps[0].channel ?? ''}，${words.operator(each.steps[0].recordedBy)} 记的` }))}
            chosen={[draft.attempt]}
            onChange={([attempt = '']) => edit({ attempt, milestone: '' })}
          />
          <Slot label="后来怎么样了" must as="div" issue={shown.milestone}>
            <Choice label="后来怎么样了" options={attempt.followUps.map((value) => ({ value, label: followUpLabels[value] ?? value }))} value={draft.milestone} wrong={!!shown.milestone} onChange={(milestone) => edit({ milestone })} />
          </Slot>
          <Spare label="凭据编号" value={draft.reference} hint="妥投记录、对方回执的编号；没有可以不填" onChange={(reference) => edit({ reference })} />
          <MomentField label="什么时候" value={draft.occurredAt} issue={shown.occurredAt} onChange={(occurredAt) => edit({ occurredAt })} />
        </>
      ) : (
        <Note>没有等着回话的：发出去的都有了结果，或者这一项不用再往下记。</Note>
      )}
    </FormFrame>
  );
}

// ── 对方答复 ──

export function AnswerForm({ id, ...sheet }: OneProps) {
  useRefdataNames();
  const { rows, wait } = useRows([id], loadMatters, '这一项追偿');
  return rows?.length ? (
    <AnswerBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={MessageSquareReply} title="记对方的答复" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
const answerNotes: Readonly<Record<string, string>> = {
  UNDER_REVIEW: '还在等它的结论',
  MORE_INFORMATION: '补齐以后再提一次，在「追偿要办的」里',
  ACCEPTED: '等它付款；收到以后到「收付款核销」核上',
  PARTIALLY_ACCEPTED: '等它付认可的那部分；没认可的不会自动放弃，可以再提',
  REJECTED: '定再提一次，还是不追了，在「追偿要办的」里',
};
function AnswerBody({ row, ...sheet }: OwnForm & { row: MatterInHand }) {
  const { matter } = row;
  const stepOf = useSteps([row]);
  const { draft, touched, put } = useTouched(() => ({ answer: '', accepted: '', reference: '', note: '', replyBy: '', respondedAt: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const partial = draft.answer === 'PARTIALLY_ACCEPTED';
  const wantsMore = draft.answer === 'MORE_INFORMATION';
  const currency = matter.amount?.currency ?? '';
  const acceptedMinor = partial ? minorFromInput(draft.accepted, currency) : null;
  const open = !matter.closure && submittedBefore(matter);
  const issues = answerIssues({ ...draft, acceptedMinor }, matter, instantNow());
  const shown = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  return (
    <FormFrame
      icon={MessageSquareReply}
      title="记对方的答复"
      intro={`${partyOf(sheet.names, matter.counterparty)}怎么答的，照原件记`}
      write={{ ...write, doing: '正在记…' }}
      submit={open ? '记下答复' : null}
      onSubmit={() => void write.write(wrongIn(issues), [answerJob(stepOf(matter), { answer: draft.answer, reference: draft.reference, note: draft.note, acceptedMinor: acceptedMinor?.toString() ?? '', replyBy: wantsMore ? draft.replyBy : '', respondedAt: draft.respondedAt }, answerNotes[draft.answer] ?? '记下了', lost)])}
      onClose={sheet.onClose}
    >
      <Matters label="哪一项" rows={[matter]} names={sheet.names} />
      {open ? (
        <>
          <Slot label="对方怎么答的" must as="div" issue={shown.answer}>
            <Choice label="对方怎么答的" options={recoveryAnswerCodes.map((value) => ({ value: value as string, label: labelFor(value, recoveryAnswerScope) }))} value={draft.answer} wrong={!!shown.answer} onChange={(answer) => edit({ answer })} />
          </Slot>
          {partial && matter.amount ? <AmountSlot label={`认可多少（${currency}）`} value={draft.accepted} issue={shown.accepted} hint={`应追偿 ${formatMoney(matter.amount.totalMinor, currency)}`} onChange={(accepted) => edit({ accepted })} /> : null}
          {wantsMore ? <FutureField label="对方要我方在什么时候前补齐" value={draft.replyBy} issue={shown.replyBy} hint={passedHint(draft.replyBy, instantNow()) ?? '对方没说的不填'} onChange={(replyBy) => edit({ replyBy })} /> : null}
          <Spare label={wantsMore ? '要补什么' : '对方说了什么'} value={draft.note} hint={draft.answer === 'REJECTED' ? '写下拒赔的理由，定要不要再提时用得上' : undefined} onChange={(note) => edit({ note })} />
          <Line label="答复的原件" value={draft.reference} issue={shown.reference} hint="邮件主题、来函编号或存档编号" onChange={(reference) => edit({ reference })} />
          <MomentField label="对方什么时候答的" value={draft.respondedAt} issue={shown.respondedAt} onChange={(respondedAt) => edit({ respondedAt })} />
        </>
      ) : (
        <Note>{matter.closure ? '这一项已经结束，不再往下记。' : '还没有向对方发出过通知或索赔，没有答复可记。'}</Note>
      )}
    </FormFrame>
  );
}

// ── 期限 ──

export function DeadlineForm({ id, ...sheet }: OneProps) {
  const { rows, wait } = useRows([id], loadMatters, '这一项追偿');
  return rows?.length ? (
    <DeadlineBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={CalendarClock} title="期限" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function DeadlineBody({ row, ...sheet }: OwnForm & { row: MatterInHand }) {
  const { matter, agreed } = row;
  const stepOf = useSteps([row]);
  const claiming = !matter.closure && beforeClaiming.includes(matter.stage);
  const lines = deadlineLines(matter.deadlines);
  const computable = claiming ? deadlinesToCompute(matter, agreed) : [];
  const late = claimable(matter) ? lines.filter(({ current }) => !current.met) : [];
  const unset = claiming ? recoverySteps.filter((kind) => !lines.some((line) => line.kind === kind) && !computable.some((deadline) => deadline.kind === kind)) : [];
  const attempts = recoveryAttempts(matter.actions);
  const now = instantNow();
  const ways = [
    ...(computable.length ? [{ value: 'agreed', first: '照协议记下', second: `现在算得出：${computable.map((deadline) => dueText(deadline, new Date(now))).join('；')}` }] : []),
    ...late.map(({ kind, current }) => ({ value: `extend|${kind}`, first: `对方同意延期：${recoveryStepLabel(kind)}`, second: receiptOwed(current, attempts) ?? `现在是 ${minute(current.at)} 前${recoveryStepVerb(kind)}` })),
    ...unset.map((kind) => ({ value: `enter|${kind}`, first: `登一个最晚的日子：${recoveryStepLabel(kind)}`, second: '协议没写、对方另外说过的' })),
  ];
  const { draft, touched, put } = useTouched(() => ({ way: ways.length === 1 || computable.length ? ways[0].value : '', at: '', metBy: recoveryReceiptOptions[0].value, basis: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const [way, kind = ''] = draft.way.split('|');
  const current = way === 'extend' ? late.find((line) => line.kind === kind)?.current : undefined;
  const issues = { way: need(way, '选要办哪一样'), ...(way === 'agreed' || !way ? {} : deadlineIssues(draft, current?.at)) };
  const shown: { way?: string; at?: string; basis?: string } = write.tried ? issues : {};
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const note = lines.length ? null : agreedNote(agreed, !!matter.agreement);
  const send = () => {
    const step = stepOf(matter);
    const job = way === 'agreed' ? agreedDeadlinesJob(step, computable.map((deadline) => deadline.kind), '照协议记下了') : deadlineJob(step, { kind, source: way === 'extend' ? 'EXTENDED' : 'ENTERED', at: draft.at, metBy: current?.metBy ?? draft.metBy, basis: draft.basis.trim() }, way === 'extend' ? '延后了，原来的留在记录里' : '登上了', lost);
    void write.write(wrongIn(issues), [job]);
  };
  return (
    <FormFrame icon={CalendarClock} title="期限" intro="最晚哪天要通知、要提出索赔" write={{ ...write, doing: '正在记…' }} submit={!ways.length ? null : way === 'extend' ? '记下延期' : '记下期限'} onSubmit={send} onClose={sheet.onClose}>
      <Matters label="哪一项" rows={[matter]} names={sheet.names} />
      {note ? <p className="type-body text-idpxyz-text">{note}</p> : null}
      {ways.length ? <Pick label="办哪一样" options={ways} chosen={draft.way ? [draft.way] : []} issue={shown.way} onChange={([way = '']) => edit({ way, at: '', basis: '' })} /> : <Note>这一项的期限都赶上了，或者已经不用再看期限。</Note>}
      {way && way !== 'agreed' ? (
        <>
          <FutureField label={current ? '延到什么时候' : '最晚到什么时候'} must value={draft.at} issue={shown.at} hint={passedHint(draft.at, now)} onChange={(at) => edit({ at })} />
          {current ? null : <MetBy value={draft.metBy} onChange={(metBy) => edit({ metBy })} />}
          <Line label={current ? '对方的确认' : '凭什么'} value={draft.basis} issue={shown.basis} hint={current ? '我方自己延不算数，要有对方确认的原件：邮件主题、来函编号' : '保单条款、对方来函这一类'} onChange={(basis) => edit({ basis })} />
        </>
      ) : null}
    </FormFrame>
  );
}

// ── 结束 ──

export function EndRecoveryForm({ ids, ...sheet }: RecoveryFormProps) {
  const { rows, wait } = useRows(ids, loadMatters, what);
  return rows?.length ? (
    <EndBody {...sheet} rows={rows} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={CircleCheck} title="结束追偿" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function EndBody({ rows, unseen, ...sheet }: OwnForm & { rows: readonly MatterInHand[]; unseen: number }) {
  const why = ({ matter }: MatterInHand) => (matter.closure ? '已经结束了' : stillOwed(matter) ? '对方认可的钱还没有收齐，不能结束' : '');
  const here = rows.filter((row) => !why(row));
  const collected = here.length > 0 && here.every(({ matter }) => matter.stage === 'RECOVERED');
  const { draft, touched, put } = useTouched(() => ({ reason: collected ? '钱已收齐' : '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const stepOf = useSteps(rows);
  const issues = { reason: need(draft.reason, '写为什么结束') };
  return (
    <FormFrame
      icon={CircleCheck}
      title={collected ? '收齐了，结束' : here.length > 1 ? `不追了，${here.length} 项` : '不追了'}
      intro={collected ? '钱都收回来了，结束这一项' : '写明缘故，结束这一项'}
      write={{ ...write, doing: write.doing || '正在结束…' }}
      submit={here.length ? (here.length > 1 ? `结束 ${here.length} 项` : '结束追偿') : null}
      onSubmit={() => void write.write(wrongIn(issues), closeJobs(here.map(({ matter }) => stepOf(matter)), draft.reason.trim(), lost))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="项" />
      <Apart unit="项" rows={rows.flatMap((row) => (why(row) ? [{ key: row.matter.matterId, name: stepOf(row.matter).name, why: why(row) }] : []))} />
      {here.length ? (
        <>
          <Matters label="这次结束的" rows={here.map(({ matter }) => matter)} names={sheet.names} />
          <Line label="为什么结束" value={draft.reason} issue={write.tried ? issues.reason : undefined} hint={collected ? undefined : '例如金额太小不值得追、对方拒赔且理由成立'} onChange={(reason) => (write.edited(), put({ reason }))} />
          {collected ? null : <Note>钱还没有收回来。结束之后不再往下记，也不能恢复；又要追的，另外立一项，期限照原来的算。</Note>}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
