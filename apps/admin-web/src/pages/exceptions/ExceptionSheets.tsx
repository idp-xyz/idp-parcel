import type { ReactNode } from 'react';
import { AlertTriangle, FolderOpen } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { documentNumberAbsenceNote } from '../../vocabulary/document-numbering';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { formatInstant } from '../moment';
import { GoodsList, Unread } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { evidenceAppraisalDecision, evidenceDisclosureDecision, evidenceSubmissionDecision } from '../operator-grants';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { Note } from '../shipment-request/shipment-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { exceptionTriageConditions, listCaseEvidence, listExceptionTriageRecords, type CaseEvidenceRecord, type ExceptionCaseRecord, type SignalEpisodeRecord, type SignalNoticeRecord } from '../visibility/case-api';
import { handlerLabel, notificationScope } from '../visibility/case-presentation';
import { recoveryKeywordHash } from '../visibility/claims-address';
import { dispositionStatus } from '../visibility/exception-list';
import { sourceContextLabels } from '../visibility/presentation';
import { operatorRecordFactsOf } from '../visibility/signal-record';
import { actOf, caseAlso, caseTurn, noticeTurn, signalAlso, signalTurn, type CaseAct, type May, type NextAct, type SignalAct, type Turn } from './exception-acts';
import { loadCases, loadCaseSignals, loadMergedCases, loadSignals } from './exception-books';
import { appraisalPill, caseName, caseNote, casePill, conclusionWord, confidenceWord, kindWord, linkageText, noticeNote, noticePill, signalNote, signalPill, type Who } from './exception-words';
import { exceptionsPage } from './exceptions-address';

// 信号与案件各自的右栏。案件照一件事的来龙去脉摆：货、为什么立、办到哪了、告诉客户没有、凭着什么、向谁追。

interface SheetProps {
  id: string;
  names: TransportNames;
  who: Who;
  may: May;
  onSignal: (act: SignalAct, signal: SignalEpisodeRecord) => void;
  onClose: () => void;
}
const waitingOn = { page: exceptionsPage, endpoint: 'GET /exception-case-records' } as const;
const Small = ({ children }: { children: ReactNode }) => <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{children}</span>;
const Do = ({ label, title, run }: { label: string; title?: string; run: () => void }) => (
  <button type="button" className={linkClass + ' shrink-0 whitespace-nowrap'} title={title} onClick={run}>
    {label}
  </button>
);
const actionsOf = <Act extends string>(turn: Turn<Act>, also: readonly NextAct<Act>[], run: (act: Act) => void): SheetAction[] => [
  ...also.map(({ act, label, title }) => ({ label, title, run: () => run(act) })),
  ...(turn && 'act' in turn ? [{ label: turn.label, title: turn.title, main: true, run: () => run(turn.act) }] : []),
];
const Waits = ({ turn }: { turn: Turn<string> }) => (turn && 'waits' in turn ? <p className="text-idpxyz-breadcrumb">{turn.title}。</p> : null);

/** 告诉客户到哪一步了：谁定的、要在几时之前、走过哪几步。 */
function NoticeFacts({ notice, names, who }: { notice: SignalNoticeRecord; names: TransportNames; who: Who }) {
  const { manualRecord } = notice;
  return (
    <>
      <Head pill={noticePill(notice.stage)}>{noticeNote(notice, Date.now())}</Head>
      <Facts
        rows={[
          ['客户', notice.customer ? names.customer(notice.customer) : ''],
          ['要不要说', notice.decidedAt ? `${formatInstant(notice.decidedAt)} 照规则看的${notice.authorized ? `，${who(notice.decidedBy)}确认过` : ''}` : ''],
          ['约定的渠道', notice.channel ? labelFor(notice.channel) : ''],
          ['要在几时前告诉', notice.deadline ? formatInstant(notice.deadline) : ''],
          [
            '怎么告诉的',
            manualRecord ? (
              <>
                {`${who(manualRecord.notifiedBy)}用${manualRecord.method}告诉的`}
                <Small>{`凭「${manualRecord.original}」，${formatInstant(manualRecord.recordedAt)} 记的`}</Small>
              </>
            ) : (
              ''
            ),
          ],
        ]}
      />
      {notice.milestones?.length && !manualRecord ? (
        <ol aria-label="发出去以后" className="space-y-1">
          {notice.milestones.map(({ milestone, recordedAt }) => (
            <li key={`${milestone}|${recordedAt}`}>
              {labelFor(milestone, notificationScope)} <span className="text-idpxyz-breadcrumb">{formatInstant(recordedAt)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

// ── 信号 ──

/** 因果条件立起来以前落库的那几条，这一格是个占位，不摆。 */
const beforeCauses = 'RECORDED_BEFORE_CAUSAL_CONDITION';
export function SignalSheet({ id, names, who, may, told, onSignal, onCase, onClose }: SheetProps & { /** 从告诉客户那一面点开的：先摆那一步。 */ told: boolean; onCase: (id: string) => void }) {
  const { answer, retry } = useAnswer(['visibility', 'signal', id], () => loadSignals([id]));
  const signal = answer?.kind === 'outcome' ? answer.body.find(({ episodeId }) => episodeId === id) : undefined;
  const numberOf = useParcelNumbers(signal ? [signal.parcel] : []);
  const operators = useOperatorNames();
  if (!signal) return <SheetWaiting {...waitingOn} icon={AlertTriangle} id="异常信号" answer={answer} retry={retry} gone="没有这条信号，或者这件货不在你能看到的范围里。" onClose={onClose} />;
  const turn = told ? noticeTurn(signal, may) : signalTurn(signal, may);
  const facts = operatorRecordFactsOf(signal.factBasis, operators);
  const { case: held, notice } = signal;
  return (
    <Frame icon={AlertTriangle} title={kindWord(signal.kind)} intro={`${formatInstant(signal.startedAt)} 发生的`} actions={actionsOf(turn, signalAlso(signal, may, actOf(turn)), (act) => onSignal(act, signal))} onClose={onClose}>
      <Head pill={signalPill(signal)}>{signalNote(signal)}</Head>
      <Waits turn={turn} />
      <Part title="哪件货">
        <GoodsList objects={[signal.parcel]} numberOf={numberOf} />
      </Part>
      <Part title="出了什么事">
        <Facts
          rows={[
            ...facts.map(({ label, value }) => [label, value] as const),
            ['可信度', confidenceWord(signal.confidence)],
            ['发生过', signal.hits > 1 ? `${signal.hits} 次，最近一次 ${formatInstant(signal.lastHitAt)}` : '1 次'],
            ['还在不在', signal.endedAt ? `${formatInstant(signal.endedAt)} ${signal.endedBy ? `${who(signal.endedBy)}结束的` : '过去了'}` : '还在'],
            ['凭什么说过去了', signal.releaseBasis ?? ''],
            ['照规则', signal.triage ? `${labelFor(signal.triage.outcome)}，${formatInstant(signal.triage.triagedAt)}` : '规则里没有这一种'],
          ]}
        />
        {signal.factBasis.length ? null : <p className="text-idpxyz-breadcrumb">这条记得早，当时没有留下它凭的是哪几件事。</p>}
      </Part>
      {held ? (
        <Part title="归到哪件案件">
          <p>
            <button type="button" className={linkClass + ' font-mono'} onClick={() => onCase(held.caseId)}>
              {caseName(held)}
            </button>
            <Small>{`${linkageText(held, who)}，${formatInstant(held.linkedAt)}`}</Small>
          </p>
        </Part>
      ) : null}
      {notice ? (
        <Part title="告诉客户">
          <NoticeFacts notice={notice} names={names} who={who} />
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '信号编号', value: signal.episodeId },
          { label: '包裹标识', value: signal.parcel },
          { label: '异常类型码', value: signal.kind },
          { label: '可信度码', value: signal.confidence },
          { label: '识别规则', value: signal.rule },
          { label: '因果条件', value: signal.causalCondition === beforeCauses ? undefined : signal.causalCondition },
          ...signal.factBasis.filter(({ source }) => source !== 'OPERATOR_RECORD').map(({ source, fact, version, judgement }) => ({ label: `${sourceContextLabels[source] ?? source}事实`, value: `${fact} @ ${version}${judgement ? ` · 判断 ${judgement}` : ''}` })),
          { label: '上一次信号', value: signal.priorEpisode },
          { label: '分诊规则', value: signal.triage?.rule },
          { label: '要不要说的规则', value: notice?.policy },
          { label: '说什么', value: notice?.content },
          { label: '通知编号', value: notice?.notificationId },
          { label: '通知义务', value: notice?.obligation },
        ])}
      />
    </Frame>
  );
}

// ── 案件 ──

export interface CaseSheetActs {
  onAct: (act: CaseAct, record: ExceptionCaseRecord) => void;
  onEvidence: (act: EvidenceAct, record: ExceptionCaseRecord, evidence?: CaseEvidenceRecord) => void;
  onOpenSignal: (id: string) => void;
  onOpenCase: (id: string) => void;
}
export type EvidenceAct = 'submit' | 'appraise' | 'redact';
function Evidence({ record, may, who, onEvidence }: { record: ExceptionCaseRecord; may: May; who: Who } & Pick<CaseSheetActs, 'onEvidence'>) {
  const { answer, retry } = useAnswer(['visibility', 'case-evidence', record.caseId], () => listCaseEvidence(record.caseId));
  const rows = answer?.kind === 'outcome' ? (answer.body.evidence ?? []) : [];
  return (
    <Part title={rows.length ? `材料（${rows.length} 份）` : '材料'}>
      {answer && answer.kind !== 'outcome' ? <Unread retry={retry} /> : null}
      {answer?.kind === 'outcome' && !rows.length ? <p className="text-idpxyz-breadcrumb">还没有登过照片、签收单、损坏证明这些材料。</p> : null}
      <ul aria-label="材料" className="space-y-3">
        {rows.map((row) => (
          <li key={row.evidenceId}>
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 break-words">
                <span className="text-idpxyz-textBright">{row.label}</span> <StatusPill {...appraisalPill(row)} />
                <Small>{`${row.provider} 交来的，${who(row.citedBy)}在 ${formatInstant(row.citedAt)} 登的`}</Small>
                {row.appraisedAt ? <Small>{`${who(row.appraisedBy)}在 ${formatInstant(row.appraisedAt)} 评的：${row.appraisalBasis ?? ''}`}</Small> : null}
                {(row.disclosures ?? []).map(({ scope, preparedAt, redactedDigest }) => (
                  <Small key={redactedDigest + scope}>{`给「${scope}」看的那一份 ${formatInstant(preparedAt)} 备好了`}</Small>
                ))}
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                {row.appraisal === 'RECEIVED' && may(evidenceAppraisalDecision) ? <Do label="评一评" title="采不采信，凭什么" run={() => onEvidence('appraise', record, row)} /> : null}
                {may(evidenceDisclosureDecision) ? <Do label="备一份给人看" title="遮掉不该看的以后，记下给谁看的是哪一份" run={() => onEvidence('redact', record, row)} /> : null}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {may(evidenceSubmissionDecision) ? <Do label="登一份材料" title="照片、签收单、损坏证明" run={() => onEvidence('submit', record)} /> : null}
    </Part>
  );
}
function Requests({ caseId }: { caseId: string }) {
  const { answer, retry } = useAnswer(['visibility', 'case-requests', caseId], () => listExceptionTriageRecords(exceptionTriageConditions('disposition-request', { q: caseId, pageSize: 100 })));
  const rows = answer?.kind === 'outcome' ? answer.body.requests.filter((row) => row.caseId === caseId) : [];
  return (
    <Part title="请别的环节办的">
      {answer && answer.kind !== 'outcome' ? <Unread retry={retry} /> : null}
      <ul className="space-y-2">
        {rows.map((row) => {
          const { label, tone } = dispositionStatus(row);
          return (
            <li key={row.requestId}>
              <span className="text-idpxyz-textBright">{labelFor(row.action, 'disposition-action')}</span> <StatusPill label={label} tone={tone} />
              <Small>{[`交给${handlerLabel(row.targetContext)}`, `${formatInstant(row.sentAt)} 发的第 ${row.intentVersion} 版`, row.judgedAt ? `${formatInstant(row.judgedAt)} 答的` : row.acceptanceWindow ? `要在 ${formatInstant(row.acceptanceWindow)} 前答` : '', row.cancellation ? labelFor(row.cancellation) : '', row.reason].filter(Boolean).join(' · ')}</Small>
            </li>
          );
        })}
      </ul>
    </Part>
  );
}
export function CaseSheet({ id, names, who, may, onSignal, onAct, onEvidence, onOpenSignal, onOpenCase, onClose }: SheetProps & CaseSheetActs) {
  const { answer, retry } = useAnswer(['visibility', 'case', id], () => loadCases([id]));
  const record = answer?.kind === 'outcome' ? answer.body.find(({ caseId }) => caseId === id) : undefined;
  const found = useAnswer(['visibility', 'case-signals', id], () => loadCaseSignals(id), { enabled: !!record });
  const merged = useAnswer(['visibility', 'case-merged', id], () => loadMergedCases(id), { enabled: !!record?.holds?.mergedCases });
  const signals = found.answer?.kind === 'outcome' ? found.answer.body : [];
  const goods = record ? [...new Set([record.rootParcel, ...signals.map(({ parcel }) => parcel)])] : [];
  const numberOf = useParcelNumbers(goods);
  const operators = useOperatorNames();
  if (!record) return <SheetWaiting {...waitingOn} icon={FolderOpen} id="异常案件" answer={answer} retry={retry} gone="没有这件案件，或者这件货不在你能看到的范围里。" onClose={onClose} />;
  const founding = signals.find(({ episodeId }) => episodeId === record.signal?.episodeId);
  const turn = caseTurn(record, may);
  const { signal, holds, mergedInto } = record;
  return (
    <Frame icon={FolderOpen} title={caseName(record)} intro={`${formatInstant(record.establishedAt)} 立的，归 ${record.responsibleTeam}`} actions={actionsOf(turn, caseAlso(record, may), (act) => onAct(act, record))} onClose={onClose}>
      <Head pill={casePill(record)}>{caseNote(record, who)}</Head>
      <Waits turn={turn} />
      {mergedInto ? (
        <p>
          和另一件是同一回事，去那边接着看：
          <button type="button" className={linkClass + ' font-mono'} onClick={() => onOpenCase(mergedInto)}>
            {record.mergedIntoNumber ?? mergedInto}
          </button>
        </p>
      ) : null}
      <Part title="哪件货">
        <GoodsList objects={goods} numberOf={numberOf} />
      </Part>
      <Part title="为什么立">
        {signal ? (
          <Facts
            rows={[
              ['出了什么事', `${kindWord(signal.kind)}（${confidenceWord(signal.confidence)}）`],
              ['几时发生的', formatInstant(signal.startedAt)],
              ['怎么立的', linkageText(signal, who)],
              ...(founding ? operatorRecordFactsOf(founding.factBasis, operators).map(({ label, value }) => [label, value] as const) : []),
            ]}
          />
        ) : (
          <p className="text-idpxyz-breadcrumb">这件立得早，当时没有记下是为哪条异常立的。</p>
        )}
      </Part>
      <Part title="办到哪了">
        <Facts
          rows={[
            ['接单', record.firstResponse ? `${record.firstResponseBy ? `${who(record.firstResponseBy)}，` : ''}${formatInstant(record.firstResponse)}` : '还没有人接'],
            ['关闭', record.closedAt ? `${record.closedBy ? `${who(record.closedBy)}，` : ''}${formatInstant(record.closedAt)}` : ''],
            ['怎么处理完的', record.conclusion && !mergedInto ? conclusionWord(record.conclusion) : ''],
          ]}
        />
      </Part>
      {found.answer && found.answer.kind !== 'outcome' ? <Unread retry={found.retry} /> : null}
      {signals.length ? (
        <Part title={`这件案件上的异常（${signals.length} 条）`}>
          <ul aria-label="案件上的异常" className="space-y-3">
            {signals.map((row) => {
              const next = noticeTurn(row, may);
              return (
                <li key={row.episodeId} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <button type="button" className={linkClass} onClick={() => onOpenSignal(row.episodeId)}>
                      {kindWord(row.kind)}
                    </button>{' '}
                    {row.notice && row.notice.stage !== 'NOT_JUDGED' ? <StatusPill {...noticePill(row.notice.stage)} /> : null}
                    <Small>{[formatInstant(row.startedAt), row.endedAt ? '过去了' : '还在', row.notice ? noticeNote(row.notice, Date.now()) : ''].filter(Boolean).join(' · ')}</Small>
                    {row.parcel === record.rootParcel ? null : <Small>{`${numberOf(row.parcel).documentNumber ?? parcelNoOf(row.parcel)} 上的`}</Small>}
                  </span>
                  {next && 'act' in next ? <Do label={next.label} title={next.title} run={() => onSignal('notify', row)} /> : null}
                </li>
              );
            })}
          </ul>
        </Part>
      ) : null}
      {holds?.mergedCases ? (
        <Part title="并进来的案件">
          {merged.answer && merged.answer.kind !== 'outcome' ? <Unread retry={merged.retry} /> : null}
          <ul className="space-y-1">
            {(merged.answer?.kind === 'outcome' ? merged.answer.body : []).map((row) => (
              <li key={row.caseId}>
                <button type="button" className={linkClass + ' font-mono'} onClick={() => onOpenCase(row.caseId)}>
                  {caseName(row)}
                </button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <Evidence record={record} may={may} who={who} onEvidence={onEvidence} />
      {holds?.recoveries ? (
        <Part title="向责任方追">
          <a className={linkClass} href={recoveryKeywordHash(record.rootParcel)}>
            {`为这件案件立过 ${holds.recoveries} 项追偿，去看`}
          </a>
        </Part>
      ) : null}
      {holds?.dispositionRequests ? <Requests caseId={record.caseId} /> : null}
      {record.phase === 'CLOSED' ? null : <Note>关闭案件不改运单：货该改派、退运、赔的，各在那一页办。</Note>}
      <TechnicalDetails
        rows={technicalRows([
          { label: '案件内部标识', value: record.caseId },
          { label: '案件号', value: record.documentNumber ? undefined : documentNumberAbsenceNote(record.documentNumberAbsence ?? 'ISSUED_BEFORE_NUMBERING') },
          { label: '包裹标识', value: record.rootParcel },
          { label: '影响范围', value: record.impactScope },
          { label: '状态码', value: record.phase },
          { label: '结论码', value: record.conclusion },
          { label: '立案的信号', value: signal?.episodeId },
        ])}
      />
    </Frame>
  );
}
