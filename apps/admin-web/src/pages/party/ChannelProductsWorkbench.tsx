import { useTabViewState } from '../../templates/workspace-view-state';
import { useState, type ReactNode } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { useAnswer } from '../../query/answers';
import { partyAnswersDomain } from './party-writes';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { WorkbenchPageTemplate, type WorkbenchColumn } from '../../templates';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { entryHint } from '../operator-grants';
import { channelProductOutcomeLabels, listChannelProductRevisions, listChannelProducts, type ChannelProductRecord } from './api';
import { channelProductDeactivation, type DeactivationDraft } from './channel-product-form';
import { channelProductHistoryOf, channelProductStandingLabel } from './channel-product-rows';
import { channelDeactivationImpact, channelReadinessWords, channelStepsOf, type ChannelStep, type ChannelStepKey } from './channel-readiness';
import { statusWordBadge } from './detail-primitives';
import { Field } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import { registrationTitles, updateOrdinalLabel } from './presentation';
import { RefLink, useCommercialNameDirectory } from './RefLink';
import type { NameDirectory } from './ref-links';
import { RegisterActionDialog } from './RegisterActionDialog';
import { supplierAgreementForSupplierHash } from './supplier-agreements-address';
import { useChannelRegisters } from './use-channel-registers';
import { VersionDetailPanel, type DetailColumn } from './VersionDetailPanel';

const info = moduleInfoById['channel-product-catalog'];
const sourcingPageHash = '#/channel-selection-decisions';

function partyCell(id: string | undefined, directory: NameDirectory) {
  return id ? <RefLink kind="party" id={id} directory={directory} /> : <span className="text-idpxyz-textMuted">—</span>;
}

function baseColumns(directory: NameDirectory, at: Date): DetailColumn<ChannelProductRecord>[] {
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
    { id: 'standing', header: '状态', render: (row) => statusWordBadge(channelProductStandingLabel(row, at)) },
    { id: 'provider', header: '渠道服务方', render: (row) => partyCell(row.providerPartyId, directory) },
    { id: 'carrier', header: '标称承运商', render: (row) => partyCell(row.carrierPartyId, directory) },
    {
      id: 'effective',
      header: '有效期',
      render: (row) => <span className="font-mono type-body leading-4">{formatRange(row.effectiveStartsAt, row.effectiveEndsAt)}</span>,
    },
  ];
}

const stepTone = { ready: 'good', missing: 'warn', unread: 'muted' } as const;
const stepWord = { ready: '有了', missing: '还差', unread: '没读到' } as const;

/** 出面单要的四样逐条摆：有没有、是什么，缺的那一样给一个去补的地方。 */
function ReadinessList({ steps, action }: { steps: readonly ChannelStep[]; action: (step: ChannelStep) => ReactNode }) {
  return (
    <ul className="flex flex-col gap-2.5">
      {steps.map((step) => (
        <li key={step.key} className="flex flex-col items-start gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill label={stepWord[step.state]} tone={stepTone[step.state]} />
            <span className="type-value text-idpxyz-text">{step.label}</span>
            {step.state === 'missing' ? action(step) : null}
          </span>
          <span className="type-body leading-5 text-idpxyz-textMuted">{step.text}</span>
        </li>
      ))}
    </ul>
  );
}

function DeactivateDialog({
  channel,
  impact,
  onClose,
}: {
  channel: ChannelProductRecord;
  impact: readonly string[];
  onClose: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<DeactivationDraft>(() => ({ endsAt: wallTimeOf(new Date(), timeZone), basis: '' }));
  return (
    <RegisterActionDialog
      title={`停用「${channel.name}」`}
      message="到停用时间起，比价不再选它，也不能再给它登产品设置和账号授权。已经出的面单不受影响；以后要恢复，改它的有效期就行。"
      impact={impact}
      confirmLabel="停用"
      cancelLabel="不停用"
      kind="channel-product"
      owner={info.owner}
      outcomeLabels={channelProductOutcomeLabels}
      prepare={() => channelProductDeactivation(channel, draft, timeZone)}
      landedNote={`已登记停用：${channel.name}`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <WallTimeField
            label="停用时间 *"
            path="endsAt"
            problems={{}}
            value={draft.endsAt}
            locked={locked}
            timeZone={timeZone}
            note={`按本地时刻（${timeZone}）填；填以后的时间就到那时才停。`}
            plain
            onChange={(endsAt) => setDraft({ ...draft, endsAt })}
          />
          <Field label="来源单据 *" path="basis" problems={{}}>
            <Input
              value={draft.basis}
              disabled={locked}
              className="type-value"
              placeholder="停用所凭的单据编号，如服务方的停运通知"
              onChange={(event) => setDraft({ ...draft, basis: event.target.value })}
            />
          </Field>
        </>
      )}
    </RegisterActionDialog>
  );
}

/**
 * 渠道产品册：本公司在哪家服务方那里买了哪几项服务。行是每个渠道产品的最新一笔；「能不能出单」把散在三个页面的四样对起来说，
 * 右栏逐条列出、缺的给去处。改与停用都从右栏进。
 */
export function ChannelProductsWorkbench({
  mayWrite,
  onOpenRegister,
  onEdit,
  onSetProducts,
  onGrant,
}: {
  mayWrite: boolean;
  onOpenRegister: () => void;
  onEdit: (record: ChannelProductRecord) => void;
  /** 去「产品渠道设置」把这个渠道加给某个产品。 */
  onSetProducts: (channelProductId: string) => void;
  /** 去登这个渠道的账号授权。 */
  onGrant: (channelProductId: string) => void;
}) {
  const [search, setSearch] = useAddressKeyword();
  const [selectedId, setSelectedId] = useTabViewState<string | null>('ChannelProductsWorkbench.selectedId', null);
  const [revisionNo, setRevisionNo] = useTabViewState<number | null>('ChannelProductsWorkbench.revisionNo', null);
  const [deactivating, setDeactivating] = useState<ChannelProductRecord | null>(null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listChannelProducts, 'listChannelProducts');
  const products = answer?.kind === 'outcome' ? answer.body.channelProducts : [];
  const directory = useCommercialNameDirectory();
  const { registers, settled } = useChannelRegisters();
  const now = new Date();

  const stepAction = (row: ChannelProductRecord) => (step: ChannelStep) => {
    const links: Partial<Record<ChannelStepKey, string>> = {
      agreement: supplierAgreementForSupplierHash(row.providerPartyId),
      sourcing: sourcingPageHash,
    };
    const hash = links[step.key];
    if (hash !== undefined) {
      return (
        <a href={hash} className="type-body text-idpxyz-accent hover:underline focus-visible:underline">
          {step.key === 'agreement' ? '去签协议' : '去渠道择优登记取数'}
        </a>
      );
    }
    return mayWrite ? (
      <button
        type="button"
        className="type-body text-idpxyz-accent hover:underline focus-visible:underline"
        onClick={() => (step.key === 'mapping' ? onSetProducts(row.channelProductId) : onGrant(row.channelProductId))}
      >
        {step.key === 'mapping' ? '去设置' : '去登授权'}
      </button>
    ) : null;
  };
  const stopped = (row: ChannelProductRecord) => channelProductStandingLabel(row, now) === '已停用';
  const base = baseColumns(directory, now);
  const readiness = (render: (row: ChannelProductRecord) => ReactNode): DetailColumn<ChannelProductRecord> => ({
    id: 'readiness',
    header: '能不能出单',
    render: (row) =>
      stopped(row) ? <span className="text-idpxyz-textMuted">停用了，不参加比价</span> : settled ? render(row) : <span className="text-idpxyz-textMuted">正在核对…</span>,
  });
  const tableColumns = [
    ...base.slice(0, 2),
    readiness((row) => {
      const words = channelReadinessWords(channelStepsOf(row, registers, directory, now));
      return <StatusPill label={words.text} tone={words.tone} />;
    }),
    ...base.slice(2),
  ];
  const detailColumns = [...base, readiness((row) => <ReadinessList steps={channelStepsOf(row, registers, directory, now)} action={stepAction(row)} />)];
  const workbenchColumns: WorkbenchColumn<ChannelProductRecord>[] = tableColumns.map((column, index) => ({
    key: column.id ?? String(index),
    header: column.header,
    render: column.render,
    hideWhenDetailOpen: index >= 3,
  }));

  const revisions = useAnswer(
    [partyAnswersDomain, 'channel-product', selectedId ?? '', 'revisions'],
    () => listChannelProductRevisions(selectedId ?? ''),
    { enabled: selectedId !== null },
  ).answer;
  const chain = revisions?.kind === 'outcome' && revisions.body.channelProductId === selectedId ? revisions.body.revisions : null;
  const select = (key: string | null) => {
    setSelectedId(key);
    setRevisionNo(null);
  };

  return (
    <>
      <WorkbenchPageTemplate<ChannelProductRecord>
        title={info.title}
        viewStateKey="channel-product-catalog"
        subtitle="我们在哪家服务方那里买了哪几项寄递服务；产品能走哪些渠道、用谁的账号走，都从这里登过的里面选"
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
          const past = selected.revision !== latest.revision;
          return (
            <VersionDetailPanel<ChannelProductRecord>
              row={selected}
              // 看旧的一笔时不说「能不能出单」：那一格说的是现在，套在旧内容上会读错。
              columns={past ? base : detailColumns}
              title={(row) => ({ objectId: row.name, version: row.channelProductId })}
              subtitle={(row) => (past ? `渠道产品 · ${updateOrdinalLabel(row.revision)}，不是现在用的` : `渠道产品 · ${updateOrdinalLabel(row.revision)}`)}
              technical={(row) => [
                { label: '渠道产品编号', value: row.channelProductId },
                { label: '修订号', value: String(row.revision) },
                { label: '来源单据', value: row.basis },
                { label: '登记时间', value: formatInstant(row.registeredAt) },
              ]}
              history={() => (chain ? channelProductHistoryOf(chain, directory) : [])}
              currentVersion={(row) => String(row.revision)}
              onSelectVersion={(version) => setRevisionNo(Number(version))}
              emptyHistoryNote={revisions === null ? '正在读取变更记录…' : '没能读到变更记录，稍后重新打开再看。'}
              readOnly={!mayWrite}
              actions={() => (
                <>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => onEdit(latest)}>
                    修改
                  </Button>
                  {latest.effectiveEndsAt ? null : (
                    <Button variant="outline" size="sm" className="type-body" onClick={() => setDeactivating(latest)}>
                      停用…
                    </Button>
                  )}
                </>
              )}
              onClose={() => select(null)}
            />
          );
        }}
        viewState={catalogueViewState(answer, products.length, retry, {
          module: info,
          endpoint: 'GET /commercial-channel-products',
          emptyTitle: '还没有登记任何渠道产品',
          emptyDescription: `登记渠道产品后，可以为服务产品设置渠道、授权使用账号。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '登记首个渠道产品', onClick: onOpenRegister } : undefined,
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
      {deactivating ? (
        <DeactivateDialog
          key={deactivating.channelProductId}
          channel={deactivating}
          impact={settled ? channelDeactivationImpact(deactivating, registers, directory, now) : []}
          onClose={() => {
            setDeactivating(null);
            retry();
          }}
        />
      ) : null}
    </>
  );
}
