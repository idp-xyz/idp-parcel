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
import { listReassessmentsNotJudged, type ReassessmentNotJudgedRecord } from './api';
import { notJudgedNeedsAction, notJudgedStep, reassessmentNotJudgedReasonLabels } from './reassessment-not-judged';
import { routeKeywordPlaceholders } from './presentation';
import { stateWordOf } from './route-plan-conditions';
import { useRouteRegisterList } from './use-route-register-list';

const info = moduleInfoById['route-plans'];

/**
 * 路线规划页「复核没判成」一册：控制触发到了（交接、重新称量）复核却没判成，之后也没有更晚的复核补上的那几次。逐次说停在哪一格、
 * 该去登什么；补登不会当场重判，下一次交接才复核。本册只读。按游标翻页（ADR-0144），原因胶囊下推成 reason。
 */
function reasonStatus(row: ReassessmentNotJudgedRecord): RowStatus {
  return { label: stateWordOf(reassessmentNotJudgedReasonLabels, row.reason), tone: notJudgedNeedsAction(row) ? 'warn' : 'muted' };
}

// 列上的停住时间就是读口的可排维 settledAt（ports.ReassessmentNotJudgedPages）。
const notJudgedSort = { key: 'settled-at', field: 'settledAt' };

export function ReassessmentsNotJudgedView({ header }: { header: RoutePlansHeader }) {
  const names = useCustomerNames();
  const list = useRouteRegisterList('reassessment-not-judged', listReassessmentsNotJudged, notJudgedSort);
  const notJudged = list.answer?.kind === 'outcome' ? list.answer.body.notJudged : [];
  const numberOf = useShipmentNumbers(notJudged.map((row) => row.shipmentRequestId), list.refreshes);
  const rows = notJudged.filter((row) => matchesSearch(list.refine, parcelPageOnlyCells(row, names, numberOf)));

  const columns: WorkbenchColumn<ReassessmentNotJudgedRecord>[] = [
    { key: 'parcel', header: parcelColumnHeader, render: parcelCell(numberOf) },
    { key: 'customer', header: '客户', render: (row) => customerText(row.customerAccountId, names) },
    { key: 'reason', header: '原因', render: (row) => <RowStatusPill status={reasonStatus(row)} /> },
    { key: 'todo', header: '要做什么', hideWhenDetailOpen: true, render: (row) => <span className="type-body">{notJudgedStep(row)}</span> },
    {
      key: 'settled-at',
      header: '停住时间',
      sortKey: 'settled-at',
      render: (row) => <span className="font-mono text-idpxyz-breadcrumb">{formatInstant(row.settledAt)}</span>,
    },
  ];

  return (
    <RouteWorkbench<ReassessmentNotJudgedRecord>
      {...header}
      extraFilters={<PageOnlySearch value={list.refine} onChange={list.setRefine} subject="运单号、客户名称" />}
      answered={list.answer?.kind === 'outcome'}
      noun="次"
      rows={rows}
      rowKey={(row) => row.correlationId}
      statusChips={list.statusChips}
      onClearFilters={list.clearFilters}
      rowAttention={notJudgedNeedsAction}
      searchCells={() => []}
      search={{ value: list.keyword, onChange: list.setKeyword, pushedDown: true }}
      searchPlaceholder={routeKeywordPlaceholders['reassessment-not-judged']}
      columns={columns}
      pushedSort={list.pushedSort}
      renderDetail={(row, close) => <NotJudgedDetail key={row.correlationId} row={row} names={names} numberOf={numberOf} onClose={close} />}
      onRefresh={list.refresh}
      pagination={list.pagination}
      viewState={catalogueViewState(list.answer, notJudged.length, list.refresh, {
        module: info,
        endpoint: 'GET /route-reassessments-not-judged',
        emptyTitle: '没有判不成的复核',
        emptyDescription: '运输途中每过一次交接系统都会复核路线；复核缺依据判不成、之后也没补上时，会停在这里，告诉你该登什么。',
        narrowed: list.narrowed,
      })}
    />
  );
}

/** 一次没判成的复核的右栏：停在哪一格、该做什么。 */
function NotJudgedDetail({
  row,
  names,
  numberOf,
  onClose,
}: {
  row: ReassessmentNotJudgedRecord;
  names: Parameters<typeof parcelSubtitle>[1];
  numberOf: ShipmentNumberOf;
  onClose: () => void;
}) {
  const [, explanation] = (reassessmentNotJudgedReasonLabels[row.reason] ?? row.reason).split('——');
  return (
    <RecordDetailPanel
      title={parcelTitle(row, numberOf)}
      status={reasonStatus(row)}
      subtitle={parcelSubtitle(row, names)}
      facts={[
        { label: '为什么没判成', value: explanation ?? row.reason },
        { label: '触发时间', value: formatInstant(row.triggerOccurredAt) },
        { label: '停住时间', value: formatInstant(row.settledAt) },
      ]}
      technical={techRows([
        ...shipmentTechnicalRows(row, numberOf),
        { label: '包裹标识', value: row.declaredParcelId },
        { label: '客户编码', value: row.customerAccountId },
        { label: '受理基线', value: row.acceptanceBaseline },
        { label: '服务目的', value: row.servicePurpose },
        { label: '复核关联', value: row.correlationId },
        { label: '原因码', value: row.reason },
        { label: '缺的依据', value: row.evidenceGap },
        { label: '再判条件', value: row.reassessCondition },
      ])}
      onClose={onClose}
    >
      <p>{notJudgedStep(row)}</p>
      <p className="text-idpxyz-breadcrumb">没判成时原来的路线照旧，系统没有动它。</p>
    </RecordDetailPanel>
  );
}
