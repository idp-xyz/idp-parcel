import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { moduleInfoById } from '../../navigation';
import { RegistrationRefreshScope } from '../../components/registration';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { manualTrace } from '../../vocabulary/provenance';
import { labelFor } from '../../vocabulary/status';
import { objectNouns } from '../../vocabulary/objects';
import { formatInstant } from '../moment';
import { matchesSearch } from '../party/list-order';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { TwoLine, technicalRows } from '../settlement/ops-ui';
import { namedRef, usePartyNames, type PartyNames } from '../settlement/party-names';
import {
  listClaimsRecoveryRecords,
  type ClaimsRecoveryConditions,
  type CustomerNotificationRecord,
} from './case-api';
import { notificationScope } from './case-presentation';
import {
  claimNumberedHash,
  claimStageOf,
  compensationProgressOf,
  compensationsHash,
  everyProgress,
  recoveriesHash,
  recoveryStageOf,
  withoutOtherTabs,
} from './claims-address';
import { everyClaimStage } from './claim-stages';
import { ClaimCompensationsWorkbench } from './ClaimCompensationsWorkbench';
import { ClaimsWorkbench } from './ClaimsWorkbench';
import { RowStatusPill } from './ExceptionDetailPanel';
import { countByStatus, notificationStatus, type RowStatus } from './exception-list';
import { exceptionViewState } from './exception-view-state';
import { claimsRegistryConditions } from './list-conditions';
import { PageOnlySearch } from './page-only';
import { everyRecoveryStage } from './recovery-stages';
import { RecoveriesWorkbench } from './RecoveriesWorkbench';
import { RefreshAction } from '../refresh-action';

// 页面标题与主责出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['claims-recovery'];

// 索赔与追偿（visibility-exception），四签：客户索赔（ClaimsWorkbench）、赔付（ClaimCompensationsWorkbench，接结算的核定册）、客户通知与追偿
// （RecoveriesWorkbench）。索赔与它赔的钱是同一件事的两头，办的人不必为看钱换一页。
//
// 几个对象各有独立的生命周期，分签而不折进一张表：客户赔付不等追偿完成，追偿也不等客户索赔。
//
// 客户通知一签只看：列只放运营要看的，各种内部标识、依据引用进每行末尾的「技术详情」。它的检索框下推成 `q`，读口只认本册的编号与编码列；
// 往来单位名称在 party-commercial，不在读口的列里——按它找留一个只筛本页的小框，字面写明。过滤条右端按状态的计数数的是这一页，字面写「本页」。

const claimsTab = 'claims';
const compensationsTab = 'compensations';
const recoveriesTab = 'recoveries';

const tabContent = 'flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden';

/** 「本页 n 项 · 待审核 2 · 符合条件 1」：按状态词的计数接在本页条数后面；整册几条由翻页条说。 */
function countSummary<Row>(unit: string, rows: readonly Row[], statusOf?: (row: Row) => RowStatus): string {
  const parts = statusOf ? countByStatus(rows, statusOf).map((item) => `${item.label} ${item.count}`) : [];
  return [`本页 ${rows.length} ${unit}`, ...parts].join(' · ');
}

/** 只筛本页的小框把行筛空了，与读口答零行是两句话。 */
function emptyRowsNoteOf(subject: string, pageRows: number): string {
  return pageRows > 0 ? `这一页上没有匹配的${subject}；只筛本页的条件不看其余几页，翻页看看` : `没有匹配的${subject}`;
}

function customerCell(names: PartyNames, account: string) {
  const ref = namedRef(names.account(account), account);
  return <TwoLine primary={ref.primary} secondary={ref.secondary} />;
}

function technicalColumn<Row>(rowsOf: (row: Row) => { label: string; value: string | undefined }[]): ListColumn<Row> {
  return {
    id: 'technical',
    header: '',
    className: 'align-top',
    render: (row) => <TechnicalDetails rows={technicalRows(rowsOf(row))} className="max-w-md open:min-w-[18rem]" />,
  };
}

// —— 客户通知签 ——

/** 人工告知的通知在技术详情里带出留痕；经通道推送的不出这几行。约定渠道照旧上列——人工告知不改写义务上约定的渠道。 */
function manualNotificationRows(row: CustomerNotificationRecord): { label: string; value: string }[] {
  const manual = row.manualRecord;
  if (!manual) return [];
  return [
    { label: '约定渠道', value: row.channel },
    { label: '人工告知', value: `${manualTrace(manual.notifiedBy, manual.original, '告知')}（${manual.method}）` },
    { label: '登记时间', value: formatInstant(manual.recordedAt) },
  ];
}

function notificationColumns(names: PartyNames): ListColumn<CustomerNotificationRecord>[] {
  return [
    { id: 'customer', header: objectNouns.customer, className: 'whitespace-nowrap', render: (row) => customerCell(names, row.customer) },
    { id: 'status', header: '通知进度', render: (row) => <RowStatusPill status={notificationStatus(row)} /> },
    {
      id: 'channel',
      header: '通知渠道',
      className: 'font-mono type-body leading-4',
      render: (row) => (row.manualRecord ? `人工告知（${row.manualRecord.method}）` : row.channel),
    },
    { id: 'deadline', header: '要求在此前通知', className: 'whitespace-nowrap font-mono type-body leading-4', render: (row) => formatInstant(row.deadline) },
    { id: 'decided', header: '决定通知时间', className: 'whitespace-nowrap font-mono type-body leading-4', render: (row) => formatInstant(row.decidedAt) },
    technicalColumn((row) => [
      { label: '通知编号', value: row.notificationId },
      { label: '客户编码', value: row.customer },
      { label: '异常信号', value: row.episode },
      { label: '通知内容', value: row.content },
      { label: '披露策略', value: row.policy },
      { label: '通知义务', value: row.obligation },
      ...manualNotificationRows(row),
      ...row.milestones.map((node) => ({
        label: labelFor(node.milestone, notificationScope),
        value: `${formatInstant(node.recordedAt)}（${node.milestone}）`,
      })),
    ]),
  ];
}

const loadNotifications = (conditions: ClaimsRecoveryConditions<'customer-notification'>, after: string | null) =>
  listClaimsRecoveryRecords(conditions, after);

function CustomerNoticesTable({ names }: { names: PartyNames }) {
  const [search, setSearch] = useTabViewState('CustomerNoticesTable.search', '');
  const [refine, setRefine] = useTabViewState('CustomerNoticesTable.refine', '');
  const conditions = claimsRegistryConditions('customer-notification', useSettledKeyword(search));
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, loadNotifications, 'loadNotifications');
  const rows = answer?.kind === 'outcome' ? answer.body.notifications : [];
  const visible = rows.filter((row) => matchesSearch(refine, [names.account(row.customer), notificationStatus(row).label]));
  return (
    <ListPageTemplate<CustomerNotificationRecord>
      title="客户通知"
      // 进度只示最后一步走到哪；渠道接受、送达、客户确认在技术详情里逐条可查，哪一步算「已通知」由客户合同与通知策略定。
      description="出了异常需要告诉客户时的通知：发出、送达、客户确认各走到哪一步，要在什么时间前通知到。"
      headerActions={<RefreshAction onRefresh={retry} />}
      search={{ value: search, onChange: setSearch, placeholder: '搜客户编码、通知渠道、通知编号…' }}
      filters={<PageOnlySearch value={refine} onChange={setRefine} subject="客户名称、通知进度" />}
      filterSummary={answer?.kind === 'outcome' ? countSummary('条', rows, notificationStatus) : undefined}
      columns={notificationColumns(names)}
      rows={visible}
      rowKey={(row) => row.notificationId}
      emptyRowsNote={emptyRowsNoteOf('通知', rows.length)}
      pagination={pagination}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /claims-recovery-records?registry=customer-notification',
        subject: '客户通知',
        emptyTitle: '还没有客户通知',
        emptyDescription: '异常按「设置 · 对客显示与通知」的规则决定要告诉客户时，通知会出现在这里。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/** 地址指名的那一签；赔付与追偿两签的地址上总写着自己那个参数。 */
function tabNamedIn(hash: string): string | null {
  if (hashQueryValue(hash, 'tab') === 'notices') return 'notices';
  if (compensationProgressOf(hash) !== null) return compensationsTab;
  if (recoveryStageOf(hash) !== null) return recoveriesTab;
  return claimStageOf(hash) === everyClaimStage ? null : claimsTab;
}

/**
 * 索赔与追偿。签的顺序按客户方向的发生先后：先有客户索赔这件运营最常处理的事，赔付紧跟着它，再是异常通知，追偿独立发起排最后。
 * 客户名与责任方名从往来单位册转写，读不到时显编码。
 */
export function ClaimsRecoveryPage() {
  const names = usePartyNames();
  const [tab, setTabState] = useState(() => tabNamedIn(window.location.hash) ?? claimsTab);
  // 首页的队列、别处的链接指名了哪一签，人停在别的签上时把签翻过来，不然点进来看到的不是那几项。地址上一个都没写、人却停在赔付或
  // 追偿签上，是点了指向某项索赔的链接。
  useOwnAddressChange(() => {
    const named = tabNamedIn(window.location.hash);
    setTabState((current) => named ?? (current === compensationsTab || current === recoveriesTab ? claimsTab : current));
  });
  const place = (next: string, hash: string) => {
    setTabState(next);
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', hashWithQueryValue(hash, 'tab', next === 'notices' ? 'notices' : ''));
  };
  const setTab = (next: string) => {
    const hash = window.location.hash;
    if (next === compensationsTab) place(next, compensationsHash(hash, compensationProgressOf(hash) ?? everyProgress));
    else if (next === recoveriesTab) place(next, recoveriesHash(hash, recoveryStageOf(hash) ?? everyRecoveryStage));
    else place(next, withoutOtherTabs(hash));
  };
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value={claimsTab}>客户索赔</TabsTrigger>
            <TabsTrigger value={compensationsTab}>赔付</TabsTrigger>
            <TabsTrigger value="notices">客户通知</TabsTrigger>
            <TabsTrigger value={recoveriesTab}>追偿</TabsTrigger>
          </TabsList>
          <TabsContent value={claimsTab} className={tabContent}>
            <ClaimsWorkbench names={names} />
          </TabsContent>
          <TabsContent value={compensationsTab} className={tabContent}>
            <ClaimCompensationsWorkbench names={names} onOpenClaim={(reference) => place(claimsTab, claimNumberedHash(reference))} />
          </TabsContent>
          <TabsContent value="notices" className={tabContent}>
            <CustomerNoticesTable names={names} />
          </TabsContent>
          <TabsContent value={recoveriesTab} className={tabContent}>
            <RecoveriesWorkbench names={names} />
          </TabsContent>
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
