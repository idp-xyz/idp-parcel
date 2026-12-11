import { moduleInfoById } from '../../navigation';
import type { WorkbenchColumn } from '../../templates';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useShipmentNumbers } from '../shipment-request/use-shipment-numbers';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { PageOnlySearch } from '../visibility/page-only';
import { matchesSearch } from '../party/list-order';
import { RecordDetailPanel, RouteWorkbench, techRows, type RowStatus } from './route-workbench';
import {
  customerText,
  parcelCell,
  parcelColumnHeader,
  parcelPageOnlyCells,
  parcelSubtitle,
  parcelTitle,
  shipmentTechnicalRows,
  type RoutePlansHeader,
  type ShipmentNumberOf,
} from './route-plan-cells';
import { listInitialRoutesNotFormed, type InitialRouteNotFormedRecord } from './api';
import { initialRouteNotFormedReasonLabels, notFormedGuidanceOf } from './initial-route-not-formed';
import { routeKeywordPlaceholders } from './presentation';
import { stateWordOf } from './route-plan-conditions';
import { useRouteRegisterList } from './use-route-register-list';

const info = moduleInfoById['route-plans'];

/**
 * 路线规划页「没定出路线」一册：受理之后至今没定出初始路由的包裹（并列另在成本并列那一册）。逐件说停在哪一格、该去哪一页登什么；
 * 登记推得动的那几格登好之后系统按受理那一拍原样再判一次，定出路线的就不再列在这里。本册只读，不摆决定。
 *
 * 按游标翻页（ADR-0144）：检索框下推成 `q`，原因胶囊下推成 reason，停住时间一列的先后下推成 settledAt——它是读口的排序维（最近
 * 一次停住的时刻，再判一次仍停住会前移）。
 */
function reasonStatus(row: InitialRouteNotFormedRecord): RowStatus {
  return { label: stateWordOf(initialRouteNotFormedReasonLabels, row.reason), tone: row.reason === 'COST_SOURCE_NOT_CONFIGURED' ? 'bad' : 'warn' };
}

const notFormedKey = (row: InitialRouteNotFormedRecord) =>
  `${row.shipmentRequestId}/${row.acceptanceBaseline}/${row.declaredParcelId}/${row.servicePurpose}`;

// 列上的停住时间就是读口的可排维 settledAt（ports.InitialRouteNotFormedPages）。
const notFormedSort = { key: 'settled-at', field: 'settledAt' };

export function InitialRoutesNotFormedView({ header }: { header: RoutePlansHeader }) {
  const names = useCustomerNames();
  const list = useRouteRegisterList('initial-route-not-formed', listInitialRoutesNotFormed, notFormedSort);
  const notFormed = list.answer?.kind === 'outcome' ? list.answer.body.notFormed : [];
  const numberOf = useShipmentNumbers(notFormed.map((row) => row.shipmentRequestId), list.refreshes);
  const rows = notFormed.filter((row) => matchesSearch(list.refine, parcelPageOnlyCells(row, names, numberOf)));

  const columns: WorkbenchColumn<InitialRouteNotFormedRecord>[] = [
    { key: 'parcel', header: parcelColumnHeader, render: parcelCell(numberOf) },
    { key: 'customer', header: '客户', render: (row) => customerText(row.customerAccountId, names) },
    { key: 'reason', header: '原因', render: (row) => <RowStatusPill status={reasonStatus(row)} /> },
    {
      key: 'todo',
      header: '要做什么',
      hideWhenDetailOpen: true,
      render: (row) => <span className="type-body">{notFormedGuidanceOf(row).steps[0]}</span>,
    },
    {
      key: 'settled-at',
      header: '停住时间',
      sortKey: 'settled-at',
      render: (row) => <span className="font-mono text-idpxyz-breadcrumb">{formatInstant(row.settledAt)}</span>,
    },
  ];

  return (
    <RouteWorkbench<InitialRouteNotFormedRecord>
      {...header}
      extraFilters={<PageOnlySearch value={list.refine} onChange={list.setRefine} subject="运单号、客户名称" />}
      answered={list.answer?.kind === 'outcome'}
      noun="件"
      rows={rows}
      rowKey={notFormedKey}
      statusChips={list.statusChips}
      onClearFilters={list.clearFilters}
      rowAttention={() => true}
      searchCells={() => []}
      search={{ value: list.keyword, onChange: list.setKeyword, pushedDown: true }}
      searchPlaceholder={routeKeywordPlaceholders['initial-route-not-formed']}
      columns={columns}
      pushedSort={list.pushedSort}
      renderDetail={(row, close) => <NotFormedDetail key={notFormedKey(row)} row={row} names={names} numberOf={numberOf} onClose={close} />}
      onRefresh={list.refresh}
      pagination={list.pagination}
      viewState={catalogueViewState(list.answer, notFormed.length, list.refresh, {
        module: info,
        endpoint: 'GET /route-initial-routes-not-formed',
        emptyTitle: '没有定不出路线的包裹',
        emptyDescription: '运单受理后定不出路线（网络、服务区域、价格表或汇率还没登齐）时，会停在这里，告诉你该去哪一页登什么。',
        narrowed: list.narrowed,
      })}
    />
  );
}

/** 一件没定出路线的包裹的右栏：停在哪一格、逐条该做什么、登好之后会不会自动再判。 */
function NotFormedDetail({
  row,
  names,
  numberOf,
  onClose,
}: {
  row: InitialRouteNotFormedRecord;
  names: Parameters<typeof parcelSubtitle>[1];
  numberOf: ShipmentNumberOf;
  onClose: () => void;
}) {
  const guidance = notFormedGuidanceOf(row);
  const [, explanation] = (initialRouteNotFormedReasonLabels[row.reason] ?? row.reason).split('——');
  return (
    <RecordDetailPanel
      title={parcelTitle(row, numberOf)}
      status={reasonStatus(row)}
      subtitle={parcelSubtitle(row, names)}
      facts={[
        { label: '为什么没定出路线', value: explanation ?? row.reason },
        { label: '停住时间', value: formatInstant(row.settledAt) },
        { label: '受理时间', value: formatInstant(row.acceptedAt) },
      ]}
      technical={techRows([
        ...shipmentTechnicalRows(row, numberOf),
        { label: '包裹标识', value: row.declaredParcelId },
        { label: '客户编码', value: row.customerAccountId },
        { label: '受理基线', value: row.acceptanceBaseline },
        { label: '服务目的', value: row.servicePurpose },
        { label: '原因码', value: row.reason },
        ...(row.pendingCosts ?? []).map((pending, index) => ({
          label: `缺口 ${index + 1}`,
          value: [pending.candidate, `段 ${pending.ordinal}`, pending.cause, pending.plan, ...(pending.issues ?? [])].filter(Boolean).join(' · '),
        })),
      ])}
      onClose={onClose}
    >
      <p>要做的事：</p>
      <ul className="ml-4 list-disc space-y-0.5">
        {guidance.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ul>
      <p className="text-idpxyz-breadcrumb">
        {guidance.redrivenByRegistration
          ? '登好之后系统会按受理时的资料自动再定一次路线，定出来的就不再列在这里。'
          : '登记数据不会让它自动再定路线。'}
      </p>
    </RecordDetailPanel>
  );
}
