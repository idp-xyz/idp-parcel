import { Fragment, useState, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { useRetryWhenChanged } from '../../query/answers';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { entryHint } from '../operator-grants';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { commercialPolicyConditions, commercialPolicyLoaders, listCommercialPolicyPage, type CommercialPolicyKind } from './api';
import { policyObjectKindOf } from './commercial-policies-address';
import { withStatusBadge } from './detail-primitives';
import { policyKnownVersions } from './known-versions';
import { policyColumns, policyKindHasVersionStatus, policyListConditions, rowsOf, type PolicyRow, type PolicySource } from './policy-rows';
import { policyKindLabels, policyKindSources } from './presentation';
import { withRefLinks } from './RefLink';
import type { NameDirectory } from './ref-links';
import { useRegisterList } from './register-list';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { groupedByObject, versionPoolOf, type VersionFacts, type VersionStatusFilter } from './version-groups';
import { versionHistoryOf } from './version-history';
import { versionScopeOf } from './version-period';
import { versionObjectHash } from './version-object-address';
import { VersionStatusChips } from './VersionStatusChips';

/** 行对应的收尾目标。读面不带状态的读不出哪一版还在参选，声明类两册没有自己的版本，都没有。 */
export function policyClosureTarget(source: PolicySource | undefined): ClosureTarget | null {
  if (!source?.record.status) return null;
  const { objectId, version } = source.record;
  const scope = versionScopeOf(source.record);
  if (!scope) return null;
  return closureTargetOf(source.kind === 'PRICE_POLICY' ? 'PRICE_RULE' : source.kind, policyKindLabels[source.kind], { objectId, version, scope });
}

/** 编号和日期里有连字符，窄列里浏览器会从那里断开，一个编号分成两行；短的一截一截不许断，只在空格处换行。 */
const unbroken = (cell: ReactNode): ReactNode =>
  typeof cell === 'string' && /[A-Z\d]-\d/.test(cell)
    ? cell.split(' ').map((part, i) => (
        <Fragment key={i}>
          {i ? ' ' : null}
          {part.length <= 20 ? <span className="whitespace-nowrap">{part}</span> : part}
        </Fragment>
      ))
    : cell;

// 声明类两册的行按所属版本给了版本信息；万一没有（行模型新加一册忘了给），按行键单独成组，不报错。
const policyFacts = (row: PolicyRow): VersionFacts => row.version ?? { objectId: row.key, version: '' };

/** 一版规则的右栏：册的列表里点开一行、结算政策「按客户」里点开一项，看的是同一份。 */
export function PolicyVersionPanel({
  kind,
  row,
  pool,
  directory,
  withStatus,
  actions,
  onSelect,
  onClose,
}: {
  kind: CommercialPolicyKind;
  row: PolicyRow;
  /** 同一册已读到的各版，历史从这里挑。 */
  pool: readonly PolicyRow[];
  directory: NameDirectory;
  withStatus: boolean;
  actions?: ReactNode;
  onSelect: (row: PolicyRow) => void;
  onClose: () => void;
}) {
  const records = pool.flatMap((candidate) => (candidate.source ? [candidate.source.record] : []));
  const { objectId = row.key, version = '', status } = row.version ?? {};
  return (
    <VersionDetailPanel<PolicyRow>
      row={row}
      columns={withRefLinks(withStatusBadge(policyColumns(kind, withStatus)), directory)}
      title={() => ({ objectId, version })}
      subtitle={() => policyKindLabels[kind]}
      technical={(record) => [
        { label: '对象标识', value: record.version?.objectId ?? '' },
        { label: '版本号', value: version },
        { label: '适用范围', value: record.source?.record.scope ?? '' },
      ]}
      status={() => status}
      history={(record) => (record.source ? versionHistoryOf(records, record.source.record) : [])}
      currentVersion={() => version}
      onSelectVersion={(to) => {
        const next = pool.find((candidate) => candidate.version?.objectId === objectId && candidate.version.version === to);
        if (next) onSelect(next);
      }}
      readOnly={!actions}
      onOpenObjectPage={
        row.version && policyObjectKindOf(kind) !== null
          ? () => {
              window.location.hash = versionObjectHash('commercial-policies', objectId, version, { register: kind });
            }
          : undefined
      }
      actions={() => actions}
      onClose={onClose}
    />
  );
}

// 各政策册独立请求、独立列形；同页切换不把各类对象折成一份「大配置」。行与列的转写在 policy-rows.ts，本组件只管取数与渲染。
// 列表标题就是选中的册名、说明就是这本册的册说明（policyKindSources）。
export function PolicyRegisters({
  kind,
  reloadKey: externalReloadKey,
  directory,
  search,
  onSearch,
  aside = false,
  frame,
  newVersionLabel = '发新版本',
  openLabel,
  onStartNewVersion,
  onOpenPublish,
  onRefresh,
}: {
  kind: CommercialPolicyKind;
  reloadKey: number;
  directory: NameDirectory;
  /** 检索词在地址里（`?q=`），由页面持有：合同上的规则包、控制策略链接带着它过来，筛到那一条；换册时页面清掉。 */
  search: string;
  onSearch: (search: string) => void;
  /** 旁边开着页面自己的表单：右栏先收起，关了表单再出来。 */
  aside?: boolean;
  /** 页面自己排页头：模板的几个控件与状态筛选交给它摆。 */
  frame?: (parts: WorkbenchHeadParts, filters: ReactNode) => ReactNode;
  newVersionLabel?: string;
  /** 页头主按钮的字。 */
  openLabel: string;
  /** 右栏头部的「发新版本」：把这一行的记录带去登记视图预填（票 party-commercial-uiux/14）。 */
  onStartNewVersion?: (source: PolicySource) => void;
  /** 页头主动作：新增一条，或去它随着发布的那一册里写。 */
  onOpenPublish: () => void;
  /** 列表之外还有东西跟着这颗刷新重读。 */
  onRefresh?: () => void;
}) {
  const [statusFilter, setStatusFilter] = useTabViewState<VersionStatusFilter>(`PolicyRegisters.${kind}.statusFilter`, 'all');
  // 没有登记册配置写授予的操作者不摆发新版本与收尾（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  // 点行上的「收尾…」：记下是哪一版，抽屉据此重读册面（票 party-commercial-uiux/16）。
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  // 点行打开的版本详情：记行键（票 party-commercial-uiux/21）。
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>(`PolicyRegisters.${kind}.selectedKey`, null);
  // 游标读回的那一页可能带着条件、也只是一页，缺同一对象被筛掉或落在页外的版本：右栏的历史与「收尾…」再并进这本册不带条件的那
  // 一页（每册一个读函数，换册就是另一份缓存）；读面带不带状态也从它看。写口答到后那一页随参与方整域作废自己重取，游标这一页
  // 由写后的 retry 重取。
  const unfiltered = useRegisterList(commercialPolicyLoaders[kind]);
  const unfilteredBody = unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null;
  // 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：册名是选择器，检索词停稳后下推，「在用 / 其余」只在带状态的
  // 册下推成 status 维（policy-rows.ts 的 policyKindHasVersionStatus），按对象号翻页（同文件的 policyListConditions）；换册、
  // 换条件都回第一页。各册检索覆盖哪几格以读口为准。
  const withStatus = policyKindHasVersionStatus(kind, unfilteredBody);
  const conditions = commercialPolicyConditions(kind, policyListConditions(kind, useSettledKeyword(search), statusFilter, withStatus));
  const narrowed = catalogueConditionsNarrow(conditions);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listCommercialPolicyPage, 'listCommercialPolicyPage');
  useRetryWhenChanged(externalReloadKey, retry);
  // 行里的币种经 currencyLabel 译名；订阅名表只为名表读回时重绘这些行。
  useRefdataNames();
  const rows = answer?.kind === 'outcome' ? rowsOf(answer.body, directory) : [];
  // 同一对象的各版排在一起、新版在上（声明类两册按所属版本，票 party-commercial-uiux/08）。
  const visibleRows = groupedByObject(rows, policyFacts);
  const pool = versionPoolOf(rows, unfilteredBody ? rowsOf(unfilteredBody, directory) : [], (row) => row.key);
  const closable = closableKeys([
    ...(answer?.kind === 'outcome' ? policyKnownVersions(answer.body) : []),
    ...(unfilteredBody ? policyKnownVersions(unfilteredBody) : []),
  ]);
  // 目录表与右栏详情用同一份列（引用链接与状态徽章已套好）；工作台的列按 key 认，照列的 id 搬过来。九本册列形各异，
  // 右栏打开时统一只留前三列（对象、版本与状态一类的主身份列），其余收起。
  const workbenchColumns: WorkbenchColumn<PolicyRow>[] = withRefLinks(withStatusBadge(policyColumns(kind, withStatus)), directory).map((column, index) => ({
    key: column.id,
    header: column.header,
    render: (row) => unbroken(column.render(row)),
    hideWhenDetailOpen: index >= 3,
  }));
  // 带状态的册胶囊常摆：筛空了也要能点回「全部」。
  const filters = withStatus ? <VersionStatusChips value={statusFilter} onChange={setStatusFilter} /> : undefined;

  return (
    <>
      <WorkbenchPageTemplate<PolicyRow>
        title={policyKindLabels[kind]}
        head={frame ? (parts) => frame(parts, filters) : undefined}
        viewStateKey={`commercial-policies:${kind}`}
        subtitle={policyKindSources[kind]}
        onRefresh={() => {
          retry();
          onRefresh?.();
        }}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenPublish}>
              {openLabel}
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: onSearch, placeholder: '搜编号、版本或引用' }}
        extraFilters={filters}
        pagination={pagination}
        columns={workbenchColumns}
        rows={visibleRows}
        rowKey={(row) => row.key}
        aside={aside}
        selectedKey={aside ? null : selectedKey}
        onSelect={setSelectedKey}
        noMatchText="没有匹配的规则"
        onClearFilters={() => {
          onSearch('');
          setStatusFilter('all');
        }}
        renderDetail={(key) => {
          const row = pool.find((candidate) => candidate.key === key);
          if (!row) return null;
          const { source } = row;
          const target = policyClosureTarget(source);
          return (
            <PolicyVersionPanel
              {...{ kind, row, pool, directory, withStatus }}
              actions={
                mayWrite ? (
                  <>
                    {source && onStartNewVersion ? (
                      <Button variant="outline" size="sm" className="type-body" onClick={() => onStartNewVersion(source)}>
                        {newVersionLabel}
                      </Button>
                    ) : null}
                    {target !== null && closable.has(closureKeyOf(target)) ? (
                      <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(target)}>
                        收尾…
                      </Button>
                    ) : null}
                  </>
                ) : undefined
              }
              onSelect={(next) => setSelectedKey(next.key)}
              onClose={() => setSelectedKey(null)}
            />
          );
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: moduleInfoById['commercial-policies'],
          endpoint: `GET /commercial-policies?kind=${kind}`,
          emptyTitle: `还没有任何${policyKindLabels[kind]}`,
          emptyDescription: `发布后，可以在这里查看规则的生效时间和历史版本。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: openLabel, onClick: onOpenPublish } : undefined,
          narrowed: narrowed || pastFirstPage(pagination),
        })}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={retry} />
    </>
  );
}
