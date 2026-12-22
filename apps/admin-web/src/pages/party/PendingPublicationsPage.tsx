import { approvalLabel } from './pending-publications';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState } from '../catalogue-view';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { entryHint } from '../operator-grants';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { chipClass } from '../../components/registration';
import { StatusPill } from '../../components/StatusPill';
import { Instant } from './detail-primitives';
import { PendingDraftPanel, type PendingDraftIdentity } from './PendingDraftPanel';
import { ApprovalRuleBadge } from './ApprovalRuleBadge';
import {
  draftKeyOf,
  pendingListConditions,
  pendingRowsOf,
  pendingRowsOnPage,
  unreadableWord,
  type PendingDraftRow,
  type PendingStatusFilter,
} from './pending-publications';
import { listOpenPublicationDrafts } from './publication-draft-api';
import { publicationKindLabels } from './publication-summary';
import { PrincipalRef } from '../../components/PrincipalRef';
import { useOperatorNames } from '../operator-access/use-operator-names';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['pending-publications'];

// 列只放批准者要看的：改的是什么（类别 + 编号 + 版本）、状态、谁在什么时候提交。适用范围引用、摘要、主体全串进详情的
// 「技术详情」——适用范围是册上的范围引用，不是批准者核对的业务内容。右栏开时只留编号、版本与状态。
type ShownRow = PendingDraftRow & { left?: boolean };

const columnsWith = (names: ReadonlyMap<string, string>): WorkbenchColumn<ShownRow>[] => [
  {
    key: 'kind',
    header: '类别',
    hideWhenDetailOpen: true,
    render: (row) => publicationKindLabels[row.source.kind] ?? row.source.kind,
  },
  {
    key: 'object',
    header: '编号',
    render: (row) => (
      <div>
        {row.source.supplierSummary?.profile?.name ? <p className="font-medium">{row.source.supplierSummary.profile.name}</p> : null}
        <span className="font-mono">{row.source.objectId}</span>
      </div>
    ),
  },
  {
    key: 'version',
    header: '版本',
    render: (row) => <span className="font-mono">{row.source.version}</span>,
  },
  {
    key: 'status',
    header: '状态',
    // 读不出内容的改动照样在列表里，状态之外另标一枚；点开说怎么办。
    render: (row) =>
      row.left ? (
        <StatusPill label="已离开列表" tone="info" />
      ) : (
        <span className="inline-flex items-center gap-1.5">
          {row.source.returnReason ? (
            <span className="type-body text-idpxyz-breadcrumb">已退回</span>
          ) : (
            <StatusPill code={row.source.status} label={approvalLabel(row.source)} />
          )}
          {row.source.readable ? null : <StatusPill label={unreadableWord} tone="bad" />}
        </span>
      ),
  },
  {
    key: 'submitter',
    header: '提交人',
    hideWhenDetailOpen: true,
    // 登了姓名的示姓名；没登的示标识的短名，全串悬停与详情里都有。
    render: (row) => {
      const name = names.get(row.source.submitter);
      return name ? (
        <span className="type-body" title={row.source.submitter}>
          {name}
        </span>
      ) : (
        <span className="font-mono type-body">
          <PrincipalRef value={row.source.submitter} />
        </span>
      );
    },
  },
  {
    key: 'submitted-at',
    header: '提交时间',
    hideWhenDetailOpen: true,
    render: (row) => (
      <span className="font-mono type-body">
        <Instant value={row.source.submittedAt} />
      </span>
    ),
  },
];

const statusFilters: ReadonlyArray<{ id: PendingStatusFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'PENDING_APPROVAL', label: '待审批' },
  { id: 'APPROVED', label: '已批准待发布' },
  { id: 'UNREADABLE', label: `${unreadableWord}（只筛本页）` },
];

/**
 * 审批与发布：客户合同、服务产品、价格政策等改动存为待批准、或已批准而还没发布的那几份（ADR-0314 决定三）。
 *
 * 列出来是为了换个人批准、隔天再来、刷新页面都找得回在途的改动：点开一行在右栏读回内容，批准与发布就在栏底做，带的是
 * 栏里看到的那份内容与版本壳的摘要（容器照票 commercial-registers-edit-containers/06）。录入仍在各册自己的页面。
 *
 * 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：检索词沿地址上的 `?q=` 停稳后下推，「待批准 / 已批准待发布」下推成
 * status 维，翻页走游标，换条件回第一页；次序是读口的缺省序（录入时刻新→旧）。「内容读不出」读口筛不了，只筛到手的这一页
 * （pending-publications.ts）。胶囊不带计数：一页里数出来的不是各状态的总数。检索覆盖哪几格以读口为准，类别不在其内。
 */
export function PendingPublicationsPage() {
  // 检索词在地址里（`?q=`），刷新与换标签回来也还在。
  const [search, setSearch] = useAddressKeyword();
  const [status, setStatus] = useTabViewState<PendingStatusFilter>('PendingPublicationsPage.status', 'ALL');
  const conditions = pendingListConditions(useSettledKeyword(search), status);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listOpenPublicationDrafts, 'listOpenPublicationDrafts');
  // 右栏开着的那一行。记整行而不只记键：发布之后那一行离开列表，栏不能跟着关——人要看完发布的答复；行留在表里直到换行或关栏。
  const [selectedKey, selectKey] = useTabViewState<string | null>('pending-publications.selected', null);
  const [held, hold] = useState<PendingDraftRow | null>(null);
  const setSelected = (row: PendingDraftRow | null) => {
    selectKey(row?.key ?? null);
    hold(row);
  };

  const rows = answer?.kind === 'outcome' ? pendingRowsOf(answer.body) : [];
  const visible = pendingRowsOnPage(rows, status);
  const selected = visible.find((row) => row.key === selectedKey) ?? held;
  useEffect(() => {
    if (selected && selected.key !== held?.key) hold(selected);
  }, [selected, held]);
  // 选中的那一行已不在（发布后离开列表、或被筛掉）时钉在表尾，栏才开得住。钉着的行标成「已离开列表」而不显旧状态：
  // 列表里的状态是上一次取回的，栏里读回的才是现在的，两处并排显两个状态会让人以为没发出去。
  const shown = selected !== null && !visible.some((row) => row.key === selected.key) ? [...visible, { ...selected, left: true }] : visible;
  // 录入入口在各册自己的页面，没有登记册配置写授予的操作者看不到它们（ADR-0315）；本页自己没有那个入口，说明文案不往那里指，
  // 也不解释一个本页没有的入口。
  const mayWrite = useMayWriteRegistry();
  const columns = columnsWith(useOperatorNames());
  // 读不出的一格只在这一页真有这样的行（或正选着它）时才摆：平常摆一个恒空的「内容读不出」只会让人以为出过事。
  const shownFilters = statusFilters.filter(
    (filter) => filter.id !== 'UNREADABLE' || status === 'UNREADABLE' || rows.some((row) => !row.source.readable),
  );
  const pageOnly = status === 'UNREADABLE';

  return (
    <WorkbenchPageTemplate<ShownRow>
      title={info.title}
      viewStateKey="pending-publications"
      titleAside={<ApprovalRuleBadge />}
      subtitle={`核对供应商协议、客户合同及其他业务变更，审批通过后发布。${entryHint(mayWrite, '新的改动在各自的页面里录入。', '')}`}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜编号、版本或提交人' }}
      // 胶囊常摆：筛空了也要能点回「全部」。
      extraFilters={
        <>
          {shownFilters.map((filter) => (
            <button
              key={filter.id}
              type="button"
              className={chipClass(filter.id === status)}
              aria-pressed={filter.id === status}
              onClick={() => setStatus(filter.id === status ? 'ALL' : filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </>
      }
      pagination={pagination}
      noMatchText={
        pageOnly && rows.length > 0
          ? `这一页上没有${unreadableWord}的改动；只筛本页的条件不看其余几页，翻页看看`
          : '当前筛选条件下没有匹配的改动'
      }
      onClearFilters={() => {
        setSearch('');
        setStatus('ALL');
      }}
      columns={columns}
      rows={shown}
      rowKey={(row) => row.key}
      selectedKey={selected?.key ?? null}
      onSelect={(key) => setSelected(key === null ? null : (shown.find((row) => row.key === key) ?? null))}
      renderDetail={(key) => {
        const row = shown.find((candidate) => candidate.key === key);
        if (!row) return null;
        const identity: PendingDraftIdentity = { kind: row.source.kind, objectId: row.source.objectId, version: row.source.version };
        // 按载体身份给 key：换一行整个重挂，上一份的批准与发布答复不留。游标这一页不在取数层里，批准、发布之后由 retry 重取。
        return <PendingDraftPanel key={draftKeyOf(identity)} target={identity} onClose={() => setSelected(null)} onChanged={retry} />;
      }}
      // 空态按摆出来的行数判：列表空了而钉着的那一行还在，表就还在，栏才开得住。
      viewState={catalogueViewState(answer, shown.length, retry, {
        module: info,
        endpoint: 'GET /commercial-open-publication-drafts',
        emptyTitle: '暂无待审批或待发布的变更',
        emptyDescription: entryHint(mayWrite, '在业务页面提交审批后，可在这里查看审批进度。', '提交审批后，相关记录将在这里显示。'),
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination) || pageOnly,
      })}
    />
  );
}
