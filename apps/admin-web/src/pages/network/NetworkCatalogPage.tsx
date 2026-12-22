import { useTabViewState } from '../../templates/workspace-view-state';
import { useMemo, useState, type ReactNode } from 'react';
import { Button, Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { useAddressKeyword, type WorkbenchColumn } from '../../templates';
import { RegistrationRefreshScope, MultiRegistrationPanel, type RegistrationTarget } from '../../components/registration';
import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayWriteRegistry } from '../use-operator-grants';
import { entryHint } from '../operator-grants';
import { codeStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import {
  listNetworkCatalog,
  networkCatalogConditions,
  networkRegistrationEndpoints,
  registerNetworkCatalogVersion,
  registrationOutcomeLabels,
  registrationRefusalReasonLabels,
  type NetworkCatalogFamily,
  type NetworkVersionRecord,
} from './api';
import {
  familyLabels,
  keywordPlaceholders,
  networkCatalogFamilies,
  problemNote,
  registrationFormHints,
  registrationSnapshotHints,
  registrationTitles,
} from './presentation';
import { networkRegistrationForm, networkSnapshotOf, nextVersionValues, type NetworkFormChoices } from './registration-forms';
import { useNetworkFormChoices } from './use-network-choices';
import { adjustmentWindowOf, calendarContentLines, calendarSummaryOf, timeZoneLabel, validityOf, versionWord } from './network-rows';
import { connectionLabel, lineRouteLabel, placeLabel, placePairLabel, type ConnectionEndsIndex, type PlaceNameIndex } from './place-names';
import { useConnectionEnds, usePlaceNames } from './use-place-names';
import { LineLegsSection } from './LineLegsSection';
import { VersionHistorySection } from './VersionHistorySection';
import { networkVersionNumbering } from './version-numbering';
import { RecordDetailPanel, RouteWorkbench, SectionTabs, techRows, type DetailFact, type RowStatus } from './route-workbench';

const info = moduleInfoById['network-catalog'];

// 工作台形态：各族一本册，签在工具条里切；行首放运营认的对象（网点 / 连接 / 线路的编码，同一对象几版逐版列出），状态胶囊是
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
  connection: '运输连接',
  line: '线路',
  'service-area': '服务区域',
  'service-calendar': '适用于',
  'availability-adjustment': '哪里',
  'route-strategy': '路线策略',
};

const periodText = (row: Row) => (row.effectiveFrom ? formatRange(row.effectiveFrom, row.effectiveTo) : '—');
const scopesText = (row: Row) => (row.applicableScopes?.length ? row.applicableScopes.map((scope) => labelFor(scope)).join('、') : '—');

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
  const period: WorkbenchColumn<Row> = { key: 'period', header: '有效期', hideWhenDetailOpen: true, render: (row) => mono(periodText(row)) };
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
        { key: 'source', header: '消息来源', hideWhenDetailOpen: true, render: (row) => mono(row.source ?? '—') },
        {
          key: 'window',
          header: '起止',
          hideWhenDetailOpen: true,
          render: (row) => mono(`${row.effectiveAt ? formatInstant(row.effectiveAt) : '—'} → ${row.liftedAt ? formatInstant(row.liftedAt) : '未解除'}`),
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
    default:
      return [identity, status, zone, period];
  }
}

/** 线路的走向：经运输连接的按经过的网点说「A → B → C」（连接编码悬停可见）；只有一个派送网点、不经连接的线路说出那个网点。 */
function lineRouteCell(row: Row, places: Places): ReactNode {
  if (row.segments && row.segments.length > 0) {
    return <span title={row.segments.join(' → ')}>{lineRouteLabel(places.names, places.ends, row.segments)}</span>;
  }
  if (row.soleNode) {
    return <span>仅 {placeLabel(places.names, row.soleNode)}（不经运输连接）</span>;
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
        { label: '开始', value: row.effectiveAt ? formatInstant(row.effectiveAt) : '—' },
        { label: '解除', value: row.liftedAt ? formatInstant(row.liftedAt) : '未解除' },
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
  onNewVersion,
}: {
  family: NetworkCatalogFamily;
  row: Row;
  places: Places;
  onClose: () => void;
  onRefresh: () => void;
  /** 没有登记册写授予时不给，按钮不摆。 */
  onNewVersion?: () => void;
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
        { label: '运输连接编码', value: row.segments?.join(' → ') },
        { label: '版本号', value: String(row.version) },
        { label: '时区', value: row.businessTimezone },
        { label: '适用服务码', value: row.applicableScopes?.join('、') },
        { label: '排序方式码', value: row.rankingForm },
        { label: '对象类别码', value: row.targetKind },
        { label: '调整种类码', value: row.kind },
        { label: '生效起点', value: row.effectiveFrom },
        { label: '截止', value: row.effectiveTo },
      ])}
      actions={
        onNewVersion ? (
          <Button variant="outline" size="sm" onClick={onNewVersion}>
            照这一版改出新版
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
        同一对象改过几次就有几版，登过的不覆盖；要改就点「照这一版改出新版」，版本号由系统接着往下排，旧版到新版生效时自动截止。哪一版被路线规划用上，由定路线时的那一刻决定。
      </p>
    </RecordDetailPanel>
  );
}

// 行键：各族的唯一键不同（日历按对象，其余按编码），版本号一起进键。
function rowOf(family: NetworkCatalogFamily, record: NetworkVersionRecord): Row {
  const identity = family === 'service-calendar' ? `${record.targetKind}:${record.targetCode}` : record.code;
  return { ...record, key: `${family}:${identity}@${record.version}` };
}

function NetworkCatalogTable({ onNewVersion, onRegister }: { onRegister: () => void; onNewVersion?: (family: NetworkCatalogFamily, values: GuidedFormValues) => void }) {
  const [familyId, setFamilyId] = useTabViewState<NetworkCatalogFamily>('NetworkCatalogTable.familyId', 'node');
  const [keyword, setKeyword] = useAddressKeyword();
  const [includeEnded, setIncludeEnded] = useTabViewState<boolean>('NetworkCatalogTable.includeEnded', false);
  const conditions = networkCatalogConditions(familyId, { q: useSettledKeyword(keyword), filters: includeEnded ? {} : { ended: ['false'] } });
  const { answer, pagination, retry } = useCatalogueCursor('network', conditions, listNetworkCatalog, 'listNetworkCatalog');
  const mayWrite = useMayWriteRegistry();
  const names = usePlaceNames();
  const ends = useConnectionEnds();
  const places = useMemo(() => ({ names, ends }), [names, ends]);
  // 手上的答复认的是此刻这一问的条件签名(族在其中),答的一定是当前族,不会把上一族的行套进这一族的列。
  const rows = answer?.kind === 'outcome' ? answer.body.versions.map((record) => rowOf(familyId, record)) : [];

  return (
    <RouteWorkbench<Row>
      // 换族重挂：上一族的状态筛选与选中行不带进下一族。
      key={familyId}
      title={info.title}
      subtitle="公司的网点、网点之间的运输连接、由连接串成的线路，以及服务日历、停运与恢复、路线策略。"
      sections={
        <SectionTabs
          sections={networkCatalogFamilies.map((family) => ({ id: family, label: familyLabels[family] }))}
          active={familyId}
          onChange={setFamilyId}
        />
      }
      extraFilters={
        <label className="flex items-center gap-1 type-body text-idpxyz-text">
          <input type="checkbox" checked={includeEnded} onChange={(event) => setIncludeEnded(event.target.checked)} />
          {familyId === 'availability-adjustment' ? '含已解除的' : '含已截止的旧版'}
        </label>
      }
      answered={answer?.kind === 'outcome'}
      rows={rows}
      rowKey={(row) => row.key}
      statusOf={(row) => statusOf(familyId, row)}
      searchCells={() => []}
      search={{ value: keyword, onChange: setKeyword, pushedDown: true }}
      searchPlaceholder={keywordPlaceholders[familyId]}
      columns={columnsOf(familyId, places)}
      sortAccessors={{ code: { value: (row) => row.code ?? row.targetCode } }}
      defaultSort={{ key: 'code', dir: 1 }}
      renderDetail={(row, close) => (
        <NetworkDetail
          family={familyId}
          row={row}
          places={places}
          onClose={close}
          onRefresh={retry}
          onNewVersion={onNewVersion ? () => onNewVersion(familyId, nextVersionValues(familyId, row)) : undefined}
        />
      )}
      onRefresh={retry}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: `GET /network-catalog?family=${familyId}`,
        emptyTitle: `还没有登记${familyLabels[familyId]}`,
        emptyDescription: entryHint(mayWrite, `请选择「${familyLabels[familyId]}」并登记，保存后会显示在这里。`),
        emptyAction: mayWrite ? { label: '前往新增或更新', onClick: onRegister } : undefined,
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}

// 登记签装本页读签的同六族——服务区域的登记面随它的读面归专页,写签不比读签多铺一族:
// 那会让同一本册在两处都能登,而其中一处的页面上根本看不到登进去的结果。各族逐格填写，JSON 原文收进表单底下的折叠框。
function registrationTargetsOf(choices: NetworkFormChoices): RegistrationTarget[] {
  return networkCatalogFamilies.map((family) => ({
    id: family,
    label: familyLabels[family],
    title: registrationTitles[family],
    endpoint: `POST ${networkRegistrationEndpoints[family]}`,
    snapshotHint: registrationFormHints[family],
    form: networkRegistrationForm(family, choices, networkVersionNumbering),
    snapshotFallback: registrationSnapshotHints[family],
    submit: (snapshot) => registerNetworkCatalogVersion(family, networkSnapshotOf(family, snapshot)),
    outcomeLabels: registrationOutcomeLabels,
    refusalReasonLabels: registrationRefusalReasonLabels,
  }));
}

/** 「照这一版改出新版」带进登记签的那一份：哪一族、预填什么；序号每次加一，登记签据此整个重建。 */
interface NewVersionSeed {
  family: NetworkCatalogFamily;
  values: GuidedFormValues;
  serial: number;
}

function NetworkRegistrationTab({ seed }: { seed: NewVersionSeed | null }) {
  const choices = useNetworkFormChoices();
  const targets = useMemo(() => registrationTargetsOf(choices), [choices]);
  return (
    <MultiRegistrationPanel
      // 换一次预填就重建：上一份的草稿与答复不留在新的一份旁边。
      key={seed?.serial ?? 0}
      moduleId="network-catalog"
      targets={targets}
      problemNote={problemNote}
      seedTargetId={seed?.family}
      prefillByTarget={seed ? { [seed.family]: seed.values } : undefined}
    />
  );
}

/**
 * 网络与网点：逐族查阅版本，外加登记签（ADR-0085）。
 *
 * 登记签不是「编辑」表单：目录按版推进，新版翻旧插新、不覆盖行，停用由停运与恢复另族陈述——所以只有登记一个动作，
 * 没有行级编辑或删除。写入口按授予收起（ADR-0315）：明确没有登记册写授予时不摆这一签。
 */
export function NetworkCatalogPage() {
  const mayWrite = useMayWriteRegistry();
  const [tab, setTab] = useTabViewState('NetworkCatalogPage.tab', 'catalog');
  const [seed, setSeed] = useState<NewVersionSeed | null>(null);
  const startNewVersion = (family: NetworkCatalogFamily, values: GuidedFormValues) => {
    setSeed((previous) => ({ family, values, serial: (previous?.serial ?? 0) + 1 }));
    setTab('register');
  };
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={mayWrite ? tab : 'catalog'} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="catalog">网络与网点</TabsTrigger>
            {mayWrite ? <TabsTrigger value="register">新增或更新</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="catalog" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <NetworkCatalogTable onNewVersion={mayWrite ? startNewVersion : undefined} onRegister={() => setTab('register')} />
          </TabsContent>
          {mayWrite ? (
            <TabsContent value="register" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
              <NetworkRegistrationTab seed={seed} />
            </TabsContent>
          ) : null}
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
