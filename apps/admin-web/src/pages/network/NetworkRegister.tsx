import { useMemo, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { CountryLabel } from '../refdata-labels';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { codeStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { listNetworkCatalog, networkCatalogConditions, type NetworkCatalogFamily, type NetworkVersionRecord } from './api';
import { LineLegsSection } from './LineLegsSection';
import { networkService } from './network-book';
import { momentText, rangeText } from './network-fields';
import { familyLabels, keywordPlaceholders, networkCatalogFamilies } from './presentation';
import { adjustmentWindowOf, calendarContentLines, calendarSummaryOf, timeZoneLabel, validityOf, versionWord } from './network-rows';
import { connectionLabel, lineRouteLabel, placeLabel, placePairLabel, type ConnectionEndsIndex, type PlaceNameIndex } from './place-names';
import { RecordDetailPanel, SectionTabs, techRows, type DetailFact, type RowStatus } from './route-workbench';
import { useConnectionEnds, usePlaceNames } from './use-place-names';
import { VersionHistorySection } from './VersionHistorySection';

// 各族登过的每一版逐行列：各族一本册，签在工具条里切；行首放运营认的对象（网点 / 连接 / 线路的编码，同一对象几版逐版列出），状态胶囊是
// 此刻在不在期（network-rows 的 validityOf，呈现判断不是选版）。版本号、时区原名与各种原码进右栏「技术详情」。
// 读面有的上列，读面没有的不上列（MCP-3 裁决总则）。运输连接与线路按两端网点的名称说「从哪到哪」，编码在技术详情里。
// 默认只列没截止的版本（在用的与将生效的）：同一对象改过几次，旧版摊满列表会让人分不清哪一版在用；旧版在详情的「历次版本」里，
// 或勾「含已截止的旧版」整本列出。
// 检索词沿地址上的 ?q= 停稳后下推到读口（ADR-0144），翻页走游标；不在答回来的那一页上再筛——截断之后再筛，答出的「没有」可能是假的。
type Row = NetworkVersionRecord & { key: string };

/** 页面说地名要用的两份索引：网点名称，与运输连接的两端。 */
interface Places {
  names: PlaceNameIndex;
  ends: ConnectionEndsIndex;
}

const mono = (value: string) => <span className="truncate font-mono type-body">{value}</span>;

function statusOf(family: NetworkCatalogFamily, row: Row): RowStatus | undefined {
  const code =
    family === 'availability-adjustment'
      ? adjustmentWindowOf(row.effectiveAt, row.liftedAt, new Date())
      : validityOf(row.effectiveFrom, row.effectiveTo, new Date());
  return code ? codeStatus(code) : undefined;
}

/**
 * 行首的字：网点行显这一版自己登的名称（名称是版本内容，旧版没登就显编码，不拿新版的名称顶）；日历与停运的行首是它适用的
 * 对象，网点按此刻生效那一版查名，运输连接说「A → B」；其余显编码。编码都在右栏技术详情里。
 */
function identityText(row: Row, family: NetworkCatalogFamily, places: Places): string {
  if (family === 'node') return row.displayName ?? row.code ?? '—';
  if (family === 'service-calendar' || family === 'availability-adjustment') {
    if (row.targetKind === 'NODE') return placeLabel(places.names, row.targetCode);
    if (row.targetKind === 'CONNECTION') return connectionLabel(places.names, places.ends, row.targetCode);
    return row.targetCode ?? '—';
  }
  return row.code ?? '—';
}

/** 行首格：对象在上，第几版（或对象类别）在下。 */
function identityCell(row: Row, family: NetworkCatalogFamily, places: Places) {
  const code = identityText(row, family, places);
  const second =
    family === 'service-calendar'
      ? `${row.targetKind ? labelFor(row.targetKind) : ''} · ${versionWord(row.version)}`
      : family === 'availability-adjustment'
        ? row.targetKind
          ? labelFor(row.targetKind)
          : ''
        : versionWord(row.version);
  return (
    <div className="min-w-0">
      {/* 编码用等宽字，名称不用：一列里两种字形，读的人一眼分得出哪几行还没有名称。 */}
      <div className={`truncate font-medium text-[color:var(--ds-text-link-hover)] ${code === (row.code ?? row.targetCode) ? 'font-mono' : ''}`.trim()}>
        {code}
      </div>
      <div className="type-caption text-idpxyz-breadcrumb">{second}</div>
    </div>
  );
}

const identityHeaders: Record<NetworkCatalogFamily, string> = {
  node: '网点',
  connection: '运输',
  line: '线路',
  'service-area': '服务区域',
  'service-calendar': '适用于',
  'availability-adjustment': '哪里',
  'route-strategy': '选线规则',
};

const periodText = (row: Row) => rangeText(row.effectiveFrom, row.effectiveTo) || '—';
const scopesText = (row: Row) => (row.applicableScopes?.length ? row.applicableScopes.map((scope) => (scope === networkService ? '全部网络产品' : scope)).join('、') : '—');

function columnsOf(family: NetworkCatalogFamily, places: Places): WorkbenchColumn<Row>[] {
  const { names } = places;
  const identity: WorkbenchColumn<Row> = { key: 'code', header: identityHeaders[family], sortKey: 'code', render: (row) => identityCell(row, family, places) };
  const status: WorkbenchColumn<Row> = {
    key: 'status',
    header: '状态',
    render: (row) => {
      const value = statusOf(family, row);
      return value ? <RowStatusPill status={value} /> : '—';
    },
  };
  const period: WorkbenchColumn<Row> = { key: 'period', header: '有效期', hideWhenDetailOpen: true, render: periodText };
  const zone: WorkbenchColumn<Row> = {
    key: 'zone',
    header: '时区',
    hideWhenDetailOpen: true,
    render: (row) => <span title={row.businessTimezone}>{timeZoneLabel(row.businessTimezone)}</span>,
  };
  const scope: WorkbenchColumn<Row> = { key: 'scope', header: '适用服务', hideWhenDetailOpen: family === 'line', render: (row) => scopesText(row) };
  switch (family) {
    case 'connection':
      return [identity, { key: 'endpoints', header: '从 → 到', render: (row) => placePairLabel(names, row.fromNode, row.toNode) }, status, zone, period];
    case 'line':
      return [identity, { key: 'segments', header: '走向', hideWhenDetailOpen: true, render: (row) => lineRouteCell(row, places) }, status, scope, period];
    case 'availability-adjustment':
      return [
        identity,
        { key: 'kind', header: '调整', render: (row) => (row.kind ? labelFor(row.kind) : '—') },
        status,
        { key: 'source', header: '消息来源', hideWhenDetailOpen: true, render: (row) => row.source ?? '—' },
        {
          key: 'window',
          header: '起止',
          hideWhenDetailOpen: true,
          render: (row) => `${rangeText(row.effectiveAt, row.liftedAt)}${row.liftedAt ? '' : '，还没恢复'}`,
        },
      ];
    case 'route-strategy':
      return [
        identity,
        status,
        scope,
        // 排序方式缺席是登记方没声明，不是「成本最低」；如实说未声明。
        { key: 'ranking', header: '怎么选路线', render: (row) => (row.rankingForm ? labelFor(row.rankingForm) : <span className="text-idpxyz-breadcrumb">未声明</span>) },
        period,
      ];
    case 'service-calendar':
      return [identity, { key: 'content', header: '截单与时长', render: (row) => calendarSummaryOf(row) }, status, period];
    case 'service-area':
      return [
        identity,
        status,
        { key: 'coverage', header: '覆盖', render: (row) => coverageCell(row) },
        { key: 'origin', header: '揽收网点', hideWhenDetailOpen: true, render: (row) => nodesText(row.coverage?.originNodes, names) },
        { key: 'destination', header: '派送网点', hideWhenDetailOpen: true, render: (row) => nodesText(row.coverage?.destinationNodes, names) },
        period,
      ];
    default:
      return [identity, status, zone, period];
  }
}

/** 覆盖缺席是这一版没登覆盖（老版本或只登了骨架），如实说，不当成「覆盖全部」。 */
const coverageCell = (row: Row) =>
  row.coverage ? (
    <span>
      <CountryLabel code={row.coverage.country} />
      <span className="text-idpxyz-breadcrumb"> · {row.coverage.postalPrefixes?.length ? `邮编以 ${row.coverage.postalPrefixes.join('、')} 开头` : '全境'}</span>
    </span>
  ) : (
    <span className="text-idpxyz-breadcrumb">没登覆盖</span>
  );
const nodesText = (nodes: string[] | undefined, names: PlaceNameIndex) => (nodes?.length ? nodes.map((node) => placeLabel(names, node)).join('、') : '—');

/** 线路的走向：经运输连接的按经过的网点说「A → B → C」（连接编码悬停可见）；只有一个派送网点、不经连接的线路说出那个网点。 */
function lineRouteCell(row: Row, places: Places): ReactNode {
  if (row.segments && row.segments.length > 0) {
    return <span title={row.segments.join(' → ')}>{lineRouteLabel(places.names, places.ends, row.segments)}</span>;
  }
  if (row.soleNode) {
    return <span>仅 {placeLabel(places.names, row.soleNode)}（不经运输）</span>;
  }
  return mono('—');
}

function factsOf(family: NetworkCatalogFamily, row: Row, places: Places): DetailFact[] {
  const { names } = places;
  const period: DetailFact = { label: '有效期', value: <span className="font-mono">{periodText(row)}</span> };
  switch (family) {
    case 'connection':
      return [
        { label: '出发网点', value: placeLabel(names, row.fromNode) },
        { label: '到达网点', value: placeLabel(names, row.toNode) },
        { label: '时区', value: timeZoneLabel(row.businessTimezone) },
        period,
      ];
    case 'line':
      return [
        { label: '走向', value: lineRouteCell(row, places) },
        { label: '适用服务', value: scopesText(row) },
        { label: '时区', value: timeZoneLabel(row.businessTimezone) },
        period,
      ];
    case 'availability-adjustment':
      return [
        { label: '调整', value: row.kind ? labelFor(row.kind) : '—' },
        { label: '消息来源', value: <span className="font-mono">{row.source ?? '—'}</span> },
        { label: '开始', value: row.effectiveAt ? momentText(row.effectiveAt) : '—' },
        { label: '解除', value: row.liftedAt ? momentText(row.liftedAt) : '还没恢复' },
      ];
    case 'route-strategy':
      return [
        { label: '适用服务', value: scopesText(row) },
        { label: '怎么选路线', value: row.rankingForm ? labelFor(row.rankingForm) : '未声明' },
        {
          label: '比较币种',
          value: row.comparisonCurrency ?? '未登（各段币种不同时不比成本）',
        },
        period,
      ];
    case 'service-calendar': {
      const content = calendarContentLines(row);
      return [
        { label: '适用对象', value: row.targetKind ? labelFor(row.targetKind) : '—' },
        ...(content.length > 0 ? content : [{ label: '内容', value: '这一版没有登内容' }]),
        period,
      ];
    }
    case 'service-area':
      return [
        { label: '覆盖', value: coverageCell(row) },
        { label: '揽收网点', value: nodesText(row.coverage?.originNodes, names) },
        { label: '派送网点', value: nodesText(row.coverage?.destinationNodes, names) },
        period,
      ];
    default:
      return [{ label: '时区', value: timeZoneLabel(row.businessTimezone) }, period];
  }
}

function NetworkDetail({
  family,
  row,
  places,
  onClose,
  onRefresh,
  onEdit,
}: {
  family: NetworkCatalogFamily;
  row: Row;
  places: Places;
  onClose: () => void;
  onRefresh: () => void;
  /** 不能登记的人、没有表单可改的那几行不给。 */
  onEdit?: { label: string; run: () => void };
}) {
  const title = identityText(row, family, places);
  return (
    <RecordDetailPanel
      title={title}
      // 名称不是编码，标题换成名称时不用等宽字。
      mono={title === (row.code ?? row.targetCode)}
      status={statusOf(family, row)}
      subtitle={`${familyLabels[family]} · ${versionWord(row.version)}`}
      facts={factsOf(family, row, places)}
      technical={techRows([
        { label: '编码', value: row.code },
        { label: '对象编码', value: row.targetCode },
        { label: '出发网点编码', value: row.fromNode },
        { label: '到达网点编码', value: row.toNode },
        { label: '运输编码', value: row.segments?.join(' → ') },
        { label: '版本号', value: String(row.version) },
        { label: '时区', value: row.businessTimezone },
        { label: '国家代码', value: row.coverage?.country },
        { label: '揽收网点编码', value: row.coverage?.originNodes?.join('、') },
        { label: '派送网点编码', value: row.coverage?.destinationNodes?.join('、') },
        { label: '适用服务码', value: row.applicableScopes?.join('、') },
        { label: '排序方式码', value: row.rankingForm },
        { label: '对象类别码', value: row.targetKind },
        { label: '调整种类码', value: row.kind },
        { label: '生效起点', value: row.effectiveFrom },
        { label: '截止', value: row.effectiveTo },
      ])}
      actions={
        onEdit ? (
          <Button variant="outline" size="sm" onClick={onEdit.run}>
            {onEdit.label}
          </Button>
        ) : undefined
      }
      onClose={onClose}
    >
      {family === 'line' ? (
        <LineLegsSection row={row} onRegistered={onRefresh} connectionLabel={(code) => connectionLabel(places.names, places.ends, code)} />
      ) : null}
      <VersionHistorySection family={family} row={row} />
      <p>
        同一对象改过几次就有几版，登过的不覆盖，旧版到新版起用时自动截止。运单用哪一版，看定路线的那一刻。
      </p>
    </RecordDetailPanel>
  );
}

// 行键：各族的唯一键不同（日历按对象，其余按编码），版本号一起进键。
function rowOf(family: NetworkCatalogFamily, record: NetworkVersionRecord): Row {
  const identity = family === 'service-calendar' ? `${record.targetKind}:${record.targetCode}` : record.code;
  return { ...record, key: `${family}:${identity}@${record.version}` };
}

/**
 * 列表看法：七本册登过的每一版，翻着页看，能选列、存视图。检索和「含已截止的旧版」由服务端按整本册筛。
 */
export function NetworkRegister({
  family,
  onFamily,
  search,
  onSearch,
  aside,
  frame,
  editOf,
}: {
  family: NetworkCatalogFamily;
  onFamily: (family: NetworkCatalogFamily) => void;
  search: string;
  onSearch: (search: string) => void;
  /** 右边正摆着一张表单：本页自己的详情先让开。 */
  aside: boolean;
  frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode;
  /** 这一行改起来开哪张表单；开不了的答空。 */
  editOf: (family: NetworkCatalogFamily, row: NetworkVersionRecord) => { label: string; run: () => void } | undefined;
}) {
  const [ended, setEnded] = useTabViewState<boolean>('NetworkCatalogTable.includeEnded', false);
  const [selected, setSelected] = useTabViewState<string | null>('NetworkCatalogTable.selected', null, false);
  const conditions = networkCatalogConditions(family, { q: useSettledKeyword(search), filters: ended ? {} : { ended: ['false'] } });
  const { answer, pagination, retry } = useCatalogueCursor('network', conditions, listNetworkCatalog, 'listNetworkCatalog');
  const names = usePlaceNames();
  const ends = useConnectionEnds();
  const places = useMemo(() => ({ names, ends }), [names, ends]);
  const columns = useMemo(() => columnsOf(family, places), [family, places]);
  const rows = answer?.kind === 'outcome' ? answer.body.versions.map((record) => rowOf(family, record)) : [];
  const change = (next: NetworkCatalogFamily) => {
    setSelected(null);
    onFamily(next);
  };
  const filters = (
    <>
      <span role="group" aria-label="哪本册" className="flex flex-wrap gap-1">
        <SectionTabs sections={networkCatalogFamilies.map((id) => ({ id, label: familyLabels[id] }))} active={family} onChange={change} />
      </span>
      <label className="ml-2 flex items-center gap-1 type-body text-idpxyz-text">
        <input type="checkbox" checked={ended} onChange={(event) => setEnded(event.target.checked)} />
        {family === 'availability-adjustment' ? '含已恢复的' : '含已截止的旧版'}
      </label>
    </>
  );
  return (
    <WorkbenchPageTemplate<Row>
      key={family}
      title="网络与网点"
      viewStateKey={`network-catalog.${family}`}
      head={(parts) => frame(parts, filters)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: keywordPlaceholders[family] }}
      extraFilters={filters}
      pagination={pagination}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.key}
      aside={aside}
      selectedKey={aside ? null : selected}
      onSelect={setSelected}
      renderDetail={(key) => {
        const row = rows.find((r) => r.key === key);
        return row ? <NetworkDetail {...{ family, row, places }} onClose={() => setSelected(null)} onRefresh={retry} onEdit={editOf(family, row)} /> : null;
      }}
      noMatchText={`没有匹配的${familyLabels[family]}`}
      onClearFilters={() => {
        onSearch('');
        setEnded(false);
      }}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: moduleInfoById['network-catalog'],
        endpoint: `GET /network-catalog?family=${family}`,
        // 没检索时只是没列旧版：一条在用的都没有，不能说成「没有匹配」。
        emptyTitle: ended ? `还没有${familyLabels[family]}` : `没有在用的${familyLabels[family]}`,
        emptyDescription: ended ? '登记以后每一版列在这里。' : '登记以后每一版列在这里；登过的旧版勾上「含已截止的旧版」就看得到。',
        narrowed: catalogueConditionsNarrow({ q: conditions.q }),
      })}
    />
  );
}
