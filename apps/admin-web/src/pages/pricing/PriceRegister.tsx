import { useMemo, type ReactNode } from 'react';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { priceCardPurposeLabels, priceDirectionLabels } from '../../vocabulary/price-card';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { dayText, untilText } from '../party/party-network';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { listPriceCards, type PriceCardRecord } from './api';
import { priceCardStatus, priceCardStatusLabel } from './price-card-content';
import {
  priceCardListConditions,
  priceCardNoMatchNote,
  priceCardPeriodEnd,
  priceCardPeriodEndNotes,
  priceCardsOfStatus,
  priceCardStatusFilterOptions,
  priceCardStatusNoMatchNote,
  priceCardStatusScopeNote,
  type PriceCardStatusFilter,
} from './price-card-list';
import { priceCardUnusedNote } from './price-card-use';
import { PriceCardUnits } from './PriceCardDetailPanel';
import { cardKey } from './price-rows';
import { servedProductsLabel, servedProductsText } from './service-products';

// 列只留认得出一张卡所需的几样；内容摘要、规范化版本这些系统引用在右栏底部的「技术详情」里。
const columnsOf = (inUse: ReadonlySet<string> | null, scopeName: (scope: string) => string): WorkbenchColumn<PriceCardRecord>[] => [
  {
    key: 'plan',
    header: '价卡',
    render: (row) => (
      <div className="min-w-36">
        <div className="break-all font-medium text-idpxyz-textBright">{row.planId}</div>
        <div className="mt-0.5 type-body text-idpxyz-breadcrumb">{row.planVersion}</div>
      </div>
    ),
  },
  {
    key: 'direction',
    header: '方向',
    render: (row) => (
      <div className="whitespace-nowrap">
        <div>{priceDirectionLabels[row.direction] ?? row.direction}</div>
        <div className="type-body text-idpxyz-breadcrumb">{priceCardPurposeLabels[row.purpose] ?? row.purpose}</div>
      </div>
    ),
  },
  {
    key: 'scope',
    header: '业务范围',
    render: (row) => {
      const products = servedProductsText(row.direction, row.serviceProducts);
      return (
        <div>
          <span className="break-all">{scopeName(row.scope)}</span>
          {products !== null ? (
            <div className="mt-0.5 break-all type-body text-idpxyz-breadcrumb">
              {servedProductsLabel} {products}
            </div>
          ) : null}
        </div>
      );
    },
  },
  { key: 'units', header: '币种与单位', hideWhenDetailOpen: true, render: (row) => <PriceCardUnits row={row} /> },
  {
    key: 'period',
    header: '有效期',
    hideWhenDetailOpen: true,
    render: (row) => {
      const end = priceCardPeriodEnd(row);
      return (
        <div className="whitespace-nowrap">
          <div>{dayText(row.effectiveFrom)} 起</div>
          <div className="type-body text-idpxyz-breadcrumb">
            {untilText(end?.at)}
            {end ? priceCardPeriodEndNotes[end.cause] : null}
          </div>
        </div>
      );
    },
  },
  {
    key: 'status',
    header: '状态',
    render: (row) => {
      const now = new Date();
      const status = priceCardStatusLabel(priceCardStatus(row, now));
      // 成本价卡的「生效中」只说选得到；没有协议约定它，就不会按它算成本。
      const unused = priceCardUnusedNote(row, inUse, now);
      return (
        <div className="flex flex-col items-start gap-1">
          <StatusPill label={status.label} tone={status.tone} />
          {unused ? <span className="whitespace-nowrap type-caption text-idpxyz-textMuted">{unused}</span> : null}
        </div>
      );
    },
  },
];

/**
 * 发布过的价卡一版一行，能选列、翻页、存视图。「已退役」由服务端按整本册筛；其余四态是照此刻现算的，只筛得了取回的这一页，
 * 旁边照实写出来，也不带计数。
 */
export function PriceRegister({
  inUse,
  scopeName,
  search,
  onSearch,
  aside,
  selected,
  frame,
  onOpen,
  onNew,
}: {
  /** 在用协议约定了哪几张；协议没读到是 null，那时不说「没有协议用它」。 */
  inUse: ReadonlySet<string> | null;
  scopeName: (scope: string) => string;
  search: string;
  onSearch: (search: string) => void;
  aside: boolean;
  selected: string | null;
  frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode;
  onOpen: (key: string | null) => void;
  /** 不能录的人不给。 */
  onNew?: () => void;
}) {
  const [status, setStatus] = useTabViewState<PriceCardStatusFilter>('PriceCardCatalogTable.status', 'ALL');
  const conditions = priceCardListConditions(useSettledKeyword(search), status);
  const { answer, pagination, retry } = useCatalogueCursor('pricing', conditions, listPriceCards, 'listPriceCards');
  const columns = useMemo(() => columnsOf(inUse, scopeName), [inUse, scopeName]);
  const rows = answer?.kind === 'outcome' ? answer.body.cards : [];
  const visible = priceCardsOfStatus(rows, status, new Date());
  const note = priceCardStatusScopeNote(answer?.kind === 'outcome', rows.length, visible.length, status);
  const filters = (
    <span className="flex flex-wrap items-center gap-2">
      <span role="group" aria-label="状态" className="flex flex-wrap gap-1.5">
        {priceCardStatusFilterOptions().map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={status === option.value}
            className={'rounded-full border px-2.5 py-0.5 type-body leading-5 text-idpxyz-text ' + (status === option.value ? 'border-idpxyz-accent bg-idpxyz-activeItem font-medium' : 'border-idpxyz-border hover:border-idpxyz-accent')}
            onClick={() => setStatus(status === option.value ? 'ALL' : option.value)}
          >
            {option.label}
          </button>
        ))}
      </span>
      {note ? <span className="type-caption text-idpxyz-textMuted">{note}</span> : null}
    </span>
  );
  return (
    <WorkbenchPageTemplate<PriceCardRecord>
      title="价格表"
      viewStateKey="price-card-catalog"
      head={(parts) => frame(parts, filters)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: '价卡编号或业务范围' }}
      extraFilters={filters}
      pagination={pagination}
      columns={columns}
      rows={visible}
      rowKey={cardKey}
      aside={aside}
      selectedKey={selected}
      onSelect={onOpen}
      renderDetail={() => null}
      noMatchText={rows.length > 0 ? priceCardStatusNoMatchNote : priceCardNoMatchNote}
      onClearFilters={() => {
        onSearch('');
        setStatus('ALL');
      }}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: moduleInfoById['price-card-catalog'],
        endpoint: 'GET /pricing-price-cards',
        emptyTitle: '还没有发布过价卡',
        emptyAction: onNew ? { label: '录入第一张价卡', onClick: onNew } : undefined,
        emptyDescription: onNew ? '可以逐项填写，也可以把做好的 Excel 拖进来；批准并发布以后列在这里。' : '请有价卡维护权限的同事录入；批准并发布以后列在这里。',
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
