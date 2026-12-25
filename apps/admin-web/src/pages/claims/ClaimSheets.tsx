import type { ReactNode } from 'react';
import { HandCoins, ReceiptText, Undo2 } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part } from '../customs/CustomsSheets';
import { actOf, type May } from '../exceptions/exception-acts';
import { exceptionsHash } from '../exceptions/exceptions-address';
import { parcelNote } from '../exceptions/exception-words';
import { actionsOf, Do, Small, Waits } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { GoodsList, Unread } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { operatorOfEvidence } from '../operator-access/operator-names';
import { claimScreeningDecision } from '../operator-grants';
import { linkClass } from '../party/party-workspace-parts';
import { readClaimCompensation, type CompensationComputationRecord, type CompensationDecisionRecord } from '../settlement/claim-compensation-api';
import { compensationHoldText, compensationMethodText, compensationProgressScope, decidedAmountText, entryNote, latestDecision, progressText, type ComputationVoice } from '../settlement/claim-compensation-words';
import { fundsHash } from '../settlement/funds-address';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { readRecoveryAmount, type RecoveryAmountDecisionRecord } from '../settlement/recovery-amount-api';
import { currencyRequiredHold, latestAmount, recoveryAmountHoldText, recoveryAmountText, supplierVoice } from '../settlement/recovery-amount-words';
import { Reading } from '../shipment-request/sheet-parts';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import type { ClaimItemRecord, RecoveryMatterRecord } from '../visibility/case-api';
import { describeClaim, type ClaimHandlingResponseBody, type ClaimReceiptRecord } from '../visibility/claim-api';
import { claimCheckLabels, claimCheckScope, claimCheckText, claimMaterialLines, claimTimeline, inCheckOrder, recordedOnBehalf, type ClaimWords } from '../visibility/claim-handling';
import { absenceText } from '../visibility/document-number';
import { describeRecovery, type RecoveryDescriptionRecord } from '../visibility/recovery-api';
import { agreedNote, assertionStep, collectionText, deadlineBasisText, deadlineLines, dueStanding, firstSubmittedAt, receiptOwed, recoveryAnswerScope, recoveryAttempts, recoveryMilestoneScope, recoveryStepLabel, recoveryStepVerb, stillOwed } from '../visibility/recovery-handling';
import { useClaimWords } from '../visibility/use-claim-words';
import { claimAlso, claimTurn, compensationTurn, openClaimStages, recoveryAlso, recoveryTurn, type ClaimAct, type RecoveryAct } from './claims-acts';
import { claimIdOf, claimNumberedHash, claimOfId, claimsHash, claimsPage, recoveryKeywordHash } from './claims-address';
import { loadCompensation, loadMatterRow, loadRecoveriesOf } from './claims-books';
import { claimName, claimNote, compensationNote, dueOf, pillOf, recoveryNote, stagePill } from './claims-words';
import { To } from './claim-fields';
import { CompensationSteps } from './CompensationSteps';

// 索赔、赔付、追偿各自的右栏：照一件事的来龙去脉摆。能办的键收在底下，摆在里头的只有跟着某一行走的那几枚。

interface SheetProps {
  id: string;
  names: TransportNames;
  may: May;
  onClose: () => void;
}
const waitingOn = { page: claimsPage, endpoint: 'GET /claims-recovery-records' } as const;
const minute = (at: string) => formatInstant(at, { precision: 'minute' });
const Said = ({ children }: { children: ReactNode }) => <p className="break-words text-idpxyz-text">{children}</p>;
const Card = ({ children }: { children: ReactNode }) => <li className="space-y-1 rounded-lg border border-idpxyz-border px-3 py-2.5">{children}</li>;
/** 先前的几次：平时收着。 */
const Earlier = ({ label, children }: { label: string; children: ReactNode }) => (
  <details>
    <summary className="cursor-pointer text-idpxyz-breadcrumb">{label}</summary>
    <div className="mt-2 space-y-2">{children}</div>
  </details>
);

// ── 核定过的一次赔付 ──

function CompensationCard({ decision, words }: { decision: CompensationDecisionRecord; words: ClaimWords }) {
  return (
    <Card>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-idpxyz-textBright">{decidedAmountText(decision)}</span>
        <StatusPill code={decision.progress} scope={compensationProgressScope} />
      </span>
      <Said>
        {entryNote(decision)}
        {progressText(decision)}
      </Said>
      {decision.reason ? <Said>依据：{decision.reason}</Said> : null}
      <Small>{`${words.operator(operatorOfEvidence(decision.decidedBy))} 在 ${formatInstant(decision.decidedAt)} 核定的，编号 ${decision.compensation}`}</Small>
      {decision.computation.terms ? (
        <Earlier label="系统当时怎么算的">
          <CompensationSteps computation={decision.computation} />
        </Earlier>
      ) : null}
    </Card>
  );
}
/** 还没核定的也看得到照规则会算成多少：客服答客户、主管看大概，不必打得开核定那张表。 */
const Foreseen = ({ computation, voice }: { computation: CompensationComputationRecord | undefined; voice?: ComputationVoice }) =>
  computation?.terms ? (
    <Earlier label="照规则现在会怎么算">
      <CompensationSteps computation={computation} voice={voice} />
    </Earlier>
  ) : null;
function Compensation({ claim, words }: { claim: ClaimItemRecord; words: ClaimWords }) {
  const { answer, retry } = useAnswer(['settlement', 'claim-compensation', claim.batch, claim.itemId, claim.conclusionVersion ?? 0], () => readClaimCompensation({ batch: claim.batch, item: claim.itemId }));
  if (!answer || answer.kind !== 'outcome') return <Part title="赔付">{answer ? <Unread retry={retry} /> : <Reading />}</Part>;
  const { hold, decisions, claim: judged, computation } = answer.body.standing;
  const latest = latestDecision(decisions);
  const settled = !!latest && latest.conclusionVersion === judged.conclusionVersion;
  const earlier = decisions.filter((decision) => !settled || decision !== latest).sort((left, right) => right.sequence - left.sequence);
  const held = hold ? compensationHoldText(hold) : null;
  if (!latest && !held && hold) return null;
  return (
    <Part title="赔付">
      {held ? <Said>{held}</Said> : null}
      {latest && settled ? (
        <ul>
          <CompensationCard decision={latest} words={words} />
        </ul>
      ) : null}
      {latest && !settled ? <Said>上次核定之后责任结论变了，要重新核定。</Said> : null}
      {!latest && !held ? <p className="text-idpxyz-breadcrumb">还没有核定赔多少。</p> : null}
      {settled || held ? null : <Foreseen computation={computation} />}
      {earlier.length ? (
        <Earlier label={`先前的核定（${earlier.length} 次）`}>
          <ul className="space-y-2">
            {earlier.map((decision) => (
              <CompensationCard key={decision.compensation} decision={decision} words={words} />
            ))}
          </ul>
        </Earlier>
      ) : null}
    </Part>
  );
}

// ── 索赔 ──

function Checks({ claim, handling, words }: { claim: ClaimItemRecord; handling: ClaimHandlingResponseBody; words: ClaimWords }) {
  // 不予受理的到此为止：没核到的那几件不用再请人判断。
  const checks = inCheckOrder(handling.checks ?? []).filter(({ outcome }) => claim.stage !== 'INELIGIBLE' || outcome !== 'UNDECIDED');
  if (!checks.length) return null;
  return (
    <Part title="资格">
      <ul aria-label="资格" className="space-y-2.5">
        {checks.map((check) => (
          <li key={check.dimension}>
            <span className="flex items-start justify-between gap-3">
              <span className="text-idpxyz-textBright">{claimCheckLabels[check.dimension] ?? check.dimension}</span>
              <StatusPill code={check.outcome} scope={claimCheckScope} />
            </span>
            <Small>{claimCheckText(check, claim, words)}</Small>
          </li>
        ))}
      </ul>
    </Part>
  );
}
function Materials({ claim, handling, words, may, onReceived, onRevoke }: { claim: ClaimItemRecord; handling: ClaimHandlingResponseBody; words: ClaimWords; may: May; onReceived: () => void; onRevoke: (receipt: ClaimReceiptRecord) => void }) {
  const open = openClaimStages.includes(claim.stage);
  const lines = claimMaterialLines(handling.checks ?? [], handling.receipts ?? []);
  const mine = open && may(claimScreeningDecision);
  if (!open && !lines.length) return null;
  return (
    <Part title="材料">
      {lines.length ? null : <p className="text-idpxyz-breadcrumb">还没有登记收到任何材料。</p>}
      <ul aria-label="材料" className="space-y-2.5">
        {lines.map(({ material, required, inHand, revoked }) => (
          <li key={material} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">
              <span className="text-idpxyz-textBright">{words.material(material)}</span>
              <Small>{[inHand ? `${formatInstant(inHand.receivedAt)} 收到，${words.operator(inHand.receivedBy)} 登的` : required ? '还没收到' : '没有在手的', required ? '' : '规则没有要求'].filter(Boolean).join('，')}</Small>
              {revoked.map((receipt) => (
                <Small key={`${receipt.receivedAt}|${receipt.revokedAt}`}>{`${formatInstant(receipt.receivedAt)} 收到的那一份，${words.operator(receipt.revokedBy ?? '')} 在 ${formatInstant(receipt.revokedAt ?? '')} 撤销了`}</Small>
              ))}
            </span>
            {mine && inHand ? <Do label="撤销收讫" title="登错了，或者这份材料不能采信" run={() => onRevoke(inHand)} /> : null}
          </li>
        ))}
      </ul>
      {mine ? <Do label="登收到的材料" title="规则要的几样，和客户多寄来的" run={onReceived} /> : null}
    </Part>
  );
}
/** 这件货上向各家追的。 */
function Recoveries({ parcel, names }: { parcel: string; names: TransportNames }) {
  const { answer, retry } = useAnswer(['visibility', 'recoveries-of', parcel], () => loadRecoveriesOf(parcel));
  const matters = answer?.kind === 'outcome' ? answer.body.matters : [];
  if (answer?.kind === 'outcome' && !matters.length) return null;
  return (
    <Part title="向责任方追">
      {answer && answer.kind !== 'outcome' ? <Unread retry={retry} /> : null}
      <ul className="space-y-2">
        {matters.map((row) => (
          <li key={row.matterId}>
            <To href={claimsHash({ show: 'recoveries', open: row.matterId })}>{`向${names.parties.get(row.counterparty) ?? row.counterparty}追`}</To> <StatusPill {...stagePill('recoveries', row.stage)} />
            {recoveryNote(row) ? <Small>{recoveryNote(row)}</Small> : null}
          </li>
        ))}
      </ul>
    </Part>
  );
}
export function ClaimSheet({ id, names, may, onAct, onRevoke, onClose }: SheetProps & { onAct: (act: ClaimAct, claim: ClaimItemRecord) => void; onRevoke: (claim: ClaimItemRecord, receipt: ClaimReceiptRecord) => void }) {
  const { answer, retry } = useAnswer(['visibility', 'claim', id], () => describeClaim(claimOfId(id) ?? { batch: '', item: '' }));
  const handling = answer?.kind === 'outcome' ? answer.body : undefined;
  const claim = handling?.claim;
  const words = useClaimWords(handling?.related);
  const numberOf = useParcelNumbers(claim ? [claim.target] : []);
  if (!handling || !claim) return <SheetWaiting {...waitingOn} icon={HandCoins} id="索赔" answer={answer} retry={retry} gone="没有这项索赔，或者这个客户不在你能看到的范围里。" onClose={onClose} />;
  const now = Date.now();
  const turn = claimTurn(claim, may);
  const history = handling.deadlineHistory ?? [];
  const concluded = claim.stage === 'AWAITING_COMPENSATION' || claim.stage === 'CONCLUDED';
  return (
    <Frame icon={HandCoins} title={claimName(claim)} intro={`${words.kind(claim.kind)}，客户 ${formatInstant(claim.submittedAt)} 提的`} actions={actionsOf(turn, claimAlso(claim, may, now, actOf(turn)), (act) => onAct(act, claim))} onClose={onClose}>
      <Head pill={stagePill('claims', claim.stage)}>{claimNote(claim, now)}</Head>
      <Waits turn={turn} />
      <Part title="哪件货">
        <GoodsList objects={[claim.target]} numberOf={numberOf} note={parcelNote(numberOf)} />
      </Part>
      <Part title="谁提的">
        <Facts
          rows={[
            ['客户', names.customer(claim.customer)],
            ['提的人', claim.applicant ?? '没有写'],
            ['客户合同', claim.contract],
            ['怎么来的', recordedOnBehalf(claim) ? '照客户的邮件、来电代登的' : '客户自己提交的'],
          ]}
        />
      </Part>
      <Checks claim={claim} handling={handling} words={words} />
      <Materials claim={claim} handling={handling} words={words} may={may} onReceived={() => onAct('material', claim)} onRevoke={(receipt) => onRevoke(claim, receipt)} />
      {claim.supplementDeadline && history.length > 1 ? (
        <Part title="补充期限">
          <Said>{`现在是 ${minute(claim.supplementDeadline)}；延过 ${history.length - 1} 次，最早给的是 ${minute(history[0])}。`}</Said>
        </Part>
      ) : null}
      {claim.conclusion ? (
        <Part title="责任">
          <Facts
            rows={[
              ['结论', labelFor(claim.conclusion)],
              ['几时认定的', claim.concludedAt ? formatInstant(claim.concludedAt) : ''],
              ['复核前是', claim.priorConclusion ? labelFor(claim.priorConclusion) : ''],
              ['复核', claim.reviewBy ? (Date.parse(claim.reviewBy) > now ? `客户可在 ${minute(claim.reviewBy)} 前申请` : `${minute(claim.reviewBy)} 已经过期，结论不能再改`) : ''],
            ]}
          />
        </Part>
      ) : null}
      {concluded ? <Compensation claim={claim} words={words} /> : null}
      <Recoveries parcel={claim.target} names={names} />
      <Part title="办理记录">
        <ol aria-label="办理记录" className="space-y-2.5 border-l border-idpxyz-border pl-3">
          {claimTimeline(claim, handling.records ?? [], words).map((entry, index) => (
            <li key={`${entry.at}|${index}`}>
              <span className="block text-idpxyz-textBright">{entry.title}</span>
              {entry.note ? <Said>{entry.note}</Said> : null}
              <Small>{`${formatInstant(entry.at)}，${entry.by}`}</Small>
            </li>
          ))}
        </ol>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '索赔号', value: claim.documentNumber ?? absenceText(claim.documentNumberAbsence) },
          // 代登记的没有客户自己的批次与编号，那两格是系统占的位，不摆给人当成客户的号。
          ...(recordedOnBehalf(claim)
            ? [{ label: '登记标识', value: claim.itemId }]
            : [
                { label: '客户的索赔项编号', value: claim.itemId },
                { label: '客户的提交批次', value: claim.batch },
              ]),
          { label: '包裹标识', value: claim.target },
          { label: '客户编码', value: claim.customer },
          { label: '索赔类型码', value: claim.kind },
          { label: '审核依据', value: claim.screenBasis },
          { label: '补资料通知', value: claim.supplementNotice },
          { label: '第几次更新', value: `第 ${claim.revision} 次` },
        ])}
      />
    </Frame>
  );
}

// ── 赔付 ──

export function CompensationSheet({ id, names, may, onCollect, onClose }: SheetProps & { onCollect: (id: string) => void }) {
  const { answer, retry } = useAnswer(['settlement', 'compensation', id], () => loadCompensation(id));
  const row = answer?.kind === 'outcome' ? answer.body : null;
  const words = useClaimWords();
  const numberOf = useParcelNumbers(row ? [row.parcel] : []);
  if (!row) return <SheetWaiting {...waitingOn} endpoint="GET /settlement-claim-compensations" icon={ReceiptText} id="赔付" answer={answer} retry={retry} gone="没有这笔赔付，或者这个客户不在你能看到的范围里。" onClose={onClose} />;
  const turn = compensationTurn(row, may);
  return (
    <Frame icon={ReceiptText} title={decidedAmountText(row)} intro={`${formatInstant(row.decidedAt)} 核定的，${compensationMethodText(row.method)}`} actions={actionsOf(turn, [], () => onCollect(row.compensation))} onClose={onClose}>
      <Head pill={stagePill('compensations', row.progress)}>{compensationNote(row)}</Head>
      <Waits turn={turn} />
      <Part title="哪件货">
        <GoodsList objects={[row.parcel]} numberOf={numberOf} note={parcelNote(numberOf)} />
      </Part>
      <Part title="哪项索赔">
        <Facts
          rows={[
            [
              '索赔号',
              <a key="claim" className={`${linkClass} font-mono`} href={claimsHash({ open: claimIdOf(row.batch, row.item) })}>
                {row.reference}
              </a>,
            ],
            ['客户', names.customer(row.customer)],
          ]}
        />
      </Part>
      <Part title={`第 ${row.sequence} 次核定`}>
        <ul>
          <CompensationCard decision={row} words={words} />
        </ul>
      </Part>
      <TechnicalDetails
        rows={technicalRows([
          { label: '赔付编号', value: row.compensation },
          { label: '客户编码', value: row.customer },
          { label: '结算账户', value: row.account },
          { label: '公司主体', value: row.legalEntity },
          { label: '赔付规则版本', value: row.computation.terms?.ruleVersion },
          { label: '包裹标识', value: row.parcel },
        ])}
      />
    </Frame>
  );
}

// ── 追偿 ──

function Deadlines({ matter, words, underAgreement, agreed }: { matter: RecoveryDescriptionRecord; words: ClaimWords; underAgreement: boolean; agreed: Parameters<typeof agreedNote>[0] }) {
  const lines = deadlineLines(matter.deadlines);
  const attempts = recoveryAttempts(matter.actions);
  const now = new Date();
  // 提过了的、已经登了一个的，不再请人去登。
  const noted = matter.closure || firstSubmittedAt(matter.actions) || lines.some(({ kind }) => kind === assertionStep) ? null : agreedNote(agreed, underAgreement);
  if (!lines.length && !noted) return null;
  const standing = ({ met, at }: { met: boolean; at: string }) => {
    const due = dueStanding(at, now);
    return met ? ({ label: '赶上了', tone: 'good' } as const) : due === 'OVERDUE' ? ({ label: '没赶上', tone: 'bad' } as const) : due === 'SOON' ? ({ label: '快到了', tone: 'warn' } as const) : ({ label: '还没到', tone: 'muted' } as const);
  };
  const missed = !matter.closure && lines.some(({ current }) => standing(current).label === '没赶上');
  return (
    <Part title="最晚哪天">
      <ul aria-label="期限" className="space-y-2.5">
        {lines.map(({ kind, current, earlier }) => (
          <li key={kind}>
            <span className="flex items-start justify-between gap-3">
              <span className="text-idpxyz-textBright">{`${minute(current.at)} 前${recoveryStepVerb(kind)}`}</span>
              {matter.closure && !current.met ? null : <StatusPill {...standing(current)} />}
            </span>
            <Small>{`${deadlineBasisText(current)}${current.recordedBy && current.recordedAt ? `。${words.operator(current.recordedBy)} 在 ${formatInstant(current.recordedAt)} 记的` : ''}`}</Small>
            {matter.closure ? null : receiptOwed(current, attempts) ? <Said>{receiptOwed(current, attempts)}</Said> : null}
            {earlier.map((version) => (
              <Small key={`${version.at}|${version.recordedAt}`}>{`先前是 ${minute(version.at)}：${deadlineBasisText(version)}`}</Small>
            ))}
          </li>
        ))}
      </ul>
      {missed ? <Note>期限过了也可以照样提，认不认由对方答；对方同意延期的，把它的确认登进来。</Note> : null}
      {noted ? <Said>{noted}</Said> : null}
    </Part>
  );
}
function AmountCard({ decision, words }: { decision: RecoveryAmountDecisionRecord; words: ClaimWords }) {
  return (
    <Card>
      <span className="flex flex-wrap items-baseline justify-between gap-2">
        <span>{recoveryAmountText(decision)}</span>
        <span className="whitespace-nowrap font-mono font-semibold text-idpxyz-textBright">{formatMoney(decision.totalMinor, decision.currency)}</span>
      </span>
      {decision.reason ? <Said>依据：{decision.reason}</Said> : null}
      <Small>{`${words.operator(operatorOfEvidence(decision.decidedBy))} 在 ${formatInstant(decision.decidedAt)} 核定的`}</Small>
      {decision.computation.terms ? (
        <Earlier label="系统当时怎么算的">
          <CompensationSteps computation={decision.computation} voice={supplierVoice} />
        </Earlier>
      ) : null}
    </Card>
  );
}
function Amount({ matter, words }: { matter: RecoveryDescriptionRecord; words: ClaimWords }) {
  const { answer, retry } = useAnswer(['settlement', 'recovery-amount', matter.matterId, matter.revision], () => readRecoveryAmount(matter.matterId));
  if (!answer || answer.kind !== 'outcome') return <Part title="应追偿多少">{answer ? <Unread retry={retry} /> : <Reading />}</Part>;
  const { hold, decisions, paidToCustomer, computation } = answer.body.standing;
  const latest = latestAmount(decisions);
  const earlier = decisions.filter((decision) => decision !== latest).sort((left, right) => right.sequence - left.sequence);
  return (
    <Part title="应追偿多少">
      {latest ? (
        <ul>
          <AmountCard decision={latest} words={words} />
        </ul>
      ) : (
        <>
          <p className="text-idpxyz-breadcrumb">还没有核定。</p>
          <Foreseen computation={computation} voice={supplierVoice} />
        </>
      )}
      {hold && hold !== currencyRequiredHold && hold !== 'MATTER_CLOSED' ? <Small>{recoveryAmountHoldText(hold)}</Small> : null}
      {paidToCustomer ? <Small>{`核定赔给客户的是 ${formatMoney(paidToCustomer.amountMinor, paidToCustomer.currency)}，只供参照。`}</Small> : null}
      {earlier.length ? (
        <Earlier label={`先前的核定（${earlier.length} 次）`}>
          <ul className="space-y-2">
            {earlier.map((decision) => (
              <AmountCard key={decision.sequence} decision={decision} words={words} />
            ))}
          </ul>
        </Earlier>
      ) : null}
    </Part>
  );
}
function Attempts({ matter, words }: { matter: RecoveryDescriptionRecord; words: ClaimWords }) {
  const attempts = recoveryAttempts(matter.actions);
  return (
    <Part title="通知和索赔">
      {attempts.length ? null : <p className="text-idpxyz-breadcrumb">还没有通知过对方，也没有提出索赔。</p>}
      <ul aria-label="通知和索赔" className="space-y-3">
        {attempts.map(({ kind, attempt, steps }) => (
          <li key={`${kind}|${attempt}`}>
            <span className="text-idpxyz-textBright">{`${recoveryStepLabel(kind)}，第 ${attempt} 次`}</span>
            {steps[0].channel ? <Said>{`${steps[0].channel}：${steps[0].content ?? ''}`}</Said> : null}
            {steps.map((step) => (
              <Small key={step.milestone}>{[`${formatInstant(step.occurredAt)} ${labelFor(step.milestone, recoveryMilestoneScope)}`, step.reference ? `凭据 ${step.reference}` : '', `${words.operator(step.recordedBy)} 记的`].filter(Boolean).join('，')}</Small>
            ))}
          </li>
        ))}
      </ul>
    </Part>
  );
}
function Answers({ matter, words }: { matter: RecoveryDescriptionRecord; words: ClaimWords }) {
  const { responses } = matter;
  if (!responses.length && !firstSubmittedAt(matter.actions)) return null;
  return (
    <Part title="对方怎么答">
      {responses.length ? null : <p className="text-idpxyz-breadcrumb">还没有答复。没答复不等于拒赔，到期照样可以再催、再提。</p>}
      <ul aria-label="对方的答复" className="space-y-3">
        {[...responses].reverse().map((response) => (
          <li key={`${response.recordedAt}|${response.answer}`}>
            <span className="flex flex-wrap items-center gap-2">
              <StatusPill {...pillOf(response.answer, recoveryAnswerScope)} />
              {response.acceptedMinor && response.currency ? <span className="font-mono text-idpxyz-textBright">{formatMoney(response.acceptedMinor, response.currency)}</span> : null}
            </span>
            {response.note ? <Said>{response.note}</Said> : null}
            {response.replyBy ? <Said>{`对方要我方在 ${minute(response.replyBy)} 前补齐。`}</Said> : null}
            <Small>{`${formatInstant(response.respondedAt)} 答的，原件 ${response.reference}，${words.operator(response.recordedBy)} 记的`}</Small>
          </li>
        ))}
      </ul>
    </Part>
  );
}
/** 从哪项索赔、哪件案件来的，只有册上那一行带着它们的号。 */
function Sources({ row, matter }: { row: RecoveryMatterRecord | null; matter: RecoveryDescriptionRecord }) {
  const claim = row?.claimDocumentNumber ?? matter.claimItem;
  const exceptionCase = row?.caseDocumentNumber ?? matter.caseId;
  if (!claim && !exceptionCase) return null;
  return (
    <Part title="从哪来的">
      <Facts
        rows={[
          ['客户索赔', claim ? <To key="claim" href={matter.claimBatch && matter.claimItem ? claimsHash({ open: claimIdOf(matter.claimBatch, matter.claimItem) }) : claimNumberedHash(claim)}>{claim}</To> : ''],
          ['异常案件', exceptionCase ? <To key="case" href={exceptionsHash({ open: matter.caseId })}>{exceptionCase}</To> : ''],
        ]}
      />
    </Part>
  );
}
export function RecoverySheet({ id, names, may, onAct, onClose }: SheetProps & { onAct: (act: RecoveryAct, matter: RecoveryDescriptionRecord) => void }) {
  const { answer, retry } = useAnswer(['visibility', 'recovery', id], () => describeRecovery(id));
  const matter = answer?.kind === 'outcome' ? answer.body.matter : undefined;
  const listed = useAnswer(['visibility', 'recovery-row', id], () => loadMatterRow(id), { enabled: !!matter && !!(matter.claimItem || matter.caseId) });
  const words = useClaimWords();
  const numberOf = useParcelNumbers(matter ? [matter.parcel] : []);
  if (!matter) return <SheetWaiting {...waitingOn} icon={Undo2} id="追偿" answer={answer} retry={retry} gone="没有这一项追偿，或者这件货不在你能看到的范围里。" onClose={onClose} />;
  const party = names.parties.get(matter.counterparty) ?? matter.counterparty;
  const turn = recoveryTurn(matter, may);
  const due = matter.closure ? null : dueOf(matter.nextDeadline, new Date());
  const collected = collectionText(matter);
  return (
    <Frame icon={Undo2} title={`向${party}追偿`} intro={`${words.kind(matter.kind)}，${words.operator(matter.openedBy)} 在 ${formatInstant(matter.openedAt)} 立的`} actions={actionsOf(turn, recoveryAlso(matter, may, actOf(turn)), (act) => onAct(act, matter))} onClose={onClose}>
      <Head pill={stagePill('recoveries', matter.stage)}>{due ? `${due.note}，${due.pill.label}` : ''}</Head>
      <Waits turn={turn} />
      {matter.closure ? <Said>{`${matter.closure.reason}。${words.operator(matter.closure.closedBy)} 在 ${formatInstant(matter.closure.closedAt)} 结束的。`}</Said> : null}
      <Part title="哪件货">
        <GoodsList objects={[matter.parcel]} numberOf={numberOf} note={parcelNote(numberOf)} />
      </Part>
      <Part title="向谁追">
        <Facts
          rows={[
            ['对方', party],
            ['凭什么', matter.agreement ? `供应商协议 ${matter.agreement}` : (matter.grounds ?? '')],
            ['追回来归', names.who(matter.legalEntity)],
          ]}
        />
      </Part>
      <Deadlines matter={matter} words={words} underAgreement={!!matter.agreement} agreed={answer?.kind === 'outcome' ? answer.body.agreed : undefined} />
      <Amount matter={matter} words={words} />
      <Attempts matter={matter} words={words} />
      <Answers matter={matter} words={words} />
      {collected ? (
        <Part title="收款">
          <Said>{`对方认可 ${formatMoney(matter.acceptedMinor, matter.amount?.currency ?? '')}，${collected}。`}</Said>
          {!matter.closure && stillOwed(matter) ? (
            <Said>
              对方付来的钱，或从它的账单里扣下来的，都到<To href={fundsHash(matter.matterId)}>收付款核销</To>登记，核到这一项。
            </Said>
          ) : null}
        </Part>
      ) : null}
      <Sources row={listed.answer?.kind === 'outcome' ? listed.answer.body : null} matter={matter} />
      <p>
        <To href={recoveryKeywordHash(matter.parcel)}>看这件货上的全部追偿</To>
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '追偿编号', value: matter.matterId },
          { label: '责任方编码', value: matter.counterparty },
          { label: '包裹标识', value: matter.parcel },
          { label: '损失类型码', value: matter.kind },
          { label: '公司主体', value: matter.legalEntity },
          { label: '案件内部标识', value: matter.caseId },
          { label: '索赔项标识', value: matter.claimItem },
        ])}
      />
    </Frame>
  );
}
