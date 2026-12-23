import { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { placeLabel } from '../network/place-names';
import { useNodeNames } from '../network/use-place-names';
import { usePartyNames } from '../settlement/party-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { parcelNoOf, shipmentDisplayNoOf } from '../shipment-request/ref-no';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listStalledObjects, listUndecidedRequests, type StalledObjectRecord, type UndecidedRequestEntry } from './api';
import { stalledHash, stalledTabOf, type StalledTab } from './stalled-address';
import { sinceText, stalledKindText, stalledObjectText, stalledObjectTurn, undecidedCause, undecidedTurn, type StalledTurn } from './stalled-work';

const info = moduleInfoById['stalled-work'];

/** 该谁处理：岗位在前，做什么在后，末尾是去办的那一页。 */
function TurnCell({ turn }: { turn: StalledTurn }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="type-body text-idpxyz-text">
        <span className="font-medium text-idpxyz-textBright">{turn.who}</span>：{turn.todo}
      </span>
      <a className="self-start type-caption text-idpxyz-accent underline-offset-2 hover:underline" href={turn.hash}>
        去「{turn.page}」
      </a>
    </div>
  );
}

function WaitCell({ since }: { since: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="whitespace-nowrap type-body text-idpxyz-text">{sinceText(since, Date.now())}</span>
      <span className="whitespace-nowrap type-caption text-idpxyz-textMuted">{formatInstant(since)} 起</span>
    </div>
  );
}

function ShipmentLink({ id, text }: { id: string; text: string }) {
  return (
    <a className="whitespace-nowrap font-mono type-body text-idpxyz-accent underline-offset-2 hover:underline" href={`#/shipment-request-inquiry/${encodeURIComponent(id)}`}>
      {text}
    </a>
  );
}

function UndecidedRequestsTab() {
  const parties = usePartyNames();
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', {}, listUndecidedRequests, 'listUndecidedRequests');
  const rows = answer?.kind === 'outcome' ? answer.body.entries : [];
  const columns: ListColumn<UndecidedRequestEntry>[] = [
    { id: 'shipment', header: '运单', className: 'w-[190px]', render: (row) => <ShipmentLink id={row.shipmentRequestId} text={shipmentDisplayNoOf(row)} /> },
    { id: 'customer', header: '客户', className: 'w-[160px]', render: (row) => parties.account(row.customerAccountId) ?? row.customerAccountId },
    { id: 'wait', header: '等了多久', className: 'w-[160px]', render: (row) => <WaitCell since={row.waitingSince} /> },
    { id: 'cause', header: '停在哪', render: (row) => undecidedCause(row) },
    { id: 'turn', header: '该谁处理', render: (row) => <TurnCell turn={undecidedTurn(row)} /> },
  ];
  return (
    <ListPageTemplate<UndecidedRequestEntry>
      title="久等不决的运单"
      description="提交超过一天、到现在还没有受理结果的运单，等得最久的在前。不论在等客户、等同事还是等配置都列在这里。"
      filterSummary={answer?.kind === 'outcome' ? `共 ${answer.body.page.total ?? rows.length} 票` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.shipmentRequestId}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /undecided-shipment-requests',
        emptyTitle: '没有久等不决的运单',
        emptyDescription: '提交超过一天的运单都已经有受理结果。',
        narrowed: pastFirstPage(pagination),
      })}
    />
  );
}

function StalledGoodsTab() {
  const [search, setSearch] = useState('');
  const conditions = { q: useSettledKeyword(search) };
  const parties = usePartyNames();
  const nodes = useNodeNames();
  const { answer, pagination, retry } = useCatalogueCursor('operations', conditions, listStalledObjects, 'listStalledObjects');
  const rows = answer?.kind === 'outcome' ? answer.body.objects : [];
  const numberOf = useParcelNumbers(rows.map((row) => row.object));
  const names = { party: (code: string) => parties.party(code) ?? code, place: (code: string) => placeLabel(nodes, code) };
  const columns: ListColumn<StalledObjectRecord>[] = [
    {
      id: 'object',
      header: '运单 / 包裹',
      className: 'w-[230px]',
      render: (row) => {
        const cell = numberOf(row.object);
        return (
          <div className="flex flex-col gap-0.5">
            {cell.shipmentRequestId ? <ShipmentLink id={cell.shipmentRequestId} text={cell.documentNumber ?? parcelNoOf(row.object)} /> : null}
            <span className="break-all font-mono type-caption text-idpxyz-textMuted">{parcelNoOf(row.object)}</span>
          </div>
        );
      },
    },
    { id: 'kind', header: '停法', className: 'w-[130px] whitespace-nowrap', render: (row) => stalledKindText[row.kind] ?? row.kind },
    { id: 'wait', header: '停了多久', className: 'w-[160px]', render: (row) => <WaitCell since={row.since} /> },
    { id: 'cause', header: '停在哪', render: (row) => stalledObjectText(row, names) },
    { id: 'turn', header: '该谁处理', render: (row) => <TurnCell turn={stalledObjectTurn(row, numberOf(row.object).shipmentRequestId)} /> },
  ];
  return (
    <ListPageTemplate<StalledObjectRecord>
      title="停在路上的货"
      description="交给承运商满三天没有任何动静的、派送时间过了还没签收的、末端接了货却没建起派送任务的，停得最久的在前。"
      search={{ value: search, onChange: setSearch, placeholder: '搜包裹号、运输段、派送任务、承运商编码…' }}
      filterSummary={answer?.kind === 'outcome' ? `共 ${answer.body.page.total ?? rows.length} 件` : undefined}
      columns={columns}
      rows={rows}
      rowKey={(row) => `${row.kind}/${row.task ?? row.segment ?? ''}/${row.object}`}
      emptyRowsNote="没有搜到停在路上的货"
      onClearFilters={() => setSearch('')}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /stalled-transport-objects',
        emptyTitle: '没有停在路上的货',
        emptyDescription: '在承运商手里的货都有新动静，派送也都在约好的时间里。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/** 停滞清单：没有人推、自己不会往前走的运单与货，写明停了多久、该谁处理。两签各读各的上下文，一边读不到不影响另一边。 */
export function StalledWorkPage() {
  const [tab, setTab] = useState<StalledTab>(() => stalledTabOf(window.location.hash));
  useEffect(() => {
    // 页还开着时从工作台再点进来：组件不重挂，跟着地址换签。
    const follow = () => {
      if (window.location.hash.startsWith('#/stalled-work')) setTab(stalledTabOf(window.location.hash));
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const place = (next: StalledTab) => {
    setTab(next);
    window.history.replaceState(window.history.state, '', stalledHash(window.location.hash, next));
  };
  return (
    <Tabs value={tab} onValueChange={(value: string) => place(value === 'goods' ? 'goods' : 'requests')} className="flex min-h-0 flex-1 flex-col">
      <TabsList className="shrink-0 px-4">
        <TabsTrigger value="requests">久等不决的运单</TabsTrigger>
        <TabsTrigger value="goods">停在路上的货</TabsTrigger>
      </TabsList>
      <TabsContent value="requests" className="flex min-h-0 flex-1 flex-col">
        <UndecidedRequestsTab />
      </TabsContent>
      <TabsContent value="goods" className="flex min-h-0 flex-1 flex-col">
        <StalledGoodsTab />
      </TabsContent>
    </Tabs>
  );
}
