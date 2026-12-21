import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useAnswer, useRetryWhenChanged } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { VersionObjectPage } from './VersionObjectPage';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useRegisterList } from './register-list';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { ServiceProductFormRegistration } from './ServiceProductFormRegistration';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { listServiceProducts, type ServiceProductRecord } from './api';
import { nextRequest, newVersionFrom, type NewVersionRequest } from './new-version';
import { useReplaceDraftGuard } from './ReplaceDraftGuard';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { productKnownVersions } from './known-versions';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { versionHistoryOf } from './version-history';
import { versionPeriodText, versionStanding } from './version-period';
import { serviceProductDraftFromRecord } from './service-product-form';
import {
  serviceProductFormTargetOf,
  serviceProductsViewHash,
  serviceProductsViewOf,
  type ServiceProductsView,
} from './service-products-address';
import { RegisterView } from './RegisterView';
import { VersionStatusChips } from './VersionStatusChips';
import {
  groupedByObject,
  versionListConditions,
  versionPoolOf,
  type VersionFacts,
  type VersionStatusFilter,
} from './version-groups';
import { StatusPill } from '../../components/StatusPill';
import { labelOf, registrationTitles, serviceFormLabels } from './presentation';
import {
  serviceProductDeliveryAbsentNote,
  serviceProductFollowOn,
  serviceProductFormAbsent,
} from './service-product-readiness';
import {
  predecessorFormOf,
  predecessorNameOf,
  serviceProductFormAbsentText,
  serviceProductFormHashFor,
  type PredecessorForm,
  type PredecessorName,
} from './service-product-succession';
import { DeliveryConditionsCell } from './DeliveryConditionsCell';
import { ServiceProductHelp } from './ServiceProductHelp';
import { ServiceProductPublicationForm } from './ServiceProductPublicationForm';
import { ServiceProductNameCell } from './ServiceProductNameCell';
import { useMayWriteRegistry, useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';

const info = moduleInfoById['service-products'];

// 只列版本壳(MCP-3 裁决⑥)外加一节可缺的产品层交付条件(票 admin-write-faces/25 裁读回折进目录行):那一节照
// ServiceProductRecord.deliveryConditions 显,键缺席即这一版没有声明、显「未声明」不显默认,页面不拿别的键去推它在不在;
// 产品—渠道映射归渠道产品目录页上列,渠道账号授权不在读面体内,不以空列伪装已实现。
const productFacts = (row: ServiceProductRecord): VersionFacts => ({
  objectId: row.objectId,
  version: row.version,
  status: row.status,
  effectiveStartsAt: row.effectiveStartsAt,
});

// 主列只留扫目录要看的：产品与版本、形态、状态、交付条件、有效期。适用范围是打开这一版才读的决定，
// 只进详情（detailOnly），不跟产品标识、版本号一起折进「技术详情」。
// 右栏打开时收起次要列（hideWhenDetailOpen），窄栏里仍读得清主身份与状态。
function openFollowOn(hash: string) {
  window.location.hash = hash;
}

function productColumns(
  onRegister: ((row: ServiceProductRecord, predecessor: PredecessorForm | null) => void) | null,
  /** 名称补登之后重取目录；没有登记册授予的人给 null，名称一格只读。 */
  onNamed: (() => void) | null,
  /** 同一产品上一版登过的形态（service-product-succession.ts）：未登记那一格点名它，登记照它预填。 */
  predecessorOf: (row: ServiceProductRecord) => PredecessorForm | null,
  /** 同一产品上一版的名称：名称未登记那一格点名它，补登照它预填。 */
  predecessorName: (row: ServiceProductRecord) => PredecessorName | null,
): WorkbenchColumn<ServiceProductRecord>[] {
  return [
  {
    key: 'name-standing',
    header: '名称',
    detailOnly: true,
    render: (row) => (
      <ServiceProductNameCell key={`${row.objectId}@${row.version}`} record={row} predecessor={predecessorName(row)} onNamed={onNamed} />
    ),
  },
  {
    // 版本号与状态在面板标题上；名称登了以后标题换成名称，编号在这里还找得到。
    key: 'product-id',
    header: '产品编号',
    detailOnly: true,
    render: (row) => <span className="font-mono type-body leading-4">{row.objectId}</span>,
  },
  {
    key: 'form-standing',
    header: '服务形态',
    detailOnly: true,
    render: (row) =>
      serviceProductFormAbsent(row.form) ? (
        <div>
          {onRegister ? (
            <button
              type="button"
              className="type-body text-idpxyz-accent hover:underline"
              onClick={(event) => {
                event.stopPropagation();
                onRegister(row, predecessorOf(row));
              }}
            >
              未登记
            </button>
          ) : (
            <span className="text-idpxyz-textMuted">未登记</span>
          )}
          <p className="mt-0.5 type-caption text-idpxyz-textMuted">{serviceProductFormAbsentText(predecessorOf(row))}</p>
        </div>
      ) : (
        labelOf(serviceFormLabels, row.form ?? '')
      ),
  },
  {
    key: 'delivery-standing',
    header: '交付条件',
    detailOnly: true,
    render: (row) => (
      <DeliveryConditionsCell conditions={row.deliveryConditions} absentNote={serviceProductDeliveryAbsentNote} />
    ),
  },
  {
    key: 'follow-on',
    header: '引用这一版',
    detailOnly: true,
    render: () => (
      <div className="flex flex-col gap-2">
        {serviceProductFollowOn.map((item) => (
          <div key={item.hash}>
            <button
              type="button"
              className="type-body text-idpxyz-accent hover:underline"
              onClick={(event) => {
                event.stopPropagation();
                openFollowOn(item.hash);
              }}
            >
              {item.label}
            </button>
            <p className="type-caption text-idpxyz-textMuted">{item.note}</p>
          </div>
        ))}
      </div>
    ),
  },
  {
    key: 'product',
    header: '服务产品',
    tableOnly: true,
    render: (row) => (
      <div className="min-w-40">
        <p className="font-medium text-idpxyz-text">{row.displayName || row.objectId}</p>
        {row.displayName ? <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.objectId}</p> : null}
        <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">版本 {row.version}</p>
      </div>
    ),
  },
  {
    key: 'form',
    header: '服务形态',
    tableOnly: true,
    render: (row) =>
      serviceProductFormAbsent(row.form) ? (
        onRegister ? (
          <button
            type="button"
            className="type-body text-idpxyz-accent hover:underline"
            onClick={(event) => {
              event.stopPropagation();
              onRegister(row, predecessorOf(row));
            }}
          >
            未登记
          </button>
        ) : (
          <span className="text-idpxyz-textMuted">未登记</span>
        )
      ) : (
        labelOf(serviceFormLabels, row.form ?? '')
      ),
  },
  {
    key: 'status',
    header: '状态',
    tableOnly: true,
    render: (row) => <StatusPill code={versionStanding(row)} />,
  },
  {
    key: 'delivery-conditions',
    header: '交付条件',
    tableOnly: true,
    hideWhenDetailOpen: true,
    render: (row) => <DeliveryConditionsCell conditions={row.deliveryConditions} />,
  },
  {
    key: 'scope',
    header: '适用范围',
    detailOnly: true,
    render: (row) => (
      <span className="type-body leading-4">
        <span className="font-mono">{row.scope}</span>
        {row.scopeName ? <span className="text-idpxyz-text"> {row.scopeName}</span> : <span className="text-idpxyz-textMuted"> 未配置</span>}
      </span>
    ),
  },
  {
    key: 'effective',
    header: '有效期',
    hideWhenDetailOpen: true,
    render: (row) => <span className="font-mono type-body leading-4">{versionPeriodText(row.effectiveStartsAt, row.effectiveEndsAt, row)}</span>,
  },
  {
    key: 'published-at',
    header: '发布时间',
    hideWhenDetailOpen: true,
    render: (row) => <span className="font-mono type-body leading-4">{formatInstant(row.publishedAt)}</span>,
  },
];
}

const keyOf = (row: ServiceProductRecord) => `${row.objectId}@${row.version}`;

/** 照某一版发新版本时，那一版自己没登名称就带上更早那一版的：名称多半不改，漏带了新版又只剩编号。 */
function withInheritedName(row: ServiceProductRecord, pool: readonly ServiceProductRecord[]): ServiceProductRecord {
  const inherited = predecessorNameOf(row, pool);
  return inherited ? { ...row, displayName: inherited.name } : row;
}

// 渠道账号授权不在本端点体内，页面不以空列伪装该类读取已经实现；产品—渠道映射自
// 票 admin-remainder-mechanism-batch/02 起有自己的页（channel-product-catalog）与
// 端点，不并进本页——那边上列登记册信封，这边上列版本壳，行形状与修订轴不同。
//
// `refreshKey` 由页面递增：登记视图里的载体到达发布那一步时刷本读面，让新版本回到目录时立刻可见。
//
// 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：检索词沿地址上的 `?q=` 停稳后下推，「在用 / 其余」下推成 status
// 维，按产品号翻页（version-groups.ts）；换条件回第一页。检索覆盖哪几格以读口为准。
function ServiceProductVersionsWorkbench({
  refreshKey,
  onStartNewVersion,
  onOpenView,
  onRegisterForm,
}: {
  refreshKey: number;
  /** 右栏头部的「发新版本」：把这一版带去登记视图预填（票 party-commercial-uiux/14）。 */
  onStartNewVersion: (record: ServiceProductRecord) => void;
  /** 页头主动作：进「新增产品版本」。 */
  onOpenView: (view: ServiceProductsView) => void;
  /** 目录「未登记」：带这一版去登记形态，上一版登过的形态一并带去预填。 */
  onRegisterForm: (record: ServiceProductRecord, predecessor: PredecessorForm | null) => void;
}) {
  // 检索词在地址里（`?q=`）：别处的引用链接带着它过来，筛到那一条；刷新与换标签回来也还在。
  const [statusFilter, setStatusFilter] = useTabViewState<VersionStatusFilter>('ServiceProductVersionsWorkbench.statusFilter', 'all');
  const [search, setSearch] = useAddressKeyword();
  // 没有登记册配置写授予的操作者不摆发新版本与收尾（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  const conditions = versionListConditions(useSettledKeyword(search), statusFilter);
  const narrowed = catalogueConditionsNarrow(conditions);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listServiceProducts, 'listServiceProducts');
  // 这一页可能带着条件、也只是一页，缺同一产品被筛掉或落在页外的版本：右栏的历史与「收尾…」再并进不带条件的那一页（取数层
  // 缓存，发布表单与收尾对话框读的是同一份）。写口答到后那一页随参与方整域作废自己重取，游标这一页不在取数层里，由写后的
  // retry 重取。
  const unfiltered = useRegisterList(listServiceProducts);
  useRetryWhenChanged(refreshKey, retry);
  // 右栏里的「收尾…」：记下是哪一版，对话框据此重读册面（票 party-commercial-uiux/16）。
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  // 右栏里的那一行（票 commercial-registers-edit-containers/01）：行键，与详情抽屉时代同一个键。
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('ServiceProductVersionsWorkbench.selectedKey', null);

  const products = answer?.kind === 'outcome' ? answer.body.products : [];
  const unfilteredBody = unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null;
  // 同一产品的各版排在一起、新版在上；「在用」只看服务端答的状态（票 party-commercial-uiux/08）。
  const visibleProducts = groupedByObject(products, productFacts);
  const pool = versionPoolOf(products, unfilteredBody?.products ?? [], keyOf);
  const closable = closableKeys([
    ...(answer?.kind === 'outcome' ? productKnownVersions(answer.body) : []),
    ...(unfilteredBody ? productKnownVersions(unfilteredBody) : []),
  ]);
  const columns = productColumns(mayWrite ? onRegisterForm : null, mayWrite ? retry : null, (row) => predecessorFormOf(row, pool), (row) =>
    predecessorNameOf(row, pool),
  );

  return (
    <>
      <WorkbenchPageTemplate<ServiceProductRecord>
        title={info.title}
        titleHelp={<ServiceProductHelp />}
        viewStateKey="service-products"
        // 渠道账号的业务使用授权还没有读口，本页不为它留列。
        subtitle="我们对外卖的服务产品及其版本、形态与交付条件；要改条款就发新版本。产品能走哪些渠道，看「渠道产品」页"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={() => onOpenView('publish')}>
              新增产品版本
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜索服务产品或版本' }}
        // 胶囊常摆：筛空了也要能点回「全部」。
        extraFilters={<VersionStatusChips value={statusFilter} onChange={setStatusFilter} />}
        pagination={pagination}
        columns={columns}
        rows={visibleProducts}
        rowKey={keyOf}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText="这组条件下没有匹配的产品版本"
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('all');
        }}
        renderDetail={(key) => {
          const row = pool.find((candidate) => keyOf(candidate) === key);
          return row ? (
            <VersionDetailPanel<ServiceProductRecord>
              row={row}
              columns={columns}
              title={(record) => ({ objectId: record.displayName || record.objectId, version: record.version })}
              subtitle={(record) => `服务产品 · ${record.form ? labelOf(serviceFormLabels, record.form) : '形态未登记'}`}
              technical={(record) => [
                { label: '产品标识', value: record.objectId },
                { label: '版本号', value: record.version },
                { label: '服务形态码', value: record.form ?? '' },
              ]}
              status={versionStanding}
              history={(record) => versionHistoryOf(pool, record)}
              currentVersion={(record) => record.version}
              onSelectVersion={(version) => {
                const next = pool.find(
                  (candidate) => candidate.objectId === row.objectId && candidate.scope === row.scope && candidate.version === version,
                );
                if (next) setSelectedKey(keyOf(next));
              }}
              readOnly={!mayWrite}
              onOpenObjectPage={() => {
                window.location.hash = versionObjectHash('service-products', row.objectId, row.version);
              }}
              actions={(record) => (
                <>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => onStartNewVersion(withInheritedName(record, pool))}>
                    发新版本
                  </Button>
                  {closable.has(closureKeyOf(record)) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="type-body"
                      onClick={() => setClosing(closureTargetOf('SERVICE_PRODUCT', '服务产品', record))}
                    >
                      收尾…
                    </Button>
                  ) : null}
                </>
              )}
              onClose={() => setSelectedKey(null)}
            />
          ) : null;
        }}
        viewState={catalogueViewState(answer, products.length, retry, {
          module: info,
          endpoint: 'GET /commercial-service-products',
          emptyTitle: '还没有发布任何服务产品',
          emptyDescription: `合同、价格和接单规则都需要关联服务产品。发布后可在目录中补充产品形态。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '新增首个产品版本', onClick: () => onOpenView('publish') } : undefined,
          narrowed: narrowed || pastFirstPage(pagination),
        })}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={retry} />
    </>
  );
}

/**
 * 一版服务产品的对象页（票 commercial-version-object-pages/02）：内容按身份读回（新鲜），历史与可收尾判断从目录来。目录有页大小
 * 上限，读回的这一版不在目录里时把它补进历史池，至少列出自己。
 */
function ServiceProductObjectPage({ objectId, version }: VersionObjectAddress) {
  const mayWrite = useMayWriteRegistry();
  const readback = useAnswer(
    [partyAnswersDomain, 'commercial-version', 'SERVICE_PRODUCT', objectId, version],
    () => readCommercialVersion<ServiceProductRecord>('SERVICE_PRODUCT', objectId, version),
    { fresh: true },
  );
  const row = readVersionOf(readback.answer);
  const list = useRegisterList(listServiceProducts);
  const products = list.answer?.kind === 'outcome' ? list.answer.body.products : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? productKnownVersions(list.answer.body) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const historyPool = row && !products.some((candidate) => keyOf(candidate) === keyOf(row)) ? [...products, row] : products;
  const refresh = () => {
    readback.retry();
    list.retry();
  };
  const columns = productColumns(
    mayWrite
      ? (record, predecessor) => {
          window.location.hash = serviceProductFormHashFor('#/service-products', record, predecessor);
        }
      : null,
    mayWrite ? refresh : null,
    (record) => predecessorFormOf(record, historyPool),
    (record) => predecessorNameOf(record, historyPool),
  );
  return (
    <>
      <VersionObjectPage<ServiceProductRecord>
        kindLabel="服务产品"
        objectId={objectId}
        version={version}
        row={row}
        columns={columns}
        status={versionStanding}
        technical={(record) => [
          { label: '产品标识', value: record.objectId },
          { label: '版本号', value: record.version },
          { label: '服务形态码', value: record.form ?? '' },
        ]}
        history={row ? versionHistoryOf(historyPool, row) : []}
        onSelectVersion={(next) => {
          window.location.hash = versionObjectHash('service-products', objectId, next);
        }}
        actions={
          row && mayWrite && closable.has(closureKeyOf(row)) ? (
            <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(closureTargetOf('SERVICE_PRODUCT', '服务产品', row))}>
              收尾…
            </Button>
          ) : undefined
        }
        viewState={catalogueViewState(readback.answer, row ? 1 : 0, readback.retry, {
          module: info,
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription: '这个产品编号与版本号在本公司的册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => {
          window.location.hash = hashWithQueryValue('#/service-products', ADDRESS_KEYWORD_PARAM, objectId);
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

const viewTitles: Record<Exclude<ServiceProductsView, 'versions'>, { title: string; subtitle: string }> = {
  publish: { title: '新增产品版本', subtitle: '' },
  register: { title: registrationTitles['service-product-form'], subtitle: '改形态要发新版本' },
};

/**
 * 服务产品：目录工作台，外加两个登记视图（ADR-0085，票 admin-write-faces/02 切片 02c、09）。
 *
 * 容器照 commercial-registers-edit-containers 的决定：行详情在工作台右栏（VersionDetailPanel），「新增产品版本」「登记服务形态」是
 * 由地址决定的整页登记视图（RegisterView，`?tab=publish` / `?tab=register`），不再是列表旁边的签；收尾在对话框。登记视图进出照
 * 往来单位：自己压进去的用后退，刷新或直接落在视图上的用替换；有没提交的输入时「返回列表」先问一句。
 *
 * **「新增产品版本」是本册的运营主路径**（票 09，ADR-0101 决定八逐字段表单）：版本壳四格 + 有效起止 + 引用表，五步
 * 「表单 → 预览摘要 → 存为待批准 → 批准 → 发布」由公共半边的流程组件走；发布落定后目录读面刷新，回到目录新版本立刻可见。
 * JSON 镜像签留在商业规则与策略页作高级口，不因主路径落地而删。
 *
 * 登记视图「登记服务形态」只装服务形态一册，从目录「未登记」进入，带上这一版的产品、版本、适用范围。版本本身仍由发布口产生。
 * 形态钉在已发布的版本上：同一版本换个形态撞的是内容冲突，改形态要发新版本。JSON 在该页的技术详情里，不占主路径。
 */
export function ServiceProductsPage() {
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  const [refreshKey, setRefreshKey] = useState(0);
  // 地址是位置的唯一权威：视图从 hash 判（service-products-address.ts），只读本标签名下的地址变化。
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  // 对象地址先认（票 commercial-version-object-pages/02）：`#/service-products/<objectId>/<version>` 是一版的对象页。
  const object = versionObjectOf(hash, 'service-products');
  const requested = serviceProductsViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回目录，不留一块空白。
  const view: ServiceProductsView = mayWrite ? requested : 'versions';
  // 从目录压进登记视图的用后退回目录；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openView = (next: ServiceProductsView) => pushed.push(serviceProductsViewHash(window.location.hash, next));
  const leaveView = () => {
    setConfirmingLeave(false);
    if (pushed.back()) return;
    const next = serviceProductsViewHash(window.location.hash, 'versions');
    window.location.replace(next);
    setHash(next);
  };
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动（与公司主体页同一做法）。
  useEffect(() => {
    if (requested !== 'versions' && grant.settled && !grant.mayWrite) {
      const next = serviceProductsViewHash(window.location.hash, 'versions');
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  // 登记视图里的发布表单有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  const requestLeave = () => (hasUnsavedDraft(publicationGroup('SERVICE_PRODUCT')) ? setConfirmingLeave(true) : leaveView());

  // 右栏「发新版本」：记下是哪一版，进登记视图；发布表单据此预填并重建（票 party-commercial-uiux/14）。
  const [request, setRequest] = useState<NewVersionRequest<ServiceProductRecord> | null>(null);
  const beginNewVersion = (record: ServiceProductRecord) => {
    setRequest((previous) => nextRequest(previous, record));
    if (view !== 'publish') openView('publish');
  };
  // 登记视图里已填未发布的草稿要被换掉时先问一句（票 party-commercial-uiux/17）。
  const replaceGuard = useReplaceDraftGuard<ServiceProductRecord>(
    () => publicationGroup('SERVICE_PRODUCT'),
    beginNewVersion,
    '新增产品版本',
  );

  if (object) return <ServiceProductObjectPage key={`${object.objectId}@${object.version}`} {...object} />;

  const formTarget = serviceProductFormTargetOf(hash);
  if (view === 'publish' || view === 'register') {
    const heading = viewTitles[view];
    return (
      <RegisterView title={heading.title} subtitle={heading.subtitle} onBack={requestLeave}>
        {view === 'publish' ? (
          <ServiceProductPublicationForm
            // 同一版再发起一次、或换一版，表单整个重建，不留上一次的预览与草稿。
            key={request?.token ?? 0}
            onPublished={() => setRefreshKey((value) => value + 1)}
            start={
              request
                ? {
                    draft: serviceProductDraftFromRecord(request.source),
                    from: newVersionFrom('服务产品', request.source.objectId, request.source.version),
                  }
                : undefined
            }
          />
        ) : (
          <ServiceProductFormRegistration
            key={
              formTarget
                ? `${formTarget.productId}/${formTarget.version}/${formTarget.scope}`
                : 'blank'
            }
            target={formTarget}
            onRegistered={() => setRefreshKey((value) => value + 1)}
          />
        )}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="有内容还没有发布，离开后填写的内容不会保留。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveView}
          onCancel={() => setConfirmingLeave(false)}
        />
      </RegisterView>
    );
  }

  return (
    <>
      {replaceGuard.dialog}
      <ServiceProductVersionsWorkbench
        refreshKey={refreshKey}
        onStartNewVersion={replaceGuard.start}
        onOpenView={openView}
        onRegisterForm={(record, predecessor) => pushed.push(serviceProductFormHashFor(window.location.hash, record, predecessor))}
      />
    </>
  );
}
