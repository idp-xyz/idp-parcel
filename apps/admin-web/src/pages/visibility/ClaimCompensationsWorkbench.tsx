import { useTabViewState } from '../../templates/workspace-view-state';
import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, toggleWorkbenchSort, type WorkbenchChip, type WorkbenchColumn, type WorkbenchSort } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { formatInstant } from '../moment';
import { facetCountsOf, facetTotal } from '../party/business-parties-workbench';
import { matchesSearch } from '../party/list-order';
import { listClaimCompensations, type CompensationDecisionRecord } from '../settlement/claim-compensation-api';
import { compensationMethodText, compensationProgressScope } from '../settlement/claim-compensation-words';
import { formatMoney } from '../settlement/money';
import type { PartyNames } from '../settlement/party-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useRefdataNames } from '../use-refdata-names';
import { CompensationCard } from './ClaimCompensationBlock';
import type { ClaimWords } from './claim-handling';
import {
  compensationProgressCodes,
  compensationProgressOf,
  compensationsHash,
  everyProgress,
  progressAwaitingPayment,
  progressToPay,
  type CompensationFilter,
} from './claims-address';
import { claimNumberName } from './document-number';
import { ExceptionDetailPanel } from './ExceptionDetailPanel';
import { exceptionViewState } from './exception-view-state';
import { compensationConditions, defaultCompensationSort } from './list-conditions';
import { PageOnlySearch } from './page-only';
import { useClaimWords } from './use-claim-words';

// 「赔付」签：核定过的每一笔，财务按「要付的」去付钱、按「待进对账单」看下一张单该带哪几笔。一行是一次核定，改定过的各占一行，
// 被替代的照列：对账时要答得出那一次去了哪。核定与改定在索赔详情里做，这里只看。
//
// 金额列写这一次记进账的数：改定只补差额，从客户收回的是负数。

const info = moduleInfoById['claims-recovery'];

function compensationColumns(names: PartyNames): WorkbenchColumn<CompensationDecisionRecord>[] {
  return [
    { key: 'claim', header: claimNumberName, render: (row) => <span className="font-mono text-idpxyz-textBright">{row.reference}</span> },
    {
      key: 'customer',
      header: objectNouns.customer,
      render: (row) => <span title={row.customer}>{names.account(row.customer) ?? row.customer}</span>,
    },
    {
      key: 'amount',
      header: '金额',
      right: true,
      render: (row) => <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{formatMoney(row.entryMinor, row.currency)}</span>,
    },
    { key: 'progress', header: objectNouns.status, render: (row) => <StatusPill code={row.progress} scope={compensationProgressScope} /> },
    { key: 'method', header: '怎么给', hideWhenDetailOpen: true, render: (row) => compensationMethodText(row.method) },
    {
      key: 'statement',
      header: '对账单',
      hideWhenDetailOpen: true,
      minListWidth: 900,
      render: (row) => <span className="font-mono text-idpxyz-breadcrumb">{row.statement ?? '—'}</span>,
    },
    {
      key: 'decided',
      header: '核定时间',
      sortKey: 'decided',
      hideWhenDetailOpen: true,
      render: (row) => (
        <time className="whitespace-nowrap font-mono text-idpxyz-breadcrumb" dateTime={row.decidedAt}>
          {formatInstant(row.decidedAt)}
        </time>
      ),
    },
  ];
}

function CompensationDetail({ row, names, words, onClose, onOpenClaim }: {
  row: CompensationDecisionRecord;
  names: PartyNames;
  words: ClaimWords;
  onClose: () => void;
  onOpenClaim: (reference: string) => void;
}) {
  return (
    <ExceptionDetailPanel
      ariaLabel={`赔付 ${row.compensation}`}
      title={row.reference}
      status={{ code: row.progress, scope: compensationProgressScope, label: labelFor(row.progress, compensationProgressScope), tone: 'muted' }}
      subtitle={`第 ${row.sequence} 次核定 · ${formatInstant(row.decidedAt)}`}
      facts={[
        { label: objectNouns.customer, value: names.account(row.customer) ?? row.customer },
        { label: objectNouns.parcelNumber, value: row.parcel },
        { label: '这次记进账', value: formatMoney(row.entryMinor, row.currency) },
        { label: '怎么给', value: compensationMethodText(row.method) },
      ]}
      technical={[
        { label: '赔付编号', value: row.compensation },
        { label: '客户编码', value: row.customer },
        { label: '结算账户', value: row.account },
        { label: objectNouns.companyEntity, value: row.legalEntity },
        { label: '规则版本', value: row.computation.terms?.ruleVersion ?? '' },
      ]}
      onClose={onClose}
    >
      <CompensationCard decision={row} words={words} />
      <Button type="button" variant="outline" size="sm" onClick={() => onOpenClaim(row.reference)}>
        看这项索赔
      </Button>
    </ExceptionDetailPanel>
  );
}

export function ClaimCompensationsWorkbench({ names, onOpenClaim }: { names: PartyNames; onOpenClaim: (reference: string) => void }) {
  useRefdataNames();
  const words = useClaimWords();
  const [search, setSearch] = useTabViewState('ClaimCompensationsWorkbench.search', '');
  const [refine, setRefine] = useTabViewState('ClaimCompensationsWorkbench.refine', '');
  const [progress, setProgressState] = useState<CompensationFilter>(() => compensationProgressOf(window.location.hash) ?? everyProgress);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('ClaimCompensationsWorkbench.sort', defaultCompensationSort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('ClaimCompensationsWorkbench.selectedKey', null);
  useOwnAddressChange(() => setProgressState((current) => compensationProgressOf(window.location.hash) ?? current));
  const setProgress = (next: CompensationFilter) => {
    setProgressState(next);
    const hash = window.location.hash;
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', compensationsHash(hash, next));
  };
  const conditions = compensationConditions(useSettledKeyword(search), progress, sort);
  const { answer, pagination, retry } = useCatalogueCursor('settlement', conditions, listClaimCompensations, 'listClaimCompensations');
  const rows = answer?.kind === 'outcome' ? answer.body.compensations : [];
  const counts = facetCountsOf(answer?.kind === 'outcome' ? answer.body.facets : null, 'progress');
  const countOf = (...codes: readonly string[]) => (counts === null ? null : codes.reduce((sum, code) => sum + (counts.get(code) ?? 0), 0));
  const visible = rows.filter((row) => matchesSearch(refine, [names.account(row.customer)]));
  const chip = (id: CompensationFilter, label: string, count: number | null): WorkbenchChip => ({
    id,
    label,
    ...(count === null ? {} : { count }),
    active: progress === id,
    onClick: () => setProgress(progress === id ? everyProgress : id),
  });
  return (
    <WorkbenchPageTemplate<CompensationDecisionRecord>
      title="赔付"
      viewStateKey="claims-recovery.compensations"
      subtitle="核定给客户的赔付：哪些等着付款，哪些等着进对账单，哪些已经给了。"
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜索赔号、包裹号、客户编码、账户…' }}
      statusChips={[
        chip(everyProgress, '全部', facetTotal(counts)),
        chip(progressToPay, '要付的', countOf(...progressAwaitingPayment)),
        ...compensationProgressCodes.map((code) => chip(code, labelFor(code, compensationProgressScope), countOf(code))),
      ]}
      extraFilters={<PageOnlySearch value={refine} onChange={setRefine} subject="客户名称" />}
      pagination={pagination}
      columns={compensationColumns(names)}
      rows={visible}
      rowKey={(row) => row.compensation}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      rowAttention={(row) => progressAwaitingPayment.includes(row.progress)}
      sort={sort}
      onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
      noMatchText={rows.length > 0 ? '这一页上没有匹配的赔付；只筛本页的条件不看其余几页，翻页看看' : '当前筛选条件下没有赔付'}
      onClearFilters={() => {
        setSearch('');
        setRefine('');
        setProgress(everyProgress);
      }}
      renderDetail={(key) => {
        const row = visible.find((candidate) => candidate.compensation === key);
        return row ? <CompensationDetail key={key} row={row} names={names} words={words} onClose={() => setSelectedKey(null)} onOpenClaim={onOpenClaim} /> : null;
      }}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /settlement-claim-compensations',
        subject: '赔付',
        emptyTitle: '还没有核定过赔付',
        emptyDescription: '索赔认定责任之后，在索赔详情里核定赔多少、怎么给；核定过的会出现在这里。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}
