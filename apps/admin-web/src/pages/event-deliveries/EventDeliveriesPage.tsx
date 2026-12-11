import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { moduleInfoById } from '../../navigation';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import { WorkbenchPageTemplate, type WorkbenchChip, type WorkbenchColumn, type WorkbenchKpi } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useMayMakeDecision } from '../use-operator-grants';
import { readParkedDeliveries, type ApiResult, type ParkedListBody } from './api';
import { DeliveryDetailPanel } from './DeliveryDetailPanel';
import {
  assemblyGapGroupsOf,
  assemblyGapSentence,
  assemblyGapSpanWords,
  countDeliveryRows,
  deliveryRowsOf,
  filterDeliveryRows,
  truncatedSentence,
  type AssemblyGapGroup,
  type DeliveryFilter,
  type DeliveryRow,
} from './rows';

// 主责与出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['event-deliveries'];

// 设置 → 事件投递：派发预算耗尽而停放的事件投递。消费方等依赖（未决）的由派发进程按退避自动重投，到期限还没送到的与别的
// 失败一样停下等人；人看过原因、修好下游后点「重新投递」。这是一条对所有事件都一样的恢复路，不按业务对象各开一页。
//
// 查阅口一问答本公司停着的全部（服务端限前若干行），页面不分页。
//
// 没有接收方的投递（装配缺口）不进表，按事件类型归组列在表上方：同一类的每一份都一样送不到，要改的是派发的装配，所以那里
// 没有逐行的「重新投递」。装配改好、部署之后派发进程每拍自己了结它们，这一组随之变空。

function useParkedDeliveries() {
  const [answer, setAnswer] = useState<ApiResult<ParkedListBody> | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void readParkedDeliveries().then((result) => {
      if (cancelled) return;
      setAnswer(result);
      setRefreshing(false);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);
  const reload = () => {
    setRefreshing(true);
    setReloadToken((token) => token + 1);
  };
  return { answer, reload, refreshing };
}

const columns: WorkbenchColumn<DeliveryRow>[] = [
  {
    key: 'event',
    header: '事件',
    render: (row) => (
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-mono type-body text-idpxyz-textBright" title={row.record.eventType}>
          {row.record.eventType}
        </span>
        <span className="truncate type-caption text-idpxyz-breadcrumb" title={row.record.subject}>
          {row.record.subject}
        </span>
      </span>
    ),
  },
  { key: 'status', header: '状态', width: '128px', render: (row) => <StatusPill label={row.status.label} tone={row.status.tone} /> },
  { key: 'waited', header: '停了多久', width: '112px', render: (row) => <span className="text-idpxyz-text">{row.waited}</span> },
  {
    key: 'reason',
    header: '为什么停',
    minListWidth: 640,
    render: (row) => (
      <span className="block truncate text-idpxyz-text" title={row.record.lastError || row.reason}>
        {row.reason}
      </span>
    ),
  },
  { key: 'next', header: '接下来', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-text">{row.next}</span> },
  { key: 'attempts', header: '停放后重投', width: '128px', hideWhenDetailOpen: true, render: (row) => <span className="text-idpxyz-breadcrumb">{row.attempts}</span> },
];

function AssemblyGapSection({ groups }: { groups: AssemblyGapGroup[] }) {
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  return (
    <section aria-label="装配缺口" className={`max-h-64 shrink-0 overflow-y-auto border-b px-6 py-3 ${statusToneBanner.danger}`}>
      <h2 className="flex items-center gap-2 type-value font-semibold text-idpxyz-textBright">
        <AlertTriangle className={`h-3.5 w-3.5 ${statusToneText.danger}`} aria-hidden="true" />
        装配缺口：{groups.length} 类事件、{total} 份
      </h2>
      <p className="mt-1 type-body text-idpxyz-text">
        {assemblyGapSentence}。把下面的事件类型交给部署方；改好、重新部署之后，派发进程自己把这一组重投或了结，不用在这里点。
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {groups.map((group) => (
          <li key={group.eventType} className="flex min-w-0 flex-wrap items-baseline gap-x-3 type-body">
            <span className="truncate font-mono text-idpxyz-textBright" title={group.eventType}>
              {group.eventType}
            </span>
            <span className="text-idpxyz-text">{group.count} 份</span>
            <span className="text-idpxyz-breadcrumb">{assemblyGapSpanWords(group)}</span>
            <span className="truncate text-idpxyz-breadcrumb" title={group.latestSubject}>
              最近一份：{group.latestSubject}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EventDeliveriesPage() {
  const { answer, reload, refreshing } = useParkedDeliveries();
  const mayRedeliver = useMayMakeDecision('ENVELOPE_REDELIVERY');
  const [search, setSearch] = useTabViewState('event-deliveries.search', '');
  const [filter, setFilter] = useTabViewState<DeliveryFilter>('event-deliveries.filter', 'ALL');
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('event-deliveries.selected', null);

  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body ? deliveryRowsOf(body) : [];
  const gaps = body ? assemblyGapGroupsOf(body) : [];
  const visible = filterDeliveryRows(rows, { search, filter });
  const counts = countDeliveryRows(rows);
  const truncated = body ? truncatedSentence(body) : null;

  const chip = (id: DeliveryFilter, label: string, count: number): WorkbenchChip => ({
    id,
    label,
    count,
    active: filter === id,
    onClick: () => setFilter(filter === id && id !== 'ALL' ? 'ALL' : id),
  });

  const kpis: WorkbenchKpi[] | undefined = body
    ? [
        {
          label: '等人决定',
          value: `${counts.abandoned} 份`,
          icon: counts.abandoned > 0 ? <AlertTriangle className={`h-3 w-3 ${statusToneText.warning}`} aria-hidden="true" /> : undefined,
        },
        { label: '自动重投中', value: `${counts.waiting} 份` },
        ...(gaps.length > 0 ? [{ label: '装配缺口', value: `${gaps.length} 类` }] : []),
      ]
    : undefined;

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-idpxyz-editor">
      {truncated ? (
        <div role="status" className={`shrink-0 border-b px-6 py-2 type-body ${statusToneBanner.warning}`}>
          {truncated}
        </div>
      ) : null}
      {gaps.length > 0 ? <AssemblyGapSection groups={gaps} /> : null}
      <WorkbenchPageTemplate<DeliveryRow>
        title={info.title}
        viewStateKey="event-deliveries"
        subtitle="送不到下游的事件停在这里：等依赖的到点自动再送，别的等人看过原因后重新投递。"
        kpis={kpis}
        onRefresh={reload}
        refreshing={refreshing}
        search={{ value: search, onChange: setSearch, placeholder: '搜事件类型、业务号或错误原文…' }}
        statusChips={
          body
            ? [chip('ALL', '全部', counts.total), chip('ABANDONED', '等人决定', counts.abandoned), chip('WAITING', '自动重投中', counts.waiting)]
            : undefined
        }
        columns={columns}
        rows={visible}
        rowKey={(row) => row.key}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        rowAttention={(row) => row.needsPerson}
        noMatchText="没有匹配的投递。换个关键词，或清除筛选。"
        onClearFilters={() => {
          setSearch('');
          setFilter('ALL');
        }}
        renderDetail={(key) => {
          const row = visible.find((candidate) => candidate.key === key);
          return row ? <DeliveryDetailPanel row={row} mayRedeliver={mayRedeliver} onClose={() => setSelectedKey(null)} onAnswered={reload} /> : null;
        }}
        viewState={catalogueViewState(answer, rows.length, reload, {
          module: info,
          endpoint: 'GET /event-deliveries',
          emptyTitle: gaps.length > 0 ? '没有等人决定或自动重投中的投递' : '没有停着的事件投递',
          emptyDescription:
            gaps.length > 0 ? '停着的只有上方的装配缺口。' : '所有事件都送到了下游。派发预算耗尽的投递会出现在这里。',
        })}
      />
    </div>
  );
}
