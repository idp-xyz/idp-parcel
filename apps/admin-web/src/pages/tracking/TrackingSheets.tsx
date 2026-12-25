import type { ReactNode } from 'react';
import { MapPinned, MessageSquareText, PackageSearch, Rss } from 'lucide-react';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import type { NumberOf } from '../operations/node-ops-parts';
import { Unread } from '../operations/SegmentSheet';
import { SheetWaiting } from '../operations/SheetWaiting';
import { Facts, Head, useWho } from '../operations/TransportSheets';
import { windowOf } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import { technicalRows } from '../settlement/ops-ui';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Note } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { findCurrentProjection } from '../visibility/api';
import { listETAPredictions, type ETAPredictionRecord } from '../visibility/eta-predictions';
import { sourceContextLabels } from '../visibility/presentation';
import { timelineOf } from '../visibility/tracking-list';
import { confidenceWords } from '../visibility/tracking-rules';
import { trackingHash, trackingPage } from './tracking-address';
import { listCarrierTraces, traceConditions, type CarrierTraceRecord, type TrackingSourceRecord } from './tracking-registers';
import { connectorText, etaPill, etaSourceWord, etaStanding, latestStep, meaningText, ownEventOf, reporterOf, ruleText, secondsInWords, startWord, statusNote, stepCode, traceOf, waiting, waitingPill } from './tracking-words';
import { useEtas, useProjections } from './use-parcel-tracking';

// 包裹、承运商轨迹、预计到达、轨迹来源各自的右栏。

interface SheetProps {
  names: TransportNames;
  onClose: () => void;
}
const waitingOn = { page: trackingPage, endpoint: 'GET /tracking-projections' } as const;
/** 一件包裹当前的全部承运商轨迹；右栏与定时间的表单问的是同一份。 */
export const loadTraces = (parcel: string) =>
  everyPage(
    (after) => listCarrierTraces(traceConditions('current', { filters: { object: [parcel] }, sort: '-occurredAt', pageSize: 200 }), after),
    (body) => body.facts ?? [],
  );
const useParcelTraces = (parcel: string, enabled = true) => useAnswer(['operations', 'parcel-traces', parcel], () => loadTraces(parcel), { enabled: enabled && !!parcel });
const goodsTitle = (parcel: string, numberOf: NumberOf) => numberOf(parcel).documentNumber ?? parcelNoOf(parcel);
const goodsIntro = (parcel: string, numberOf: NumberOf, names: TransportNames) => {
  const { documentNumber, customerAccountId } = numberOf(parcel);
  return [documentNumber ? `包裹 ${parcelNoOf(parcel)}` : '', customerAccountId ? names.customer(customerAccountId) : ''].filter(Boolean).join(' · ');
};
const Shipment = ({ parcel, numberOf }: { parcel: string; numberOf: NumberOf }) => {
  const { shipmentRequestId } = numberOf(parcel);
  return shipmentRequestId ? (
    <a className={linkClass} href={shipmentDetailHash(shipmentRequestId)}>
      看运单
    </a>
  ) : null;
};
const When = ({ at }: { at: string }) => (
  <time className="block font-mono type-caption leading-5 text-idpxyz-breadcrumb" dateTime={at} title={at}>
    {formatInstant(at)}
  </time>
);
const EtaLine = ({ eta, standing }: { eta: ETAPredictionRecord; standing: string }) => (
  <>
    <span className="block font-mono text-idpxyz-text">{windowOf(eta.rangeFrom, eta.rangeTo)}</span>
    <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{[labelFor(eta.milestone), etaSourceWord(eta.source), standing].filter(Boolean).join(' · ')}</span>
  </>
);

// ── 包裹 ──

interface ParcelActs {
  /** 没有授予的不给。 */
  onRule?: (parcel: string) => void;
  onEnter?: (parcel: string, credential: string) => void;
  onEta?: (parcel: string, eta?: ETAPredictionRecord) => void;
}
export function ParcelSheet({ id, names, onRule, onEnter, onEta, onClose }: SheetProps & ParcelActs & { id: string }) {
  const { answer, retry } = useAnswer(['visibility', 'projection', id], () => findCurrentProjection(id));
  const traces = useParcelTraces(id);
  const etas = useEtas([id]);
  const numberOf = useParcelNumbers([id]);
  const title = goodsTitle(id, numberOf);
  const record = answer?.kind === 'outcome' ? answer.body.projection : undefined;
  const reported = traces.answer?.kind === 'outcome' ? traces.answer.body : [];
  const pending = reported.filter(waiting);
  const own = etas.of?.get(id) ?? [];
  // 一条动态都没有、承运商倒是报来过的，也打得开：等着定时间的就在这里定。
  if (!record && !(answer?.kind === 'outcome' && (reported.length || own.length || !traces.answer))) return <SheetWaiting {...waitingOn} icon={PackageSearch} id={title} answer={answer?.kind === 'outcome' && traces.answer && traces.answer.kind !== 'outcome' ? traces.answer : answer} retry={() => (retry(), traces.retry())} gone="这件货还没有动静，或者不在你能看到的范围里。" onClose={onClose} />;
  const steps = record ? timelineOf(record.entries) : [];
  const last = record ? latestStep(record) : null;
  const corrected = record ? record.entries.length - steps.length : 0;
  const now = Date.now();
  const actions: SheetAction[] = [
    ...(onEta ? [{ label: '登预计到达', title: '承运商说了几时到，或者自己估了一个', run: () => onEta(id) }] : []),
    ...(onEnter ? [{ label: '录轨迹', title: '照承运商给的单子录', run: () => onEnter(id, reported[0]?.credential ?? '') }] : []),
    ...(onRule && pending.length ? [{ label: '定时间', title: '定承运商报来的那几条从何时起算', main: true, run: () => onRule(id) }] : []),
  ];
  return (
    <Frame icon={PackageSearch} title={title} intro={goodsIntro(id, numberOf, names)} actions={actions} onClose={onClose}>
      {last ? (
        <Head pill={{ label: labelFor(last.code), tone: record?.standing === 'DELIVERED' || record?.standing === 'CONCLUDED' ? 'good' : 'muted' }}>
          {last.note} <Shipment parcel={id} numberOf={numberOf} />
        </Head>
      ) : (
        <p className="text-idpxyz-breadcrumb">
          还没有进物流动态的动静。 <Shipment parcel={id} numberOf={numberOf} />
        </p>
      )}
      {numberOf(id).cancelled ? <Note>这一件的运单取消了。</Note> : null}
      {own.length ? (
        <Part title="预计到达">
          <ul className="space-y-2">
            {own.map((eta) => (
              <li key={eta.version} className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <EtaLine eta={eta} standing={etaPill[etaStanding(eta, record, now)].label} />
                </span>
                {onEta ? (
                  <button type="button" className={linkClass} onClick={() => onEta(id, eta)}>
                    重新登
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </Part>
      ) : etas.failed ? (
        <Part title="预计到达">
          <Unread retry={etas.retry} />
        </Part>
      ) : null}
      {pending.length ? (
        <Part title={`等定时间（${pending.length} 条）`}>
          <p className="text-idpxyz-breadcrumb">承运商报来了，还没定从何时起算，没有进下面的动态。</p>
          <ul className="space-y-2">
            {pending.map((trace) => (
              <li key={trace.fact} className="break-words">
                {trace.status}
                <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`${reporterOf(trace, names.who)}说的时间 ${formatInstant(trace.occurredAt)}`}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : traces.answer && traces.answer.kind !== 'outcome' ? (
        <Part title="承运商轨迹">
          <Unread retry={traces.retry} />
        </Part>
      ) : null}
      {steps.length ? (
        <Part title="一路走来">
          <ol aria-label="一路走来" className="space-y-3 border-l border-idpxyz-border pl-4">
            {steps.map((entry) => {
              const trace = traceOf(entry, reported);
              return (
                <li key={`${entry.source}|${entry.fact}`} className="relative break-words">
                  <span aria-hidden className="absolute -left-[1.3rem] top-1.5 h-2 w-2 rounded-full bg-idpxyz-accent" />
                  <When at={entry.occurredAt} />
                  <span className="text-idpxyz-textBright">{labelFor(stepCode(entry))}</span>
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{[trace ? `${reporterOf(trace, names.who)}：${trace.status}` : (sourceContextLabels[entry.source] ?? entry.source), statusNote(entry)].filter(Boolean).join(' · ')}</span>
                </li>
              );
            })}
          </ol>
          {corrected ? <p className="type-caption leading-5 text-idpxyz-breadcrumb">{`有 ${corrected} 条后来更正过，这里只列更正后的。`}</p> : null}
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: id },
          { label: '投影版本', value: record?.version },
          { label: '前身版本', value: record?.priorVersion },
          { label: '推导时刻', value: record ? formatInstant(record.derivedAt) : undefined },
          ...steps.map((entry) => ({ label: `${sourceContextLabels[entry.source] ?? entry.source}事实`, value: `${entry.kind} · ${entry.fact} @ ${entry.factVersion}` })),
        ])}
      />
    </Frame>
  );
}

// ── 承运商轨迹 ──

/** 一条轨迹没有自己的单条读口：按轨迹号搜，连同它那件货一起认。 */
const loadTrace = (fact: string) => listCarrierTraces(traceConditions('current', { q: fact, pageSize: 20 }));
export function TraceSheet({ id, names, onRule, onCorrect, onClose }: SheetProps & { id: string; onRule?: (parcel: string) => void; onCorrect?: (trace: CarrierTraceRecord) => void }) {
  const { answer, retry } = useAnswer(['operations', 'trace', id], () => loadTrace(id));
  const row = (answer?.kind === 'outcome' ? (answer.body.facts ?? []) : []).find((each) => each.fact === id);
  const numberOf = useParcelNumbers(row ? [row.object] : []);
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={MessageSquareText} id="承运商轨迹" answer={answer} retry={retry} gone="这条轨迹找不到了，可能更正过。" onClose={onClose} />;
  const open = waiting(row);
  const correctable = !!ownEventOf(row);
  const actions: SheetAction[] = [
    ...(onCorrect && correctable ? [{ label: '录错了，更正', title: '照单子重新录这一条，换掉现在的', run: () => onCorrect(row) }] : []),
    ...(onRule ? [{ label: open ? '定时间' : '改定时间', title: '定这条轨迹从何时起算', main: open, run: () => onRule(row.object) }] : []),
  ];
  return (
    <Frame icon={MessageSquareText} title={goodsTitle(row.object, numberOf)} intro={goodsIntro(row.object, numberOf, names)} actions={actions} onClose={onClose}>
      <p className="break-words type-value text-idpxyz-textBright">{row.status}</p>
      {open ? <Head pill={waitingPill}>定好从何时起算，才进物流动态</Head> : null}
      <Facts
        rows={[
          ['谁报的', reporterOf(row, names.who)],
          ['承运商单号', <span className="font-mono">{row.credential}</span>],
          ['承运商说的时间', formatInstant(row.occurredAt)],
          ['从何时起算', row.effectiveAt ? `${formatInstant(row.effectiveAt)}，${startWord(row)}` : ''],
          ['收到时间', formatInstant(row.receivedAt)],
          ['怎么收的', row.manualEntry ? `${who(row.manualEntry.enteredBy)}录的，照「${row.manualEntry.original}」` : '系统从承运商那边问来的'],
          ['来源', row.source],
        ]}
      />
      <p>
        <a className={linkClass} href={trackingHash({ open: row.object })}>
          看这件货一路走来
        </a>
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: row.object },
          { label: '轨迹号', value: row.fact },
          { label: '版本', value: row.version },
          { label: '接续的版本', value: row.supersedes },
          { label: '来源事件', value: row.sourceEvent },
          { label: '起算规则', value: row.effectiveRule ? `${row.effectiveRule}@${row.effectiveRuleVersion ?? ''}` : undefined },
          { label: '这一版怎么来的', value: row.origin },
        ])}
      />
    </Frame>
  );
}

// ── 预计到达 ──

const loadEta = (version: string) => listETAPredictions({ q: version, pageSize: 20 });
export function EtaSheet({ id, names, onEta, onClose }: SheetProps & { id: string; onEta?: (parcel: string, eta: ETAPredictionRecord) => void }) {
  const { answer, retry } = useAnswer(['visibility', 'eta', id], () => loadEta(id));
  const row = (answer?.kind === 'outcome' ? (answer.body.predictions ?? []) : []).find((each) => each.version === id);
  const numberOf = useParcelNumbers(row ? [row.parcel] : []);
  const projections = useProjections(row ? [row.parcel] : []);
  const who = useWho();
  if (!row) return <SheetWaiting {...waitingOn} icon={MapPinned} id="预计到达" answer={answer} retry={retry} gone="这一条换成新的了，回到表里看。" onClose={onClose} />;
  const standing = projections.of ? etaStanding(row, projections.of.get(row.parcel), Date.now()) : undefined;
  return (
    <Frame icon={MapPinned} title={goodsTitle(row.parcel, numberOf)} intro={goodsIntro(row.parcel, numberOf, names)} actions={onEta ? [{ label: '重新登', title: '时间变了，换成新的', main: standing === 'late', run: () => onEta(row.parcel, row) }] : []} onClose={onClose}>
      {standing ? <Head pill={etaPill[standing]} /> : null}
      <Facts
        rows={[
          ['预计几时到', windowOf(row.rangeFrom, row.rangeTo)],
          ['到哪一步', labelFor(row.milestone)],
          ['谁说的', etaSourceWord(row.source)],
          ['有多大把握', confidenceWords(row.confidence)],
          ['几时登的', formatInstant(row.predictedAt)],
          ['怎么来的', row.manualEntry ? `${who(row.manualEntry.enteredBy)}登的，照「${row.manualEntry.original}」` : '接口报来的'],
        ]}
      />
      <p className="text-idpxyz-breadcrumb">客户查件看不看得到，照展示规则来，不是登了就给看。</p>
      <p>
        <a className={linkClass} href={trackingHash({ open: row.parcel })}>
          看这件货一路走来
        </a>
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '包裹标识', value: row.parcel },
          { label: '版本', value: row.version },
          { label: '前身版本', value: row.priorVersion },
          { label: '推算模型', value: row.model },
          { label: '输入', value: row.inputs },
        ])}
      />
    </Frame>
  );
}

// ── 轨迹来源 ──

export function SourceSheet({ id, row, loading, names, onWaiting, onRule, onEndpoint, onClose }: SheetProps & { id: string; row?: TrackingSourceRecord; loading: boolean; /** 去看这一家等着的那几条。 */ onWaiting: (source: string) => void; onRule?: (row: TrackingSourceRecord) => void; onEndpoint?: (row: TrackingSourceRecord) => void }) {
  const actions: SheetAction[] =
    row && onRule && onEndpoint
      ? [
          { label: row.endpoint ? '改接口' : '接承运商接口', title: '接上以后系统自己去问，不用照单子录', run: () => onEndpoint(row) },
          { label: row.rule ? '改规则' : '登规则', title: '说清这一家给的时间怎么算', main: !row.rule, run: () => onRule(row) },
        ]
      : [];
  const { rule, endpoint } = row ?? {};
  const say = (text: ReactNode) => <p className="text-idpxyz-breadcrumb">{text}</p>;
  return (
    <Frame icon={Rss} title={id} intro="轨迹来源" actions={actions} onClose={onClose}>
      {!row ? (
        say(loading ? '正在读…' : '没有这个来源，或者这次没有读到。')
      ) : (
        <>
          <Facts
            rows={[
              ['最近收到', row.lastReceivedAt ? formatInstant(row.lastReceivedAt) : '还没收到过'],
              [
                '等定时间',
                row.pending ? (
                  <button type="button" className={linkClass + ' text-left'} onClick={() => onWaiting(row.source)}>
                    {`${row.pending} 条${row.oldestPendingAt ? `，最早的 ${formatInstant(row.oldestPendingAt)} 收到` : ''}`}
                  </button>
                ) : (
                  '没有'
                ),
              ],
            ]}
          />
          <Part title="从何时起算">
            {rule ? (
              <Facts
                rows={[
                  ['起算', ruleText(rule)],
                  ['它给的是', meaningText(rule)],
                  ['版本', rule.version],
                  ['几时登的', formatInstant(rule.recordedAt)],
                ]}
              />
            ) : (
              say('没有规则，这一家报来的一条条等人定。')
            )}
          </Part>
          <Part title="怎么收">
            {endpoint ? (
              <Facts
                rows={[
                  ['连接器', connectorText(endpoint)],
                  ['替哪家的单号去问', names.who(endpoint.assigner)],
                  ['一个单号问多久', `${secondsInWords(endpoint.pullWindowSeconds)}，从单号生效那天算起`],
                  ['一次问几个单号', String(endpoint.maxSubjectsPerBeat)],
                  ['一次最多等', `${endpoint.timeoutMs / 1000} 秒`],
                  ['几时登的', formatInstant(endpoint.registeredAt)],
                ]}
              />
            ) : (
              say('没有接它的接口，照承运商给的单子人工录入。')
            )}
          </Part>
          {endpoint ? (
            <TechnicalDetails
              rows={technicalRows([
                { label: '接口地址', value: endpoint.endpoint },
                { label: '凭据变量名', value: endpoint.credentialVar },
                { label: '修订', value: String(endpoint.revision) },
              ])}
            />
          ) : null}
        </>
      )}
    </Frame>
  );
}
