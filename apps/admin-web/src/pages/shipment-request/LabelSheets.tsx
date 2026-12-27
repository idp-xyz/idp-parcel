import { useMemo, useState, type ReactNode } from 'react';
import { ListChecks, Printer, Route as RouteIcon, Scale, Tag } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { StateSlot } from '../../templates/state-slot';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { findChannelSelectionDecision, listChannelSelectionDecisionsOfParcel, type ChannelSelectionDecisionRecord } from '../channel-selection/api';
import { candidateOutcomeLabels, conclusionLabels, costText, decisionTechnicalRows, exclusionWithAdvice, nextOfDecision, shipmentDetailHash, tieRulable, tieStandingWords, unselectedStandingWords, wordOf } from '../channel-selection/channel-selection-decisions';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { operatorLabel, operatorOfEvidence } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { DetailRow } from '../party/detail-primitives';
import { linkClass, useCopy } from '../party/party-workspace-parts';
import { supplierWorkspaceHash } from '../party/supplier-agreements-address';
import { priceCardHash } from '../pricing/price-card-address';
import { technicalRows } from '../settlement/ops-ui';
import { findShipmentRequestView, listLabelTransactions, listUnlabelledShipments, type LabelManifestRow, type LabelTransactionRow } from './api';
import { labelHash, labelPage } from './label-address';
import { formOf, labelActions, labelEndpointRegistration, labelOperation, labelSourcingRegistration, labelTieRuling, manifestActions, manifestOpen, manifestPill, mayStep, parcelPill, stands, transactionPill, transactionsOf, whyUnlabelled, type LabelForm, type LabelPicked, type LabelTransaction } from './label-book';
import { exclusionLines, stillStanding } from './label-draft';
import { openLabelDocument } from './label-document-open';
import { compareHash, routesOf } from './label-routes';
import { sourcedRoutes } from './label-sourcing';
import { unlabelledStep } from './LabelTables';
import { parcelNoOf, shipmentDisplayNoOf, shipmentNoOf } from './ref-no';
import { Note } from './shipment-fields';
import type { LabelNames, useRouteBooks } from './use-label-books';

// 面单页的右栏：一笔面单、要出面单的一票、一次比价、一张清单、一个业务范围怎么选渠道。点哪一样看哪一样，接下来能做的摆在底下。

export interface LabelSheetProps {
  names: LabelNames;
  may: (decision: string) => boolean;
  connected: (account: string) => boolean;
  onForm: (form: LabelForm) => void;
  onOpen: (picked: LabelPicked) => void;
  onClose: () => void;
}
const module = moduleInfoById[labelPage];

const Facts = ({ children }: { children: ReactNode }) => <dl className="space-y-1.5 type-body">{children}</dl>;
const Open = ({ label, title, onClick }: { label: string; title?: string; onClick: () => void }) => (
  <button type="button" className={linkClass + ' !whitespace-normal text-left'} title={title} onClick={onClick}>
    {label}
  </button>
);
/** 还没读到、读不到、找不到时右栏里摆什么。 */
function Waiting({ title, icon, answer, gone, retry, onClose }: { title: string; icon: typeof Tag; answer: ApiResult<unknown> | null; /** 读到了而没有它：说一句为什么。 */ gone: ReactNode; retry: () => void; onClose: () => void }) {
  const state = catalogueViewState(answer, 0, retry, { module, endpoint: '', emptyTitle: '', emptyDescription: '' });
  return (
    <Frame icon={icon} title={title} intro="" actions={[]} onClose={onClose}>
      {answer?.kind === 'outcome' ? <p>{gone}</p> : state.kind === 'ready' ? null : <StateSlot state={state} />}
    </Frame>
  );
}
function useCopyAll() {
  const copy = useCopy();
  return (what: string, values: readonly string[]) => copy(what, values.join('\n'), values.length > 1 ? `${values.length} 个，一行一个` : values[0]);
}
const Moment = ({ at }: { at: string }) => <time dateTime={at}>{formatInstant(at)}</time>;

// ── 一笔面单 ──

/** 一屏先摆这么多件，其余的点开再摆。 */
const shownAtFirst = 20;

export function TransactionSheet({ id, names, may, connected, onForm, onOpen, onClose }: { id: string } & LabelSheetProps) {
  const { answer, retry } = useAnswer(['shipment-request', 'label-transaction', id], () => listLabelTransactions({ q: id }));
  const transaction = answer?.kind === 'outcome' ? transactionsOf(answer.body.rows).find((each) => each.id === id) : undefined;
  if (!transaction) return <Waiting title="面单" icon={Tag} answer={answer} gone="这一笔不在了，或者它的客户不在你能看到的范围里。" retry={retry} onClose={onClose} />;
  return <TransactionBody key={id} {...{ transaction, names, may, connected, onForm, onOpen, onClose }} />;
}
function TransactionBody({ transaction, names, may, connected, onForm, onOpen, onClose }: { transaction: LabelTransaction } & LabelSheetProps) {
  const { head, parcels, id } = transaction;
  const [all, setAll] = useState(false);
  const operators = useOperatorNames();
  const copyAll = useCopyAll();
  const first = head.parcelId;
  // 同一件货出过的几笔：换单的原来那一张、没收以后重出的，都在这里。
  const past = useAnswer(['shipment-request', 'label-transactions-of', first], () => listLabelTransactions({ q: first }));
  const history = past.answer?.kind === 'outcome' ? transactionsOf(past.answer.body.rows).filter((each) => each.parcels.some((row) => row.parcelId === first)) : [];
  const compared = useAnswer(['channel-selection', 'of-parcel', first], () => listChannelSelectionDecisionsOfParcel(first));
  const decision = compared.answer?.kind === 'outcome' ? compared.answer.body.decisions.find((each) => Date.parse(each.decidedAt) <= Date.parse(head.establishedAt) && each.conclusion !== 'NONE_QUALIFIED') : undefined;
  const prior = history.find((each) => each.id === head.priorTransactionId);
  const left = stillStanding(transaction, prior);
  const pill = transactionPill(transaction);
  const linked = connected(head.channelAccount);
  const actions = labelActions(transaction, linked);
  const mine = actions.filter((action) => mayStep(action, may));
  const good = parcels.filter(stands).flatMap((row) => row.parcelIdentifier ?? []);
  const shipment = head.shipmentRequestId;
  const number = shipment ? shipmentDisplayNoOf({ ...head, shipmentRequestId: shipment }) : parcelNoOf(first);
  const shown = all ? parcels : parcels.slice(0, shownAtFirst);
  const by = (step: string) => head.manualEntries?.find((entry) => entry.step === step);
  const who = (step: string) => {
    const entry = by(step);
    return entry ? `${operatorLabel(operatorOfEvidence(entry.enteredBy), operators) ?? entry.enteredBy}录的${entry.original ? `，凭 ${entry.original}` : ''}` : '';
  };
  const Step = ({ label, at, note }: { label: string; at?: string; note?: string }) =>
    at ? (
      <DetailRow label={label}>
        <Moment at={at} />
        {note ? <span className="ml-2 text-idpxyz-breadcrumb">{note}</span> : null}
      </DetailRow>
    ) : null;
  const waiting = !head.finalized;
  const went = decision?.ruling?.candidate ?? decision?.selectedCandidate;
  return (
    <Frame
      icon={Tag}
      title={number}
      intro={[names.party(head.channelServicer), parcels.length > 1 ? `${parcels.length} 件` : `包裹 ${parcelNoOf(first)}`].join(' · ')}
      actions={mine.map((action, index): SheetAction => ({ label: action.label, title: action.title, main: waiting && index === 0, run: () => onForm(formOf(action, transaction)) }))}
      onClose={onClose}
    >
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        {waiting && !mine.length ? <span className="text-idpxyz-breadcrumb">等有授予的同事来办：{actions[0]?.label}</span> : null}
      </p>
      {head.transactionResult === 'ESTABLISHED' ? <p>{linked ? '单子建好了，还没发给渠道。' : '单子建好了。到渠道那边下好单，回来录结果。'}</p> : null}
      {head.transactionResult === 'SUBMITTED_TO_CHANNEL' || head.transactionResult === 'RESULT_UNCERTAIN' ? <p>先别给这几件再出一张：渠道可能已经收了。到渠道那边核对过，回来录结果。</p> : null}
      {left.length && prior ? (
        <Note>
          原来那一张（{left.map((row) => row.parcelIdentifier ?? parcelNoOf(row.parcelId)).join('、')}）还算着数。
          {may(labelOperation) ? <Open label="标成换掉了" onClick={() => onForm({ kind: 'supersede', transaction: prior })} /> : '请有「经办面单交易」授予的同事标成换掉了。'}
        </Note>
      ) : null}
      <Part title={parcels.length > 1 ? `面单（${parcels.length} 件）` : '面单'}>
        {good.length > 1 ? <Open label={`复制 ${good.length} 个面单号`} onClick={() => copyAll('面单号', good)} /> : null}
        <ul aria-label="各件的面单" className="divide-y divide-idpxyz-border rounded-lg border border-idpxyz-border">
          {shown.map((row) => (
            <ParcelLine key={row.parcelId} row={row} many={parcels.length > 1} onManifest={(manifest) => onOpen({ kind: 'manifest', id: manifest })} onCopy={(value) => copyAll('面单号', [value])} />
          ))}
        </ul>
        {parcels.length > shown.length ? <Open label={`另有 ${parcels.length - shown.length} 件，全摆出来`} onClick={() => setAll(true)} /> : null}
      </Part>
      <Part title="走的哪家">
        <Facts>
          <DetailRow label="渠道">{went ? names.channel(went) : names.party(head.channelServicer)}</DetailRow>
          <DetailRow label="账号" mono>{head.channelAccount}</DetailRow>
          <DetailRow label="账号归谁">{names.party(head.accountHolder)}</DetailRow>
          <DetailRow label="钱付给谁">{names.party(head.settlementCounterparty)}</DetailRow>
          <DetailRow label="供应商协议">
            <a className={linkClass} href={supplierWorkspaceHash(beforeSlash(head.contract))}>
              {head.contract.replace('/', ' ')}
            </a>
          </DetailRow>
          <DetailRow label="采购价卡">
            <a className={linkClass} href={priceCardHash(beforeSlash(head.rate))}>
              {head.rate.replace('/', ' ')}
            </a>
          </DetailRow>
        </Facts>
        {decision ? <WhyThis decision={decision} names={names} onOpen={onOpen} /> : compared.answer?.kind === 'outcome' ? <p className="text-idpxyz-breadcrumb">没有比过价，是人指定的这一家。</p> : null}
      </Part>
      <Part title="经过">
        <Facts>
          <Step label="建立" at={head.establishedAt} note={who('ESTABLISHMENT')} />
          <Step label="提交给渠道" at={head.submittedAt} />
          <Step label="渠道答复" at={head.resultObservedAt} note={who('CHANNEL_RESULT')} />
          {parcels.some((row) => row.followUpKinds.includes('CHANNEL_REFUND')) ? <DetailRow label="退款">渠道退过款，记在册上了</DetailRow> : null}
        </Facts>
      </Part>
      {history.length > 1 ? (
        <Part title={parcels.length > 1 ? `${parcelNoOf(first)} 出过的几笔` : '这一件出过的几笔'}>
          <ul className="space-y-1.5">
            {history.map((each) => {
              const row = each.parcels.find((one) => one.parcelId === first) ?? each.head;
              const state = each.head.finalized ? parcelPill(row) : transactionPill(each);
              return (
                <li key={each.id} className="flex flex-wrap items-center gap-2">
                  <StatusPill label={state.label} tone={state.tone} />
                  {each.id === id ? <span className="text-idpxyz-breadcrumb">就是这一笔</span> : <Open label={row.parcelIdentifier || each.id} onClick={() => onOpen({ kind: 'transaction', id: each.id })} />}
                  <span className="text-idpxyz-breadcrumb">
                    <Moment at={each.head.establishedAt} />
                    {each.head.priorLinkKind === 'REPLACEMENT' ? ' · 换单出的' : each.head.priorLinkKind === 'RETRY' ? ' · 重出的' : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        </Part>
      ) : null}
      {shipment ? (
        <a className={linkClass} href={shipmentDetailHash(shipment)}>
          看运单 {number}
        </a>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '面单交易', value: id },
          { label: '交易状态', value: head.transactionResult },
          { label: '责任依据', value: head.responsibilityBasis },
          { label: '照哪一笔出的', value: head.priorTransactionId },
          { label: '各件包裹', value: parcels.map((row) => row.parcelId).join(' ') },
          { label: '比价编号', value: decision?.decisionId },
        ])}
      />
    </Frame>
  );
}
const beforeSlash = (reference: string) => reference.slice(0, reference.lastIndexOf('/') > 0 ? reference.lastIndexOf('/') : undefined);

function ParcelLine({ row, many, onManifest, onCopy }: { row: LabelTransactionRow; many: boolean; onManifest: (manifest: string) => void; onCopy: (value: string) => void }) {
  const pill = parcelPill(row);
  const number = row.parcelIdentifier;
  return (
    <li className="space-y-1 px-3 py-2">
      <span className="flex items-start justify-between gap-2">
        {number ? (
          <button type="button" className={linkClass + ' min-w-0 break-all text-left font-mono'} title="点一下复制面单号" onClick={() => onCopy(number)}>
            {number}
          </button>
        ) : (
          <span className="min-w-0 break-words">{row.parcelResultReason ? `渠道没收：${row.parcelResultReason}` : <span className="font-mono">{parcelNoOf(row.parcelId)}</span>}</span>
        )}
        <span className="shrink-0">
          <StatusPill label={pill.label} tone={pill.tone} />
        </span>
      </span>
      {(many && (number || row.parcelResultReason)) || row.manifest || row.labelDocuments?.length ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-idpxyz-breadcrumb">
          {many && (number || row.parcelResultReason) ? <span>包裹 <span className="font-mono">{parcelNoOf(row.parcelId)}</span></span> : null}
          {row.labelDocuments?.map((document) =>
            document.bodyStored ? (
              <button key={document.digest} type="button" className={linkClass} title="在新标签里打开，PDF 可以直接打印" onClick={() => void openLabelDocument(document.digest)}>
                <Printer aria-hidden className="mr-1 inline h-3.5 w-3.5" />
                {documentWord(document.role)} {document.format}
              </button>
            ) : (
              <span key={document.digest} title={document.digest}>
                {documentWord(document.role)} {document.format}（只登了有这一份，没有存文件）
              </span>
            ),
          )}
          {row.manifest ? <Open label="在交接清单上" title={row.manifest} onClick={() => onManifest(row.manifest!)} /> : null}
        </span>
      ) : null}
      {row.continuedAttemptOpen ? null : <span className="block text-idpxyz-breadcrumb">这一件已经有了结局，或者停办了，不能再出新的面单。</span>}
    </li>
  );
}
const documentWord = (role: string) => (role === 'LABEL' ? '打开面单' : role === 'CUSTOMS_FORM' ? '打开报关单' : `打开 ${role}`);

/** 为什么选的是这一家：当时比了哪几家，各怎样。 */
function WhyThis({ decision, names, onOpen }: { decision: ChannelSelectionDecisionRecord; names: LabelNames; onOpen: (picked: LabelPicked) => void }) {
  const beaten = decision.candidates.filter((each) => each.outcome === 'NOT_SELECTED').map((each) => names.channel(each.candidate) + (each.cost ? `（${costText(each)}）` : ''));
  const paid = costText(decision.candidates.find((each) => each.candidate === (decision.ruling?.candidate ?? decision.selectedCandidate)));
  const out = decision.candidates.filter((each) => each.outcome === 'EXCLUDED').length;
  return (
    <p>
      {paid ? `${paid}，` : ''}
      {decision.ruling ? `几家一样便宜，人定的：${decision.ruling.basis}` : beaten.length ? `比 ${beaten.join('、')} 便宜` : '只有这一家走得通'}
      {out ? `；另有 ${out} 家用不了` : ''}。<Open label="看这一次比价" onClick={() => onOpen({ kind: 'decision', id: decision.decisionId })} />
    </p>
  );
}

// ── 要出面单的一票 ──

export function UnlabelledSheet({ id, names, may, onForm, onOpen, onClose }: { id: string } & LabelSheetProps) {
  const { answer, retry } = useAnswer(['shipment-request', 'unlabelled', id], () => listUnlabelledShipments({ q: id }));
  const row = answer?.kind === 'outcome' ? answer.body.entries.find((each) => each.shipmentRequestId === id) : undefined;
  const failed = [...new Set((row?.parcels ?? []).flatMap((parcel) => (whyUnlabelled(parcel).kind === 'none' ? (parcel.lastSelection?.decisionId ?? []) : [])))];
  if (!row)
    return (
      <Waiting
        title="要出面单的运单"
        icon={Tag}
        answer={answer}
        gone={
          <>
            这一票没有要出面单的件了。
            <a className={linkClass} href={labelHash({ keyword: shipmentNoOf(id) })}>
              看它的面单
            </a>
          </>
        }
        retry={retry}
        onClose={onClose}
      />
    );
  const step = unlabelledStep(row, may);
  return (
    <Frame
      icon={Tag}
      title={shipmentDisplayNoOf(row)}
      intro={[row.serviceProduct ? names.product(row.serviceProduct) : '没报产品', `${row.parcels.length} 件要出面单`].join(' · ')}
      actions={[
        ...(step.form && step.form.kind !== 'issue' && may(labelOperation) ? [{ label: '重新比一次', title: '再比一次价', run: () => onForm({ kind: 'issue', shipments: [id], rows: [row] }) }] : []),
        ...(step.form ? [{ label: step.label, title: step.title, main: true, run: () => onForm(step.form!) }] : []),
      ]}
      onClose={onClose}
    >
      {step.form ? null : <p className="text-idpxyz-breadcrumb">{step.title}。</p>}
      <Part title="要出的几件">
        <ul aria-label="要出面单的包裹" className="divide-y divide-idpxyz-border rounded-lg border border-idpxyz-border">
          {row.parcels.map((parcel) => (
            <li key={parcel.parcelId} className="space-y-1 px-3 py-2">
              <span className="block break-all font-mono text-idpxyz-textBright">{parcelNoOf(parcel.parcelId)}</span>
              <span className="block">{whyUnlabelled(parcel).text}</span>
              {parcel.stopRequestedAt ? <span className="block text-[color:var(--ds-status-warning-fg)]">客户要停，先到运单上定去向</span> : null}
              {parcel.lastTransaction ? <Open label="看上一笔" onClick={() => onOpen({ kind: 'transaction', id: parcel.lastTransaction!.transactionId })} /> : null}
            </li>
          ))}
        </ul>
      </Part>
      {failed.map((decision) => (
        <NoneQualified key={decision} id={decision} names={names} onOpen={onOpen} />
      ))}
      <a className={linkClass} href={shipmentDetailHash(id)}>
        看运单 {shipmentDisplayNoOf(row)}
      </a>
      <TechnicalDetails rows={technicalRows([{ label: '委托', value: id }, { label: '受理时间', value: row.acceptedAt }, { label: '服务产品', value: row.serviceProduct }])} />
    </Frame>
  );
}
const useDecision = (id: string) => useAnswer(['channel-selection', 'decision', id], () => findChannelSelectionDecision(id));
/** 上次比价一家都用不了：各家的缘故和补法就摆在这里，不用再点进去。 */
function NoneQualified({ id, names, onOpen }: { id: string; names: LabelNames; onOpen: (picked: LabelPicked) => void }) {
  const { answer } = useDecision(id);
  if (answer?.kind !== 'outcome') return null;
  const { decision } = answer.body;
  return (
    <Part title="上次比价，各家为什么用不了">
      <ul className="list-disc space-y-1 pl-4">
        {exclusionLines(decision.candidates, names.channel).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Open label={`看 ${formatInstant(decision.decidedAt)} 那一次比价`} onClick={() => onOpen({ kind: 'decision', id })} />
    </Part>
  );
}

// ── 一次比价 ──

export function DecisionSheet({ id, names, may, onForm, onOpen, onClose, books }: { id: string; books: ReturnType<typeof useRouteBooks> } & LabelSheetProps) {
  const { answer, retry } = useDecision(id);
  const operators = useOperatorNames();
  const decision = answer?.kind === 'outcome' ? answer.body.decision : undefined;
  const shipment = decision?.shipmentRequest;
  const detail = useAnswer(['shipment-request', 'one', shipment ?? ''], () => findShipmentRequestView(shipment ?? ''), { enabled: !!shipment });
  const prices = useMemo(() => {
    const sourcing = books.sourcings?.find((row) => row.scope === decision?.scope);
    // 各家当时的价都记着，不用再照现在的价卡算一遍；早先没记的、用不了的还要算一遍才说得清。
    if (!decision?.parcel || !sourcing || detail.answer?.kind !== 'outcome' || decision.candidates.every((each) => each.cost)) return '';
    const compared = new Set(decision.candidates.map((each) => each.candidate));
    return compareHash(routesOf(sourcing, books.books, new Date()).filter((route) => compared.has(route.candidate)), detail.answer.body.request, decision.parcel, decision.decidedAt);
  }, [decision, books.sourcings, books.books, detail.answer]);
  if (!decision) {
    const missing = answer?.kind === 'callerProblem' && answer.status === 404;
    return <Waiting title="一次比价" icon={Scale} answer={missing ? { kind: 'outcome', status: 404, body: null } : answer} gone="找不到这一次比价：编号不对，或者它的客户不在你能看到的范围里。" retry={retry} onClose={onClose} />;
  }
  const number = decision.documentNumber ?? (shipment ? shipmentNoOf(shipment) : '');
  const next = nextOfDecision(decision);
  const after = decision.conclusion === 'TIED' ? tieStandingWords(decision, names.channel) : decision.conclusion === 'NONE_QUALIFIED' ? unselectedStandingWords(decision) : '';
  const again = decision.conclusion === 'NONE_QUALIFIED' && decision.unselectedStanding === 'AWAITING' && !!shipment && may(labelOperation);
  const tone = decision.conclusion === 'SELECTED' ? 'good' : next ? 'warn' : 'muted';
  return (
    <Frame
      icon={Scale}
      title={wordOf(conclusionLabels, decision.conclusion)}
      intro={[number, decision.parcel ? `包裹 ${parcelNoOf(decision.parcel)}` : '没记是哪一件'].filter(Boolean).join(' · ')}
      actions={[
        ...(tieRulable(decision) && may(labelTieRuling) && decision.parcel ? [{ label: '定一家', title: '几家一样便宜，定用哪家', main: true, run: () => onForm({ kind: 'rule', decision: id }) }] : []),
        ...(again ? [{ label: '再出一次', title: '补好以后重新出面单', main: true, run: () => onForm({ kind: 'issue', shipments: [shipment!] }) }] : []),
      ]}
      onClose={onClose}
    >
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={after && after !== '—' ? after : wordOf(conclusionLabels, decision.conclusion)} tone={tone} />
        <span className="text-idpxyz-breadcrumb">
          <Moment at={decision.decidedAt} /> 比的，只比成本
        </span>
      </p>
      {next ? <p>{next}{tieRulable(decision) && !may(labelTieRuling) ? '要有「裁决渠道并列」授予的同事来定。' : ''}</p> : null}
      {decision.ruling ? (
        <p>
          {operatorLabel(operatorOfEvidence(decision.ruling.ruledBy), operators) ?? decision.ruling.ruledBy} <Moment at={decision.ruling.ruledAt} /> 定了用{names.channel(decision.ruling.candidate)}：{decision.ruling.basis}
        </p>
      ) : null}
      <Part title={`比了 ${decision.candidates.length} 家`}>
        <ul aria-label="比了哪几家" className="divide-y divide-idpxyz-border rounded-lg border border-idpxyz-border">
          {decision.candidates.map((each) => (
            <li key={each.candidate} className="space-y-1 px-3 py-2">
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words text-idpxyz-textBright">{names.channel(each.candidate)}</span>
                <span className="flex shrink-0 items-center gap-2">
                  {each.cost ? <span className="tabular-nums">{costText(each)}</span> : null}
                  <StatusPill label={wordOf(candidateOutcomeLabels, each.outcome)} tone={each.outcome === 'SELECTED' ? 'good' : each.outcome === 'TIED' ? 'warn' : 'muted'} />
                </span>
              </span>
              {each.exclusion ? <span className="block">{exclusionWithAdvice(each.exclusion)}。</span> : null}
            </li>
          ))}
        </ul>
        {prices ? (
          <p>
            <a className={linkClass} href={prices}>
              照这件货把各家的价算出来看
            </a>
            <span className="ml-1 text-idpxyz-breadcrumb">用现在在用的价卡，按比价那一刻算</span>
          </p>
        ) : null}
      </Part>
      <Facts>
        <DetailRow label="业务范围">{names.scope(decision.scope)}</DetailRow>
        {decision.establishedTransaction ? (
          <DetailRow label="出的面单">
            <Open label={decision.establishedTransaction} onClick={() => onOpen({ kind: 'transaction', id: decision.establishedTransaction! })} />
          </DetailRow>
        ) : null}
        {shipment ? (
          <DetailRow label="运单">
            <a className={linkClass} href={shipmentDetailHash(shipment)}>
              {number}
            </a>
          </DetailRow>
        ) : null}
      </Facts>
      <TechnicalDetails rows={decisionTechnicalRows(decision)} />
    </Frame>
  );
}

// ── 一张清单 ──

export function ManifestSheet({ manifest, names, may, connected, onForm, onOpen, onClose }: { manifest: LabelManifestRow } & LabelSheetProps) {
  const operators = useOperatorNames();
  const copyAll = useCopyAll();
  const [all, setAll] = useState(false);
  const pill = manifestPill(manifest);
  const { origin, entries } = manifest;
  const shown = all ? entries : entries.slice(0, shownAtFirst);
  const actions = manifestActions(manifest, connected(manifest.channelAccount), may);
  return (
    <Frame icon={ListChecks} title={manifest.channelReference || manifest.manifest} intro={`${names.party(manifest.serviceProvider)} · ${entries.length} 张面单`} actions={actions.map(({ form, ...action }, index) => ({ ...action, main: index === 0, run: () => onForm(form) }))} onClose={onClose}>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill label={pill.label} tone={pill.tone} />
        {manifest.rejectionReason ? <span>{manifest.rejectionReason}</span> : null}
        {manifestOpen(manifest) && !actions.length ? <span className="text-idpxyz-breadcrumb">等有授予的同事来办</span> : null}
      </p>
      {manifest.state === 'REJECTED' ? <p>上面的面单可以另做一张清单。</p> : null}
      {manifest.documentDigest ? (
        <button type="button" className={linkClass} title="在新标签里打开，PDF 可以直接打印" onClick={() => void openLabelDocument(manifest.documentDigest!)}>
          <Printer aria-hidden className="mr-1 inline h-3.5 w-3.5" />
          打开清单 {manifest.documentFormat}
        </button>
      ) : null}
      <Facts>
        <DetailRow label="渠道账号" mono>{manifest.channelAccount}</DetailRow>
        <DetailRow label="哪天交">{manifest.handoverDate}</DetailRow>
        <DetailRow label="交到哪个邮编" mono>{manifest.entryPostalCode}</DetailRow>
        <DetailRow label="从哪里发">{[origin.street, origin.city, origin.region, origin.postalCode].filter(Boolean).join('，')}</DetailRow>
        <DetailRow label="做好">
          <Moment at={manifest.establishedAt} />
        </DetailRow>
        {manifest.submittedAt ? (
          <DetailRow label="提交给渠道">
            <Moment at={manifest.submittedAt} />
          </DetailRow>
        ) : null}
        {manifest.settledAt ? (
          <DetailRow label="渠道答复">
            <Moment at={manifest.settledAt} />
            <span className="ml-2 text-idpxyz-breadcrumb">{manifest.enteredBy ? `${operatorLabel(operatorOfEvidence(manifest.enteredBy), operators) ?? manifest.enteredBy}录的${manifest.original ? `，凭 ${manifest.original}` : ''}` : '接口带回来的'}</span>
          </DetailRow>
        ) : null}
      </Facts>
      <Part title={`上面的面单（${entries.length} 张）`}>
        {entries.length > 1 ? <Open label={`复制 ${entries.length} 个面单号`} onClick={() => copyAll('面单号', entries.map((entry) => entry.identifier))} /> : null}
        <ul aria-label="清单上的面单" className="space-y-1">
          {shown.map((entry) => (
            <li key={`${entry.transaction}|${entry.parcel}`} className="flex flex-wrap items-center gap-x-3">
              <button type="button" className={linkClass + ' break-all text-left font-mono'} onClick={() => onOpen({ kind: 'transaction', id: entry.transaction })}>
                {entry.identifier}
              </button>
              <span className="text-idpxyz-breadcrumb">
                包裹 <span className="font-mono">{parcelNoOf(entry.parcel)}</span>
              </span>
            </li>
          ))}
        </ul>
        {entries.length > shown.length ? <Open label={`另有 ${entries.length - shown.length} 张，全摆出来`} onClick={() => setAll(true)} /> : null}
      </Part>
      <TechnicalDetails rows={technicalRows([{ label: '清单', value: manifest.manifest }, { label: '状态', value: manifest.state }])} />
    </Frame>
  );
}

// ── 一个业务范围怎么选渠道 ──

export function ScopeSheet({ id, route: focus, books, names, may, connected, onForm, onOpen, onClose }: { id: string; route?: string; books: ReturnType<typeof useRouteBooks> } & LabelSheetProps) {
  const operators = useOperatorNames();
  const sourcing = books.sourcings?.find((row) => row.scope === id);
  const now = useMemo(() => new Date(), [books.books]);
  const mine = may(labelSourcingRegistration);
  if (!sourcing)
    return (
      <Frame icon={RouteIcon} title={names.scope(id)} intro="还没定从哪几家渠道里选" actions={mine ? [{ label: '定渠道', title: '定这个业务范围从哪几家渠道里选', main: true, run: () => onForm({ kind: 'sourcing', scope: id }) }] : []} onClose={onClose}>
        <p>客户已经能在这个业务范围里下单，可系统不知道从哪几家渠道里挑：出面单时比不了价，只能一票一票在别处办。{mine ? '' : '请有「登记渠道择优取数」授予的同事来定。'}</p>
      </Frame>
    );
  const routes = sourcedRoutes(sourcing, books.books, now);
  const one = focus ? routes.find((route) => route.candidate === focus) : undefined;
  if (one) {
    const { source } = one;
    const linked = connected(one.account);
    return (
      <Frame
        icon={RouteIcon}
        title={one.name}
        intro={`${names.scope(id)} · ${names.party(one.provider)}`}
        actions={[
          ...(one.account && may(labelEndpointRegistration) ? [{ label: linked ? '改接口' : '接接口', title: '接上以后由系统直接向渠道买面单，现在支持 USPS', run: () => onForm({ kind: 'endpoint', account: one.account }) }] : []),
          ...(mine ? [{ label: '改', title: '换账号、协议或价卡，或者去掉这一家', main: true, run: () => onForm({ kind: 'sourcing', scope: id, candidate: one.candidate }) }] : []),
        ]}
        onClose={onClose}
      >
        <RouteState route={one} />
        <Facts>
          <DetailRow label="账号" mono>{one.account || '—'}</DetailRow>
          <DetailRow label="供应商协议">
            <a className={linkClass} href={supplierWorkspaceHash(source.agreement)}>
              {source.agreement}
            </a>
            <span className="ml-2 text-idpxyz-breadcrumb">{source.agreementVersion ? `锁定 ${source.agreementVersion}` : '随协议换版'}</span>
          </DetailRow>
          <DetailRow label="采购价卡">
            <a className={linkClass} href={priceCardHash(source.buyPlan)}>
              {source.buyPlan}
            </a>
            <span className="ml-2 text-idpxyz-breadcrumb">{source.buyPlanVersion ? `锁定 ${source.buyPlanVersion}` : '随价卡调价'}</span>
          </DetailRow>
          <DetailRow label="面单怎么出">{linked ? '由系统向渠道下单' : '人到渠道那边下单，回来录结果'}</DetailRow>
        </Facts>
        <Open label={`看「${names.scope(id)}」的几家`} onClick={() => onOpen({ kind: 'scope', id })} />
        <TechnicalDetails rows={technicalRows([{ label: '渠道', value: one.candidate }, { label: '账号授权', value: source.authorization }])} />
      </Frame>
    );
  }
  return (
    <Frame
      icon={RouteIcon}
      title={names.scope(id)}
      intro={`从 ${routes.length} 家渠道里选`}
      actions={mine ? [{ label: '加一家', title: '再加一家参加比价', run: () => onForm({ kind: 'sourcing', scope: id, candidate: '' }) }, { label: '改', title: '改这个业务范围从哪几家里选', main: true, run: () => onForm({ kind: 'sourcing', scope: id }) }] : []}
      onClose={onClose}
    >
      <ul aria-label="能走的渠道" className="divide-y divide-idpxyz-border rounded-lg border border-idpxyz-border">
        {routes.map((route) => (
          <li key={route.candidate} className="space-y-1 px-3 py-2">
            <Open label={route.name} onClick={() => onOpen({ kind: 'route', id: `${id}|${route.candidate}` })} />
            <RouteState route={route} />
          </li>
        ))}
      </ul>
      {routes.length ? null : <p>一家渠道都没定，这个业务范围的货比不了价。</p>}
      <Facts>
        <DetailRow label="客户限不限定">{sourcing.constraint === 'CONSTRAINED' ? `只许走 ${sourcing.allowedChannels.map(names.channel).join('、')}` : '不限'}</DetailRow>
        <DetailRow label="按哪个计价范围比">{names.scope(sourcing.pricingScope)}</DetailRow>
        <DetailRow label="谁定的">
          {operatorLabel(operatorOfEvidence(sourcing.registeredBy), operators) ?? sourcing.registeredBy} <Moment at={sourcing.registeredAt} />
        </DetailRow>
      </Facts>
      <TechnicalDetails rows={technicalRows([{ label: '业务范围', value: id }, { label: '第几次登记', value: String(sourcing.revision) }])} />
    </Frame>
  );
}
const RouteState = ({ route }: { route: ReturnType<typeof sourcedRoutes>[number] }) =>
  route.issues.length ? (
    <ul className="list-disc space-y-0.5 pl-4 text-[color:var(--ds-status-warning-fg)]">
      {route.issues.map((issue) => (
        <li key={issue}>{issue}</li>
      ))}
    </ul>
  ) : (
    <p className={route.allowed ? '' : 'text-idpxyz-breadcrumb'}>{route.allowed ? '走得通' : '走得通，但客户不许走这家'}</p>
  );
