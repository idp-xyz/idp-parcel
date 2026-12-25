import type { MouseEvent, ReactNode } from 'react';
import { moduleInfoById } from '../../navigation';
import type { QueryDomain } from '../../query/resources';
import { toggleWorkbenchSort, WorkbenchPageTemplate, type ListCursorPaginationProps, type WorkbenchColumn, type WorkbenchHeadParts, type WorkbenchSort } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { filterSelectClass } from '../party/detail-primitives';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { blindNote, RowMenu, useBackWhenEmptied } from '../shipment-request/ShipmentTables';
import { useCatalogueCursor } from '../use-catalogue-cursor';
import { Act, Quiet } from './node-ops-parts';

// 作业与运输几页共用的一张表：服务端翻页、排序、右键、空着时说什么。点一行开的右栏归各页自己。

export interface BookProps {
  search: string;
  onSearch: (search: string) => void;
  picked: string | null;
  onPick: (picked: string | null) => void;
  aside: boolean;
  /** 一个客户都没授给这个人：空着是看不见，不是没有。 */
  blind: boolean;
  head: (parts: WorkbenchHeadParts, extra: ReactNode) => ReactNode;
  onMenu: (event: MouseEvent, row: BookMenuRow) => void;
}
export interface BookMenuRow {
  id: string;
  shipment?: string;
  copies: { label: string; value: string }[];
  steps: { label: string; run: () => void }[];
}

/** 一页要用的那几张表：记着各表看到哪的名字都带上这一页的前缀。 */
export function bookOf({ page, prefix, endpoint }: { page: keyof typeof moduleInfoById; prefix: string; endpoint: string }) {
  const module = moduleInfoById[page];
  /** 一张表翻到的这一页。 */
  function usePage<Body extends { page: CataloguePage }, Row>(name: string, conditions: CatalogueConditions, load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body) => readonly Row[], /** 册在哪一块：那一块登了什么，这张表就重读。 */ domain: QueryDomain = 'operations') {
    const { answer, pagination, retry } = useCatalogueCursor(domain, conditions, load, `${prefix}.${name}`);
    const rows = answer?.kind === 'outcome' ? [...rowsOf(answer.body)] : [];
    useBackWhenEmptied(rows.length, pagination);
    return { name, conditions, answer, pagination, retry, rows };
  }
  /** 几张表一样的那些：翻页、排序、右键、空着时说什么。 */
  function Book<Body extends { page: CataloguePage }, Row>({
    page: { name, conditions, answer, pagination, retry, rows },
    hint,
    keyOf,
    columns,
    menuOf,
    empty,
    extra,
    noMatch,
    sort,
    onSort,
    onClear,
    narrowed,
    queue,
    search,
    onSearch,
    picked,
    onPick,
    aside,
    blind,
    head,
    onMenu,
  }: BookProps & {
    /** 翻到的这一页；整册一次读回、在屏上筛的，没有翻页条。 */
    page: Pick<ReturnType<typeof usePage<Body, Row>>, 'name' | 'conditions' | 'retry' | 'rows'> & { answer: ApiResult<unknown> | null; pagination?: ListCursorPaginationProps };
    hint: string;
    keyOf: (row: Row) => string;
    columns: WorkbenchColumn<Row>[];
    menuOf: (row: Row) => Omit<BookMenuRow, 'id'>;
    empty: { title: string; text: string; action?: { label: string; onClick: () => void } };
    extra?: ReactNode;
    noMatch: string;
    sort?: WorkbenchSort;
    onSort?: (sort: WorkbenchSort) => void;
    onClear?: () => void;
    /** 除了条件本身，还有别的把这张表圈小了（顶上选了网点）。 */
    narrowed?: boolean;
    /** 看的是等人办的一队：队本身不算筛选，空了就是办完了。 */
    queue?: boolean;
  }) {
    return (
      <RowMenu
        onRow={(event, key) => {
          const row = rows.find((each) => keyOf(each) === key);
          if (row) onMenu(event, { id: key, ...menuOf(row) });
        }}
      >
        <WorkbenchPageTemplate<Row>
          title={module.title}
          viewStateKey={`${prefix}.${name}`}
          savedModuleId={page}
          head={(parts) => head(parts, extra)}
          onRefresh={retry}
          refreshing={answer === null}
          search={{ value: search, onChange: onSearch, placeholder: hint }}
          pagination={pagination}
          columns={columns}
          rows={rows}
          rowKey={keyOf}
          aside={aside}
          selectedKey={rows.some((row) => keyOf(row) === picked) ? picked : null}
          onSelect={onPick}
          sort={sort}
          onSort={sort && onSort ? (key) => onSort(toggleWorkbenchSort(sort, key)) : undefined}
          renderDetail={() => null}
          noMatchText={noMatch}
          onClearFilters={() => {
            onSearch('');
            onClear?.();
          }}
          viewState={catalogueViewState(answer, rows.length, retry, {
            module,
            endpoint,
            emptyTitle: empty.title,
            emptyDescription: empty.text,
            emptyAction: empty.action,
            ...(blind ? blindNote : {}),
            narrowed: narrowed || (queue ? !!search : catalogueConditionsNarrow(conditions)) || pastFirstPage(pagination),
          })}
        />
      </RowMenu>
    );
  }
  return { usePage, Book };
}

/** 只看哪一种；空着是全部。 */
export const Only = ({ label, all, options, value, onChange }: { label: string; all: string; options: readonly { value: string; label: string }[]; value: string; onChange: (value: string) => void }) => (
  <select aria-label={label} className={filterSelectClass} value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">{all}</option>
    {options.map((option) => (
      <option key={option.value} value={option.value}>
        {option.label}
      </option>
    ))}
  </select>
);

/** 勾着的几行；换到别的队就清掉。 */
export interface Ticks<Row> {
  ticked: ReadonlyMap<string, Row>;
  onTick: (rows: readonly (readonly [string, Row])[], on: boolean) => void;
}
/** 勾选的一列。没有能办的那几行不给勾。 */
export function tickColumn<Row>({ rows, keyOf, able, unit = '张', ticked, onTick }: Ticks<Row> & { /** 一行按什么数。 */ unit?: string; rows: readonly Row[]; keyOf: (row: Row) => string; able: (row: Row) => boolean }): WorkbenchColumn<Row> {
  const open = rows.filter(able);
  const all = open.length > 0 && open.every((row) => ticked.has(keyOf(row)));
  return {
    key: 'tick',
    width: '40px',
    header: open.length ? <input type="checkbox" aria-label={all ? '这一页全不勾' : '这一页全勾上'} title={all ? '这一页全不勾' : '这一页全勾上'} checked={all} onChange={() => onTick(open.map((row) => [keyOf(row), row] as const), !all)} onClick={(event) => event.stopPropagation()} /> : '',
    render: (row) =>
      able(row) ? (
        <span className="flex" onClick={(event) => event.stopPropagation()}>
          <input type="checkbox" aria-label={`勾上，几${unit}一起办`} checked={ticked.has(keyOf(row))} onChange={(event) => onTick([[keyOf(row), row]], event.target.checked)} />
        </span>
      ) : null,
  };
}
/** 行尾那一格：轮到这个人的给键，轮不到的说等谁。 */
export const Turning = ({ turn, run }: { turn: { label: string; title: string } | { waits: string; title: string } | null; run: () => void }) => (!turn ? null : 'waits' in turn ? <Quiet title={turn.title}>{turn.waits}</Quiet> : <Act label={turn.label} title={turn.title} run={run} />);
