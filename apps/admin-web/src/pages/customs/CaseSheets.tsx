import { useEffect, useState, type ReactNode } from 'react';
import { FileCheck2, IdCard, Inbox, ScanLine, Ship, Stamp } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { documentNumberAbsenceNote } from '../../vocabulary/document-numbering';
import { labelFor } from '../../vocabulary/status';
import { hashWithQueryValue } from '../../templates/address-query';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { formatInstant } from '../moment';
import type { NumberOf } from '../operations/node-ops-parts';
import { GoodsList, GoodsName, Unread } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head, useWho } from '../operations/TransportSheets';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import { formatMoney } from '../settlement/money';
import { technicalRows } from '../settlement/ops-ui';
import { manualCustomsFeesOf, type SupplierCostAdjustmentRecord } from '../settlement/supplier-cost-adjustments';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import {
  listAdmissionJudgements,
  listCredentials,
  listCustomsCases,
  listExternalManifestReferences,
  listExternalResults,
  listSubmissionVersions,
  listUnadmittedObjects,
  type AdmissionJudgementBody,
  type CustomsCaseBody,
  type DeclarationUnitBody,
  type ExternalManifestReferenceBody,
  type ExternalResultBody,
  type MemberMeasurementNowBody,
  type SubmissionAttemptBody,
  type UnitStatementBody,
} from './api';
import { actOf, alsoOf, turnOf, type CaseAct } from './case-acts';
import { activeUnits, caseNumberOf, currentItems, lapsed, liveUnits, nextDeclaration, settled, undeclaredParcels } from './case-plan';
import { answerPill, caseNote, credentialPill, basisText, resultTitle, standingPill, stepPills, weightMoved, weightText } from './case-words';
import { casesHash, casesPage } from './cases-address';
import { caseGoods, caseShipment, manifestKey } from './CasesTables';
import { Frame, Part, type SheetAction } from './CustomsSheets';
import { customsChargeNote, handlingText, manualCustomsFeeHash, type BrokerAgreementChoice } from './declaration-handling';
import { everyPage } from './every-page';
import { usePrepared } from './use-case-books';

// 清关单、海关回执、放行检查、舱单、监管凭证各自的右栏。清关单照它一路走的先后摆：货、每一批怎么报的、海关怎么答的、核对、关单。

interface SheetProps {
  id: string;
  names: TransportNames;
  onClose: () => void;
}
const waitingOn = { page: casesPage, endpoint: 'GET /customs-case-records' } as const;
const Small = ({ children }: { children: ReactNode }) => <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{children}</span>;
const Do = ({ label, title, run }: { label: string; title?: string; run: () => void }) => (
  <button type="button" className={linkClass + ' shrink-0 whitespace-nowrap'} title={title} onClick={run}>
    {label}
  </button>
);
const Beside = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <span className="flex items-start justify-between gap-3">
    <span className="min-w-0 break-words">{children}</span>
    {aside}
  </span>
);
const Shipment = ({ id }: { id?: string }) =>
  id ? (
    <a className={linkClass} href={shipmentDetailHash(id)}>
      看运单
    </a>
  ) : null;

// ── 清关单 ──

export interface CaseSheetActs {
  onAct: (act: CaseAct, record: CustomsCaseBody) => void;
  /** 以下几样没有授予的不给。 */
  onRevoke?: (unit: string, name: string) => void;
  onResult?: (record: CustomsCaseBody, unit: DeclarationUnitBody, correct?: ExternalResultBody) => void;
  onHandling?: (record: CustomsCaseBody, unit: DeclarationUnitBody) => void;
  /** 协议改好以后，照现在的再算一次报关费。 */
  onRecharge?: (unit: DeclarationUnitBody) => void;
  onGate?: (record: CustomsCaseBody) => void;
}
/** 报关费没照协议算出来的那几批，有没有人照账单登过一笔。 */
function useManualFees(record?: CustomsCaseBody): ReadonlyMap<string, SupplierCostAdjustmentRecord> {
  const [found, setFound] = useState<ReadonlyMap<string, SupplierCostAdjustmentRecord>>(new Map());
  const asked = JSON.stringify((record?.units ?? []).filter((unit) => customsChargeNote(unit).manual).map(({ unit }) => unit));
  useEffect(() => {
    let live = true;
    void manualCustomsFeesOf(JSON.parse(asked) as string[]).then((fees) => {
      if (live) setFound(fees ?? new Map());
    });
    return () => {
      live = false;
    };
  }, [asked]);
  return found;
}
const sentWords = (attempt: SubmissionAttemptBody | undefined, who: (evidence: string | undefined) => string): ReactNode => {
  const sent = attempt?.sendFact;
  if (!sent) return '还没递给海关';
  const { manualLodgement } = sent;
  if (manualLodgement)
    return (
      <>
        {formatInstant(sent.sentAt)}
        <Small>{[`${who(manualLodgement.lodgedBy)}记的，照「${manualLodgement.original}」`, manualLodgement.reference ? `受理号 ${manualLodgement.reference}` : ''].filter(Boolean).join('，')}</Small>
      </>
    );
  return (
    <>
      {`${formatInstant(sent.sentAt)}，${labelFor(sent.outcome, 'customs-receipt')}`}
      {attempt.sequence > 1 ? <Small>{`第 ${attempt.sequence} 次发`}</Small> : null}
    </>
  );
};
/** 早先报过的各版；点开才去读。 */
function Earlier({ unit }: { unit: DeclarationUnitBody }) {
  const [open, setOpen] = useState(false);
  const { answer, retry } = useAnswer(['customs', 'unit-versions', unit.unit], () => listSubmissionVersions({ filters: { unit: [unit.unit] }, pageSize: 200 }), { enabled: open });
  const older = answer?.kind === 'outcome' ? answer.body.submissions.filter(({ version }) => version !== unit.submission?.version) : [];
  if (unit.versions < 2) return null;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-idpxyz-text">{`早先报过的 ${unit.versions - 1} 版`}</summary>
      {answer && answer.kind !== 'outcome' ? <Unread retry={retry} /> : null}
      <ul className="mt-2 space-y-1.5">
        {older.map((version) => (
          <li key={version.version}>
            {formatInstant(version.fixedAt)}
            <Small>{`${version.members.length} 件 · ${version.dossier}`}</Small>
          </li>
        ))}
      </ul>
    </details>
  );
}
interface UnitProps extends CaseSheetActs {
  record: CustomsCaseBody;
  unit: DeclarationUnitBody;
  numberOf: NumberOf;
  who: (evidence: string | undefined) => string;
  brokers: readonly BrokerAgreementChoice[] | null;
  fee?: SupplierCostAdjustmentRecord;
  weights: Weights;
}
/** 各批申报以后又称过没有，按批次。清关单那一册不带这一样，另从提交版本那一册问；`of` 为空是还没问到。 */
interface Weights {
  of: ReadonlyMap<string, readonly MemberMeasurementNowBody[]> | null;
  failed: boolean;
  retry: () => void;
}
function useWeights(record?: CustomsCaseBody): Weights {
  const asked = (record?.units ?? []).filter(({ submission }) => submission).map(({ unit }) => unit);
  const { answer, retry } = useAnswer(['customs', 'unit-weights', asked.join('\n')], () => everyPage((after) => listSubmissionVersions({ filters: { unit: asked, isCurrent: ['true'] }, pageSize: 200 }, after), (body) => body.submissions), { enabled: asked.length > 0 });
  return { of: answer?.kind === 'outcome' ? new Map(answer.body.map(({ unit, measurementsNow = [] }) => [unit, measurementsNow])) : null, failed: !!answer && answer.kind !== 'outcome', retry };
}
/** 授权的依据写成「所凭授予@确认人」。 */
const confirmerOf = (authority: UnitStatementBody | undefined) => authority?.reference.slice(authority.reference.indexOf('@') + 1);
function statementRow(label: string, statement: UnitStatementBody | undefined, words: string, revoke?: ReactNode): readonly [string, ReactNode] {
  if (!statement) return [label, ''];
  return [
    label,
    <Beside aside={statement.revokedAt ? null : revoke}>
      {formatInstant(statement.statedAt)}
      <Small>{statement.revokedAt ? `${formatInstant(statement.revokedAt)} 撤销了${statement.revokedBy ? `：${statement.revokedBy}` : ''}` : words}</Small>
    </Beside>,
  ];
}
function UnitPart({ record, unit, numberOf, who, brokers, fee, weights, onRevoke, onResult, onHandling, onRecharge }: UnitProps) {
  const version = unit.submission;
  const attempt = version?.attempts[version.attempts.length - 1];
  const charge = customsChargeNote(unit);
  const closed = !!record.closure;
  const moves = weights.of?.get(unit.unit);
  const moved = weightMoved(moves);
  const results = [...unit.results].sort((a, b) => Date.parse(a.occurredAt ?? a.recordedAt) - Date.parse(b.occurredAt ?? b.recordedAt));
  return (
    <Part title={`报关批次 ${unit.unit}`}>
      {lapsed(unit) && !closed ? <Note>撤销了，这一批不能再递，要换一个批次重报。</Note> : null}
      <Facts
        rows={[
          ['报了几件', `${unit.members.length} 件${unit.members.length < record.parcels.length ? `，这张单共 ${record.parcels.length} 件` : ''}`],
          statementRow('资料就绪', unit.readiness, unit.readiness?.reference ?? '', onRevoke && !closed && !attempt?.sendFact && !lapsed(unit) ? <Do label="撤销" title="资料不对、不能照它报了" run={() => onRevoke(unit.unit, caseNumberOf(record))} /> : null),
          statementRow('授权提交', unit.authority, `${who(confirmerOf(unit.authority))}授权的`),
          [
            '提交申报',
            version ? (
              <>
                {formatInstant(version.fixedAt)}
                <Small>{[attempt?.target ? `走 ${attempt.target}` : '', `资料 ${version.dossier}`].filter(Boolean).join(' · ')}</Small>
              </>
            ) : (
              '还没提交'
            ),
          ],
          ['递给海关', version ? sentWords(attempt, who) : ''],
          [
            '由谁报关',
            <Beside aside={onHandling ? <Do label={unit.handling ? '改' : '写上'} run={() => onHandling(record, unit)} /> : null}>
              {handlingText(unit.handling, brokers)}
              {unit.handling ? <Small>{`${who(unit.handling.statedBy)} 在 ${formatInstant(unit.handling.statedAt)} 写的`}</Small> : null}
              {unit.handling?.reason ? <Small>{`改的缘故：${unit.handling.reason}`}</Small> : null}
            </Beside>,
          ],
          [
            '报关费',
            <Beside
              aside={
                fee || !charge.manual ? null : (
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {charge.recompute && onRecharge ? <Do label="再算一次" title="协议改好了，照现在的算" run={() => onRecharge(unit)} /> : null}
                    <a className={linkClass} href={manualCustomsFeeHash(unit.unit)}>
                      照账单登一笔
                    </a>
                  </span>
                )
              }
            >
              {fee ? `照账单登了 ${formatMoney(fee.amountMinor, fee.currency)}` : charge.text}
              {!fee && charge.next ? <Small>{charge.next}</Small> : null}
            </Beside>,
          ],
        ]}
      />
      {version ? (
        <details>
          <summary className="cursor-pointer text-idpxyz-text">{`申报毛重${moved ? `（${moved} 件后来变了）` : ''}`}</summary>
          <div className="mt-2 space-y-2">
            {weights.failed ? <Unread retry={weights.retry} /> : null}
            <GoodsList objects={version.members} numberOf={numberOf} note={(parcel) => weightText(version, moves, parcel)} />
          </div>
        </details>
      ) : null}
      {results.length ? (
        <ol aria-label="海关怎么答的" className="space-y-3 border-l border-idpxyz-border pl-4">
          {results.map((result) => (
            <li key={result.source} className="relative">
              <span aria-hidden className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-idpxyz-accent" />
              <Beside aside={onResult && result.standing !== 'SUPERSEDED' ? <Do label="更正" title="录错了，或海关改了说法" run={() => onResult(record, unit, result)} /> : null}>
                <span className="text-idpxyz-textBright">{resultTitle(result)}</span> {result.standing === 'IN_FORCE' ? null : <StatusPill {...standingPill(result.standing)} />}
                <Small>{[result.occurredAt ? formatInstant(result.occurredAt) : '', result.scope && result.scope !== unit.unit ? `说的是 ${result.scope}` : '', result.release?.condition ? `条件：${result.release.condition}` : ''].filter(Boolean).join(' · ')}</Small>
                {result.rawSemantics ? <Small>{result.rawSemantics}</Small> : null}
              </Beside>
            </li>
          ))}
        </ol>
      ) : null}
      <Earlier unit={unit} />
    </Part>
  );
}
/** 换版那一小段里，还没换过来的那一边答的单不带走到哪一步：当成没读到，留着重试，不让整页打不开。 */
const loadCase = async (id: string): ReturnType<typeof listCustomsCases> => {
  const answer = await listCustomsCases({ filters: { case: [id] } });
  return answer.kind === 'outcome' && answer.body.cases.some(({ nextStep }) => !nextStep) ? { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' } : answer;
};
export function CaseSheet({ id, names, may, brokers, onClose, ...acts }: SheetProps & CaseSheetActs & { may: (decision: string) => boolean; brokers: readonly BrokerAgreementChoice[] | null }) {
  const { answer, retry } = useAnswer(['customs', 'case', id], () => loadCase(id));
  const record = answer?.kind === 'outcome' ? answer.body.cases.find((each) => each.case === id) : undefined;
  const numberOf = useParcelNumbers(record?.parcels.map(({ parcel }) => parcel) ?? []);
  const prepared = usePrepared(record && !record.closure ? [record] : []);
  const fees = useManualFees(record);
  const weights = useWeights(record);
  const who = useWho();
  if (!record) return <SheetWaiting {...waitingOn} icon={Stamp} id="清关单" answer={answer} retry={retry} gone="没有这张清关单，或者上面的货不在你能看到的范围里。" onClose={onClose} />;
  const { onAct, onRevoke, onResult, onGate } = acts;
  const units = liveUnits(record);
  const replaced = record.units.filter((unit) => !units.includes(unit));
  const left = undeclaredParcels(record);
  const next = record.closure || !prepared.of ? null : nextDeclaration(record, prepared.of);
  // 成了形的批次在下面有自己的一节；这里只说还没成形、已经登过一半的那一批。
  const half = next && !record.units.some(({ unit }) => unit === next.unit) && (next.readiness || next.authority) ? next : null;
  const turn = turnOf(record, may, next);
  const act = actOf(turn);
  const answered = activeUnits(record).filter(({ submission }) => submission);
  const items = currentItems(record.checklist?.items);
  const actions: SheetAction[] = [
    ...(onGate && !record.closure && answered.length ? [{ label: '查放不放', title: '照现在的情形，查货到各步能不能走', run: () => onGate(record) }] : []),
    ...(onResult && answered.length ? [{ label: '录别的答复', title: '部分放行、附条件、查验、扣留、税单这些', run: () => onResult(record, answered[0]) }] : []),
    ...alsoOf(record, may, next).flatMap(({ act: also, label, title }) => (also ? [{ label, title, run: () => onAct(also, record) }] : [])),
    ...(act && turn && 'act' in turn ? [{ label: turn.label, title: turn.title, main: true, run: () => onAct(act, record) }] : []),
  ];
  return (
    <Frame icon={Stamp} title={caseNumberOf(record)} intro={`${labelFor(record.direction)} · ${record.jurisdiction} · ${record.procedure}`} actions={actions} onClose={onClose}>
      <Head pill={stepPills[record.nextStep]}>{caseNote(record, next)}</Head>
      {turn && 'waits' in turn ? <p className="text-idpxyz-breadcrumb">{turn.title}。</p> : null}
      {prepared.failed ? <Unread retry={prepared.retry} /> : null}
      <Part title={`货（${record.parcels.length} 件）`}>
        <p className="text-idpxyz-breadcrumb">
          {[...new Set(record.parcels.map(({ customer }) => names.customer(customer)))].join('、')} <Shipment id={caseShipment(record, numberOf)} />
        </p>
        <GoodsList objects={record.parcels.map(({ parcel }) => parcel)} numberOf={numberOf} note={(parcel) => (left.includes(parcel) && !record.closure && activeUnits(record).length ? '还没报进任何一批' : '')} />
      </Part>
      {half ? (
        <Part title={`下一批 ${half.unit}`}>
          <Facts
            rows={[
              ['报几件', `${half.members.length} 件`],
              statementRow('资料就绪', half.readiness, half.readiness?.reference ?? '', onRevoke ? <Do label="撤销" title="资料不对、不能照它报了" run={() => onRevoke(half.unit, caseNumberOf(record))} /> : null),
              statementRow('授权提交', half.authority, `${who(confirmerOf(half.authority))}授权的`),
            ]}
          />
        </Part>
      ) : null}
      {units.map((unit) => (
        <UnitPart key={unit.unit} {...{ record, unit, numberOf, who, brokers, weights }} {...acts} fee={fees.get(unit.unit)} />
      ))}
      {items.length ? (
        <Part title="关单前核对">
          <ul aria-label="关单前核对" className="space-y-2">
            {items.map((item) => (
              <li key={item.obligation}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-idpxyz-textBright">{item.obligation}</span>
                  <StatusPill label={itemWords[item.state] ?? labelFor(item.state)} tone={settled(item.state) ? 'good' : 'warn'} />
                </span>
                <Small>{[item.handedTo ? `交给 ${names.who(item.handedTo)}` : '', `凭${/^海关「/.test(basisText(item.basis, record)) ? '' : ' '}${basisText(item.basis, record)}`, item.conflictsWith?.length ? `说法不一的：${item.conflictsWith.join('、')}` : '', `从 ${formatInstant(item.appliesFrom)} 起`].filter(Boolean).join(' · ')}</Small>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {record.closure ? (
        <Part title="关单">
          <Facts
            rows={[
              ['几时关的', formatInstant(record.closure.closedAt)],
              ['谁关的', who(record.closure.decidedBy)],
              ['核对了几项', `${record.closure.itemCount} 项`],
              ['重开过几次', record.closure.reopenCount ? `${record.closure.reopenCount} 次` : ''],
            ]}
          />
        </Part>
      ) : null}
      <Part title="参与方">
        <ul className="space-y-1.5">
          {record.roles.map(({ role, party, authority }) => (
            <li key={`${role}|${party}`} className="break-words">
              {`${role}：${names.who(party)}`}
              <Small>{authority}</Small>
            </li>
          ))}
        </ul>
      </Part>
      {units.length ? (
        <p>
          <a className={linkClass} href={hashWithQueryValue('#/customs-restrictions', 'q', units[0].unit)}>
            看税费与扣货
          </a>
        </p>
      ) : null}
      {replaced.length ? (
        <details>
          <summary className="cursor-pointer text-idpxyz-text">{`换掉的批次（${replaced.length} 个）`}</summary>
          <div className="mt-3 space-y-5">
            {replaced.map((unit) => (
              <UnitPart key={unit.unit} {...{ record, unit, numberOf, who, brokers, weights }} onAct={onAct} fee={fees.get(unit.unit)} />
            ))}
          </div>
        </details>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '清关单标识', value: record.case },
          { label: '单据号', value: record.documentNumber ? undefined : documentNumberAbsenceNote(record.documentNumberAbsence ?? 'ISSUED_BEFORE_NUMBERING') },
          { label: '这一次申报', value: record.obligation },
          { label: '建单时间', value: formatInstant(record.establishedAt) },
          ...record.units.flatMap((unit) => [
            { label: `${unit.unit} 提交版本`, value: unit.submission?.version },
            { label: `${unit.unit} 更正自`, value: unit.submission?.correctedFrom },
            ...(unit.submission?.attempts.map(({ sequence, sendFact }) => ({ label: `${unit.unit} 第 ${sequence} 次发送的渠道报文号`, value: sendFact?.channelMessage })) ?? []),
            ...(unit.submission?.memberWeights.map(({ parcel, measurementSource }) => ({ label: `${parcel} 申报毛重凭的称重`, value: measurementSource })) ?? []),
            { label: `${unit.unit} 内容摘要`, value: unit.submission?.contentDigest },
            { label: `${unit.unit} 角色快照`, value: unit.submission?.roles },
            ...(unit.submission?.attempts.flatMap((attempt) => attempt.receipts.map((receipt) => ({ label: `${unit.unit} 技术回执`, value: `${receipt.source} · ${labelFor(receipt.outcome, 'customs-receipt')} · ${formatInstant(receipt.receivedAt)}` }))) ?? []),
          ]),
        ])}
      />
    </Frame>
  );
}
export const itemWords: Readonly<Record<string, string>> = { CONCLUDED: '了结了', HANDED_OVER: '交给别人办', UNRESOLVED: '还没了结', CONFLICT: '说法不一' };

// ── 海关回执 ──

const loadResult = (source: string) => listExternalResults({ q: source, pageSize: 20 });
export function ReceiptSheet({ id, names: _names, onCorrect, onClose }: SheetProps & { onCorrect?: (result: ExternalResultBody) => void }) {
  const { answer, retry } = useAnswer(['customs', 'result', id], () => loadResult(id));
  const row = answer?.kind === 'outcome' ? answer.body.results.find((each) => each.source === id) : undefined;
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={Inbox} id="海关回执" answer={answer} retry={retry} gone="没有这条回执，或者上面的货不在你能看到的范围里。" onClose={onClose} />;
  const pill = standingPill(row.standing);
  return (
    <Frame icon={Inbox} title={resultTitle(row)} intro={row.caseNumber ?? row.case ?? ''} actions={onCorrect && row.case && row.standing !== 'SUPERSEDED' ? [{ label: '录错了，更正', title: '照回执重新录这一条，换掉现在的', run: () => onCorrect(row) }] : []} onClose={onClose}>
      {row.rawSemantics ? <p className="break-words type-value text-idpxyz-textBright">{row.rawSemantics}</p> : null}
      <Head pill={pill}>{row.standing === 'CONFLICTING' ? '和同一批的另一条说法不一样，更正错的那一条' : row.standing === 'UNATTRIBUTABLE' ? '上面写的批次我们没报过，核对以后照实录到对的那张清关单上' : row.standing === 'SUPERSEDED' ? '后来更正过，照新的来' : ''}</Head>
      <Facts
        rows={[
          ['清关单', row.case ? <a className={linkClass} href={casesHash({ open: row.case })}>{row.caseNumber ?? row.case}</a> : '对不上'],
          ['报关批次', row.unit ?? row.claimedVersion ?? ''],
          ['谁发的', row.role ?? ''],
          ['回执上的时间', row.occurredAt ? formatInstant(row.occurredAt) : ''],
          ['放行到什么程度', row.release ? labelFor(row.release.kind) : ''],
          ['附的条件', row.release?.condition ?? ''],
          ['怎么来的', row.manualEntry ? `${who(row.manualEntry.enteredBy)}录的，照「${row.manualEntry.original}」` : '接口送来的'],
          ['几时记下的', formatInstant(row.recordedAt)],
        ]}
      />
      <TechnicalDetails
        rows={technicalRows([
          { label: '回执标识', value: row.source },
          { label: '哪一层', value: row.layer ? labelFor(row.layer) : undefined },
          { label: '管哪个范围', value: row.scope },
          { label: '提交版本', value: row.submissionVersion ?? row.claimedVersion },
          { label: '读法规则', value: row.rule },
          { label: '更正的是', value: row.correctsSource },
        ])}
      />
    </Frame>
  );
}

// ── 放行检查 ──

export interface CheckActs {
  onAgain?: (row: AdmissionJudgementBody) => void;
  onSettle?: (row: AdmissionJudgementBody) => void;
}
/** 卡着的那一册与全部检查是两本：队里打开的从卡着的里找，找不着的照编号从全部里认。 */
const loadCheck = async (id: string) => {
  const all = await listAdmissionJudgements({ q: id, pageSize: 20 });
  if (all.kind !== 'outcome' || all.body.judgements.some(({ judgement }) => judgement === id)) return all;
  const stuck = await listUnadmittedObjects({ q: id, pageSize: 20 });
  return stuck.kind === 'outcome' ? { ...all, body: { ...all.body, judgements: stuck.body.judgements } } : stuck;
};
export function CheckSheet({ id, names, onAgain, onSettle, onClose }: SheetProps & CheckActs) {
  const { answer, retry } = useAnswer(['customs', 'check', id], () => loadCheck(id));
  const row = answer?.kind === 'outcome' ? answer.body.judgements.find((each) => each.judgement === id) : undefined;
  const numberOf = useParcelNumbers(row ? [row.object] : []);
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={ScanLine} id="放行检查" answer={answer} retry={retry} gone="没有这次检查，或者那件货不在你能看到的范围里。" onClose={onClose} />;
  const pill = answerPill(row.answer);
  const open = pill.tone === 'warn' && !row.closure;
  const actions: SheetAction[] = [
    ...(open && onSettle ? [{ label: '不用管了', title: '货已经送到、退回或作废，再查也过不了的，写明缘故收起来', run: () => onSettle(row) }] : []),
    ...(open && onAgain ? [{ label: '再查一次', title: '缘故办好了，照现在的情形再查', main: true, run: () => onAgain(row) }] : []),
  ];
  return (
    <Frame icon={ScanLine} title={numberOf(row.object).documentNumber ?? row.object} intro={`${labelFor(row.intent)} · ${row.onwardNode ? `${names.place(row.node)} → ${names.place(row.onwardNode)}` : names.place(row.node)}`} actions={actions} onClose={onClose}>
      <Head pill={pill}>{formatInstant(row.judgedAt)}</Head>
      <p>
        <GoodsName object={row.object} numberOf={numberOf} />
      </p>
      {row.closure ? <Note good>{`${who(row.closure.closedBy)} 在 ${formatInstant(row.closure.closedAt)} 写了不用管：${row.closure.reason}`}</Note> : null}
      {row.findings.length ? (
        <Part title="一项项查的">
          <ul aria-label="一项项查的" className="space-y-2">
            {row.findings.map(({ action, answer: found, bases }) => (
              <li key={action}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-idpxyz-textBright">{labelFor(action)}</span>
                  <StatusPill {...answerPill(found)} />
                </span>
                {bases.map(({ cause, scope, procedure }, at) => (
                  <Small key={`${cause}|${at}`}>{[labelFor(cause, 'admission-cause'), scope ?? '', procedure ?? ''].filter(Boolean).join(' · ')}</Small>
                ))}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <Part title="经过的地方归哪个关区">
        <ul className="space-y-1">
          {row.zones.map(({ node, zone, registered }) => (
            <li key={node}>{`${names.place(node)}：${registered ? (zone ?? '不在关区里') : '还没登，到「清关设置」里登'}`}</li>
          ))}
        </ul>
      </Part>
      <p>
        <a className={linkClass} href={casesHash({ keyword: numberOf(row.object).documentNumber ?? row.object })}>
          看这件货的清关单
        </a>
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '检查标识', value: row.judgement },
          { label: '包裹标识', value: row.object },
          { label: '货要走的时刻', value: formatInstant(row.actionAt) },
          { label: '跨不跨关区', value: labelFor(row.crossZone) },
          ...row.findings.flatMap(({ action, bases }) => bases.flatMap(({ sources }) => sources.map((source) => ({ label: `${labelFor(action)} 凭的`, value: source })))),
        ])}
      />
    </Frame>
  );
}

// ── 舱单 ──

export function ManifestSheet({ id, names, onRevise, onClose }: SheetProps & { onRevise?: (row: ExternalManifestReferenceBody) => void }) {
  const manifest = id.slice(id.indexOf('|') + 1);
  const { answer, retry } = useAnswer(['customs', 'manifest', id], () => listExternalManifestReferences({ q: manifest, pageSize: 50 }));
  const row = answer?.kind === 'outcome' ? answer.body.manifests.find((each) => manifestKey(each) === id) : undefined;
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={Ship} id={manifest} answer={answer} retry={retry} gone="没有这份舱单。" onClose={onClose} />;
  const before = row.supersededManualEntry;
  return (
    <Frame icon={Ship} title={row.manifest} intro={names.who(row.carrier)} actions={onRevise ? [{ label: '换版本', title: '承运商换了新的一版，照新的录', run: () => onRevise(row) }] : []} onClose={onClose}>
      <Facts
        rows={[
          ['哪边报', `${labelFor(row.direction)} · ${row.procedure}`],
          ['版本', <span className="font-mono">{row.version}</span>],
          ['换掉的是', row.priorVersion ? <span className="font-mono">{row.priorVersion}</span> : ''],
          ['管哪些货', row.scope],
          ['对上哪一批', row.associationUnit ? <a className={linkClass} href={casesHash({ keyword: row.associationUnit })}>{row.associationUnit}</a> : '还没有哪一批对得上，或者对得上几批'],
          ['怎么来的', row.manualEntry ? `${who(row.manualEntry.enteredBy)}录的，照「${row.manualEntry.original}」` : '承运商系统送来的'],
          ['几时收的', formatInstant(row.acceptedAt)],
        ]}
      />
      {before ? <Note>{`人录过一版 ${before.version}，${formatInstant(before.supersededAt)} 承运商系统送来的把它换掉了。`}</Note> : null}
      <TechnicalDetails rows={technicalRows([{ label: '来源动态', value: row.sourceFact }])} />
    </Frame>
  );
}

// ── 监管凭证 ──

export function CredentialSheet({ id, names, onClose }: SheetProps) {
  const { answer, retry } = useAnswer(['customs', 'credential', id], () => listCredentials({ q: id, pageSize: 50 }));
  const row = answer?.kind === 'outcome' ? answer.body.credentials.find((each) => each.credential === id) : undefined;
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={IdCard} id={id} answer={answer} retry={retry} gone="没有登过这个凭证。" onClose={onClose} />;
  return (
    <Frame icon={FileCheck2} title={row.credential} intro={row.issuer} actions={[]} onClose={onClose}>
      <Head pill={credentialPill(row, Date.now())} />
      <Facts
        rows={[
          ['谁持有', names.who(row.holder)],
          ['用在哪种报法上', row.procedure],
          ['从哪天起', formatInstant(row.validFrom)],
          ['到哪天为止', formatInstant(row.validTo)],
          ['能用几次', row.uses ? `${row.uses} 次` : '原件没写'],
          ['几时登的', formatInstant(row.registeredAt)],
          ['谁登的', row.operationEvidence ? who(row.operationEvidence) : ''],
        ]}
      />
      <p className="text-idpxyz-breadcrumb">登了就不能改。续了期的、换了号的，照新的证件再登一个。</p>
    </Frame>
  );
}
