import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useRegistrationLanded } from '../../components/registration/registration-refresh';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, toggleWorkbenchSort, useAddressKeyword, type WorkbenchChip, type WorkbenchColumn, type WorkbenchSort } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { formatInstant } from '../moment';
import { recoveryHandlingDecision } from '../operator-grants';
import { listGroupLegalEntities } from '../party/api';
import { facetCountsOf, facetTotal } from '../party/business-parties-workbench';
import { matchesSearch } from '../party/list-order';
import { useLoaded } from '../party/PublicationFormFields';
import { formatMoney } from '../settlement/money';
import type { PartyNames } from '../settlement/party-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { listClaimsRecoveryRecords, type ClaimsRecoveryConditions, type RecoveryMatterRecord } from './case-api';
import type { ClaimWords } from './claim-handling';
import { recoveriesHash, recoveryStageOf } from './claims-address';
import { exceptionViewState } from './exception-view-state';
import { defaultRecoverySort, recoveryMatterConditions } from './list-conditions';
import { PageOnlySearch } from './page-only';
import { dueStanding, dueText, recoveryNextStep } from './recovery-handling';
import { everyRecoveryStage, recoveriesAwaitingUs, recoveryStageCodes, recoveryStageScope, recoveryStagesAwaitingUs, type RecoveryStageFilter } from './recovery-stages';
import { RecoveryDetail } from './RecoveryDetail';
import { RecoveryOpeningDialog } from './RecoveryOpeningDialog';
import { useClaimWords } from './use-claim-words';

// 「追偿」签：向供应商或别的责任方追的每一项，走到哪一步、最晚哪天要提、该要多少。点开一行在右栏往下办（RecoveryDetail）。
//
// 最晚哪天只在还没提出索赔的几步上有；过了不替人下结论，只亮出来。追回来的钱与赔给客户的钱是两本账，这里不摆客户赔付。

const info = moduleInfoById['claims-recovery'];

const loadRecoveries = (conditions: ClaimsRecoveryConditions<'recovery-matter'>, after: string | null) => listClaimsRecoveryRecords(conditions, after);

function recoveryColumns(names: PartyNames, words: ClaimWords, now: Date): WorkbenchColumn<RecoveryMatterRecord>[] {
  return [
    {
      key: 'counterparty',
      header: '向谁追',
      render: (row) => (
        <span className="font-medium text-idpxyz-textBright" title={row.counterparty}>
          {names.party(row.counterparty) ?? row.counterparty}
        </span>
      ),
    },
    { key: 'parcel', header: objectNouns.parcelNumber, render: (row) => <span className="font-mono text-idpxyz-text">{row.parcel}</span> },
    { key: 'kind', header: '损失类型', render: (row) => words.kind(row.kind) },
    { key: 'status', header: objectNouns.status, render: (row) => <StatusPill code={row.stage} scope={recoveryStageScope} /> },
    {
      key: 'next',
      header: '下一步',
      hideWhenDetailOpen: true,
      render: (row) => (
        <span className={recoveryStagesAwaitingUs.includes(row.stage) ? 'text-idpxyz-textBright' : 'text-idpxyz-breadcrumb'}>{recoveryNextStep(row)}</span>
      ),
    },
    {
      key: 'due',
      header: '最晚',
      hideWhenDetailOpen: true,
      render: (row) =>
        row.nextDeadline ? (
          <span className={dueStanding(row.nextDeadline.at, now) === 'AHEAD' ? 'text-idpxyz-text' : 'font-medium text-idpxyz-textBright'}>{dueText(row.nextDeadline, now)}</span>
        ) : null,
    },
    {
      key: 'amount',
      header: '应追偿',
      right: true,
      hideWhenDetailOpen: true,
      render: (row) => (
        <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-text">{row.amount ? formatMoney(row.amount.totalMinor, row.amount.currency) : ''}</span>
      ),
    },
    {
      key: 'opened',
      header: '立项时间',
      sortKey: 'opened',
      hideWhenDetailOpen: true,
      minListWidth: 1000,
      render: (row) => (
        <time className="whitespace-nowrap font-mono text-idpxyz-breadcrumb" dateTime={row.openedAt}>
          {formatInstant(row.openedAt)}
        </time>
      ),
    },
  ];
}

export function RecoveriesWorkbench({ names }: { names: PartyNames }) {
  // 金额按币种目录的小数位写成主单位：目录读回时重绘一次。
  useRefdataNames();
  const mayOpen = useMayMakeDecision(recoveryHandlingDecision);
  const landed = useRegistrationLanded();
  const words = useClaimWords();
  const entities = useLoaded(listGroupLegalEntities);
  const entityName = (id: string) => (entities?.kind === 'outcome' ? entities.body.entities.find((entity) => entity.legalEntityId === id)?.partyName : undefined) ?? id;
  const [opening, setOpening] = useState(false);
  const [search, setSearch] = useAddressKeyword();
  const [refine, setRefine] = useTabViewState('RecoveriesWorkbench.refine', '');
  const [stage, setStageState] = useState<RecoveryStageFilter>(() => recoveryStageOf(window.location.hash) ?? everyRecoveryStage);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('RecoveriesWorkbench.sort', defaultRecoverySort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('RecoveriesWorkbench.selectedKey', null);
  useOwnAddressChange(() => setStageState((current) => recoveryStageOf(window.location.hash) ?? current));
  const setStage = (next: RecoveryStageFilter) => {
    setStageState(next);
    const hash = window.location.hash;
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', recoveriesHash(hash, next));
  };

  const conditions = recoveryMatterConditions(useSettledKeyword(search), stage, sort);
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, loadRecoveries, 'loadRecoveries');
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body?.matters ?? [];
  const visible = rows.filter((row) => matchesSearch(refine, [names.party(row.counterparty), words.kind(row.kind)]));
  const counts = facetCountsOf(body?.facets, 'stage');
  const countOf = (...codes: readonly string[]) => (counts === null ? null : codes.reduce((sum, code) => sum + (counts.get(code) ?? 0), 0));
  const chip = (id: RecoveryStageFilter, label: string, count: number | null): WorkbenchChip => ({
    id,
    label,
    ...(count === null ? {} : { count }),
    active: stage === id,
    onClick: () => setStage(stage === id ? everyRecoveryStage : id),
  });
  const now = new Date();

  return (
    <WorkbenchPageTemplate<RecoveryMatterRecord>
      title="追偿"
      viewStateKey="claims-recovery.recoveries"
      subtitle="责任在供应商或别人一方的，向它追回来：定该要多少、赶在期限前提出、记下对方怎么答、钱收回多少。"
      primaryAction={
        mayOpen ? (
          <>
            <Button size="sm" className={`${primaryActionClass} h-7 gap-1.5 type-body`} onClick={() => setOpening(true)}>
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              立项追偿
            </Button>
            <RecoveryOpeningDialog
              open={opening}
              onOpenChange={setOpening}
              onOpened={(matter) => {
                // 立上的那一项可能不在当前这一筛里，先放开再指过去。
                setStage(everyRecoveryStage);
                setSearch('');
                landed();
                setSelectedKey(matter);
              }}
            />
          </>
        ) : null
      }
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜包裹号、案件号、索赔号、对方编码…' }}
      statusChips={[
        chip(everyRecoveryStage, '全部', facetTotal(counts)),
        chip(recoveriesAwaitingUs, '要我们办的', countOf(...recoveryStagesAwaitingUs)),
        ...recoveryStageCodes.map((code) => chip(code, labelFor(code, recoveryStageScope), countOf(code))),
      ]}
      extraFilters={<PageOnlySearch value={refine} onChange={setRefine} subject="对方名称、损失类型" />}
      pagination={pagination}
      columns={recoveryColumns(names, words, now)}
      rows={visible}
      rowKey={(row) => row.matterId}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      rowAttention={(row) => recoveryStagesAwaitingUs.includes(row.stage)}
      sort={sort}
      onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
      noMatchText={rows.length > 0 ? '这一页上没有匹配的追偿；只筛本页的条件不看其余几页，翻页看看' : '当前筛选条件下没有追偿'}
      onClearFilters={() => {
        setSearch('');
        setRefine('');
        setStage(everyRecoveryStage);
      }}
      renderDetail={(key) => {
        const row = visible.find((candidate) => candidate.matterId === key);
        return row ? <RecoveryDetail key={key} row={row} names={names} words={words} entityName={entityName} onClose={() => setSelectedKey(null)} onChanged={landed} /> : null;
      }}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /claims-recovery-records?registry=recovery-matter',
        subject: '追偿',
        emptyTitle: '还没有追偿',
        emptyDescription: mayOpen
          ? '包裹丢了、坏了、误了，责任在供应商或别人一方时，点「立项追偿」。系统会列出经手过它的各家、照协议最晚哪天要提。'
          : '包裹丢了、坏了、误了，责任在供应商或别人一方时，向它追的每一项都会出现在这里。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}
