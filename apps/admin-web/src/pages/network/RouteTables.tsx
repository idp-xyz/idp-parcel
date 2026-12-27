import { useState, type MouseEvent, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { toggleWorkbenchSort, WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts, type WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { objectNouns } from '../../vocabulary/objects';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { filterSelectClass } from '../party/detail-primitives';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { parcelNoOf } from '../shipment-request/ref-no';
import { waitedText } from '../shipment-request/shipment-tasks';
import { blindNote, Customer, Numbered, RowMenu, useBackWhenEmptied } from '../shipment-request/ShipmentTables';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listInitialRouteTies, listParcelRouteStandings, listReassessmentsNotJudged, listRerouteSuggestions, listRouteReassessments, type ParcelRouteStanding } from './api';
import { routeSummaryOf } from './network-rows';
import { reassessmentNotJudgedReasonLabels } from './reassessment-not-judged';
import { routePage, type RouteTask } from './route-address';
import { conclusionPill, notJudgedWord, recheckNote, recheckPill, recordKeys } from './route-history';
import { blockersText, customersNamed, notFormedWord, registerKeyword, routeStep, standingConditions, standingNote, standingPill, type Pill, type RouteNames, type RouteStep } from './route-standing';

// 路线规划页的两张表：每件包裹现在走哪条路，和历次复核、改路、并列。都由服务端翻页；点哪一行开的都是那一件包裹的右栏。

/** 点中的那一行：历次几册里一件包裹有好几行，`record` 说是哪一次。 */
export interface RoutePicked {
  parcel: string;
  record?: string;
}
export interface RouteTableProps {
  search: string;
  onSearch: (search: string) => void;
  picked: RoutePicked | null;
  onPick: (picked: RoutePicked | null) => void;
  aside: boolean;
  /** 一个客户都没授给这个人：空着是看不见，不是没有。 */
  blind: boolean;
  names: RouteNames;
  onMenu: (event: MouseEvent, picked: RoutePicked, row: RouteMenuRow) => void;
}
export interface RouteMenuRow {
  shipment: string;
  number?: string;
  step?: { label: string; run: () => void };
}

const module = moduleInfoById[routePage];
export const routeSearchHint = '搜运单号、包裹号、客户…';

/** 检索词先认成包裹：人手里拿的是运单号，路线这边只记包裹标识。 */
function useFound(search: string) {
  const keyword = useSettledKeyword(search);
  const found = useParcelSearch(keyword);
  return { found, customers: useCustomerNames() };
}

/** 每件包裹现在走哪条路；点了「要办的事」只剩那一队，等得最久的在前。 */
export function ParcelsTable({ search, onSearch, picked, onPick, aside, blind, names, onMenu, task, may, head, onAct, onAll }: RouteTableProps & { task: RouteTask | ''; may: (decision: string) => boolean; head: (parts: WorkbenchHeadParts, extra: ReactNode) => ReactNode; onAct: (act: NonNullable<RouteStep['act']>, row: ParcelRouteStanding) => void; onAll: () => void }) {
  const [reason, setReason] = useState('');
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`routes.sort.${task || 'all'}`, { key: 'judged-at', dir: task ? 1 : -1 });
  const { found, customers } = useFound(search);
  const matched = customersNamed(customers, found.term);
  const conditions = standingConditions(found, matched, { task, reason, sort: task ? (sort.dir === 1 ? 'waitingSince' : '-waitingSince') : sort.dir === 1 ? 'judgedAt' : undefined });
  const { answer, pagination, retry } = useCatalogueCursor('network', conditions, listParcelRouteStandings, `routes.${task || 'all'}`);
  const rows = answer?.kind === 'outcome' ? answer.body.standings : [];
  useBackWhenEmptied(rows.length, pagination);
  const numberOf = useParcelNumbers(rows.map((row) => row.declaredParcelId));
  const now = Date.now();
  const reasons = (answer?.kind === 'outcome' ? (answer.body.facets?.notFormedReason ?? []) : []).filter(({ value, count }) => count > 0 || value === reason);
  const extra =
    task === 'unrouted' && (reasons.length > 1 || reason) ? (
      <span role="group" aria-label="缺的是什么" className="bp-seg type-body">
        <button type="button" aria-pressed={!reason} onClick={() => setReason('')}>
          全部
        </button>
        {reasons.map(({ value, count }) => (
          <button key={value} type="button" aria-pressed={reason === value} onClick={() => setReason(reason === value ? '' : value)}>
            {notFormedWord(value)} {count}
          </button>
        ))}
      </span>
    ) : null;
  const keyOf = (row: ParcelRouteStanding) => `${row.declaredParcelId}/${row.acceptanceBaseline}`;
  const cancelled = (row: ParcelRouteStanding) => numberOf(row.declaredParcelId).cancelled;
  // 取消了的不用再替它定：定了系统会照着备运输。
  const stepOf = (row: ParcelRouteStanding) => (cancelled(row) ? null : routeStep(row, may));
  const columns: WorkbenchColumn<ParcelRouteStanding>[] = [
    { key: 'parcel', header: objectNouns.shipmentNumber, render: (row) => <ParcelNumbered parcel={row.declaredParcelId} numberOf={numberOf} /> },
    { key: 'customer', header: objectNouns.customer, minListWidth: 800, render: (row) => <Customer row={row} names={customers} /> },
    {
      key: 'route',
      header: '走哪条路',
      minListWidth: 560,
      render: (row) => {
        const text = routeSummaryOf(row.plan?.legs, names.place);
        const gone = row.plan && row.standing !== 'PLAN_IN_FORCE' && row.standing !== 'CONCLUDED';
        return (
          <span className={`line-clamp-2 min-w-[11rem] max-w-[34rem] break-words ${gone ? 'text-idpxyz-breadcrumb' : ''}`} title={text}>
            {text ? (gone ? `原来走 ${text}` : text) : '—'}
          </span>
        );
      },
    },
    {
      key: 'standing',
      header: '现在怎样',
      render: (row) => (
        <Standing pill={standingPill(row)} note={cancelled(row) ? '这一件取消了' : standingNote(row, names)} />
      ),
    },
    {
      key: 'judged-at',
      header: task ? '等了' : '首次定路线',
      sortKey: 'judged-at',
      width: task ? '104px' : undefined,
      minListWidth: 460,
      hideWhenDetailOpen: !task,
      render: (row) => (task ? <Since at={row.waitingSince} now={now} /> : <Moment at={row.judgedAt} />),
    },
    {
      key: 'next',
      header: '怎么办',
      width: '112px',
      render: (row) => {
        const step = stepOf(row);
        if (!step) return null;
        const act = step.act;
        return act ? <Act label={step.label} title={step.title} run={() => onAct(act, row)} /> : <Quiet title={step.title}>{step.label}</Quiet>;
      },
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => keyOf(each) === key);
        if (!row) return;
        const step = stepOf(row);
        const act = step?.act;
        onMenu(event, { parcel: row.declaredParcelId }, { shipment: row.shipmentRequestId, number: numberOf(row.declaredParcelId).documentNumber, ...(step && act && act !== 'see' ? { step: { label: step.label, run: () => onAct(act, row) } } : {}) });
      }}
    >
      <WorkbenchPageTemplate<ParcelRouteStanding>
        title={module.title}
        viewStateKey={`routes.${task || 'all'}`}
        savedModuleId={routePage}
        head={(parts) => head(parts, extra)}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: routeSearchHint }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={keyOf}
        aside={aside}
        selectedKey={rows.filter((row) => row.declaredParcelId === picked?.parcel).map(keyOf)[0] ?? null}
        onSelect={(key) => {
          const row = rows.find((each) => keyOf(each) === key);
          onPick(row ? { parcel: row.declaredParcelId } : null);
        }}
        sort={sort}
        onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
        renderDetail={() => null}
        noMatchText={task ? '这一队里没有匹配的' : '没有匹配的包裹'}
        onClearFilters={() => {
          onSearch('');
          setReason('');
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /route-parcel-standings',
          emptyTitle: task ? '这一队没有了' : '还没有定过路线',
          emptyDescription: task ? '要人动手的都办完了；定好的在全部包裹里。' : '运单受理以后，系统替每件包裹定路线，定好的都在这里。',
          emptyAction: task ? { label: '看全部包裹', onClick: onAll } : undefined,
          ...(blind ? blindNote : {}),
          narrowed: catalogueConditionsNarrow({ ...conditions, filters: { ...conditions.filters, standing: [] } }) || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

// ── 历次 ──

export const historyBooks = [
  { id: 'rechecks', label: '复核' },
  { id: 'unjudged', label: '没判成的' },
  { id: 'reroutes', label: '改路建议' },
  { id: 'ties', label: '一样便宜过的' },
] as const;
export type HistoryBook = (typeof historyBooks)[number]['id'];

interface HistoryRow {
  key: string;
  parcel: string;
  shipment: string;
  customer: string;
  at: string;
  pill: Pill;
  text: string;
}
interface HistoryBody {
  rows: HistoryRow[];
  page: CataloguePage;
}
type Ids = { declaredParcelId: string; shipmentRequestId: string; customerAccountId: string };
const idsOf = (row: Ids) => ({ parcel: row.declaredParcelId, shipment: row.shipmentRequestId, customer: row.customerAccountId });
/** 各册答回来的行摊成一样的几格；网点与线路的叫法还没读回来，留到画的时候说。 */
const rowsBy =
  <Body extends { page: CataloguePage }>(list: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body) => (Omit<HistoryRow, 'text'> & { say: (names: RouteNames) => string })[]) =>
  async (conditions: CatalogueConditions, after: string | null): Promise<ApiResult<{ rows: (Omit<HistoryRow, 'text'> & { say: (names: RouteNames) => string })[]; page: CataloguePage }>> => {
    const answer = await list(conditions, after);
    return answer.kind === 'outcome' ? { ...answer, body: { rows: rowsOf(answer.body), page: answer.body.page } } : answer;
  };
const suggestionPills: Readonly<Record<string, Pill>> = { PENDING: { label: '等人改', tone: 'warn' }, DECIDED: { label: '改过了', tone: 'good' }, SUPERSEDED: { label: '后来重新比过', tone: 'muted' } };
const tiePills: Readonly<Record<string, Pill>> = { PENDING: { label: '等人定', tone: 'warn' }, DECIDED: { label: '定了一条', tone: 'good' }, FORMED_OTHERWISE: { label: '后来分出了高低', tone: 'muted' } };
const known = (pills: Readonly<Record<string, Pill>>, code: string): Pill => pills[code] ?? { label: code, tone: 'muted' };
const words = (pills: Readonly<Record<string, Pill>>) => Object.entries(pills).map(([value, { label }]) => ({ value, label }));

const books = {
  rechecks: {
    what: '为什么',
    empty: { title: '还没有复核过', text: '货每过一次交接，系统就看一次原来的路还能不能走，看过的记在这里。' },
    dimension: 'conclusion',
    options: ['STILL_APPLICABLE', 'PLAN_LAPSED', 'REROUTED', 'FIRST_PLAN_FORMED'].map((value) => ({ value, label: conclusionPill(value).label })),
    load: rowsBy(listRouteReassessments, (body) => body.reassessments.map((row) => ({ ...idsOf(row), key: recordKeys.recheck(row.correlationId), at: row.reassessedAt, pill: recheckPill(row), say: (names) => recheckNote(row, names) }))),
  },
  unjudged: {
    what: '缺什么',
    empty: { title: '没有没判成的', text: '货过了交接而系统没能复核路线的，记在这里；后来判成了，就不在这里了。' },
    dimension: 'reason',
    options: Object.keys(reassessmentNotJudgedReasonLabels).map((value) => ({ value, label: notJudgedWord(value) })),
    load: rowsBy(listReassessmentsNotJudged, (body) => body.notJudged.map((row) => ({ ...idsOf(row), key: recordKeys.missed(row.correlationId), at: row.settledAt, pill: { label: notJudgedWord(row.reason), tone: 'warn' }, say: () => (reassessmentNotJudgedReasonLabels[row.reason] ?? '').split('——')[1] ?? '' }))),
  },
  reroutes: {
    what: '怎么改的',
    empty: { title: '还没有要人改路的', text: '有路能走、系统又不能自己定时，记在这里。' },
    dimension: 'state',
    options: words(suggestionPills),
    load: rowsBy(listRerouteSuggestions, (body) => body.suggestions.map((row) => ({ ...idsOf(row), key: recordKeys.reroute(row.correlationId), at: row.suggestedAt, pill: known(suggestionPills, row.state), say: (names) => (row.decision ? `${row.reviewedPlan ? '改走' : '定了走'} ${names.line(row.decision.candidate)}` : `系统没自己改：${blockersText(row.blockers)}`) }))),
  },
  ties: {
    what: '走了哪条',
    empty: { title: '还没有比出过一样便宜的', text: '几条线路一样便宜、由人定过的，也记在这里。' },
    dimension: 'state',
    options: words(tiePills),
    load: rowsBy(listInitialRouteTies, (body) => body.ties.map((row) => ({ ...idsOf(row), key: recordKeys.tie(row), at: row.settledAt, pill: known(tiePills, row.state), say: (names) => (row.decision ? names.line(row.decision.candidate) : `${row.tied.length} 条一样便宜`) }))),
  },
} satisfies Record<HistoryBook, unknown>;

export function HistoryTable({ search, onSearch, picked, onPick, aside, blind, names, onMenu, book, head }: RouteTableProps & { book: HistoryBook; head: (parts: WorkbenchHeadParts, extra: ReactNode) => ReactNode }) {
  const { what, empty, dimension, options, load } = books[book];
  const [state, setState] = useTabViewState(`routes.history.${book}`, '', false);
  const { found, customers } = useFound(search);
  const conditions: CatalogueConditions = { q: registerKeyword(found), filters: { [dimension]: state ? [state] : [] } };
  const { answer, pagination, retry } = useCatalogueCursor('network', conditions, load, `routes.history.${book}`);
  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];
  useBackWhenEmptied(rows.length, pagination);
  const numberOf = useParcelNumbers(rows.map((row) => row.parcel));
  type Row = (typeof rows)[number];
  const columns: WorkbenchColumn<Row>[] = [
    { key: 'parcel', header: objectNouns.shipmentNumber, render: (row) => <ParcelNumbered parcel={row.parcel} numberOf={numberOf} /> },
    { key: 'customer', header: objectNouns.customer, minListWidth: 800, render: (row) => <Customer row={{ customerAccountId: row.customer }} names={customers} /> },
    { key: 'result', header: book === 'unjudged' ? '为什么没判成' : '结果', render: (row) => <Standing pill={row.pill} /> },
    {
      key: 'what',
      header: what,
      minListWidth: 620,
      render: (row) => {
        const text = row.say(names);
        return (
          <span className="line-clamp-2 min-w-[11rem] max-w-[36rem] break-words" title={text}>
            {text || '—'}
          </span>
        );
      },
    },
    { key: 'at', header: '什么时候', minListWidth: 420, render: (row) => <Moment at={row.at} /> },
  ];
  const extra = (
    <select aria-label="只看哪一种" className={filterSelectClass} value={state} onChange={(event) => setState(event.target.value)}>
      <option value="">全部结果</option>
      {options.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
  const pickedOf = (row: Row): RoutePicked => ({ parcel: row.parcel, record: row.key });
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.key === key);
        if (row) onMenu(event, pickedOf(row), { shipment: row.shipment, number: numberOf(row.parcel).documentNumber });
      }}
    >
      <WorkbenchPageTemplate<Row>
        title={module.title}
        viewStateKey={`routes.history.${book}`}
        savedModuleId={routePage}
        head={(parts) => head(parts, extra)}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: routeSearchHint }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.key}
        aside={aside}
        selectedKey={picked?.record ?? null}
        onSelect={(key) => {
          const row = rows.find((each) => each.key === key);
          onPick(row ? pickedOf(row) : null);
        }}
        renderDetail={() => null}
        noMatchText="没有匹配的"
        onClearFilters={() => {
          onSearch('');
          setState('');
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /route-plans',
          emptyTitle: empty.title,
          emptyDescription: empty.text,
          ...(blind ? blindNote : {}),
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

// ── 几格 ──

function ParcelNumbered({ parcel, numberOf }: { parcel: string; numberOf: ReturnType<typeof useParcelNumbers> }) {
  const { documentNumber, note } = numberOf(parcel);
  const own = parcelNoOf(parcel);
  return <Numbered first={documentNumber ?? own} title={[parcel, note].filter(Boolean).join('\n')} second={documentNumber ? <>包裹 <span className="font-mono">{own}</span></> : note || undefined} />;
}
const Standing = ({ pill, note }: { pill: Pill; note?: string }) => (
  <div className="min-w-[8rem] max-w-[18rem]">
    <StatusPill label={pill.label} tone={pill.tone} />
    {note ? (
      <span className="mt-0.5 line-clamp-2 break-words type-caption leading-4 text-idpxyz-breadcrumb" title={note}>
        {note}
      </span>
    ) : null}
  </div>
);
const Moment = ({ at }: { at: string }) => (
  <time className="whitespace-nowrap font-mono text-idpxyz-breadcrumb" dateTime={at} title={at}>
    {formatInstant(at)}
  </time>
);
const Since = ({ at, now }: { at: string; now: number }) => (
  <time className="whitespace-nowrap" dateTime={at} title={formatInstant(at)}>
    {waitedText(at, now)}
  </time>
);
const Quiet = ({ children, title }: { children: ReactNode; title?: string }) => (
  <span className="text-idpxyz-breadcrumb" title={title}>
    {children}
  </span>
);
const Act = ({ label, title, run }: { label: string; title: string; run: () => void }) => (
  <Button
    type="button"
    size="sm"
    variant="outline"
    className="whitespace-nowrap text-idpxyz-text"
    title={title}
    onClick={(event) => {
      event.stopPropagation();
      run();
    }}
  >
    {label}
  </Button>
);
