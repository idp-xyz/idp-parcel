import { useEffect, useState } from 'react';
import { partyAnswersDomain } from './party-writes';
import { useAnswer } from '../../query/answers';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { Button, ConfirmDialog, Input, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ListPageTemplate, WorkbenchPageTemplate, type ListColumn, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { RegistrationAnswerNote, type RegistrationPanelState } from '../../components/registration';
import { dangerActionClass, primaryActionClass } from '../../components/primary-action';
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { currentDisplayTimeZone } from '../moment';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import {
  channelAccountUseOutcomeLabels,
  listChannelAccountUses,
  listChannelProductRevisions,
  listChannelProducts,
  listProductChannelMappingRevisions,
  listProductChannelMappings,
  registerCommercial,
  type ChannelAccountUseRecord,
  type ChannelProductRecord,
  type ProductChannelMappingRecord,
} from './api';
import { ChannelAccountUseForm } from './ChannelAccountUseForm';
import { ChannelProductForm } from './ChannelProductForm';
import { ProductChannelMappingForm } from './ProductChannelMappingForm';
import { RefLink, useNameDirectory } from './RefLink';
import type { NameDirectory } from './ref-links';
import { VersionDetailPanel, type DetailColumn } from './VersionDetailPanel';
import { RegisterView } from './RegisterView';
import { KeepAliveTabs, KeepAliveTabsContent } from './keep-alive-tabs';
import { Field, useLoaded } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import { mappingHistoryOf } from './mapping-history';
import { problemNote, registrationTitles, updateOrdinalLabel } from './presentation';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { entryHint } from '../operator-grants';
import { channelProductDraftFromRecord, type ChannelProductDraft } from './channel-product-form';
import { channelAccountUseStandingLabel, channelProductHistoryOf, channelProductStandingLabel } from './channel-product-rows';
import { revocationPayload, revocationProblem, type RevocationDraft } from './channel-account-use-form';
import {
  channelProductCatalogListOf,
  channelProductCatalogViewHash,
  channelProductCatalogViewOf,
  isChannelProductCatalogRegisterView,
  type ChannelProductCatalogRegister,
  type ChannelProductCatalogView,
} from './channel-product-catalog-address';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['channel-product-catalog'];

/** 渠道产品册的第一页按编号索引，给映射与授权两本册的渠道格配名称；读不到就是空表，格里照样显编号。 */
function useChannelProductIndex(): ReadonlyMap<string, ChannelProductRecord> {
  const answer = useLoaded(listChannelProducts);
  return new Map(answer?.kind === 'outcome' ? answer.body.channelProducts.map((row) => [row.channelProductId, row]) : []);
}

function ChannelCell({ id, index }: { id: string; index: ReadonlyMap<string, ChannelProductRecord> }) {
  const known = index.get(id);
  return known ? (
    <div>
      <p className="type-value">{known.name}</p>
      <p className="font-mono type-caption text-idpxyz-breadcrumb">{id}</p>
    </div>
  ) : (
    <p className="font-mono type-body leading-4">{id}</p>
  );
}

function partyCell(id: string | undefined, directory: NameDirectory) {
  return id ? <RefLink kind="party" id={id} directory={directory} /> : <span className="text-idpxyz-textMuted">—</span>;
}

function channelProductColumns(directory: NameDirectory, at: Date): DetailColumn<ChannelProductRecord>[] {
  return [
    {
      id: 'channel',
      header: '渠道产品',
      render: (row) => (
        <div className="min-w-44">
          <p className="type-value">{row.name}</p>
          <p className="mt-0.5 font-mono type-caption text-idpxyz-breadcrumb">{row.channelProductId}</p>
        </div>
      ),
    },
    { id: 'provider', header: '渠道服务方', render: (row) => partyCell(row.providerPartyId, directory) },
    { id: 'carrier', header: '标称承运商', render: (row) => partyCell(row.carrierPartyId, directory) },
    { id: 'standing', header: '状态', render: (row) => channelProductStandingLabel(row, at) },
    {
      id: 'effective',
      header: '有效期',
      render: (row) => <span className="font-mono type-body leading-4">{formatRange(row.effectiveStartsAt, row.effectiveEndsAt)}</span>,
    },
  ];
}

/**
 * 渠道产品册：本公司在哪家服务方那里买了哪几项服务。映射与账号使用授权只收这里登过、在它们开始那一刻有效的渠道产品。
 * 行是每个渠道产品的最新一笔修订；右栏看整条修订链，「接着改这一条」带着最新一笔的内容去登下一笔（停用即填结束时间）。
 */
function ChannelProductsWorkbench({
  mayWrite,
  onOpenRegister,
  onContinue,
}: {
  mayWrite: boolean;
  onOpenRegister: () => void;
  onContinue: (record: ChannelProductRecord) => void;
}) {
  const [search, setSearch] = useAddressKeyword();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revisionNo, setRevisionNo] = useState<number | null>(null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(conditions, listChannelProducts);
  const products = answer?.kind === 'outcome' ? answer.body.channelProducts : [];
  const directory = useNameDirectory();
  const columns = channelProductColumns(directory, new Date());
  const workbenchColumns: WorkbenchColumn<ChannelProductRecord>[] = columns.map((column, index) => ({
    key: column.id ?? String(index),
    header: column.header,
    render: column.render,
    hideWhenDetailOpen: index >= 2,
  }));

  const revisions = useAnswer(
    [partyAnswersDomain, 'channel-product', selectedId ?? '', 'revisions'],
    () => listChannelProductRevisions(selectedId ?? ''),
    { enabled: selectedId !== null },
  ).answer;
  const chain =
    revisions?.kind === 'outcome' && revisions.body.channelProductId === selectedId ? revisions.body.revisions : null;
  const select = (key: string | null) => {
    setSelectedId(key);
    setRevisionNo(null);
  };

  return (
    <WorkbenchPageTemplate<ChannelProductRecord>
      title={info.title}
      viewStateKey="channel-product-catalog"
      subtitle="本公司在哪家服务方那里买了哪几项寄递服务；产品渠道设置、账号授权与择优都只认这里登过的"
      onRefresh={retry}
      refreshing={answer === null}
      primaryAction={
        mayWrite ? (
          <Button variant="default" className={primaryActionClass} onClick={onOpenRegister}>
            {registrationTitles['channel-product']}
          </Button>
        ) : undefined
      }
      search={{ value: search, onChange: setSearch, placeholder: '搜索渠道产品名称、编号或服务方' }}
      pagination={pagination}
      columns={workbenchColumns}
      rows={products}
      rowKey={(row) => row.channelProductId}
      selectedKey={selectedId}
      onSelect={select}
      noMatchText="没有匹配的渠道产品"
      onClearFilters={() => setSearch('')}
      renderDetail={(key) => {
        const latest = products.find((row) => row.channelProductId === key);
        if (!latest) return null;
        const selected = (revisionNo !== null ? chain?.find((row) => row.revision === revisionNo) : null) ?? latest;
        return (
          <VersionDetailPanel<ChannelProductRecord>
            row={selected}
            columns={columns}
            title={(row) => ({ objectId: row.name, version: row.channelProductId })}
            subtitle={(row) => `渠道产品 · ${updateOrdinalLabel(row.revision)}`}
            technical={(row) => [
              { label: '渠道产品编号', value: row.channelProductId },
              { label: '修订号', value: String(row.revision) },
              { label: '登记依据', value: row.basis },
              { label: '登记时间', value: formatInstant(row.registeredAt) },
            ]}
            history={() => (chain ? channelProductHistoryOf(chain) : [])}
            currentVersion={(row) => String(row.revision)}
            onSelectVersion={(version) => setRevisionNo(Number(version))}
            emptyHistoryNote={revisions === null ? '正在读取变更记录…' : '没能读到变更记录，稍后重新打开再看。'}
            actions={
              mayWrite
                ? () => (
                    <Button variant="outline" onClick={() => onContinue(latest)}>
                      接着改这一条
                    </Button>
                  )
                : undefined
            }
            onClose={() => select(null)}
          />
        );
      }}
      viewState={catalogueViewState(answer, products.length, retry, {
        module: info,
        endpoint: 'GET /commercial-channel-products',
        emptyTitle: '还没有登记任何渠道产品',
        emptyDescription: `没有渠道产品，产品渠道设置与账号授权都无从指起。${entryHint(mayWrite, `用页头的「${registrationTitles['channel-product']}」登记第一个。`)}`,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/**
 * 产品渠道设置：行对象是产品—渠道映射的最新登记修订——服务产品版本 × 渠道产品 × 有效区间。映射只定义新渠道决策的候选范围，
 * 不把候选伪装成实际选择；某次交易实际用了哪个渠道由拥有该交易的上下文记录。调整绑定或区间形成新修订，不覆盖历史。
 */
function ProductChannelMappingWorkbench({ mayWrite, onOpenRegister }: { mayWrite: boolean; onOpenRegister: () => void }) {
  const [search, setSearch] = useAddressKeyword();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(conditions, listProductChannelMappings);
  const mappings = answer?.kind === 'outcome' ? answer.body.mappings : [];
  const channelIndex = useChannelProductIndex();

  // 主列只留运营要看的：服务产品、能走的渠道、有效期、登记时间；映射标识、修订号与登记依据进右栏详情的「技术详情」。
  const columns: DetailColumn<ProductChannelMappingRecord>[] = [
    {
      id: 'product',
      header: '服务产品',
      render: (row) => (
        <div className="min-w-44">
          <p>
            <RefLink kind="service-product" id={row.productObjectId} />
          </p>
          <p className="mt-0.5 font-mono type-body leading-4 text-idpxyz-textMuted">{row.productVersionLabel}</p>
        </div>
      ),
    },
    {
      id: 'channels',
      header: '可走的渠道',
      // 空数组是显式登记的“未配置”声明（该产品尚无可用渠道候选），如实显示这句话而不是留白——留白读起来像数据缺件，
      // 而这格恰恰是登记者说出的内容。
      render: (row) =>
        row.channels.length > 0 ? (
          <div className="flex min-w-44 flex-col gap-1">
            {row.channels.map((channel) => (
              <ChannelCell key={channel} id={channel} index={channelIndex} />
            ))}
          </div>
        ) : (
          <span className="text-idpxyz-textMuted">未配置：这个产品还没有可用渠道</span>
        ),
    },
    {
      id: 'effective',
      header: '有效期',
      render: (row) => <span className="font-mono type-body leading-4">{formatRange(row.effectiveStartsAt, row.effectiveEndsAt)}</span>,
    },
    {
      id: 'registered-at',
      header: '登记时间',
      render: (row) => <span className="font-mono type-body leading-4">{formatInstant(row.registeredAt)}</span>,
    },
  ];
  const workbenchColumns: WorkbenchColumn<ProductChannelMappingRecord>[] = columns.map((column, index) => ({
    key: column.id ?? String(index),
    header: column.header,
    render: column.render,
    hideWhenDetailOpen: index >= 2,
  }));

  const [revisionNo, setRevisionNo] = useState<number | null>(null);
  // 点开一行才读这个映射的整条修订链；键带映射标识，换行就是另一份，上一行的答案后到也落不到这一行上。
  const revisions = useAnswer(
    [partyAnswersDomain, 'product-channel-mapping', selectedId ?? '', 'revisions'],
    () => listProductChannelMappingRevisions(selectedId ?? ''),
    { enabled: selectedId !== null },
  ).answer;
  const chain =
    revisions?.kind === 'outcome' && revisions.body.mappingId === selectedId ? revisions.body.revisions : null;
  const historyNote =
    revisions === null
      ? '正在读取变更记录…'
      : chain === null
        ? '没能读到变更记录，稍后重新打开这个产品的渠道设置再看。'
        : '这个产品的渠道设置还没有改过。';
  const select = (key: string | null) => {
    setSelectedId(key);
    setRevisionNo(null);
  };

  return (
    <WorkbenchPageTemplate<ProductChannelMappingRecord>
      title="产品渠道设置"
      viewStateKey="channel-product-catalog-mappings"
      subtitle="每个服务产品能走哪些渠道产品；下单择优只在这些渠道里选"
      onRefresh={retry}
      refreshing={answer === null}
      primaryAction={
        mayWrite ? (
          <Button variant="default" className={primaryActionClass} onClick={onOpenRegister}>
            设置产品渠道
          </Button>
        ) : undefined
      }
      search={{ value: search, onChange: setSearch, placeholder: '搜索服务产品或渠道' }}
      pagination={pagination}
      columns={workbenchColumns}
      rows={mappings}
      rowKey={(row) => row.mappingId}
      selectedKey={selectedId}
      onSelect={select}
      noMatchText="没有匹配的产品渠道设置"
      onClearFilters={() => setSearch('')}
      renderDetail={(key) => {
        const latest = mappings.find((row) => row.mappingId === key);
        if (!latest) return null;
        const selected = (revisionNo !== null ? chain?.find((row) => row.revision === revisionNo) : null) ?? latest;
        return (
          <VersionDetailPanel<ProductChannelMappingRecord>
            row={selected}
            columns={columns}
            title={(row) => ({ objectId: row.productObjectId, version: row.productVersionLabel })}
            subtitle={(row) => `产品渠道设置 · ${updateOrdinalLabel(row.revision)}`}
            technical={(row) => [
              { label: '映射标识', value: row.mappingId },
              { label: '修订号', value: String(row.revision) },
              { label: '产品标识', value: row.productObjectId },
              { label: '登记依据', value: row.basis },
            ]}
            history={() => (chain ? mappingHistoryOf(chain) : [])}
            currentVersion={(row) => String(row.revision)}
            onSelectVersion={(version) => setRevisionNo(Number(version))}
            emptyHistoryNote={historyNote}
            onClose={() => select(null)}
          />
        );
      }}
      viewState={catalogueViewState(answer, mappings.length, retry, {
        module: info,
        endpoint: 'GET /commercial-product-channel-mappings',
        emptyTitle: '还没有给任何产品设置渠道',
        emptyDescription: `产品没有可走的渠道，渠道择优就无从选起。${entryHint(mayWrite, '用页头的「设置产品渠道」登记第一条。')}`,
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/**
 * 撤销一笔授权：持有人收回授权的依据与时刻。撤销以新修订追加，册上那一行不会消失，状态变成已撤销。
 */
function RevokeAuthorizationDialog({ target, onClose }: { target: ChannelAccountUseRecord | null; onClose: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<RevocationDraft>({ basis: '', revokedAt: '' });
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  useEffect(() => {
    setDraft({ basis: '', revokedAt: '' });
    setAttempted(false);
    setState({ kind: 'idle' });
  }, [target?.authorizationId]);
  if (target === null) return null;
  const problem = attempted ? revocationProblem(draft, timeZone) : null;
  const busy = state.kind === 'submitting';
  const revoke = () => {
    setAttempted(true);
    const payload = revocationPayload(target.authorizationId, draft, timeZone);
    if (payload === null) return;
    setState({ kind: 'submitting' });
    void registerCommercial('channel-account-use-revocation', payload).then((answer) => setState({ kind: 'answered', answer }));
  };
  const answered = state.kind === 'answered';
  return (
    <ConfirmDialog
      renderFooter={confirmDialogFooter}
      open
      tone="danger"
      title={registrationTitles['channel-account-use-revocation']}
      message={`撤销 ${target.authorizationId}：持有人收回在 ${target.channel} 上用账号 ${target.account} 的授权。撤销后这笔授权不能再被择优取数引用。`}
      extraContent={
        <div className="flex flex-col gap-3">
          <Field label="撤销依据 *" path="basis" problems={{}}>
            <Input
              value={draft.basis}
              disabled={busy || answered}
              className="type-value"
              placeholder="持有人收回授权的单据编号"
              onChange={(event) => setDraft({ ...draft, basis: event.target.value })}
            />
          </Field>
          <WallTimeField
            label="撤销时间 *"
            path="revokedAt"
            problems={{}}
            value={draft.revokedAt}
            locked={busy || answered}
            timeZone={timeZone}
            plain
            onChange={(value) => setDraft({ ...draft, revokedAt: value })}
          />
          {problem ? <p className="type-body text-idpxyz-danger">{problem}</p> : null}
          <RegistrationAnswerNote
            state={state}
            owner={info.owner}
            outcomeLabels={channelAccountUseOutcomeLabels}
            problemNote={problemNote}
          />
        </div>
      }
      confirmLabel={answered ? '关闭' : busy ? '撤销中…' : '撤销'}
      cancelLabel={answered ? '关闭' : '不撤销'}
      onConfirm={answered ? onClose : revoke}
      onCancel={onClose}
    />
  );
}

/**
 * 账号使用授权册：账号持有人允许被授权人在哪个渠道产品上、哪个范围里、哪段期间用这个账号。行是每笔授权的最新修订；
 * 状态由撤销与区间对此刻现算。撤销以新修订追加，不删行。
 */
function ChannelAccountUsesTable({ mayWrite, onOpenRegister }: { mayWrite: boolean; onOpenRegister: () => void }) {
  const [search, setSearch] = useAddressKeyword();
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(conditions, listChannelAccountUses);
  const uses = answer?.kind === 'outcome' ? answer.body.channelAccountUses : [];
  const directory = useNameDirectory();
  const channelIndex = useChannelProductIndex();
  const [revoking, setRevoking] = useState<ChannelAccountUseRecord | null>(null);
  const now = new Date();

  const columns: ListColumn<ChannelAccountUseRecord>[] = [
    { id: 'channel', header: '渠道产品', render: (row) => <ChannelCell id={row.channel} index={channelIndex} /> },
    {
      id: 'account',
      header: '账号 · 授权编号',
      render: (row) => (
        <div>
          <p className="font-mono type-body leading-4">{row.account}</p>
          <p className="font-mono type-caption text-idpxyz-breadcrumb">{row.authorizationId}</p>
        </div>
      ),
    },
    { id: 'grantor', header: '账号持有人', render: (row) => partyCell(row.grantor, directory) },
    { id: 'grantee', header: '被授权人', render: (row) => partyCell(row.grantee, directory) },
    { id: 'scope', header: '业务范围', className: 'font-mono type-body leading-4', render: (row) => row.scope },
    {
      id: 'effective',
      header: '有效期',
      className: 'font-mono type-body leading-4',
      render: (row) => formatRange(row.effectiveStartsAt, row.effectiveEndsAt),
    },
    {
      id: 'standing',
      header: '状态',
      className: 'whitespace-nowrap',
      render: (row) =>
        row.status === 'REVOKED' && row.revokedAt ? (
          <div>
            <p>已撤销</p>
            <p className="font-mono type-caption text-idpxyz-breadcrumb">{formatInstant(row.revokedAt)}</p>
          </div>
        ) : (
          channelAccountUseStandingLabel(row, now)
        ),
    },
    ...(mayWrite
      ? [
          {
            id: 'actions',
            header: '',
            render: (row: ChannelAccountUseRecord) =>
              row.status === 'PUBLISHED' ? (
                <Button variant="outline" size="sm" className={`${dangerActionClass} whitespace-nowrap`} onClick={() => setRevoking(row)}>
                  撤销
                </Button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <>
      <ListPageTemplate<ChannelAccountUseRecord>
        title="账号使用授权"
        description="谁的账号、允许谁在哪个渠道产品上用、管哪片业务、到什么时候；技术上连得通不等于业务上获得授权"
        search={{ value: search, onChange: setSearch, placeholder: '搜索授权编号、账号、持有人或渠道' }}
        filterSummary={answer?.kind === 'outcome' ? `本页 ${uses.length} 笔授权` : undefined}
        headerActions={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenRegister}>
              {registrationTitles['channel-account-use']}
            </Button>
          ) : undefined
        }
        columns={columns}
        rows={uses}
        rowKey={(row) => row.authorizationId}
        emptyRowsNote="当前检索条件下没有匹配的授权"
        pagination={pagination}
        viewState={catalogueViewState(answer, uses.length, retry, {
          module: info,
          endpoint: 'GET /commercial-channel-account-uses',
          emptyTitle: '还没有登记任何账号使用授权',
          emptyDescription: `择优取数要指明每个渠道走哪笔授权。${entryHint(mayWrite, `用页头的「${registrationTitles['channel-account-use']}」登记第一笔。`)}`,
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
      <RevokeAuthorizationDialog
        target={revoking}
        onClose={() => {
          setRevoking(null);
          retry();
        }}
      />
    </>
  );
}

const registerHeadings: Record<ChannelProductCatalogRegister, { title: string; subtitle: string }> = {
  'register-product': {
    title: registrationTitles['channel-product'],
    subtitle: '在哪家服务方那里买的哪一项服务；经渠道商买的，服务方填渠道商',
  },
  register: { title: '设置产品渠道', subtitle: '哪个服务产品能走哪些渠道产品；下单择优只在这些渠道里选' },
  'register-account-use': {
    title: registrationTitles['channel-account-use'],
    subtitle: '账号持有人允许谁在哪个渠道产品上用这个账号；业务未授权不登',
  },
};

/**
 * 渠道产品（party-commercial）：渠道产品册、产品渠道设置、账号使用授权三本册分签，外加各自的整页登记视图（RegisterView）。
 *
 * 三本册同页分签而不并表：渠道产品是本公司买的服务本身，映射说哪个服务产品能走它，授权说用谁的账号走它——三者各自按修订
 * 推进、各有各的生命周期，并进一张表会让一个「停用」在三种含义间相互冒充。
 *
 * 视图由地址决定（channel-product-catalog-address.ts）：列表之间换签只替换地址；进登记视图压一条历史、出来后退或替换；
 * 表单里有没提交的输入时「返回列表」先问。
 */
export function ChannelProductCatalogPage() {
  // 没有登记册配置写授予的操作者不摆登记入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  // 地址是位置的唯一权威：视图从 hash 判，只读本标签名下的地址变化。
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  const requested = channelProductCatalogViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回对应的列表，不留一块空白。
  const view: ChannelProductCatalogView =
    !mayWrite && isChannelProductCatalogRegisterView(requested) ? channelProductCatalogListOf(requested) : requested;
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动。
  useEffect(() => {
    if (isChannelProductCatalogRegisterView(requested) && grant.settled && !grant.mayWrite) {
      const next = channelProductCatalogViewHash(window.location.hash, channelProductCatalogListOf(requested));
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  const replaceView = (next: ChannelProductCatalogView) => {
    const target = channelProductCatalogViewHash(window.location.hash, next);
    window.history.replaceState(window.history.state, '', target);
    setHash(target);
  };
  // 从列表压进登记视图的用后退回列表；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openView = (next: ChannelProductCatalogRegister) => pushed.push(channelProductCatalogViewHash(window.location.hash, next));
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveView = () => {
    setConfirmingLeave(false);
    if (pushed.back()) return;
    replaceView(channelProductCatalogListOf(view));
  };
  // 表单报上来的「有没提交的输入」：记进登记簿（刷新、关页也会被拦），「返回列表」前照它问。
  const [unsaved, setUnsaved] = useState(false);
  useUnsavedGuard(registrationGroup('product-channel-mapping'), view === 'register' && unsaved);
  useUnsavedGuard(registrationGroup('channel-product'), view === 'register-product' && unsaved);
  useUnsavedGuard(registrationGroup('channel-account-use'), view === 'register-account-use' && unsaved);
  const requestLeave = () => (unsaved ? setConfirmingLeave(true) : leaveView());

  // 渠道产品行上的「接着改这一条」：带着那一笔的内容进登记视图；token 变了表单整个重建，不留上一次的输入。
  const [continued, setContinued] = useState<{ token: number; draft: ChannelProductDraft } | null>(null);
  const continueProduct = (record: ChannelProductRecord) => {
    setContinued((previous) => ({ token: (previous?.token ?? 0) + 1, draft: channelProductDraftFromRecord(record, currentDisplayTimeZone()) }));
    openView('register-product');
  };
  const openRegister = (next: ChannelProductCatalogRegister) => {
    if (next === 'register-product') setContinued(null);
    openView(next);
  };

  if (isChannelProductCatalogRegisterView(view)) {
    const heading = registerHeadings[view];
    return (
      <RegisterView title={heading.title} subtitle={heading.subtitle} onBack={requestLeave}>
        {view === 'register-product' ? (
          <ChannelProductForm key={continued?.token ?? 0} start={continued?.draft} onUnsavedChange={setUnsaved} />
        ) : view === 'register' ? (
          <ProductChannelMappingForm onUnsavedChange={setUnsaved} />
        ) : (
          <ChannelAccountUseForm onUnsavedChange={setUnsaved} />
        )}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="有内容还没有提交，离开后填写的内容不会保留。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveView}
          onCancel={() => setConfirmingLeave(false)}
        />
      </RegisterView>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {/* 三本册分签：换签只替换地址（不压历史）；访问过的签保活，切回来筛选与右栏还在。 */}
      <KeepAliveTabs value={view} onValueChange={(next) => replaceView(next as ChannelProductCatalogView)} className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="products">渠道产品</TabsTrigger>
          <TabsTrigger value="mappings">产品渠道设置</TabsTrigger>
          <TabsTrigger value="account-uses">账号使用授权</TabsTrigger>
        </TabsList>
        <KeepAliveTabsContent value="products" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ChannelProductsWorkbench mayWrite={mayWrite} onOpenRegister={() => openRegister('register-product')} onContinue={continueProduct} />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="mappings" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ProductChannelMappingWorkbench mayWrite={mayWrite} onOpenRegister={() => openRegister('register')} />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="account-uses" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ChannelAccountUsesTable mayWrite={mayWrite} onOpenRegister={() => openRegister('register-account-use')} />
        </KeepAliveTabsContent>
      </KeepAliveTabs>
    </div>
  );
}
