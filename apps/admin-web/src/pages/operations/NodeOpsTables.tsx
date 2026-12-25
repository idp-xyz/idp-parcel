import { type MouseEvent, type ReactNode } from 'react';
import { moduleInfoById } from '../../navigation';
import { toggleWorkbenchSort, WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts, type WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { objectNouns } from '../../vocabulary/objects';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { deliveryHandoverConfirmationDecision, manualMeasurementDecision } from '../operator-grants';
import { filterSelectClass } from '../party/detail-primitives';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { blindNote, Numbered, RowMenu, useBackWhenEmptied } from '../shipment-request/ShipmentTables';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listDeliveryHandoverNotes, listDeliveryPreAdvices, type DeliveryHandoverNoteRecord, type DeliveryPreAdviceRecord } from './delivery-scope-api';
import { headOf, lateWeighing, listHandlingUnits, markOf, serviceNote, sizeText, unitConditions, unitPill, unitStep, weightPill, weightText, whereText, whyUnknown, type HandlingUnit, type UnitAct } from './handling-units';
import { nodeOpsPage, type UnitTask } from './node-ops-address';
import { Act, Moment, Quiet, Since, Standing, TwoLines, UnitNumbered, type NumberOf } from './node-ops-parts';
import { adviceConditions, advicePill, bagPhases, bagPill, noteConditions, notePill, openClaims, namesOfAccounts, partyTerm } from './node-ops-queues';
import { listNodeOperationsRecords, nodeOperationsConditions, type ActualMeasurementRecord, type ConsolidationUnitRecord } from './records-api';
import { usePartyNames, useUnitsByTag, type NodeOpsNames } from './use-node-ops-names';

// 网点作业页的几张表：收到的货、送货单与预报、集包、称重记录。都由服务端翻页，点一行开右栏。

export interface NodeOpsTableProps {
  search: string;
  onSearch: (search: string) => void;
  picked: string | null;
  onPick: (picked: string | null) => void;
  aside: boolean;
  /** 一个客户都没授给这个人：空着是看不见，不是没有。 */
  blind: boolean;
  names: NodeOpsNames;
  may: (decision: string) => boolean;
  head: (parts: WorkbenchHeadParts, extra: ReactNode) => ReactNode;
  onMenu: (event: MouseEvent, row: NodeOpsMenuRow) => void;
}
export interface NodeOpsMenuRow {
  id: string;
  shipment?: string;
  copies: { label: string; value: string }[];
  steps: { label: string; run: () => void }[];
}

const module = moduleInfoById[nodeOpsPage];
export const searchHints = {
  units: '搜运单号、货上的号、内部标签…',
  notes: '搜送货单号、送货的单位…',
  advices: '搜预报单号…',
  bags: '搜袋子编号、封条号…',
  weights: '搜内部标签、袋子编号、谁称的…',
} as const;

/** 一张表翻到的这一页。 */
function usePage<Body extends { page: CataloguePage }, Row>(name: string, conditions: CatalogueConditions, load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body) => readonly Row[]) {
  const { answer, pagination, retry } = useCatalogueCursor('operations', conditions, load, `node-ops.${name}`);
  const rows = answer?.kind === 'outcome' ? [...rowsOf(answer.body)] : [];
  useBackWhenEmptied(rows.length, pagination);
  return { name, conditions, answer, pagination, retry, rows };
}
/** 几张表一样的那些：翻页、排序、右键、空着时说什么。 */
function Book<Body extends { page: CataloguePage }, Row>({
  page: { name, conditions, answer, pagination, retry, rows },
  hint,
  keyOf,
  columns,
  menuOf,
  empty,
  extra,
  noMatch,
  sort,
  onSort,
  onClear,
  narrowed,
  queue,
  search,
  onSearch,
  picked,
  onPick,
  aside,
  blind,
  head,
  onMenu,
}: Omit<NodeOpsTableProps, 'names' | 'may'> & {
  page: Pick<ReturnType<typeof usePage<Body, Row>>, 'name' | 'conditions' | 'answer' | 'pagination' | 'retry' | 'rows'>;
  hint: string;
  keyOf: (row: Row) => string;
  columns: WorkbenchColumn<Row>[];
  menuOf: (row: Row) => Omit<NodeOpsMenuRow, 'id'>;
  empty: { title: string; text: string; action?: { label: string; onClick: () => void } };
  extra?: ReactNode;
  noMatch: string;
  sort?: WorkbenchSort;
  onSort?: (sort: WorkbenchSort) => void;
  onClear?: () => void;
  /** 除了条件本身，还有别的把这张表圈小了（顶上选了网点）。 */
  narrowed?: boolean;
  /** 看的是等人办的一队：队本身不算筛选，空了就是办完了。 */
  queue?: boolean;
}) {
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => keyOf(each) === key);
        if (row) onMenu(event, { id: key, ...menuOf(row) });
      }}
    >
      <WorkbenchPageTemplate<Row>
        title={module.title}
        viewStateKey={`node-ops.${name}`}
        savedModuleId={nodeOpsPage}
        head={(parts) => head(parts, extra)}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: hint }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={keyOf}
        aside={aside}
        selectedKey={rows.some((row) => keyOf(row) === picked) ? picked : null}
        onSelect={onPick}
        sort={sort}
        onSort={sort && onSort ? (key) => onSort(toggleWorkbenchSort(sort, key)) : undefined}
        renderDetail={() => null}
        noMatchText={noMatch}
        onClearFilters={() => {
          onSearch('');
          onClear?.();
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /node-operations-records',
          emptyTitle: empty.title,
          emptyDescription: empty.text,
          emptyAction: empty.action,
          ...(blind ? blindNote : {}),
          narrowed: narrowed || (queue ? !!search : catalogueConditionsNarrow(conditions)) || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

// ── 收到的货 ──

/** 收到的每件货；点了「要办的事」只剩那一队，等得最久的在前。 */
export function UnitsTable({ task, node, onAct, onAll, onAllNodes, names, may, ...table }: NodeOpsTableProps & { task: UnitTask | ''; node: string; onAct: (act: UnitAct, unit: HandlingUnit) => void; onAll: () => void; onAllNodes: () => void }) {
  const [here, setHere] = useTabViewState('node-ops.units.here', false, false);
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`node-ops.sort.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useParcelSearch(useSettledKeyword(table.search));
  const conditions = unitConditions(found, { task, node, here: here && !task, sort: task ? (sort.dir === 1 ? 'waitingSince' : '-waitingSince') : sort.dir === 1 ? 'receivedAt' : undefined });
  const page = usePage(`units.${task || 'all'}`, conditions, listHandlingUnits, (body) => body.units);
  const numberOf = useParcelNumbers(page.rows.flatMap((row) => row.parcel ?? []));
  const now = Date.now();
  const columns: WorkbenchColumn<HandlingUnit>[] = [
    { key: 'unit', header: '哪件货', render: (row) => <UnitNumbered unit={row} numberOf={numberOf} /> },
    {
      key: 'customer',
      header: objectNouns.customer,
      minListWidth: 860,
      render: (row) => {
        const customer = row.parcel ? numberOf(row.parcel).customerAccountId : undefined;
        return customer ? <span className="whitespace-nowrap text-idpxyz-textBright">{names.customer(customer)}</span> : <Quiet>—</Quiet>;
      },
    },
    ...(node ? [] : [{ key: 'node', header: '网点', minListWidth: 940, render: (row: HandlingUnit) => <span className="whitespace-nowrap">{names.place(row.control.node)}</span> }]),
    { key: 'standing', header: '认出来没有', render: (row) => <Standing pill={unitPill(row)} note={whyUnknown(row) || serviceNote(row)} /> },
    {
      key: 'weight',
      header: '重量尺寸',
      minListWidth: 620,
      render: ({ measurement }) =>
        measurement ? (
          <TwoLines first={<span className="whitespace-nowrap font-mono">{weightText(measurement)}</span>} second={<span className="whitespace-nowrap font-mono">{sizeText(measurement)}</span>} />
        ) : (
          <Quiet>还没有</Quiet>
        ),
    },
    ...(task ? [] : [{ key: 'where', header: '现在在哪', minListWidth: 740, render: (row: HandlingUnit) => <Quiet>{whereText(row)}</Quiet> }]),
    { key: 'at', header: task ? '等了' : '收货时间', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: 460, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.waitingSince} now={now} /> : <Moment at={row.receivedAt} />) },
    {
      key: 'next',
      header: '怎么办',
      width: '116px',
      render: (row) => {
        const step = unitStep(row, may);
        if (!step) return null;
        const act = step.act;
        return act ? <Act label={step.label} title={step.title} run={() => onAct(act, row)} /> : <Quiet title={step.title}>{step.label}</Quiet>;
      },
    },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={searchHints.units}
      keyOf={(row) => row.unit}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => {
        setHere(false);
        onAllNodes();
      }}
      narrowed={!!node || (here && !task)}
      queue={!!task}
      noMatch={task ? '这一队里没有匹配的' : '没有匹配的货'}
      empty={
        task
          ? { title: '这一队没有了', text: '要人动手的都办完了；收到的货都在全部里。', action: { label: '看全部收到的货', onClick: onAll } }
          : { title: '还没有收到过货', text: '货送到网点、扫了或者登了收货，就记在这里。' }
      }
      extra={
        task ? null : (
          <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap type-body text-idpxyz-text">
            <input type="checkbox" checked={here} onChange={() => setHere(!here)} />
            只看还在网点的
          </label>
        )
      }
      menuOf={(row) => {
        const step = unitStep(row, may);
        const act = step?.act;
        const cell = row.parcel ? numberOf(row.parcel) : undefined;
        const mark = markOf(headOf(row));
        return {
          shipment: cell?.shipmentRequestId,
          steps: step && act ? [{ label: step.label, run: () => onAct(act, row) }] : [],
          copies: [...(cell?.documentNumber ? [{ label: '运单号', value: cell.documentNumber }] : []), ...(mark ? [{ label: '货上的号', value: mark }] : []), { label: '内部标签', value: row.unit }],
        };
      }}
    />
  );
}

// ── 送货单 ──

/** 送货单（交接单）：一车货开一张，写着替哪几家客户送。没确认的先开的在前。 */
export function NotesTable({ awaiting, node, onConfirm, onAll, onAllNodes, names, may, ...table }: NodeOpsTableProps & { awaiting: boolean; node: string; onConfirm: (note: DeliveryHandoverNoteRecord) => void; onAll: () => void; onAllNodes: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`node-ops.sort.notes.${awaiting ? 'confirm' : 'all'}`, { key: 'at', dir: awaiting ? 1 : -1 });
  const parties = usePartyNames();
  const conditions = noteConditions(partyTerm(useSettledKeyword(table.search), parties), { awaiting, node, sort: sort.dir === 1 ? 'openedAt' : undefined });
  const page = usePage(`notes.${awaiting ? 'confirm' : 'all'}`, conditions, listDeliveryHandoverNotes, (body) => body.handoverNotes);
  const now = Date.now();
  const mayConfirm = may(deliveryHandoverConfirmationDecision);
  const columns: WorkbenchColumn<DeliveryHandoverNoteRecord>[] = [
    { key: 'note', header: '送货单', render: (row) => <Numbered first={row.documentNumber ?? row.noteId} title={row.noteId} second={row.closed ? '收完了' : '还在收'} /> },
    { key: 'from', header: '谁送来的', minListWidth: 640, render: (row) => <span className="line-clamp-2 max-w-[16rem] break-words">{parties.get(row.deliveringParty) ?? row.deliveringParty}</span> },
    ...(node ? [] : [{ key: 'node', header: '网点', minListWidth: 860, render: (row: DeliveryHandoverNoteRecord) => <span className="whitespace-nowrap">{names.place(row.node)}</span> }]),
    { key: 'claims', header: '替谁送的', render: (row) => <Standing pill={notePill(row)} note={[...namesOfAccounts(row.claims.map(({ customerAccount }) => customerAccount), names.customer).values()].join('、')} /> },
    { key: 'count', header: '几件', minListWidth: 520, render: (row) => <span className="font-mono">{row.memberCount}</span> },
    { key: 'at', header: awaiting ? '等了' : '开单时间', sortKey: 'at', width: awaiting ? '104px' : undefined, minListWidth: 460, hideWhenDetailOpen: !awaiting, render: (row) => (awaiting ? <Since at={row.openedAt} now={now} /> : <Moment at={row.openedAt} />) },
    {
      key: 'next',
      header: '怎么办',
      width: '104px',
      render: (row) =>
        !openClaims(row).length ? null : mayConfirm ? <Act label="去确认" title="确认这一车货是替这几家客户送的" run={() => onConfirm(row)} /> : <Quiet title="要有「送站交接确认」授予的同事来确认">等同事确认</Quiet>,
    },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={searchHints.notes}
      keyOf={(row) => row.noteId}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={onAllNodes}
      narrowed={!!node}
      queue={awaiting}
      noMatch="没有匹配的送货单"
      empty={
        awaiting
          ? { title: '没有等着确认的', text: '每张送货单是替谁送的都有结论了。', action: { label: '看全部送货单', onClick: onAll } }
          : { title: '还没有送货单', text: '送货的单位到网点交货，用作业终端开一张，写明替哪几家客户送，就记在这里。' }
      }
      menuOf={(row) => ({
        steps: openClaims(row).length && mayConfirm ? [{ label: '去确认', run: () => onConfirm(row) }] : [],
        copies: [{ label: '送货单号', value: row.documentNumber ?? row.noteId }],
      })}
    />
  );
}

/** 客户报的送货预报：哪天、送到哪个网点、哪几件。 */
export function AdvicesTable({ node, onAllNodes, names, may: _may, ...table }: NodeOpsTableProps & { node: string; onAllNodes: () => void }) {
  const conditions = adviceConditions(useSettledKeyword(table.search), node);
  const page = usePage('advices', conditions, listDeliveryPreAdvices, (body) => body.preAdvices);
  const parties = usePartyNames();
  const now = Date.now();
  const columns: WorkbenchColumn<DeliveryPreAdviceRecord>[] = [
    { key: 'advice', header: '预报', render: (row) => <Numbered first={row.documentNumber ?? row.preAdviceId} title={row.preAdviceId} /> },
    { key: 'customer', header: objectNouns.customer, render: (row) => <span className="whitespace-nowrap text-idpxyz-textBright">{names.customer(row.customerAccount)}</span> },
    ...(node ? [] : [{ key: 'node', header: '送到哪个网点', minListWidth: 760, render: (row: DeliveryPreAdviceRecord) => <span className="whitespace-nowrap">{names.place(row.node)}</span> }]),
    { key: 'count', header: '几件', minListWidth: 520, render: (row) => <span className="font-mono">{row.customerParcelNumbers.length}</span> },
    { key: 'party', header: '谁来送', minListWidth: 860, render: (row) => (row.deliveringParty ? <span className="line-clamp-2 max-w-[14rem] break-words">{parties.get(row.deliveringParty) ?? row.deliveringParty}</span> : <Quiet>没说</Quiet>) },
    { key: 'at', header: '预计什么时候到', minListWidth: 460, render: (row) => <Moment at={row.expectedArrivalAt} /> },
    { key: 'standing', header: '还算不算数', render: (row) => <Standing pill={advicePill(row, now)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={searchHints.advices}
      keyOf={(row) => row.preAdviceId}
      columns={columns}
      onClear={onAllNodes}
      narrowed={!!node}
      noMatch="没有匹配的预报"
      empty={{ title: '还没有送货预报', text: '客户把哪天送哪几件报过来，就记在这里；收货时照着它认客户自己编的号。' }}
      menuOf={(row) => ({ steps: [], copies: [{ label: '预报单号', value: row.documentNumber ?? row.preAdviceId }] })}
    />
  );
}

// ── 集包 ──

export function BagsTable({ names: _names, may, onWeigh, ...table }: NodeOpsTableProps & { onWeigh: (bag: ConsolidationUnitRecord) => void }) {
  const [phase, setPhase] = useTabViewState('node-ops.bags.phase', '', false);
  const keyword = useSettledKeyword(table.search);
  const conditions = nodeOperationsConditions('consolidation-unit', { ...(keyword ? { q: keyword } : {}), filters: { phase: phase ? [phase] : [] } });
  const page = usePage('bags', conditions, loadBags, (body) => body.units);
  const mayWeigh = may(manualMeasurementDecision);
  const columns: WorkbenchColumn<ConsolidationUnitRecord>[] = [
    { key: 'bag', header: '袋子', render: (row) => <Numbered first={row.unitId} second={row.asset ? `用的 ${row.asset}` : undefined} /> },
    { key: 'phase', header: '装好没有', render: (row) => <Standing pill={bagPill(row)} /> },
    { key: 'count', header: '里面几件', render: (row) => <span className="font-mono">{row.memberCount}</span> },
    { key: 'seal', header: '封条', minListWidth: 560, render: (row) => (row.latestSeal ? <TwoLines first={<span className="font-mono">{row.latestSeal}</span>} second={row.sealCount > 1 ? `封过 ${row.sealCount} 次` : undefined} /> : <Quiet>没封过</Quiet>) },
    { key: 'sealed-at', header: '封好的时间', minListWidth: 700, hideWhenDetailOpen: true, render: (row) => (row.latestSealedAt ? <Moment at={row.latestSealedAt} /> : <Quiet>—</Quiet>) },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={searchHints.bags}
      keyOf={(row) => row.unitId}
      columns={columns}
      onClear={() => setPhase('')}
      noMatch="没有匹配的袋子"
      empty={{ title: '还没有集过包', text: '作业终端开袋、装货、封好以后，记在这里。' }}
      extra={<Only label="只看哪一种" all="全部袋子" options={bagPhases} value={phase} onChange={setPhase} />}
      menuOf={(row) => ({ steps: mayWeigh ? [{ label: row.phase === 'CLOSED' ? lateWeighing.label : '称重', run: () => onWeigh(row) }] : [], copies: [{ label: '袋子编号', value: row.unitId }] })}
    />
  );
}
const loadBags = (conditions: CatalogueConditions, after: string | null) => listNodeOperationsRecords(nodeOperationsConditions('consolidation-unit', conditions), after);

// ── 称重记录 ──

export function WeightsTable({ names, may, onVoid, ...table }: NodeOpsTableProps & { onVoid: (measurement: ActualMeasurementRecord) => void }) {
  const [voided, setVoided] = useTabViewState('node-ops.weights.voided', '', false);
  const keyword = useSettledKeyword(table.search);
  const conditions = nodeOperationsConditions('measurement', { ...(keyword ? { q: keyword } : {}), filters: { voided: voided ? [voided] : [] } });
  const page = usePage('weights', conditions, loadWeights, (body) => body.measurements);
  const units = useUnitsByTag(page.rows.filter((row) => row.objectKind === 'HANDLING_UNIT').map((row) => row.objectId));
  const numberOf = useParcelNumbers(page.rows.flatMap((row) => units.get(row.objectId)?.parcel ?? []));
  const mayVoid = may(manualMeasurementDecision);
  const columns: WorkbenchColumn<ActualMeasurementRecord>[] = [
    { key: 'object', header: '称的是什么', render: (row) => <Weighed row={row} unit={units.get(row.objectId)} numberOf={numberOf} /> },
    {
      key: 'customer',
      header: objectNouns.customer,
      minListWidth: 860,
      render: (row) => {
        const parcel = units.get(row.objectId)?.parcel;
        const customer = parcel ? numberOf(parcel).customerAccountId : undefined;
        return customer ? <span className="whitespace-nowrap text-idpxyz-textBright">{names.customer(customer)}</span> : <Quiet>—</Quiet>;
      },
    },
    { key: 'weight', header: '毛重', render: (row) => <span className={`whitespace-nowrap font-mono ${row.voided ? 'line-through opacity-70' : ''}`}>{weightText(row)}</span> },
    { key: 'size', header: '长×宽×高', minListWidth: 620, render: (row) => <span className={`whitespace-nowrap font-mono ${row.voided ? 'line-through opacity-70' : ''}`}>{sizeText(row)}</span> },
    { key: 'who', header: '谁在哪称的', minListWidth: 760, render: (row) => <TwoLines first={row.performedBy} second={names.place(row.location)} /> },
    { key: 'at', header: '什么时候称的', minListWidth: 480, hideWhenDetailOpen: true, render: (row) => <Moment at={row.occurredAt} /> },
    { key: 'standing', header: '还作数吗', render: (row) => <Standing pill={weightPill(row)} note={row.voiding?.reason} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={searchHints.weights}
      keyOf={(row) => row.sourceId}
      columns={columns}
      onClear={() => setVoided('')}
      noMatch="没有匹配的称重记录"
      empty={{ title: '还没有称过', text: '称重机、量方机报来的和手工登的，都记在这里。' }}
      extra={
        <Only
          label="只看哪一种"
          all="全部记录"
          options={[
            { value: 'false', label: '还作数的' },
            { value: 'true', label: '作废了的' },
          ]}
          value={voided}
          onChange={setVoided}
        />
      }
      menuOf={(row) => ({
        shipment: shipmentOf(units.get(row.objectId), numberOf),
        steps: !row.voided && mayVoid ? [{ label: '作废这一次', run: () => onVoid(row) }] : [],
        copies: [{ label: row.objectKind === 'HANDLING_UNIT' ? '内部标签' : '袋子编号', value: row.objectId }],
      })}
    />
  );
}
const loadWeights = (conditions: CatalogueConditions, after: string | null) => listNodeOperationsRecords(nodeOperationsConditions('measurement', conditions), after);
const shipmentOf = (unit: HandlingUnit | undefined, numberOf: NumberOf) => (unit?.parcel ? numberOf(unit.parcel).shipmentRequestId : undefined);

const Weighed = ({ row, unit, numberOf }: { row: ActualMeasurementRecord; unit?: HandlingUnit; numberOf: NumberOf }) =>
  unit ? <UnitNumbered unit={unit} numberOf={numberOf} /> : <Numbered first={row.objectId} second={row.objectKind === 'HANDLING_UNIT' ? '内部标签' : '袋子'} />;
const Only = ({ label, all, options, value, onChange }: { label: string; all: string; options: readonly { value: string; label: string }[]; value: string; onChange: (value: string) => void }) => (
  <select aria-label={label} className={filterSelectClass} value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">{all}</option>
    {options.map((option) => (
      <option key={option.value} value={option.value}>
        {option.label}
      </option>
    ))}
  </select>
);
