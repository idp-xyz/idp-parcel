import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAnswer, useRetryWhenChanged } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { VersionObjectPage } from './VersionObjectPage';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useRegisterList } from './register-list';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { catalogueViewState } from '../catalogue-view';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { listSupplierAgreements, type SupplierAgreementRecord } from './api';
import { nextRequest, newVersionFrom, type NewVersionRequest } from './new-version';
import { useReplaceDraftGuard } from './ReplaceDraftGuard';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';
import { supplierAgreementDraftFromRecord, supplierAgreementScopeCaution } from './supplier-agreement-form';
import { VersionStatusChips } from './VersionStatusChips';
import { groupedByObject, versionListConditions, versionPoolOf, type VersionStatusFilter } from './version-groups';
import { versionStanding } from './version-period';
import { useCommercialNameDirectory, withRefLinks } from './RefLink';
import { withStatusBadge } from './detail-primitives';
import {
  supplierAgreementColumns,
  supplierAgreementRowsOf,
  supplierAgreementTechnicalRows,
  type SupplierAgreementRow,
} from './supplier-agreement-rows';
import { SupplierAgreementPublicationForm } from './SupplierAgreementPublicationForm';
import { agreementKnownVersions } from './known-versions';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionDetailPanel } from './VersionDetailPanel';
import { SigningEvidenceSection } from './SigningEvidenceSection';
import { RegisterView } from './RegisterView';
import {
  supplierAgreementsSupplierOf,
  supplierAgreementsViewHash,
  supplierAgreementsViewOf,
  type SupplierAgreementsView,
} from './supplier-agreements-address';
import { versionHistoryOf } from './version-history';
import { useMayWriteRegistry, useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';
import { listPriceCards } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { useLoaded } from './PublicationFormFields';
import { closedPriceCardVersions, purchasePlanParts } from './purchase-plan-pin';
import { chargeConditionsText, missesEveryCost } from './charge-conditions';
import type { NameDirectory } from './ref-links';
import { labelOf } from './presentation';
import type { ListColumn } from '../../templates';
import { supplierLiabilityLines } from './supplier-liability-terms';

// 价卡目录取一页只为在价格表那一格标出锁定着已收尾版本的协议；目录长过一页时，页外的版本不标，不当作没收尾。
const loadPriceCardsForPins = () => listPriceCards({ pageSize: 200 });

function useClosedPriceCards(): ReadonlySet<string> {
  const answer = useLoaded(loadPriceCardsForPins, { domain: pricingAnswersDomain });
  return useMemo(
    () => (answer?.kind === 'outcome' ? closedPriceCardVersions(answer.body.cards, new Date()) : new Set<string>()),
    [answer],
  );
}

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['supplier-agreements'];

// 列与行转写在 supplier-agreement-rows.ts（票 admin-write-faces/19）：版本壳之外，0021 正文逐键上列，正文在不在由
// 服务端的 contentRegistered 说，不拿正文键的有无去推。壳在正文缺是合法状态——壳可先入册，正文随「签订协议」登记视图登记——
// 目录里两态各有各的样子（「未登记」/「已登记」），布尔为真而键缺则如实点名为响应不合契约。
// 骨架期这里列过的结算条件仍不上：0021 正文里没有它（结算方式归「商业规则与策略」页的结算政策册），读口没有透，
// 不是转写漏了；采购价格条件在正文里是采购定价方案的引用串，按引用上列、不读方案内容。

// 右栏打开时收起的次要列：窄栏里仍读得清协议、供应商、我方与状态。
const hiddenWhenDetailOpen = new Set(['signingEvidence', 'purchasePlan', 'chargeConditions', 'agreementEffective']);

// 只在详情里摆的列：一行一句的条款放进目录表会把行撑高，目录要的是扫得快。
const detailOnly = new Set(['liability']);

const agreementStatusNotes: Readonly<Record<string, string>> = {
  PUBLISHED: '还没到生效时间',
  EFFECTIVE: '现在按这一版办',
  EXPIRED: '已经到期',
  RETIRED: '已经停用',
  SUPERSEDED: '已经停用',
};

/**
 * 目录表与详情共用的列。行模型给的是一行话；协议、价格表与收费三格在这里分行摆：价格表一张一行，在用协议锁定着停用版本的
 * 标红——照它一笔成本都算不出来，等账单对不上再回头找就晚了。运输与报关都没写怎么收费的只把字调淡、不标红：仓租这类费用的
 * 协议本来就不写，账单来了凭原件登记。
 */
function agreementColumns(directory: NameDirectory, closedCards: ReadonlySet<string>): ListColumn<SupplierAgreementRow>[] {
  const cells: Record<string, (row: SupplierAgreementRow) => ReactNode> = {
    identity: (row) => (
      <div className="min-w-40">
        <p className="font-mono font-medium text-idpxyz-text">{row.source.objectId}</p>
        <p className="mt-0.5 type-body leading-4 text-idpxyz-textMuted">版本 {row.source.version}</p>
        {row.values.contentRegistered === '已登记' ? null : (
          <p className="mt-0.5 type-body leading-4 text-idpxyz-danger">
            {row.source.contentRegistered ? row.values.contentRegistered : '还没有登记协议内容'}
          </p>
        )}
      </div>
    ),
    purchasePlan: (row) =>
      row.source.purchasePlan ? (
        <ul className="min-w-44 space-y-1">
          {[row.source.purchasePlan, ...(row.source.additionalPurchasePlans ?? [])].map((reference) => {
            const plan = purchasePlanParts(reference, closedCards);
            return (
              <li key={reference} className="leading-4">
                <p className="font-mono text-idpxyz-text">{plan.planId}</p>
                <p className={`font-sans type-caption ${plan.closed && inUse(row) ? 'text-idpxyz-danger' : 'text-idpxyz-textMuted'}`}>{plan.pin}</p>
              </li>
            );
          })}
        </ul>
      ) : (
        <span>{row.values.purchasePlan ?? '—'}</span>
      ),
    chargeConditions: (row) =>
      row.source.contentRegistered ? (
        <span className={missesEveryCost(row.source.chargeConditions) ? 'text-idpxyz-textMuted' : undefined}>
          {chargeConditionsText(row.source.chargeConditions)}
        </span>
      ) : (
        <span>—</span>
      ),
    liability: (row) => {
      const lines = supplierLiabilityLines(row.source.liability, directory.references);
      if (!row.source.contentRegistered) return <span>—</span>;
      if (lines.length === 0) return <span className="text-idpxyz-textMuted">没有约定</span>;
      return (
        <ul className="space-y-1">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      );
    },
  };
  return withRefLinks(withStatusBadge(supplierAgreementColumns), directory).map((column) => ({
    ...column,
    render: cells[column.id] ?? column.render,
  }));
}

const inUse = (row: SupplierAgreementRow) => versionStanding(row.source) === 'EFFECTIVE';

// 目录读面。reloadToken 由页面在登记视图落定后递增，让回到目录时立刻刷新可见（票 admin-write-faces/11 完成判据）。
//
// 读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/11）：检索词沿地址上的 `?q=` 停稳后下推，「在用 / 其余」下推成 status
// 维，按协议号翻页（version-groups.ts）；换条件回第一页。检索覆盖哪几格以读口为准（版本壳之外另有正文里的供应商、我方与价格表）。
function SupplierAgreementWorkbench({
  reloadToken,
  onStartNewVersion,
  onOpenPublish,
}: {
  reloadToken: number;
  /** 右栏头部的「签新版本」：把这一版带去登记视图预填（票 party-commercial-uiux/14）。 */
  onStartNewVersion: (record: SupplierAgreementRecord) => void;
  onOpenPublish: () => void;
}) {
  // 检索词在地址里（`?q=`）：别处的引用链接带着它过来，筛到那一条；刷新与换标签回来也还在。
  const [search, setSearch] = useAddressKeyword();
  const directory = useCommercialNameDirectory();
  const [statusFilter, setStatusFilter] = useTabViewState<VersionStatusFilter>('SupplierAgreementWorkbench.statusFilter', 'all');
  // 没有登记册配置写授予的操作者不摆发新版本与收尾（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  const conditions = versionListConditions(useSettledKeyword(search), statusFilter);
  const narrowed = catalogueConditionsNarrow(conditions);
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listSupplierAgreements, 'listSupplierAgreements');
  // 这一页可能带着条件、也只是一页，缺同一协议被筛掉或落在页外的版本：右栏的历史与「收尾…」再并进不带条件的那一页（取数层
  // 缓存，发布表单与收尾对话框读的是同一份）。写口答到后那一页随参与方整域作废自己重取，游标这一页由写后的 retry 重取。
  const unfiltered = useRegisterList(listSupplierAgreements);
  useRetryWhenChanged(reloadToken, retry);
  // 右栏里的「收尾…」：记下是哪一版，对话框据此重读册面（票 party-commercial-uiux/16）。
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  // 右栏里的那一行：行键，与详情抽屉时代同一个键（票 party-commercial-uiux/21）。
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('SupplierAgreementWorkbench.selectedKey', null);

  const closedCards = useClosedPriceCards();
  const rows = answer?.kind === 'outcome' ? supplierAgreementRowsOf(answer.body, closedCards) : [];
  const unfilteredBody = unfiltered.answer?.kind === 'outcome' ? unfiltered.answer.body : null;
  // 同一协议的各版排在一起、新版在上；「在用」只看服务端答的状态（票 party-commercial-uiux/08）。
  const visibleRows = groupedByObject(rows, (row) => row.version);
  const pool = versionPoolOf(rows, unfilteredBody ? supplierAgreementRowsOf(unfilteredBody, closedCards) : [], (row) => row.key);
  const closable = closableKeys([
    ...(answer?.kind === 'outcome' ? agreementKnownVersions(answer.body) : []),
    ...(unfilteredBody ? agreementKnownVersions(unfilteredBody) : []),
  ]);
  // 目录表与右栏详情用同一份列（引用链接与状态徽章已套好）；工作台的列按 key 认，照列的 id 搬过来。
  const detailColumns = agreementColumns(directory, closedCards);
  const workbenchColumns: WorkbenchColumn<SupplierAgreementRow>[] = detailColumns.filter((column) => !detailOnly.has(column.id)).map((column) => ({
    key: column.id,
    header: column.header,
    render: column.render,
    hideWhenDetailOpen: hiddenWhenDetailOpen.has(column.id),
  }));

  return (
    <>
      <WorkbenchPageTemplate<SupplierAgreementRow>
        title={info.title}
        viewStateKey="supplier-agreements"
        subtitle="和供应商签的协议：谁、按哪张价格表付钱、怎么收费、有效到什么时候；要改条款就签新版本"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenPublish}>
              签订协议
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜索协议、供应商或价格表' }}
        // 胶囊常摆：筛空了也要能点回「全部」。
        extraFilters={<VersionStatusChips value={statusFilter} onChange={setStatusFilter} />}
        pagination={pagination}
        columns={workbenchColumns}
        rows={visibleRows}
        rowKey={(row) => row.key}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText="这组条件下没有匹配的协议版本"
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('all');
        }}
        renderDetail={(key) => {
          const row = pool.find((candidate) => candidate.key === key);
          return row ? (
            <VersionDetailPanel<SupplierAgreementRow>
              row={row}
              columns={detailColumns}
              title={(record) => ({ objectId: record.source.objectId, version: record.source.version })}
              subtitle={(record) => `供应商协议 · ${labelOf(agreementStatusNotes, versionStanding(record.source))}`}
              technical={supplierAgreementTechnicalRows}
              status={(record) => versionStanding(record.source)}
              history={(record) => versionHistoryOf(pool.map((candidate) => candidate.source), record.source)}
              currentVersion={(record) => record.source.version}
              onSelectVersion={(version) => {
                const next = pool.find(
                  (candidate) =>
                    candidate.source.objectId === row.source.objectId &&
                    candidate.source.scope === row.source.scope &&
                    candidate.source.version === version,
                );
                if (next) setSelectedKey(next.key);
              }}
              readOnly={!mayWrite}
              onOpenObjectPage={() => {
                window.location.hash = versionObjectHash('supplier-agreements', row.source.objectId, row.source.version);
              }}
              actions={(record) => (
                <>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => onStartNewVersion(record.source)}>
                    签新版本
                  </Button>
                  {closable.has(closureKeyOf(record.source)) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="type-body"
                      onClick={() => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', record.source))}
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
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: info,
          endpoint: 'GET /commercial-supplier-agreements',
          emptyTitle: '还没有签订任何供应商协议',
          emptyDescription: `委托承运商或代理走货前，需要先签订协议。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '签订首份供应商协议', onClick: onOpenPublish } : undefined,
          narrowed: narrowed || pastFirstPage(pagination),
        })}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={retry} />
    </>
  );
}

/**
 * 供应商协议（party-commercial）。行对象是供应商商业协议版本：它定义可复用的采购条件、价格和结算责任，不等于一次实际运输
 * 委托、订舱、履约事实或供应商账单——实际委托快照归 transport-fulfillment，成本与应付归 settlement-accounting。
 *
 * 容器照 commercial-registers-edit-containers 的决定：目录是工作台、行详情在右栏，「签订协议」是由地址决定的整页登记视图
 * （`?tab=publish`），收尾在对话框。写签跟着读签走：发布落定的版本就在目录里，页面借 reloadToken 让它回到目录时立刻可见。
 * 受控发布的 JSON 镜像口留在「商业规则与策略」页作高级口，本页不重复摆。
 */
/** 一版供应商协议的对象页（票 commercial-version-object-pages/02）：内容按身份读回，历史与可收尾判断从目录来。 */
function SupplierAgreementObjectPage({ objectId, version }: VersionObjectAddress) {
  const mayWrite = useMayWriteRegistry();
  const directory = useCommercialNameDirectory();
  const readback = useAnswer(
    [partyAnswersDomain, 'commercial-version', 'SUPPLIER_AGREEMENT', objectId, version],
    () => readCommercialVersion<SupplierAgreementRecord>('SUPPLIER_AGREEMENT', objectId, version),
    { fresh: true },
  );
  const record = readVersionOf(readback.answer);
  const closedCards = useClosedPriceCards();
  const row = record ? supplierAgreementRowsOf({ agreements: [record] }, closedCards)[0] ?? null : null;
  const list = useRegisterList(listSupplierAgreements);
  const agreements = list.answer?.kind === 'outcome' ? list.answer.body.agreements : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? agreementKnownVersions(list.answer.body) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const historyPool =
    record && !agreements.some((candidate) => candidate.objectId === record.objectId && candidate.version === record.version)
      ? [...agreements, record]
      : agreements;
  const refresh = () => {
    readback.retry();
    list.retry();
  };
  return (
    <>
      <VersionObjectPage<SupplierAgreementRow>
        kindLabel="供应商协议"
        objectId={objectId}
        version={version}
        row={row}
        columns={agreementColumns(directory, closedCards)}
        status={(candidate) => versionStanding(candidate.source)}
        technical={supplierAgreementTechnicalRows}
        history={record ? versionHistoryOf(historyPool, record) : []}
        extraSections={
          record
            ? [
                {
                  id: 'signing-evidence',
                  title: '签署证据',
                  content: <SigningEvidenceSection kind="SUPPLIER_AGREEMENT" objectId={objectId} version={version} mayWrite={mayWrite} />,
                },
              ]
            : undefined
        }
        onSelectVersion={(next) => {
          window.location.hash = versionObjectHash('supplier-agreements', objectId, next);
        }}
        actions={
          record && mayWrite && closable.has(closureKeyOf(record)) ? (
            <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(closureTargetOf('SUPPLIER_AGREEMENT', '供应商协议', record))}>
              收尾…
            </Button>
          ) : undefined
        }
        viewState={catalogueViewState(readback.answer, row ? 1 : 0, readback.retry, {
          module: info,
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription: '这个协议编号与版本号在本公司的册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => {
          window.location.hash = hashWithQueryValue('#/supplier-agreements', ADDRESS_KEYWORD_PARAM, objectId);
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

export function SupplierAgreementsPage() {
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  const [reloadToken, setReloadToken] = useState(0);
  // 地址是位置的唯一权威：视图从 hash 判（supplier-agreements-address.ts），只读本标签名下的地址变化。
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  // 对象地址先认（票 commercial-version-object-pages/02）。
  const object = versionObjectOf(hash, 'supplier-agreements');
  const requested = supplierAgreementsViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回目录，不留一块空白。
  const view: SupplierAgreementsView = mayWrite ? requested : 'catalogue';
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动。
  useEffect(() => {
    if (requested === 'publish' && grant.settled && !grant.mayWrite) {
      const next = supplierAgreementsViewHash(window.location.hash, 'catalogue');
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  // 从目录压进登记视图的用后退回目录；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openPublish = () => pushed.push(supplierAgreementsViewHash(window.location.hash, 'publish'));
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveView = () => {
    setConfirmingLeave(false);
    if (pushed.back()) return;
    const next = supplierAgreementsViewHash(window.location.hash, 'catalogue');
    window.location.replace(next);
    setHash(next);
  };
  // 登记视图里的发布表单有没提交的输入时先问一句（票 party-commercial-uiux/17 的登记簿）。
  const requestLeave = () => (hasUnsavedDraft(publicationGroup('SUPPLIER_AGREEMENT')) ? setConfirmingLeave(true) : leaveView());

  // 右栏「签新版本」：记下是哪一版，进登记视图；发布表单据此预填并重建（票 party-commercial-uiux/14）。
  const [request, setRequest] = useState<NewVersionRequest<SupplierAgreementRecord> | null>(null);
  const names = useCommercialNameDirectory();
  const beginNewVersion = (record: SupplierAgreementRecord) => {
    setRequest((previous) => nextRequest(previous, record));
    if (view !== 'publish') openPublish();
  };
  // 登记视图里已填未发布的草稿要被换掉时先问一句（票 party-commercial-uiux/17）。
  const replaceGuard = useReplaceDraftGuard<SupplierAgreementRecord>(
    () => publicationGroup('SUPPLIER_AGREEMENT'),
    beginNewVersion,
    '签订协议',
  );

  if (object) return <SupplierAgreementObjectPage key={`${object.objectId}@${object.version}`} {...object} />;

  if (view === 'publish') {
    return (
      <RegisterView title="签订协议" subtitle="和谁签、按哪张价格表付钱、怎么收费；填好 → 预览 → 存为待批准 → 批准 → 发布" onBack={requestLeave}>
        <SupplierAgreementPublicationForm
          // 同一版再发起一次、或换一版，表单整个重建，不留上一次的预览与草稿。
          // 带着供应商进来的（往来单位页的「下一步」）也按它重建：换一家进来，表单不留上一家的草稿。
          key={request?.token ?? `supplier:${supplierAgreementsSupplierOf(hash)}`}
          initialSupplier={supplierAgreementsSupplierOf(hash)}
          onPublished={() => setReloadToken((value) => value + 1)}
          start={
            request
              ? {
                  draft: supplierAgreementDraftFromRecord(request.source),
                  from: newVersionFrom('供应商协议', request.source.objectId, request.source.version),
                  caution: supplierAgreementScopeCaution(request.source, (scope) => names.scopes.get(scope) ?? scope),
                }
              : undefined
          }
        />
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
      <SupplierAgreementWorkbench reloadToken={reloadToken} onStartNewVersion={replaceGuard.start} onOpenPublish={openPublish} />
    </>
  );
}
