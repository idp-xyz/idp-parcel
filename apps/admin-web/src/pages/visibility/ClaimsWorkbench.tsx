import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useRegistrationLanded } from '../../components/registration/registration-refresh';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, toggleWorkbenchSort, useAddressKeyword, type WorkbenchChip, type WorkbenchColumn, type WorkbenchSort } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { formatInstant } from '../moment';
import { claimRecordOnBehalfDecision } from '../operator-grants';
import { facetCountsOf, facetTotal } from '../party/business-parties-workbench';
import { matchesSearch } from '../party/list-order';
import { formatMoney } from '../settlement/money';
import type { PartyNames } from '../settlement/party-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { listClaimsRecoveryRecords, type ClaimItemRecord, type ClaimsRecoveryConditions } from './case-api';
import { claimKey, claimNextStep, claimReferenceOf, type ClaimWords } from './claim-handling';
import { claimStageCodes, claimStageScope, claimStagesAwaitingUs, claimsAwaitingUs, type ClaimStageFilter } from './claim-stages';
import { ClaimDetail } from './ClaimDetail';
import { ClaimEntryDialog } from './ClaimEntryDialog';
import { claimsHash, claimStageOf } from './claims-address';
import { claimNumberName } from './document-number';
import { DocumentNumberCell } from './DocumentNumberCell';
import { RowStatusPill } from './ExceptionDetailPanel';
import { claimStatus } from './exception-list';
import { exceptionViewState } from './exception-view-state';
import { allStatuses, claimItemConditions, defaultClaimSort } from './list-conditions';
import { PageOnlySearch } from './page-only';
import { useClaimWords } from './use-claim-words';

// 「客户索赔」签：一项一行，说走到哪一步、下一步该谁做什么。点开一行在右栏把这一步办掉（ClaimDetail）；客户打电话或发邮件来的，用
// 「登记索赔」替他登进来。胶囊按走到哪一步筛，计数是读口的分面，是整册的数，不是这一页的。
//
// 赔付一列是最近一次核定的合计，还没核定的空着；改定过几次、给出去没有，在详情里说。

const info = moduleInfoById['claims-recovery'];

const loadClaims = (conditions: ClaimsRecoveryConditions<'claim-item'>, after: string | null) => listClaimsRecoveryRecords(conditions, after);

function claimColumns(names: PartyNames, words: ClaimWords, now: Date): WorkbenchColumn<ClaimItemRecord>[] {
  return [
    {
      key: 'number',
      header: claimNumberName,
      render: (row) => <DocumentNumberCell documentNumber={row.documentNumber} internal={row.itemId} absence={row.documentNumberAbsence} />,
    },
    {
      key: 'customer',
      header: objectNouns.customer,
      render: (row) => <span title={row.customer}>{names.account(row.customer) ?? row.customer}</span>,
    },
    { key: 'kind', header: '索赔类型', render: (row) => words.kind(row.kind) },
    { key: 'status', header: objectNouns.status, render: (row) => <RowStatusPill status={claimStatus(row)} /> },
    {
      key: 'next',
      header: '下一步',
      hideWhenDetailOpen: true,
      render: (row) => <span className={claimStagesAwaitingUs.includes(row.stage) ? 'text-idpxyz-textBright' : 'text-idpxyz-breadcrumb'}>{claimNextStep(row, now)}</span>,
    },
    {
      key: 'compensation',
      header: '赔付',
      right: true,
      hideWhenDetailOpen: true,
      render: (row) => (
        <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-text">
          {row.compensation ? (row.compensation.amountMinor === '0' ? '不赔' : formatMoney(row.compensation.amountMinor, row.compensation.currency)) : ''}
        </span>
      ),
    },
    {
      key: 'target',
      header: objectNouns.parcelNumber,
      hideWhenDetailOpen: true,
      minListWidth: 900,
      render: (row) => <span className="font-mono text-idpxyz-text">{row.target}</span>,
    },
    {
      key: 'submitted',
      header: '客户提出',
      sortKey: 'submitted',
      // 详情开着时列表只剩一半宽，时刻在详情抬头里有；留着它会把客户名挤成一字一行。
      hideWhenDetailOpen: true,
      render: (row) => (
        <time className="whitespace-nowrap font-mono text-idpxyz-breadcrumb" dateTime={row.submittedAt}>
          {formatInstant(row.submittedAt)}
        </time>
      ),
    },
  ];
}

export function ClaimsWorkbench({ names }: { names: PartyNames }) {
  // 赔付金额按币种目录的小数位写成主单位：目录读回时重绘一次。
  useRefdataNames();
  const mayRecord = useMayMakeDecision(claimRecordOnBehalfDecision);
  const landed = useRegistrationLanded();
  const words = useClaimWords();
  const [recording, setRecording] = useState(false);
  const [search, setSearch] = useAddressKeyword();
  const [refine, setRefine] = useTabViewState('ClaimsWorkbench.refine', '');
  const [stage, setStageState] = useState<ClaimStageFilter>(() => claimStageOf(window.location.hash));
  const [sort, setSort] = useTabViewState<WorkbenchSort>('ClaimsWorkbench.sort', defaultClaimSort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('ClaimsWorkbench.selectedKey', null);
  useOwnAddressChange(() => setStageState(claimStageOf(window.location.hash)));
  const setStage = (next: ClaimStageFilter) => {
    setStageState(next);
    const hash = window.location.hash;
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', claimsHash(hash, next));
  };

  const conditions = claimItemConditions(useSettledKeyword(search), stage, sort);
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, loadClaims, 'loadClaims');
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body?.items ?? [];
  const visible = rows.filter((row) => matchesSearch(refine, [names.account(row.customer), words.kind(row.kind)]));

  const counts = facetCountsOf(body?.facets, 'stage');
  const chip = (id: ClaimStageFilter, label: string, count: number | null): WorkbenchChip => ({
    id,
    label,
    ...(count === null ? {} : { count }),
    active: stage === id,
    onClick: () => setStage(stage === id ? allStatuses : id),
  });
  const countOf = (code: string) => (counts === null ? null : (counts.get(code) ?? 0));
  const statusChips: WorkbenchChip[] = [
    chip(allStatuses, '全部', facetTotal(counts)),
    chip(claimsAwaitingUs, '要我们办的', counts === null ? null : claimStagesAwaitingUs.reduce((sum, code) => sum + (counts.get(code) ?? 0), 0)),
    ...claimStageCodes.map((code) => chip(code, labelFor(code, claimStageScope), countOf(code))),
  ];

  return (
    <WorkbenchPageTemplate<ClaimItemRecord>
      title="客户索赔"
      viewStateKey="claims-recovery"
      subtitle="客户就丢失、破损、延误等提出的索赔：核资格、补材料、认定责任、核定赔付。"
      primaryAction={
        mayRecord ? (
          <>
            <Button size="sm" className={`${primaryActionClass} h-7 gap-1.5 type-body`} onClick={() => setRecording(true)}>
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              登记索赔
            </Button>
            <ClaimEntryDialog
              open={recording}
              onOpenChange={setRecording}
              onRecorded={(claim) => {
                landed();
                if (claim) setSelectedKey(claimKey(claim));
              }}
            />
          </>
        ) : null
      }
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜索赔号、包裹号、客户编码…' }}
      statusChips={statusChips}
      extraFilters={<PageOnlySearch value={refine} onChange={setRefine} subject="客户名称、索赔类型" />}
      pagination={pagination}
      columns={claimColumns(names, words, new Date())}
      rows={visible}
      rowKey={(row) => claimKey(claimReferenceOf(row))}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      rowAttention={(row) => claimStagesAwaitingUs.includes(row.stage)}
      sort={sort}
      onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
      noMatchText={rows.length > 0 ? '这一页上没有匹配的索赔；只筛本页的条件不看其余几页，翻页看看' : '当前筛选条件下没有索赔'}
      onClearFilters={() => {
        setSearch('');
        setRefine('');
        setStage(allStatuses);
      }}
      renderDetail={(key) => {
        const row = visible.find((candidate) => claimKey(claimReferenceOf(candidate)) === key);
        return row ? <ClaimDetail key={key} row={row} names={names} onClose={() => setSelectedKey(null)} onChanged={landed} /> : null;
      }}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /claims-recovery-records?registry=claim-item',
        subject: '客户索赔',
        emptyTitle: '还没有客户索赔',
        emptyDescription: mayRecord
          ? '客户经客户系统提交的索赔会出现在这里；客户打电话或发邮件来的，点「登记索赔」替他登进来。哪些合同能索赔、谁能代客户提，在「索赔范围与申请人」里设定。'
          : '客户经客户系统提交的索赔，和客服替客户登记的，都会出现在这里。哪些合同能索赔、谁能代客户提，在「索赔范围与申请人」里设定。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}
