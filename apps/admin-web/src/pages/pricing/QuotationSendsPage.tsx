import { useState } from 'react';
import { ListPageTemplate, useAddressKeyword, type ListColumn } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { catalogueConditionsNarrow, type CatalogueConditions } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { facetCountsOf, facetTotal } from '../party/business-parties-workbench';
import { filterSelectClass } from '../party/detail-primitives';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { quotationHash, quotationOf, quotationStatusHash, quotationStatusOf } from './quotation-address';
import { listQuotationSends, quotationAnswersDomain, type QuotationListItem } from './quotation-api';
import { quotationReadingLabels, quotationReadings, quotationStandingOf, quotationValidityText } from './quotation-reading';
import { QuotationDetail } from './QuotationDetail';
import { periodMomentText } from './series-values';

const info = moduleInfoById['quotation-sends'];
const caption = 'type-caption text-idpxyz-textMuted';

/**
 * 报价发出：列表答「哪几条在等客户答复、答复了什么」，点进去是一条报价的整页。开着哪一条与状态筛选都在地址里：开合
 * 详情压一条后退记录，浏览器的后退键能从详情回到列表；筛选照检索词的做法只替换地址，不压记录。
 */
export function QuotationSendsPage() {
  const [quotationId, setQuotationId] = useState(() => quotationOf(window.location.hash));
  const [status, setStatusState] = useState(() => quotationStatusOf(window.location.hash));
  useOwnAddressChange(() => {
    setQuotationId(quotationOf(window.location.hash));
    setStatusState(quotationStatusOf(window.location.hash));
  });
  const open = (next: string | null) => {
    window.location.hash = quotationHash(window.location.hash, next);
  };
  const setStatus = (next: string) => {
    setStatusState(next);
    const hash = window.location.hash;
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', quotationStatusHash(hash, next));
  };

  // 详情开着时列表仍挂着，只是藏起来：返回时翻到哪一页、检索了什么都还在。
  return (
    <>
      {quotationId ? <QuotationDetail key={quotationId} quotationId={quotationId} onClose={() => open(null)} /> : null}
      <div className={quotationId ? 'hidden' : 'flex-1 flex flex-col overflow-hidden'}>
        <QuotationList status={status} onStatus={setStatus} onOpen={open} />
      </div>
    </>
  );
}

function quotationColumns(asOf: string, names: OperatorNames, onOpen: (id: string) => void): ListColumn<QuotationListItem>[] {
  return [
    {
      id: 'status',
      header: '状态',
      render: (row) => {
        const standing = quotationStandingOf(row, asOf);
        return (
          <div className="min-w-32 max-w-64">
            <StatusPill label={standing.label} tone={standing.tone} />
            {standing.note ? <div className={`mt-0.5 ${caption}`}>{standing.note}</div> : null}
          </div>
        );
      },
    },
    {
      id: 'customer',
      header: '客户',
      render: (row) => (
        <div className="min-w-40">
          <button type="button" className="text-left text-idpxyz-accent hover:underline" onClick={() => onOpen(row.quotationId)}>
            {row.counterpartyName}
          </button>
          <div className={caption}>由 {row.legalEntityName} 报价</div>
        </div>
      ),
    },
    {
      id: 'plan',
      header: '价格表',
      render: (row) => (
        <div className="min-w-40">
          <div className="break-all font-mono type-body">{row.planId}</div>
          <div className={caption}>版本 {row.planVersion}</div>
        </div>
      ),
    },
    {
      id: 'validity',
      header: '有效期',
      render: (row) => <span className="whitespace-nowrap">{quotationValidityText(row.validFrom, row.validUntil)}</span>,
    },
    {
      id: 'sent',
      header: '发出',
      render: (row) => (
        <div className="whitespace-nowrap">
          <div>{periodMomentText(row.sentAt)}</div>
          <div className={caption}>{operatorLabel(row.sender, names)}</div>
        </div>
      ),
    },
  ];
}

const sortOptions = [
  { value: '', label: '刚发出的在前' },
  { value: 'validUntil', label: '先到期的在前' },
];

function QuotationList({ status, onStatus, onOpen }: { status: string; onStatus: (status: string) => void; onOpen: (id: string) => void }) {
  const names = useOperatorNames();
  const [keyword, setKeyword] = useAddressKeyword();
  const [sort, setSort] = useTabViewState('quotation-sends.sort', '');
  const conditions: CatalogueConditions = {
    q: useSettledKeyword(keyword),
    sort,
    filters: { status: status === '' ? [] : [status] },
  };
  const { answer, pagination, retry } = useCatalogueCursor(quotationAnswersDomain, conditions, listQuotationSends, 'listQuotationSends');
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body?.items ?? [];
  const counts = facetCountsOf(body?.facets, 'status');
  const total = facetTotal(counts);
  const counted = (label: string, count: number | null | undefined) => (typeof count === 'number' ? `${label}（${count}）` : label);

  return (
    <ListPageTemplate<QuotationListItem>
      title={info.title}
      description={info.summary}
      moduleId="quotation-sends"
      search={{ value: keyword, onChange: setKeyword, placeholder: '搜客户、价格表、报价编号' }}
      filters={
        <select aria-label="状态" className={filterSelectClass} value={status} onChange={(event) => onStatus(event.target.value)}>
          <option value="">{counted('全部状态', total)}</option>
          {quotationReadings.map((reading) => (
            <option key={reading} value={reading}>
              {counted(quotationReadingLabels[reading], counts?.get(reading))}
            </option>
          ))}
        </select>
      }
      sort={{ options: sortOptions, value: sort, onChange: setSort }}
      columns={quotationColumns(body?.asOf ?? new Date().toISOString(), names, onOpen)}
      rows={rows}
      rowKey={(row) => row.quotationId}
      onRowOpen={(row) => onOpen(row.quotationId)}
      emptyRowsNote="当前条件下没有报价"
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /commercial-quotation-sends',
        emptyTitle: '还没有发出过报价',
        emptyDescription: '在价格表里打开一张售价卡，选客户和有效期就能发出报价；发出后在这里下载报价单、记客户的答复。',
        emptyAction: {
          label: '去价格表',
          onClick: () => {
            window.location.hash = '#/price-card-catalog';
          },
        },
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
