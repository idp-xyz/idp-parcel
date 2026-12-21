import { useTabViewState } from '../../templates/workspace-view-state';
import { Button } from '@idpxyz/ui-primitives';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner } from '../../components/status-tone';
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { entryHint } from '../operator-grants';
import {
  listProductChannelMappingRevisions,
  listProductChannelMappings,
  type ChannelProductRecord,
  type ProductChannelMappingRecord,
  type ServiceProductRecord,
} from './api';
import { channelProductStandingLabel, mappingHistoryOf, mappingStandingLabel } from './channel-product-rows';
import { statusWordBadge } from './detail-primitives';
import { updateOrdinalLabel } from './presentation';
import { latestMappings, versionsWithoutChannels } from './product-channel-coverage';
import { previousMappingOf, productKeyOf } from './product-channel-mapping-form';
import { RefLink, useCommercialNameDirectory } from './RefLink';
import { useChannelRegisters } from './use-channel-registers';
import { versionInUse } from './version-in-use';
import { VersionDetailPanel, type DetailColumn } from './VersionDetailPanel';

const info = moduleInfoById['channel-product-catalog'];

/** 一格渠道：名称在上、编号在下；停用或没到时候的点明——设置里列着它，比价时它却不参加。 */
export function ChannelCell({ id, channels, at }: { id: string; channels: readonly ChannelProductRecord[] | null; at: Date }) {
  const known = channels?.find((row) => row.channelProductId === id);
  if (!known) return <p className="font-mono type-body leading-4">{id}</p>;
  const standing = channelProductStandingLabel(known, at);
  return (
    <div>
      <p className="type-value">
        {known.name}
        {standing === '在用' ? null : <span className="ml-1.5 type-caption text-idpxyz-danger">{standing}</span>}
      </p>
      <p className="font-mono type-caption text-idpxyz-breadcrumb">{id}</p>
    </div>
  );
}

/** 在用的面单产品版本里还没有渠道的：发了新版本不会带过来，旧版一收尾就出不了面单，所以摆在表的上面而不等人去发现。 */
function UncoveredVersions({
  versions,
  mappings,
  mayWrite,
  onSet,
}: {
  versions: readonly ServiceProductRecord[];
  mappings: readonly ProductChannelMappingRecord[];
  mayWrite: boolean;
  onSet: (product: ServiceProductRecord) => void;
}) {
  if (versions.length === 0) return null;
  return (
    <section aria-label="还没有渠道的产品版本" className={`mx-4 mt-3 shrink-0 rounded border px-3 py-2 ${statusToneBanner.warning}`}>
      <p className="type-value font-medium">这些产品版本还没有可走的渠道，出不了面单：</p>
      <ul className="mt-1.5 flex flex-col gap-1.5">
        {versions.map((product) => {
          const previous = previousMappingOf(mappings, { productId: product.objectId, version: product.version });
          return (
            <li key={productKeyOf({ productId: product.objectId, version: product.version, scope: product.scope })} className="flex flex-wrap items-center gap-x-3 gap-y-1 type-body">
              <span>
                {product.displayName ?? product.objectId} {product.version}
              </span>
              <span className="text-idpxyz-textMuted">
                {previous ? `${previous.productVersionLabel} 设过 ${previous.channels.length} 个渠道，可以照着设。` : '这个产品没有设过渠道。'}
              </span>
              {mayWrite ? (
                <Button variant="outline" size="sm" className="type-body" onClick={() => onSet(product)}>
                  {previous ? `照 ${previous.productVersionLabel} 设置` : '设置渠道'}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * 产品渠道设置：哪个服务产品版本能走哪些渠道。它只定下单择优的候选范围，某一票实际走了哪个由面单交易记。调整渠道或有效期形成新的
 * 一笔，不覆盖历史。
 */
export function ProductChannelMappingWorkbench({
  mayWrite,
  onOpenRegister,
  onSetVersion,
  onEdit,
}: {
  mayWrite: boolean;
  onOpenRegister: () => void;
  onSetVersion: (product: ServiceProductRecord) => void;
  onEdit: (record: ProductChannelMappingRecord) => void;
}) {
  const [search, setSearch] = useAddressKeyword();
  const [selectedId, setSelectedId] = useTabViewState<string | null>('ProductChannelMappingWorkbench.selectedId', null);
  const [revisionNo, setRevisionNo] = useTabViewState<number | null>('ProductChannelMappingWorkbench.revisionNo', null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listProductChannelMappings, 'listProductChannelMappings');
  const mappings = answer?.kind === 'outcome' ? answer.body.mappings : [];
  const directory = useCommercialNameDirectory();
  const { registers } = useChannelRegisters();
  const now = new Date();
  const uncovered =
    registers.products !== null && registers.mappings !== null
      ? versionsWithoutChannels(registers.products.filter((row) => versionInUse(row, now)), latestMappings(registers.mappings), now)
      : [];
  const channelName = (id: string) => registers.channels?.find((row) => row.channelProductId === id)?.name ?? id;

  // 产品版本让位之后，它的设置跟着用不上了，哪怕设置自己没有结束时间：照已结束说，并点明是随哪一版结束的。
  const versionOver = (row: ProductChannelMappingRecord) => {
    const version = registers.products?.find((product) => product.objectId === row.productObjectId && product.version === row.productVersionLabel);
    return version !== undefined && !versionInUse(version, now);
  };

  const columns: DetailColumn<ProductChannelMappingRecord>[] = [
    {
      id: 'product',
      header: '服务产品',
      render: (row) => (
        <div className="min-w-44">
          <RefLink kind="service-product" id={row.productObjectId} text={`${row.productObjectId} · ${row.productVersionLabel}`} directory={directory} />
        </div>
      ),
    },
    {
      id: 'standing',
      header: '状态',
      render: (row) => (
        <div className="flex flex-col items-start gap-1">
          {statusWordBadge(versionOver(row) ? '已结束' : mappingStandingLabel(row, now))}
          {versionOver(row) ? <span className="type-caption text-idpxyz-textMuted">产品 {row.productVersionLabel} 已停用</span> : null}
        </div>
      ),
    },
    {
      id: 'channels',
      header: '可走的渠道',
      // 空数组是登记者明说「没有可走的渠道」，如实写出来而不是留白。
      render: (row) =>
        row.channels.length > 0 ? (
          <div className="flex min-w-44 flex-col gap-1">
            {row.channels.map((channel) => (
              <ChannelCell key={channel} id={channel} channels={registers.channels} at={now} />
            ))}
          </div>
        ) : (
          <span className="text-idpxyz-textMuted">没有可走的渠道</span>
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
    hideWhenDetailOpen: index >= 3,
  }));

  // 点开一行才读这条设置的整条修订链；键带设置编号，换行就是另一份，上一行的答案后到也落不到这一行上。
  const revisions = useAnswer(
    [partyAnswersDomain, 'product-channel-mapping', selectedId ?? '', 'revisions'],
    () => listProductChannelMappingRevisions(selectedId ?? ''),
    { enabled: selectedId !== null },
  ).answer;
  const chain = revisions?.kind === 'outcome' && revisions.body.mappingId === selectedId ? revisions.body.revisions : null;
  const select = (key: string | null) => {
    setSelectedId(key);
    setRevisionNo(null);
  };

  return (
    <>
      <UncoveredVersions versions={uncovered} mappings={registers.mappings ?? []} mayWrite={mayWrite} onSet={onSetVersion} />
      <WorkbenchPageTemplate<ProductChannelMappingRecord>
        title="产品渠道设置"
        viewStateKey="channel-product-catalog-mappings"
        subtitle="每个服务产品版本能走哪些渠道；下单比价只在这些渠道里选。产品发了新版本要给新版本另设"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenRegister}>
              设置产品渠道
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜索服务产品编号或渠道编号' }}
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
          const past = selected.revision !== latest.revision;
          return (
            <VersionDetailPanel<ProductChannelMappingRecord>
              row={selected}
              columns={columns}
              title={(row) => ({ objectId: directory.serviceProducts.get(row.productObjectId) ?? row.productObjectId, version: row.productVersionLabel })}
              subtitle={(row) => `产品渠道设置 · ${updateOrdinalLabel(row.revision)}${past ? '，不是现在用的' : ''}`}
              technical={(row) => [
                { label: '设置编号', value: row.mappingId },
                { label: '修订号', value: String(row.revision) },
                { label: '产品编号', value: row.productObjectId },
                { label: '来源单据', value: row.basis },
              ]}
              history={() => (chain ? mappingHistoryOf(chain, channelName) : [])}
              currentVersion={(row) => String(row.revision)}
              onSelectVersion={(version) => setRevisionNo(Number(version))}
              emptyHistoryNote={revisions === null ? '正在读取变更记录…' : '没能读到变更记录，稍后重新打开再看。'}
              readOnly={!mayWrite}
              actions={() => (
                <Button variant="outline" size="sm" className="type-body" onClick={() => onEdit(latest)}>
                  修改
                </Button>
              )}
              onClose={() => select(null)}
            />
          );
        }}
        viewState={catalogueViewState(answer, mappings.length, retry, {
          module: info,
          endpoint: 'GET /commercial-product-channel-mappings',
          emptyTitle: '还没有给任何产品设置渠道',
          emptyDescription: `为服务产品设置可用渠道后，系统才能在比价时选择渠道。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '设置首条产品渠道', onClick: onOpenRegister } : undefined,
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
    </>
  );
}
