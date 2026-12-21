import { useTabViewState } from '../../templates/workspace-view-state';
import { useMemo, useState, type ReactNode } from 'react';
import { Button, Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import type { WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { RegistrationRefreshScope, MultiRegistrationPanel, type RegistrationTarget } from '../../components/registration';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { matchesSearch } from '../party/list-order';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { allStatuses, pageStatusChips } from '../operations/list-conditions';
import { PageOnlyNote, PageOnlySearch } from '../visibility/page-only';
import {
  customsRegistrationEndpoints,
  listPortsPaths,
  registerCustomsConfiguration,
  registrationOutcomeLabels,
  registryConditions,
  type CandidatePortListResponseBody,
  type DeclarationPathListResponseBody,
  type NodeCustomsZoneListResponseBody,
  type PortsPathsRegistry,
} from './api';
import { portsPathsRegistryLabels, problemNote, registrationFormHints, registrationSnapshotHints, registrationTitles } from './presentation';
import { customsRegistrationForm, nodeZoneNextVersionValues, type CustomsFormChoices } from './registration-forms';
import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { operatorWords } from '../settlement/supplier-bills';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { OperatorNames } from '../operator-access/operator-names';
import { useCustomsFormChoices } from './use-customs-choices';
import { labelFor } from '../../vocabulary/status';
import { useMayWriteRegistry } from '../use-operator-grants';
import { validityOf } from '../network/network-rows';
import { placeLabel } from '../network/place-names';
import { usePlaceNames } from '../network/use-place-names';
import { codeStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { RecordDetailPanel, RouteWorkbench, SectionTabs, notConnectedOverride, techRows, type RowStatus } from '../network/route-workbench';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['customs-ports-paths'];

// 本页各册（票 admin-remainder-mechanism-batch/03），工作台形态，册签在工具条里切：
//
// 「可用口岸」（口岸 + 可用期间）、「申报路径」（路径 + 经哪个口岸、方向、申报模式 + 适用期间）与「网点关务区域」（网点 + 关务
// 区域 + 生效期间，右栏带登记时间与登记人）接 GET /customs-ports-paths 按 registry 分派。三册按（键，生效起点）版本化，全部版本
// 连同区间原样上列；状态胶囊是此刻在不在期（network-rows 的 validityOf，呈现判断不是选版），区间与原码进右栏。
//
// 「可用区域」如实占位：区域维未建模（等自己的票），不为它虚构列表，也不发请求。口岸行没有「所属区域」「关务适用性判断」
// 「限制及解除结果」：目录事实只有键与区间，适用性是判断链的产物、限制归 customs-restrictions 页，都不是本册的列。
//
// 两册已迁到 ADR-0144，按游标翻页（工具条右端），行照答复的次序上列、页内不再排：缺省按口岸（路径）编码升序，同一口岸（路径）
// 的各版按生效起点旧的在前（ports.CandidatePortPages、DeclarationPathPages），这一序在页上原样看得见。检索框下推成 `q`：口岸册
// 覆盖口岸编码与名称，路径册覆盖路径、口岸编码与申报模式。路径行上的口岸名称是从口岸册查来的、方向是码的中文词，读口检索不到——
// 按它们找留一个只筛本页的小框。在不在期是拿区间与此刻现算的，读口没有这一维：状态胶囊只筛本页、不带计数，胶囊旁写明。

type View = 'ports' | 'paths' | 'zones' | 'regions';

const views: { id: View; label: string }[] = [
  { id: 'ports', label: '可用口岸' },
  { id: 'paths', label: '申报路径' },
  { id: 'zones', label: '网点关务区域' },
  { id: 'regions', label: '可用区域' },
];

interface CatalogueRow {
  key: string;
  /** 行首：口岸或路径的编码。 */
  name: string;
  /** 口岸行这一版登的名称（名称是版本内容，ADR-0353）；路径行与没登名称的口岸行缺席。 */
  displayName?: string;
  /** 口岸行的所在国；路径行与旧版没登国家的口岸行缺席。 */
  country?: string;
  /** 路径行上屏的口岸写法：按此刻生效那一版查到的名称，查不到即编码。 */
  portLabel?: string;
  port: string;
  direction?: string;
  mode?: string;
  /** 网点关务区域行：网点归入的关务区域，与这一版的登记时刻、登记人（缺席即没记）。 */
  zone?: string;
  registeredAt?: string;
  registeredBy?: string;
  appliesFrom: string;
  appliesUntil?: string;
}

/** 登记人示成谁：登了姓名示姓名，没登示短名；没记登记人的版本写「未记录」，不当作任何人。 */
function registrantWords(row: Pick<CatalogueRow, 'registeredBy'>, names: OperatorNames): string {
  return row.registeredBy ? operatorWords(row.registeredBy, names) : '未记录';
}

function statusOf(row: CatalogueRow): RowStatus | undefined {
  const code = validityOf(row.appliesFrom, row.appliesUntil, new Date());
  return code ? codeStatus(code) : undefined;
}

const nameColumn = (header: string): WorkbenchColumn<CatalogueRow> => ({
  key: 'name',
  header,
  // 编码用等宽字，名称不用：没登名称的那几版一眼看得出。
  render: (row) => (
    <span className={`truncate font-medium text-[color:var(--ds-text-link-hover)] ${row.displayName ? '' : 'font-mono'}`.trim()}>
      {row.displayName ?? row.name}
    </span>
  ),
});
const statusColumn: WorkbenchColumn<CatalogueRow> = {
  key: 'status',
  header: '状态',
  render: (row) => {
    const status = statusOf(row);
    return status ? <RowStatusPill status={status} /> : '—';
  },
};
const periodColumn = (header: string): WorkbenchColumn<CatalogueRow> => ({
  key: 'period',
  header,
  hideWhenDetailOpen: true,
  render: (row) => <span className="font-mono type-body">{formatRange(row.appliesFrom, row.appliesUntil)}</span>,
});

const columnsOf: Record<View, WorkbenchColumn<CatalogueRow>[]> = {
  ports: [
    nameColumn('口岸'),
    statusColumn,
    { key: 'country', header: '所在国', render: (row) => row.country ?? '未登' },
    periodColumn('可用期间'),
  ],
  paths: [
    nameColumn('申报路径'),
    statusColumn,
    { key: 'port', header: '经哪个口岸', render: (row) => row.portLabel ?? row.port },
    { key: 'direction', header: '方向', render: (row) => (row.direction ? labelFor(row.direction) : '—') },
    { key: 'mode', header: '申报模式', hideWhenDetailOpen: true, render: (row) => <span className="font-mono type-body">{row.mode ?? '—'}</span> },
  ],
  zones: [
    nameColumn('网点'),
    statusColumn,
    { key: 'zone', header: '关务区域', render: (row) => <span className="font-mono type-body">{row.zone ?? '—'}</span> },
    periodColumn('生效期间'),
  ],
  regions: [nameColumn('区域'), statusColumn],
};

function portRows(body: CandidatePortListResponseBody): CatalogueRow[] {
  // 行键循库主键 (tenant, port_ref, applies_from)：同口岸各版本起点唯一。次序照答复，不在页内重排。
  return body.ports.map((record) => ({
    key: `port:${record.port}:${record.appliesFrom}`,
    name: record.port,
    displayName: record.displayName,
    country: record.country,
    port: record.port,
    appliesFrom: record.appliesFrom,
    appliesUntil: record.appliesUntil,
  }));
}

function pathRows(body: DeclarationPathListResponseBody): CatalogueRow[] {
  // 口岸是标识引用——「引用的口岸此刻是否在册」是读者拿两册对照的判断，本行不代答。
  return body.paths.map((record) => ({
    key: `path:${record.path}:${record.appliesFrom}`,
    name: record.path,
    port: record.port,
    direction: record.direction,
    mode: record.declarationMode,
    appliesFrom: record.appliesFrom,
    appliesUntil: record.appliesUntil,
  }));
}

const detailSubtitles: Record<Exclude<View, 'regions'>, string> = { ports: '可用口岸', paths: '申报路径', zones: '网点关务区域' };

const detailNotes: Record<Exclude<View, 'regions'>, string> = {
  ports: '路线规划只在可用口岸里选。要停用一个口岸，就登一版更晚起用的新版本，旧版到那时自动截止；已登的版本不会被覆盖。',
  paths: '路线规划只在这些申报路径里选。拟改路要换口岸、方向或报关服务方时，必须先重新做一次关务适用性判断。',
  zones:
    '货从一个关务区域的网点交到另一个关务区域的网点，就是跨关区移动，要过跨关区那一道放行检查；两端网点都登了区域才判得出来。改归属就登一版起点更晚的新版本，旧版到那时自动截止；已登的版本不会被覆盖。',
};

function factsOf(view: Exclude<View, 'regions'>, row: CatalogueRow, names: OperatorNames) {
  const range = <span className="font-mono">{formatRange(row.appliesFrom, row.appliesUntil)}</span>;
  switch (view) {
    case 'ports':
      return [{ label: '所在国', value: row.country ?? '未登——经它的路径在关务判断里答状态未知，登一版带国家的新版本即解' }, { label: '可用期间', value: range }];
    case 'paths':
      return [
        { label: '经哪个口岸', value: row.portLabel ?? row.port },
        { label: '方向', value: row.direction ? labelFor(row.direction) : '—' },
        { label: '申报模式', value: <span className="font-mono">{row.mode ?? '—'}</span> },
        { label: '适用期间', value: range },
      ];
    case 'zones':
      return [
        { label: '关务区域', value: <span className="font-mono">{row.zone ?? '—'}</span> },
        { label: '生效期间', value: range },
        { label: '登记时间', value: row.registeredAt ? formatInstant(row.registeredAt) : '未记录' },
        { label: '登记人', value: registrantWords(row, names) },
      ];
  }
}

function CatalogueDetail({
  view,
  row,
  onClose,
  onNewVersion,
}: {
  view: Exclude<View, 'regions'>;
  row: CatalogueRow;
  onClose: () => void;
  /** 有登记授予时才给：「照这一版改出新版」把这一版带进登记签。 */
  onNewVersion?: () => void;
}) {
  const names = useOperatorNames();
  return (
    <RecordDetailPanel
      title={row.displayName ?? row.name}
      mono={!row.displayName}
      status={statusOf(row)}
      subtitle={detailSubtitles[view]}
      facts={factsOf(view, row, names)}
      technical={techRows([
        { label: view === 'ports' ? '口岸标识' : view === 'paths' ? '路径标识' : '网点编码', value: row.name },
        { label: '口岸标识', value: view === 'paths' ? row.port : undefined },
        { label: '名称', value: row.displayName },
        { label: '方向码', value: row.direction },
        { label: '登记人引用', value: row.registeredBy },
        { label: '生效起点', value: row.appliesFrom },
        { label: '截止', value: row.appliesUntil },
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
      <p>{detailNotes[view]}</p>
    </RecordDetailPanel>
  );
}

function zoneRows(body: NodeCustomsZoneListResponseBody, names: ReturnType<typeof usePlaceNames>): CatalogueRow[] {
  // 行键循库主键 (tenant, node_ref, applies_from)：同网点各版本起点唯一。网点登了名称就示名称。
  return body.zones.map((record) => {
    const label = placeLabel(names, record.node);
    return {
      key: `zone:${record.node}:${record.appliesFrom}`,
      name: record.node,
      displayName: label === record.node ? undefined : label,
      port: '',
      zone: record.zone,
      registeredAt: record.registeredAt,
      registeredBy: record.registeredBy,
      appliesFrom: record.appliesFrom,
      appliesUntil: record.appliesUntil,
    };
  });
}

const registryOf: Record<Exclude<View, 'regions'>, PortsPathsRegistry> = { ports: 'candidate-port', paths: 'declaration-path', zones: 'node-zone' };

const searchPlaceholders: Record<Exclude<View, 'regions'>, string> = {
  ports: '搜口岸编码、名称',
  paths: '搜路径、口岸编码、申报模式',
  zones: '搜网点编码、区域',
};

const emptyStates: Record<Exclude<View, 'regions'>, { title: string; description: string }> = {
  ports: { title: '还没有登记可用口岸', description: '在「登记」里新增口岸后在这里出现；没登记口岸之前路线规划选不出口岸。' },
  paths: { title: '还没有登记申报路径', description: '在「登记」里新增申报路径后在这里出现；没登记路径之前路线规划选不出申报路径。' },
  zones: {
    title: '还没有登记网点关务区域',
    description: '在「登记」里把网点归入关务区域后在这里出现；一个网点都没登时不判跨关区，登了之后两端网点都登了才判得出。',
  },
};

/** 有册的一签：按读口分页取数，检索下推，在不在期与只筛本页的框在到手的这一页上筛。换签由调用方给新的 key 重挂。 */
function CatalogueSection({
  view,
  sections,
  onNewVersion,
}: {
  view: Exclude<View, 'regions'>;
  sections: ReactNode;
  onNewVersion?: (kind: PortsPathsRegistry, values: GuidedFormValues) => void;
}) {
  const names = usePlaceNames();
  const registry = registryOf[view];
  const [keyword, setKeyword] = useTabViewState(`CatalogueSection.${view}.keyword`, '');
  const [status, setStatus] = useTabViewState(`CatalogueSection.${view}.status`, allStatuses);
  const [refine, setRefine] = useTabViewState(`CatalogueSection.${view}.refine`, '');
  const conditions = registryConditions(registry, { q: useSettledKeyword(keyword) });
  const { answer, pagination, retry } = useCatalogueCursor('customs', conditions, listPortsPaths, `listPortsPaths.${view}`);
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const pageRows: CatalogueRow[] =
    body === null
      ? []
      : body.outcome === 'CANDIDATE_PORTS_LISTED'
        ? portRows(body)
        : body.outcome === 'NODE_CUSTOMS_ZONES_LISTED'
          ? zoneRows(body, names)
          : pathRows(body).map((row) => ({ ...row, portLabel: placeLabel(names, row.port) }));
  const statusLabel = (row: CatalogueRow) => statusOf(row)?.label ?? '';
  const rows = pageRows.filter(
    (row) =>
      (status === allStatuses || statusLabel(row) === status) &&
      matchesSearch(refine, [row.portLabel, row.direction ? labelFor(row.direction) : undefined]),
  );

  return (
    <RouteWorkbench<CatalogueRow>
      title={info.title}
      subtitle="公司可以走的口岸，以及从哪个口岸、按哪个方向、用哪种申报模式报关；路线规划只在这些里面选。同一口岸或路径登过几版的，按生效先后排，旧的在前。"
      sections={sections}
      extraFilters={
        <>
          {body ? <PageOnlyNote>状态只筛本页</PageOnlyNote> : null}
          {view === 'paths' ? <PageOnlySearch value={refine} onChange={setRefine} subject="口岸名称、方向" /> : null}
        </>
      }
      answered={body !== null}
      rows={rows}
      rowKey={(row) => row.key}
      statusOf={statusOf}
      statusChips={body ? pageStatusChips(pageRows.map(statusLabel), status, setStatus) : undefined}
      onClearFilters={() => {
        setStatus(allStatuses);
        setRefine('');
      }}
      searchCells={() => []}
      search={{ value: keyword, onChange: setKeyword, pushedDown: true }}
      searchPlaceholder={searchPlaceholders[view]}
      columns={columnsOf[view]}
      renderDetail={(row, close) => (
        <CatalogueDetail
          view={view}
          row={row}
          onClose={close}
          // 网点关务区域按版推进：照抄网点与区域，起点留空要人填。
          onNewVersion={
            view === 'zones' && onNewVersion && row.zone
              ? () => onNewVersion('node-zone', nodeZoneNextVersionValues({ node: row.name, zone: row.zone ?? '' }))
              : undefined
          }
        />
      )}
      onRefresh={retry}
      pagination={pagination}
      viewState={catalogueViewState(answer, pageRows.length, retry, {
        module: info,
        endpoint: `GET /customs-ports-paths?registry=${registry}`,
        emptyTitle: emptyStates[view].title,
        emptyDescription: emptyStates[view].description,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

function PortsPathsWorkbench({ onNewVersion }: { onNewVersion?: (kind: PortsPathsRegistry, values: GuidedFormValues) => void }) {
  const [view, setView] = useTabViewState<View>('PortsPathsWorkbench.view', 'ports');
  const sections = <SectionTabs sections={views} active={view} onChange={setView} />;
  if (view !== 'regions') return <CatalogueSection key={view} view={view} sections={sections} onNewVersion={onNewVersion} />;
  // 区域维未建模：说「还不能在这里查看」，与「没有记录」「接入渠道未配置」都分开；不发请求。
  return (
    <RouteWorkbench<CatalogueRow>
      key={view}
      title={info.title}
      subtitle="公司可以走的口岸，以及从哪个口岸、按哪个方向、用哪种申报模式报关；路线规划只在这些里面选。"
      sections={sections}
      answered={false}
      rows={[]}
      rowKey={(row) => row.key}
      searchCells={(row) => [row.name]}
      searchPlaceholder="搜区域"
      columns={columnsOf.regions}
      renderDetail={() => null}
      viewState={{ kind: 'unconfigured' }}
      stateOverride={notConnectedOverride('可用区域还不能在这里查看', '可用区域的登记与查询还在建设中，这不是「没有区域」；口岸与申报路径两签已经可用。')}
    />
  );
}

// —— 登记签（ADR-0085，票 admin-write-faces/02 切片 02b）——

// 三册的读口 registry 词与登记口的类别词逐字相同，所以选册按钮直接取读面已有的词表，不为写签另造一套说法。
const registrationKinds: PortsPathsRegistry[] = ['candidate-port', 'declaration-path', 'node-zone'];

function registrationTargetsOf(choices: CustomsFormChoices): RegistrationTarget[] {
  return registrationKinds.map((kind) => ({
    id: kind,
    label: portsPathsRegistryLabels[kind],
    title: registrationTitles[kind],
    endpoint: `POST ${customsRegistrationEndpoints[kind]}`,
    snapshotHint: registrationFormHints[kind],
    form: customsRegistrationForm(kind, choices),
    snapshotFallback: registrationSnapshotHints[kind],
    submit: (snapshot: unknown) => registerCustomsConfiguration(kind, snapshot),
    outcomeLabels: registrationOutcomeLabels,
  }));
}

/** 「照这一版改出新版」带进登记签的那一份：哪一册、预填什么；序号每次加一，登记签据此整个重建。 */
interface NewVersionSeed {
  kind: PortsPathsRegistry;
  values: GuidedFormValues;
  serial: number;
}

/** 登记签：逐格填写，表单底下留着粘贴快照的原文框。挑选候选在这里读，没摆登记签就不读。 */
function PortsPathsRegistration({ seed }: { seed: NewVersionSeed | null }) {
  const choices = useCustomsFormChoices();
  const targets = useMemo(() => registrationTargetsOf(choices), [choices]);
  return (
    <MultiRegistrationPanel
      // 换一次预填就重建：上一份的草稿与答复不留在新的一份旁边。
      key={seed?.serial ?? 0}
      moduleId="customs-ports-paths"
      targets={targets}
      problemNote={problemNote}
      seedTargetId={seed?.kind}
      prefillByTarget={seed ? { [seed.kind]: seed.values } : undefined}
    />
  );
}

/**
 * 口岸与申报路径（customs-compliance）。词取两处原句：CONTEXT-MAP「customs-compliance ↔ network-routing」——关务提供合规候选区域、口岸、申报路径、限制及解除结果，路由
 * 只在合格候选中选择；customs-compliance CONTEXT.md 所有权句——本上下文拥有合规候选
 * 区域、口岸、申报路径和关务适用性判断。
 *
 * 页面不做任何选择动作：目录只登路径三维事实，路由在合格候选中选择是 network-routing
 * 的事；拟改路改变关务区域、口岸或报关服务方时，必须先请求新的关务适用性判断
 * （CONTEXT-MAP 原句）——那次判断的查阅口随判断链自己的票，不在本页两册之内。
 *
 * 读的三本册在工作台里切（未建模的区域如实占位），登记签在后：读写各占各的
 * 签，形同网络两页。登记签只有登记一个动作——登记册不可覆盖，更正是登一个更晚生效
 * 起点的新版（ADR-0070），所以没有行级编辑或删除面。墙降之前它必然答 403「接入渠道
 * 未配置」，那是诚实答案；墙降当天在装配点换真 Intake 即点亮，本页一行不用改。
 */
export function CustomsPortsPathsPage() {
  // 写入口按授予收起（ADR-0315）：明确没有登记册写授予时不摆登记签。
  const mayWrite = useMayWriteRegistry();
  const [tab, setTab] = useTabViewState('CustomsPortsPathsPage.tab', 'catalog');
  const [seed, setSeed] = useState<NewVersionSeed | null>(null);
  const startNewVersion = (kind: PortsPathsRegistry, values: GuidedFormValues) => {
    setSeed((previous) => ({ kind, values, serial: (previous?.serial ?? 0) + 1 }));
    setTab('register');
  };
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={mayWrite ? tab : 'catalog'} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="catalog">口岸与申报路径</TabsTrigger>
            {mayWrite ? <TabsTrigger value="register">登记</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="catalog" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <PortsPathsWorkbench onNewVersion={mayWrite ? startNewVersion : undefined} />
          </TabsContent>
          {mayWrite ? (
            <TabsContent value="register" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
              <PortsPathsRegistration seed={seed} />
            </TabsContent>
          ) : null}
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
