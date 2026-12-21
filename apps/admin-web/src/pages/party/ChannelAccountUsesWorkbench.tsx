import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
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
import { catalogueViewState, formatInstant, formatRange } from '../catalogue-view';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { entryHint } from '../operator-grants';
import {
  channelAccountUseOutcomeLabels,
  listChannelAccountUseRevisions,
  listChannelAccountUses,
  type ChannelAccountUseRecord,
} from './api';
import {
  amendmentDraftOf,
  amendmentPayload,
  amendmentProblem,
  revocationPayload,
  revocationProblem,
  type AmendmentDraft,
  type RevocationDraft,
} from './channel-account-use-form';
import { futureStartCaution } from './channel-product-form';
import { channelAccountUseHistoryOf, channelAccountUseStandingLabel } from './channel-product-rows';
import { accountUseInForce, revocationImpact } from './channel-readiness';
import { statusWordBadge } from './detail-primitives';
import { Field } from './PublicationFormFields';
import { WallTimeField } from './party-registration-fields';
import { registrationTitles, updateOrdinalLabel } from './presentation';
import { ChannelCell } from './ProductChannelMappingWorkbench';
import { RefLink, useCommercialNameDirectory } from './RefLink';
import type { NameDirectory } from './ref-links';
import { RegisterActionDialog } from './RegisterActionDialog';
import { useChannelRegisters } from './use-channel-registers';
import { VersionDetailPanel, type DetailColumn } from './VersionDetailPanel';

const info = moduleInfoById['channel-product-catalog'];

function scopeCell(scope: string, directory: NameDirectory) {
  const name = directory.scopes.get(scope);
  return name ? (
    <div>
      <p>{name}</p>
      <p className="font-mono type-caption text-idpxyz-breadcrumb">{scope}</p>
    </div>
  ) : (
    <span className="font-mono">{scope}</span>
  );
}

/** 撤销一笔授权：对方收回授权的依据与时刻。册上那一行不会消失，状态变成已撤销；撤销之后这一笔不能再续，重新同意了要另登。 */
function RevokeDialog({
  use,
  channelName,
  impact,
  onClose,
}: {
  use: ChannelAccountUseRecord;
  channelName: string;
  impact: readonly string[];
  onClose: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<RevocationDraft>(() => ({ basis: '', revokedAt: wallTimeOf(new Date(), timeZone) }));
  return (
    <RegisterActionDialog
      title="撤销账号授权"
      message={`撤销账号 ${use.account} 在「${channelName}」上的授权。撤销后不能恢复，对方重新同意了要另登一笔；已经出的面单不受影响。`}
      impact={impact}
      confirmLabel="撤销"
      cancelLabel="不撤销"
      kind="channel-account-use-revocation"
      owner={info.owner}
      outcomeLabels={channelAccountUseOutcomeLabels}
      prepare={() => ({ payload: revocationPayload(use, draft, timeZone), problem: revocationProblem(use, draft, timeZone) })}
      landedNote={`已撤销账号 ${use.account} 的授权`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <Field label="撤销依据 *" path="basis" problems={{}}>
            <Input
              value={draft.basis}
              disabled={locked}
              className="type-value"
              placeholder="对方收回授权的单据编号"
              onChange={(event) => setDraft({ ...draft, basis: event.target.value })}
            />
          </Field>
          <WallTimeField
            label="撤销时间 *"
            path="revokedAt"
            problems={{}}
            value={draft.revokedAt}
            locked={locked}
            timeZone={timeZone}
            note={`按本地时刻（${timeZone}）填；填以后的时间，到那之前还能用。`}
            plain
            onChange={(revokedAt) => setDraft({ ...draft, revokedAt })}
          />
        </>
      )}
    </RegisterActionDialog>
  );
}

/** 改有效期：续期或提前到期。别的格照册上原样，换账号、换渠道、换一方或换业务范围是另一笔授权。 */
function AmendDialog({ use, channelName, onClose }: { use: ChannelAccountUseRecord; channelName: string; onClose: () => void }) {
  const timeZone = currentDisplayTimeZone();
  const [draft, setDraft] = useState<AmendmentDraft>(() => amendmentDraftOf(use, timeZone));
  const now = new Date();
  const caution = futureStartCaution(draft.effectiveStartsAt, timeZone, now, { inForce: accountUseInForce(use, now) }, '这个账号用不了，这个渠道不参加比价');
  return (
    <RegisterActionDialog
      title="改账号授权的有效期"
      message={`账号 ${use.account} 在「${channelName}」上的授权。只能改有效期；换账号、换渠道或换业务范围要另登一笔。`}
      confirmLabel="保存"
      tone="warning"
      kind="channel-account-use"
      owner={info.owner}
      outcomeLabels={channelAccountUseOutcomeLabels}
      prepare={() => ({ payload: amendmentPayload(use, draft, timeZone), problem: amendmentProblem(use, draft, timeZone) })}
      landedNote={`已改账号 ${use.account} 的授权有效期`}
      onClose={onClose}
    >
      {(locked) => (
        <>
          <WallTimeField
            label="开始时间 *"
            path="effectiveStartsAt"
            problems={{}}
            value={draft.effectiveStartsAt}
            locked={locked}
            timeZone={timeZone}
            note={caution ?? undefined}
            plain
            onChange={(effectiveStartsAt) => setDraft({ ...draft, effectiveStartsAt })}
          />
          <WallTimeField
            label="结束时间"
            path="effectiveEndsAt"
            problems={{}}
            value={draft.effectiveEndsAt}
            locked={locked}
            timeZone={timeZone}
            note="没有约定截止就留空。"
            plain
            onChange={(effectiveEndsAt) => setDraft({ ...draft, effectiveEndsAt })}
          />
          <WallTimeField
            label="对方这次答应的时间 *"
            path="publishedAt"
            problems={{}}
            value={draft.publishedAt}
            locked={locked}
            timeZone={timeZone}
            plain
            shortcuts={[{ label: '现在', value: wallTimeOf(now, timeZone) }]}
            onChange={(publishedAt) => setDraft({ ...draft, publishedAt })}
          />
          <label className="flex items-center gap-1.5 type-body text-idpxyz-text">
            <input type="checkbox" checked={draft.agreed} disabled={locked} onChange={(event) => setDraft({ ...draft, agreed: event.target.checked })} />
            对方同意这样改
          </label>
        </>
      )}
    </RegisterActionDialog>
  );
}

/**
 * 账号使用授权册：谁提供的账号、我们哪家公司用、在哪个渠道、管哪片业务、到什么时候。行是每笔授权的最新一笔，状态由撤销与有效期
 * 对此刻现算。改有效期与撤销都从右栏进，各追加一笔，不删行。
 */
export function ChannelAccountUsesWorkbench({ mayWrite, onOpenRegister }: { mayWrite: boolean; onOpenRegister: () => void }) {
  const [search, setSearch] = useAddressKeyword();
  const [selectedId, setSelectedId] = useTabViewState<string | null>('ChannelAccountUsesWorkbench.selectedId', null);
  const [revisionNo, setRevisionNo] = useTabViewState<number | null>('ChannelAccountUsesWorkbench.revisionNo', null);
  const [acting, setActing] = useState<{ action: 'amend' | 'revoke'; use: ChannelAccountUseRecord } | null>(null);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('party', conditions, listChannelAccountUses, 'listChannelAccountUses');
  const uses = answer?.kind === 'outcome' ? answer.body.channelAccountUses : [];
  const directory = useCommercialNameDirectory();
  const { registers, settled } = useChannelRegisters();
  const now = new Date();
  const channelName = (id: string) => registers.channels?.find((row) => row.channelProductId === id)?.name ?? id;

  const columns: DetailColumn<ChannelAccountUseRecord>[] = [
    { id: 'channel', header: '渠道产品', render: (row) => <ChannelCell id={row.channel} channels={registers.channels} at={now} /> },
    { id: 'account', header: '账号', render: (row) => <span className="font-mono type-body leading-4">{row.account}</span> },
    {
      id: 'standing',
      header: '状态',
      render: (row) => (
        <div className="flex flex-col items-start gap-1">
          {statusWordBadge(channelAccountUseStandingLabel(row, now))}
          {row.revokedAt ? (
            <span className="type-caption text-idpxyz-textMuted">
              {formatInstant(row.revokedAt)} {Date.parse(row.revokedAt) > now.getTime() ? '起撤销' : '撤销'}
            </span>
          ) : null}
        </div>
      ),
    },
    { id: 'grantee', header: '我们哪家公司用', render: (row) => <RefLink kind="party" id={row.grantee} directory={directory} /> },
    { id: 'grantor', header: '账号由谁提供', render: (row) => <RefLink kind="party" id={row.grantor} directory={directory} /> },
    { id: 'scope', header: '业务范围', render: (row) => scopeCell(row.scope, directory) },
    {
      id: 'effective',
      header: '有效期',
      render: (row) => <span className="font-mono type-body leading-4">{formatRange(row.effectiveStartsAt, row.effectiveEndsAt)}</span>,
    },
  ];
  // 撤销依据与给出授权的时间只在右栏看。
  const detailColumns: DetailColumn<ChannelAccountUseRecord>[] = [
    ...columns,
    { id: 'published', header: '对方给出授权', render: (row) => <span className="font-mono type-body leading-4">{formatInstant(row.publishedAt)}</span> },
    { id: 'revocation', header: '撤销依据', render: (row) => row.revocationBasis ?? <span className="text-idpxyz-textMuted">没有撤销</span> },
  ];
  const workbenchColumns: WorkbenchColumn<ChannelAccountUseRecord>[] = columns.map((column, index) => ({
    key: column.id ?? String(index),
    header: column.header,
    render: column.render,
    hideWhenDetailOpen: index >= 3,
  }));

  const revisions = useAnswer(
    [partyAnswersDomain, 'channel-account-use', selectedId ?? '', 'revisions'],
    () => listChannelAccountUseRevisions(selectedId ?? ''),
    { enabled: selectedId !== null },
  ).answer;
  const chain = revisions?.kind === 'outcome' && revisions.body.authorizationId === selectedId ? revisions.body.revisions : null;
  const select = (key: string | null) => {
    setSelectedId(key);
    setRevisionNo(null);
  };
  const closeDialog = () => {
    setActing(null);
    retry();
  };

  return (
    <>
      <WorkbenchPageTemplate<ChannelAccountUseRecord>
        title="账号使用授权"
        viewStateKey="channel-product-catalog-account-uses"
        subtitle="我们哪家公司能用谁给的账号、在哪个渠道、管哪片业务、到什么时候；没有有效授权的渠道不参加比价"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={onOpenRegister}>
              {registrationTitles['channel-account-use']}
            </Button>
          ) : undefined
        }
        search={{ value: search, onChange: setSearch, placeholder: '搜索账号、渠道编号或单位编号' }}
        pagination={pagination}
        columns={workbenchColumns}
        rows={uses}
        rowKey={(row) => row.authorizationId}
        selectedKey={selectedId}
        onSelect={select}
        noMatchText="没有匹配的授权"
        onClearFilters={() => setSearch('')}
        renderDetail={(key) => {
          const latest = uses.find((row) => row.authorizationId === key);
          if (!latest) return null;
          const selected = (revisionNo !== null ? chain?.find((row) => row.revision === revisionNo) : null) ?? latest;
          const past = selected.revision !== latest.revision;
          return (
            <VersionDetailPanel<ChannelAccountUseRecord>
              row={selected}
              columns={detailColumns}
              title={(row) => ({ objectId: row.account, version: row.authorizationId })}
              subtitle={(row) => `账号使用授权 · ${updateOrdinalLabel(row.revision)}${past ? '，不是现在用的' : ''}`}
              technical={(row) => [
                { label: '授权编号', value: row.authorizationId },
                { label: '修订号', value: String(row.revision) },
                { label: '登记时间', value: formatInstant(row.registeredAt) },
              ]}
              history={() => (chain ? channelAccountUseHistoryOf(chain) : [])}
              currentVersion={(row) => String(row.revision)}
              onSelectVersion={(version) => setRevisionNo(Number(version))}
              emptyHistoryNote={revisions === null ? '正在读取变更记录…' : '没能读到变更记录，稍后重新打开再看。'}
              // 撤销过的没有下一笔：服务端不收，按钮也不摆。
              readOnly={!mayWrite || latest.status === 'REVOKED'}
              actions={() => (
                <>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => setActing({ action: 'amend', use: latest })}>
                    改有效期
                  </Button>
                  <Button variant="outline" size="sm" className="type-body" onClick={() => setActing({ action: 'revoke', use: latest })}>
                    撤销…
                  </Button>
                </>
              )}
              onClose={() => select(null)}
            />
          );
        }}
        viewState={catalogueViewState(answer, uses.length, retry, {
          module: info,
          endpoint: 'GET /commercial-channel-account-uses',
          emptyTitle: '还没有登记任何账号使用授权',
          emptyDescription: `指定渠道使用的账号后，系统才会在比价时考虑这个渠道。${entryHint(mayWrite, '')}`,
          emptyAction: mayWrite ? { label: '登记首笔账号授权', onClick: onOpenRegister } : undefined,
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
      {acting?.action === 'revoke' ? (
        <RevokeDialog
          use={acting.use}
          channelName={channelName(acting.use.channel)}
          impact={settled ? revocationImpact(acting.use, registers.sourcings, directory) : []}
          onClose={closeDialog}
        />
      ) : null}
      {acting?.action === 'amend' ? <AmendDialog use={acting.use} channelName={channelName(acting.use.channel)} onClose={closeDialog} /> : null}
    </>
  );
}
