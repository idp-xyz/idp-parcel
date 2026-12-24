import { useEffect, type MouseEvent, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { toggleWorkbenchSort, WorkbenchPageTemplate, type ListCursorPaginationProps, type WorkbenchColumn, type WorkbenchHeadParts, type WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { objectNouns } from '../../vocabulary/objects';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { pastFirstPage } from './cursor-pager';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listShipmentRequestViews, type ShipmentRequestSummary } from './api';
import { parcelNoOf, shipmentDisplayNoOf } from './ref-no';
import { parcelsAsked, shipmentQueues } from './shipment-queues';
import { customerDisplayOf, defaultShipmentSort, shipmentListConditions, shipmentNoMatchNote, type CustomerNameIndex, type ShipmentStateFilter } from './shipment-request-list';
import { shipmentPage, type ShipmentTask } from './shipment-address';
import { awaitsSystem, dutyActions, dutyKey, dutyRequest, dutyParcel, dutyShipment, dutySince, dutyText, dutyTrace, dutyWaitsFor, mayTake, taskWords, waitedText, waitingWord, type Duty, type DutyAction } from './shipment-tasks';
import { ShipmentStandingPill } from './ShipmentStandingPill';
import { useCustomerNames } from './use-customer-names';
import { useDutyNames } from './use-duty-names';
import { useParcelNumbers } from './use-parcel-numbers';
import { useParcelSearch } from './use-parcel-search';
import { useShipmentSteps } from './use-shipment-steps';

// 运单页的两张表：全部运单，和点了「要办的事」以后那一队。都由服务端翻页；一行点开的是同一个右栏。

/** 点中的那一行：说得出是哪一票的开它的详情，说不出的（集运单元）只看这件事本身。 */
export interface Picked {
  key: string;
  shipment: string | null;
  duty?: Duty;
}
export interface TableProps {
  search: string;
  onSearch: (search: string) => void;
  picked: Picked | null;
  onPick: (picked: Picked | null) => void;
  aside: boolean;
  /** 一个客户都没授给这个人：空着是看不见，不是没有。 */
  blind: boolean;
  head: (parts: WorkbenchHeadParts) => ReactNode;
  onMenu: (event: MouseEvent, picked: Picked, row: ShipmentRequestSummary | null) => void;
}

const module = moduleInfoById[shipmentPage];

/** 运单号在上，下面一行小字。栏窄了截断，不折行：长的客户单号会把别的列挤成一个字宽。 */
export const Numbered = ({ first, second, title }: { first: string; second?: ReactNode; title?: string }) => (
  <div className="min-w-[9rem]">
    <div className="w-0 min-w-full">
      {/* 主题的强调色落在画布与选中行上对比不够，标识取链接色。 */}
      <div className="truncate font-mono font-medium text-[color:var(--ds-text-link-hover)]" title={first}>
        {first}
      </div>
      {second ? (
        <div className="truncate type-body text-idpxyz-breadcrumb" title={title}>
          {second}
        </div>
      ) : null}
    </div>
  </div>
);
export const Customer = ({ row, names }: { row: { customerAccountId: string }; names: CustomerNameIndex }) => {
  const customer = customerDisplayOf(row, names);
  return customer.isCode ? (
    <span className="whitespace-nowrap font-mono text-idpxyz-text" title="参与方册上还没有这个账户的名称，显示的是账户编码">
      {customer.text}
    </span>
  ) : (
    <span className="whitespace-nowrap text-idpxyz-textBright">{customer.text}</span>
  );
};

export const blindNote = { emptyTitle: '你还看不到哪家客户的运单', emptyDescription: '请管理员在「操作者与授予」的「数据可见范围」里加上你管的客户。', emptyAction: undefined };

/** 把后面一页办空了就退回前一页：停在空页上，看着像整队都没有了。 */
export function useBackWhenEmptied(count: number, pagination: ListCursorPaginationProps | undefined) {
  const emptied = count === 0 && pastFirstPage(pagination);
  useEffect(() => {
    if (emptied) pagination?.onPrevious();
  }, [emptied]);
}

/** 右键落在哪一行：表是模板画的，从行上的标识认。 */
export function RowMenu({ onRow, children }: { onRow: (event: MouseEvent, key: string) => void; children: ReactNode }) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onContextMenu={(event) => {
        const key = event.target instanceof Element ? event.target.closest<HTMLElement>('tr[data-row-key]')?.dataset.rowKey : undefined;
        if (key) onRow(event, key);
      }}
    >
      {children}
    </div>
  );
}

export function AllShipments({ search, onSearch, picked, onPick, aside, head, onMenu, state, onState, create, blind }: TableProps & { state: ShipmentStateFilter; onState: (state: ShipmentStateFilter) => void; create?: { label: string; onClick: () => void } }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('ShipmentRequestListPage.sort', defaultShipmentSort);
  const conditions = shipmentListConditions(useSettledKeyword(search), state, sort);
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', conditions, listShipmentRequestViews, 'listShipmentRequestViews');
  const names = useCustomerNames();
  const rows = answer?.kind === 'outcome' ? answer.body.requests : [];
  useBackWhenEmptied(rows.length, pagination);
  const steps = useShipmentSteps(rows);
  const now = Date.now();
  const under = (row: ShipmentRequestSummary) => {
    const waiting = waitingWord(row);
    return waiting ? `${waiting} ${waitedText(row.waitingSince ?? '', now)}`.trim() : (steps.get(row.shipmentRequestId) ?? '');
  };
  const columns: WorkbenchColumn<ShipmentRequestSummary>[] = [
    {
      key: 'shipment-id',
      header: objectNouns.shipmentNumber,
      render: (row) => (
        <Numbered
          first={shipmentDisplayNoOf(row)}
          title={row.sourceRequestKey}
          second={
            <>
              {objectNouns.customerReference} <span className="font-mono">{row.sourceRequestKey}</span>
            </>
          }
        />
      ),
    },
    { key: 'customer', header: objectNouns.customer, minListWidth: 640, render: (row) => <Customer row={row} names={names} /> },
    { key: 'parcel-count', header: objectNouns.parcelCount, right: true, width: '72px', minListWidth: 440, render: (row) => <span className="font-mono">{row.declaredParcelCount}</span> },
    {
      key: 'state',
      header: '到哪一步',
      render: (row) => (
        <>
          <ShipmentStandingPill row={row} />
          {under(row) ? <span className="mt-0.5 block whitespace-nowrap type-caption leading-4 text-idpxyz-breadcrumb">{under(row)}</span> : null}
        </>
      ),
    },
    {
      key: 'submitted-at',
      header: objectNouns.submittedAt,
      sortKey: 'submitted-at',
      hideWhenDetailOpen: true,
      render: (row) => (
        <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.submittedAt} title={row.submittedAt}>
          {formatInstant(row.submittedAt)}
        </time>
      ),
    },
  ];
  const pickedOf = (row: ShipmentRequestSummary): Picked => ({ key: row.shipmentRequestId, shipment: row.shipmentRequestId });
  return (
    <RowMenu
      onRow={(event, key) => {
        const row = rows.find((each) => each.shipmentRequestId === key);
        if (row) onMenu(event, pickedOf(row), row);
      }}
    >
      <WorkbenchPageTemplate<ShipmentRequestSummary>
        title={module.title}
        viewStateKey="ShipmentRequestListPage"
        head={head}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: searchHint() }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.shipmentRequestId}
        aside={aside}
        selectedKey={picked?.shipment ?? null}
        onSelect={(key) => {
          const row = rows.find((each) => each.shipmentRequestId === key);
          onPick(row ? pickedOf(row) : null);
        }}
        sort={sort}
        onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
        renderDetail={() => null}
        noMatchText={shipmentNoMatchNote}
        onClearFilters={() => {
          onSearch('');
          onState('ALL');
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: 'GET /shipment-request-views',
          emptyTitle: '还没有运单',
          emptyDescription: '客户下单或工作人员代录后，运单会显示在这里。',
          emptyAction: create,
          ...(blind ? blindNote : {}),
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}

export const searchHint = (task: ShipmentTask | '' = '') => (task === 'goods' ? '搜运单号、包裹号、承运商编码…' : task === 'release' ? '搜运单号、客户账户…' : '搜运单号、客户单号、包裹号…');

export function TaskShipments({ task, search, onSearch, picked, onPick, aside, head, onMenu, onTake, may, onAll, blind }: TableProps & { task: ShipmentTask; onTake: (picked: Picked, action: DutyAction) => void; may: (decision: string) => boolean; onAll: () => void }) {
  const queue = shipmentQueues[task];
  const keyword = useSettledKeyword(search);
  // 停在路上那本册只认包裹：输的是运单号时先认出是哪几件，照这几件找。
  const matched = useParcelSearch(task === 'goods' ? keyword : '');
  const parcels = (matched.term === keyword && matched.parcels) || [];
  const conditions = parcels.length > 1 ? parcelsAsked(parcels) : { q: parcels[0] ?? keyword };
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', conditions, queue.load, `ShipmentTasks.${task}`);
  const names = useCustomerNames();
  const operators = useOperatorNames();
  const dutyNames = useDutyNames();
  const asked = answer?.kind === 'outcome' ? queue.dutiesOf(answer.body) : [];
  // 停在路上那本册不说是哪一票，旧后端的几队也不说：照包裹号认回来。
  const numbers = useParcelNumbers(asked.flatMap((duty) => (dutyParcel(duty) && !dutyShipment(duty).shipmentRequestId ? [dutyParcel(duty)] : [])));
  const shipmentOf = (duty: Duty) => {
    const own = dutyShipment(duty);
    return own.shipmentRequestId ? own : { ...own, ...(({ shipmentRequestId, documentNumber }) => ({ shipmentRequestId, documentNumber }))(numbers(dutyParcel(duty))) };
  };
  const rows = asked.map((duty) => (duty.kind === 'goods' ? { ...duty, shipment: shipmentOf(duty) } : duty));
  useBackWhenEmptied(rows.length, pagination);
  const now = Date.now();
  const pickedOf = (duty: Duty): Picked => ({ key: dutyKey(duty), shipment: shipmentOf(duty).shipmentRequestId ?? null, duty });
  const columns: WorkbenchColumn<Duty>[] = [
    {
      key: 'shipment-id',
      header: objectNouns.shipmentNumber,
      render: (duty) => {
        const shipment = shipmentOf(duty);
        const parcel = dutyParcel(duty);
        const reference = 'sourceRequestKey' in duty.row ? duty.row.sourceRequestKey : '';
        return (
          <Numbered
            first={shipment.shipmentRequestId ? shipmentDisplayNoOf({ ...shipment, shipmentRequestId: shipment.shipmentRequestId }) : parcelNoOf(parcel)}
            title={parcel || reference}
            second={parcel ? (shipment.shipmentRequestId ? <>包裹 <span className="font-mono">{parcelNoOf(parcel)}</span></> : '认不出是哪一票') : reference ? <>{objectNouns.customerReference} <span className="font-mono">{reference}</span></> : undefined}
          />
        );
      },
    },
    ...(task === 'goods'
      ? []
      : [
          {
            key: 'customer',
            header: objectNouns.customer,
            minListWidth: 760,
            render: (duty: Duty) => {
              const { customerAccountId } = shipmentOf(duty);
              return customerAccountId ? <Customer row={{ customerAccountId }} names={names} /> : <span className="text-idpxyz-breadcrumb">—</span>;
            },
          },
        ]),
    {
      key: 'since',
      header: '等了',
      width: '112px',
      minListWidth: 420,
      render: (duty) => (
        <time className="whitespace-nowrap" dateTime={dutySince(duty)} title={formatInstant(dutySince(duty))}>
          {waitedText(dutySince(duty), now)}
        </time>
      ),
    },
    {
      key: 'cause',
      header: '停在哪',
      minListWidth: 520,
      render: (duty) => {
        const text = dutyText(duty, dutyNames);
        const trace = dutyTrace(duty, operators);
        return (
          <div className="min-w-[12rem] max-w-[36rem]" title={[text, trace].filter(Boolean).join('\n')}>
            <span className="line-clamp-2 break-words">{text}</span>
            {trace ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{trace}</span> : null}
          </div>
        );
      },
    },
    {
      key: 'next',
      header: '怎么办',
      width: '128px',
      render: (duty) => {
        if (awaitsSystem(duty)) return <span className="text-idpxyz-breadcrumb" title={dutyText(duty, dutyNames)}>等系统判断</span>;
        const [action] = dutyActions(duty).filter((each) => mayTake(duty, each, may));
        if (!action) return dutyActions(duty).length ? <span className="text-idpxyz-breadcrumb" title={dutyWaitsFor(duty)}>等同事办</span> : <span className="text-idpxyz-breadcrumb" title={dutyWaitsFor(duty)}>等登记</span>;
        return (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="whitespace-nowrap text-idpxyz-text"
            title={action.title}
            onClick={(event) => {
              event.stopPropagation();
              onTake(pickedOf(duty), action);
            }}
          >
            {action.label}
          </Button>
        );
      },
    },
  ];
  return (
    <RowMenu
      onRow={(event, key) => {
        const duty = rows.find((each) => dutyKey(each) === key);
        if (duty) onMenu(event, pickedOf(duty), dutyRequest(duty));
      }}
    >
      <WorkbenchPageTemplate<Duty>
        title={module.title}
        viewStateKey={`ShipmentTasks.${task}`}
        savedModuleId={shipmentPage}
        head={head}
        onRefresh={retry}
        refreshing={answer === null}
        search={{ value: search, onChange: onSearch, placeholder: searchHint(task) }}
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={dutyKey}
        aside={aside}
        selectedKey={picked?.key ?? null}
        onSelect={(key) => {
          const duty = rows.find((each) => dutyKey(each) === key);
          onPick(duty ? pickedOf(duty) : null);
        }}
        renderDetail={() => null}
        noMatchText="这一队里没有匹配的"
        onClearFilters={() => onSearch('')}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module,
          endpoint: taskWords[task].endpoint,
          emptyTitle: taskWords[task].none,
          emptyDescription: '办完的在全部运单里看得到。',
          emptyAction: { label: '看全部运单', onClick: onAll },
          ...(blind ? blindNote : {}),
          narrowed: keyword.trim() !== '' || pastFirstPage(pagination),
        })}
      />
    </RowMenu>
  );
}
