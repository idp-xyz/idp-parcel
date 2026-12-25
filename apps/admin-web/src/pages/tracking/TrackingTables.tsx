import type { ReactNode } from 'react';
import { StatusPill } from '../../components/StatusPill';
import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { bookOf, Only, type BookProps } from '../operations/book';
import { parcelsNamed } from '../operations/handling-units';
import { Act, Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from '../operations/node-ops-parts';
import { Goods, windowOf } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { linkClass } from '../party/party-workspace-parts';
import { parcelNoOf } from '../shipment-request/ref-no';
import { waitedText } from '../shipment-request/shipment-tasks';
import { Numbered } from '../shipment-request/ShipmentTables';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { listTrackingProjections, type TrackingProjectionRecord } from '../visibility/api';
import { listETAPredictions, type ETAPredictionRecord } from '../visibility/eta-predictions';
import { labelFor } from '../../vocabulary/status';
import { trackingPage, type TrackingTask } from './tracking-address';
import { listCarrierTraces, type CarrierTraceRecord, type TrackingSourceRecord, type TrackingSourcesBody } from './tracking-registers';
import { arrived, connectorText, etaPill, etaSourceWord, etaStanding, latestStep, mainEta, meaningText, parcelLook, reporterOf, ruleText, sourcesFor, standingKinds, startKinds, startWord, traceLook, waiting, waitingPill } from './tracking-words';
import { useEtas, useProjections, useWaitingTraces } from './use-parcel-tracking';

// 物流动态页的几张表：包裹、承运商轨迹、预计到达、轨迹来源。点一行开右栏。

export interface TrackingTableProps extends BookProps {
  names: TransportNames;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
}
interface Kinds {
  kind: string;
  onKind: (kind: string) => void;
}
const useFound = ({ search, round }: Pick<TrackingTableProps, 'search' | 'round'>) => useParcelSearch(useSettledKeyword(search), round);
const unfound = (found: ReturnType<typeof useFound>, text: string) => (found.unread ? '运单号这次没有认成，刷新再搜' : text);
const { usePage, Book } = bookOf({ page: trackingPage, prefix: 'tracking', endpoint: 'GET /tracking-projections' });
export const trackingHints = {
  parcels: '搜运单号、包裹号…',
  facts: '搜运单号、承运商单号、承运商的说法…',
  etas: '搜运单号、包裹号…',
  sources: '搜来源、承运商…',
} as const;

const goodsMenu = (object: string, numberOf: NumberOf) => {
  const { documentNumber, shipmentRequestId } = numberOf(object);
  return { shipment: shipmentRequestId, copies: [...(documentNumber ? [{ label: '运单号', value: documentNumber }] : []), { label: '包裹号', value: parcelNoOf(object) }] };
};

// ── 包裹 ──

const Step = ({ code, note }: { code: string; note?: string }) => (
  <div className="min-w-[8rem] max-w-[18rem]">
    <StatusPill code={code} />
    {note ? <span className="mt-0.5 line-clamp-2 break-words type-caption leading-4 text-idpxyz-breadcrumb">{note}</span> : null}
  </div>
);
/** 预计几时到。到了的不用再看；过了最晚的时间还没到，如实提一句。 */
function EtaCell({ record, etas, now }: { record: TrackingProjectionRecord; etas: ReadonlyMap<string, ETAPredictionRecord[]> | null; now: number }) {
  const own = etas?.get(record.parcel) ?? [];
  const eta = mainEta(own);
  if (arrived(record) || !eta) return <Quiet>—</Quiet>;
  const late = etaStanding(eta, record, now) === 'late';
  const note = [eta.milestone === 'DELIVERED' ? '' : labelFor(eta.milestone), etaSourceWord(eta.source), late ? '过了没到' : '', own.length > 1 ? `另有 ${own.length - 1} 条` : ''].filter(Boolean).join(' · ');
  return <TwoLines first={<span className="whitespace-nowrap font-mono text-idpxyz-breadcrumb">{windowOf(eta.rangeFrom, eta.rangeTo)}</span>} second={note} />;
}
export function ParcelsTable({ kind, onKind, mayRule, onRule, names: _names, ...table }: TrackingTableProps & Kinds & { mayRule: boolean; onRule: (parcel: string) => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('tracking.sort.parcels', { key: 'at', dir: -1 });
  const found = useFound(table);
  const page = usePage('parcels', parcelLook(found, { kind, sort: sort.dir === 1 ? 'lastMovedAt' : '-lastMovedAt' }), listTrackingProjections, (body) => body.projections ?? [], 'visibility');
  const parcels = page.rows.map((row) => row.parcel);
  const numberOf = useParcelNumbers(parcels);
  const etas = useEtas(parcels);
  const traces = useWaitingTraces(parcels);
  const waitingOn = (parcel: string) => traces.of?.get(parcel)?.length ?? 0;
  const now = Date.now();
  const columns: WorkbenchColumn<TrackingProjectionRecord>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.parcel} numberOf={numberOf} /> },
    {
      key: 'step',
      header: '走到哪了',
      render: (row) => {
        const step = latestStep(row);
        return step ? <Step code={step.code} note={step.note} /> : <Quiet>还没有动静</Quiet>;
      },
    },
    {
      key: 'at',
      header: '最近动静',
      sortKey: 'at',
      minListWidth: 460,
      render: (row) => {
        const at = latestStep(row)?.at;
        return at ? <TwoLines first={<span className="whitespace-nowrap">{waitedText(at, now)}前</span>} second={<Moment at={at} />} /> : <Quiet>—</Quiet>;
      },
    },
    { key: 'eta', header: '预计到达', minListWidth: 760, render: (row) => <EtaCell record={row} etas={etas.of} now={now} /> },
    {
      key: 'next',
      header: '怎么办',
      width: '116px',
      render: (row) => {
        const count = waitingOn(row.parcel);
        if (!count) return null;
        const title = `承运商报来的 ${count} 条，还没定从何时起算`;
        return mayRule ? <Act label="定时间" title={title} run={() => onRule(row.parcel)} /> : <Quiet title={title}>等定时间</Quiet>;
      },
    },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={trackingHints.parcels}
      keyOf={(row) => row.parcel}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onKind('')}
      noMatch={unfound(found, '没有匹配的包裹')}
      empty={{ title: '还没有物流动态', text: '货收进网点、交给承运商，或者承运商报来轨迹，这里就看得到走到哪一步。' }}
      extra={<Only label="只看哪一种" all="全部包裹" options={standingKinds} value={kind} onChange={onKind} />}
      menuOf={(row) => ({ ...goodsMenu(row.parcel, numberOf), steps: mayRule && waitingOn(row.parcel) ? [{ label: '定时间', run: () => onRule(row.parcel) }] : [] })}
    />
  );
}

// ── 承运商轨迹 ──

export function TracesTable({ task, kind, onKind, source, onSource, sources, mayRule, onRule, onAll, onNew, names, ...table }: TrackingTableProps & Kinds & { task: TrackingTask | ''; source: string; onSource: (source: string) => void; sources: readonly string[]; mayRule: boolean; onRule: (row: CarrierTraceRecord) => void; onAll: () => void; onNew?: () => void }) {
  // 队里等得最久的在前；平时照承运商说的时间，新的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`tracking.sort.facts.${task || 'all'}`, { key: task ? 'received' : 'occurred', dir: task ? 1 : -1 });
  const found = useFound(table);
  const field = sort.key === 'received' ? 'receivedAt' : 'occurredAt';
  const page = usePage(`facts.${task || 'all'}`, traceLook(found, { task, kind, source, sort: sort.dir === 1 ? field : `-${field}` }), listCarrierTraces, (body) => body.facts ?? []);
  const numberOf = useParcelNumbers(page.rows.map((row) => row.object));
  const now = Date.now();
  const columns: WorkbenchColumn<CarrierTraceRecord>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.object} numberOf={numberOf} /> },
    { key: 'said', header: '承运商怎么说', render: (row) => <TwoLines first={<span className="line-clamp-2 min-w-[9rem] max-w-[20rem] text-idpxyz-textBright">{row.status}</span>} second={<span className="line-clamp-1">{reporterOf(row, names.who)}</span>} title={`${row.status}\n${reporterOf(row, names.who)}`} /> },
    { key: 'occurred', header: '承运商说的时间', sortKey: 'occurred', minListWidth: 460, render: (row) => <Moment at={row.occurredAt} /> },
    ...(task
      ? []
      : [{ key: 'start', header: '从何时起算', minListWidth: 700, hideWhenDetailOpen: true, render: (row: CarrierTraceRecord) => (waiting(row) || !row.effectiveAt ? <Standing pill={waitingPill} /> : <TwoLines first={<Moment at={row.effectiveAt} />} second={startWord(row)} />) }]),
    { key: 'received', header: task ? '等了' : '收到时间', sortKey: 'received', width: task ? '104px' : undefined, minListWidth: task ? undefined : 960, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.receivedAt} now={now} /> : <Moment at={row.receivedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => (!waiting(row) ? null : mayRule ? <Act label="定时间" title="定这条轨迹从何时起算，定了才进物流动态" run={() => onRule(row)} /> : <Quiet title="要有「轨迹时间确认」授予的同事来定">等定时间</Quiet>) },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={trackingHints.facts}
      keyOf={(row) => row.fact}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onKind(''), onSource(''))}
      narrowed={!!source}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的轨迹')}
      empty={
        task
          ? { title: '没有等定时间的', text: '承运商报来的轨迹都定好从何时起算了。', action: { label: '看全部承运商轨迹', onClick: onAll } }
          : { title: '还没有承运商轨迹', text: '接了承运商接口的系统自己去问；没有接口的，照承运商给的单子录进来。', ...(onNew ? { action: { label: '录轨迹', onClick: onNew } } : {}) }
      }
      extra={
        <>
          {task ? null : <Only label="只看哪一种" all="全部轨迹" options={startKinds} value={kind} onChange={onKind} />}
          {sources.length > 1 || source ? <Only label="哪一个来源" all="全部来源" options={[...new Set([...sources, ...(source ? [source] : [])])].map((value) => ({ value, label: value }))} value={source} onChange={onSource} /> : null}
        </>
      }
      menuOf={(row) => {
        const { copies, shipment } = goodsMenu(row.object, numberOf);
        return { shipment, copies: [...copies, { label: '承运商单号', value: row.credential }], steps: mayRule ? [{ label: waiting(row) ? '定时间' : '改定时间', run: () => onRule(row) }] : [] };
      }}
    />
  );
}

// ── 预计到达 ──

const etaLook = (found: ReturnType<typeof useFound>, oldest: boolean): CatalogueConditions => ({ ...(found.term ? { q: found.term } : {}), ...(oldest ? { sort: 'predictedAt' } : {}), filters: { parcel: parcelsNamed(found) } });
export function EtasTable({ onNew, onRenew, names: _names, ...table }: TrackingTableProps & { onNew?: () => void; onRenew?: (eta: ETAPredictionRecord) => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('tracking.sort.etas', { key: 'at', dir: -1 });
  const found = useFound(table);
  const page = usePage('etas', etaLook(found, sort.dir === 1), listETAPredictions, (body) => body.predictions ?? [], 'visibility');
  const parcels = page.rows.map((row) => row.parcel);
  const numberOf = useParcelNumbers(parcels);
  const projections = useProjections(parcels);
  const now = Date.now();
  const columns: WorkbenchColumn<ETAPredictionRecord>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.parcel} numberOf={numberOf} /> },
    { key: 'when', header: '预计几时到', render: (row) => <TwoLines first={<span className="whitespace-nowrap font-mono">{windowOf(row.rangeFrom, row.rangeTo)}</span>} second={labelFor(row.milestone)} /> },
    { key: 'standing', header: '现在怎样', minListWidth: 560, render: (row) => (projections.of ? <Standing pill={etaPill[etaStanding(row, projections.of.get(row.parcel), now)]} /> : <Quiet>—</Quiet>) },
    { key: 'who', header: '谁说的', minListWidth: 700, render: (row) => <TwoLines first={<span className="whitespace-nowrap">{etaSourceWord(row.source)}</span>} second={row.manualEntry ? '人登的' : '接口报来的'} /> },
    { key: 'at', header: '几时登的', sortKey: 'at', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => <Moment at={row.predictedAt} /> },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => (onRenew && etaStanding(row, projections.of?.get(row.parcel), now) === 'late' ? <Act label="重新登" title="过了最晚的时间还没到，问清楚以后换成新的" run={() => onRenew(row)} /> : null) },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={trackingHints.etas}
      keyOf={(row) => row.version}
      columns={columns}
      sort={sort}
      onSort={setSort}
      noMatch={unfound(found, '没有匹配的预计到达')}
      empty={{ title: '还没有登过预计到达', text: '承运商说了几时送到，或者自己估了一个，都可以登在这里。', ...(onNew ? { action: { label: '登预计到达', onClick: onNew } } : {}) }}
      menuOf={(row) => ({ ...goodsMenu(row.parcel, numberOf), steps: onRenew ? [{ label: '重新登', run: () => onRenew(row) }] : [] })}
    />
  );
}

// ── 轨迹来源 ──

export function SourcesTable({ answer, retry, mayWrite, onRule, onWaiting, names, search, ...table }: Omit<TrackingTableProps, 'round'> & { round?: number; answer: ApiResult<TrackingSourcesBody> | null; retry: () => void; mayWrite: boolean; onRule: (row: TrackingSourceRecord) => void; onWaiting: (source: string) => void }) {
  const all = answer?.kind === 'outcome' ? (answer.body.sources ?? []) : [];
  const rows = sourcesFor(all, search, names.who);
  const columns: WorkbenchColumn<TrackingSourceRecord>[] = [
    { key: 'source', header: '来源', render: (row) => <Numbered first={row.source} title={row.source} second={row.endpoint ? `${names.who(row.endpoint.assigner)}的单号` : undefined} /> },
    { key: 'rule', header: '从何时起算', render: (row) => (row.rule ? <TwoLines first={ruleText(row.rule)} second={`它给的是${meaningText(row.rule)} · ${row.rule.version}`} /> : <TwoLines first={<Quiet>没有规则</Quiet>} second="一条条等人定" />) },
    { key: 'how', header: '怎么收', minListWidth: 700, render: (row) => (row.endpoint ? connectorText(row.endpoint) : '人工录入') },
    {
      key: 'waiting',
      header: '等定时间',
      minListWidth: 460,
      render: (row): ReactNode =>
        row.pending ? (
          <button
            type="button"
            className={linkClass}
            title="看这几条"
            onClick={(event) => {
              event.stopPropagation();
              onWaiting(row.source);
            }}
          >
            {row.pending} 条
          </button>
        ) : (
          <Quiet>没有</Quiet>
        ),
    },
    { key: 'last', header: '最近收到', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => (row.lastReceivedAt ? <Moment at={row.lastReceivedAt} /> : <Quiet>还没收到过</Quiet>) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => (row.rule ? null : mayWrite ? <Act label="登规则" title="说清这一家给的时间怎么算，以后收到的就不用一条条定" run={() => onRule(row)} /> : null) },
  ];
  return (
    <Book<TrackingSourcesBody & { page: never }, TrackingSourceRecord>
      {...table}
      search={search}
      page={{ name: 'sources', conditions: search.trim() ? { q: search.trim() } : {}, answer, retry, rows }}
      hint={trackingHints.sources}
      keyOf={(row) => row.source}
      columns={columns}
      noMatch="没有匹配的来源"
      empty={{ title: '还没有轨迹来源', text: '录过一次承运商轨迹，或者接上承运商的接口，来源就会列在这里。' }}
      menuOf={(row) => ({ steps: mayWrite ? [{ label: row.rule ? '改规则' : '登规则', run: () => onRule(row) }] : [], copies: [{ label: '来源', value: row.source }] })}
    />
  );
}
