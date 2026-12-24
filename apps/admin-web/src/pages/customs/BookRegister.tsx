// 列表看法：一页里的几本册登过的每一条，翻着页看，能选列、存视图。检索由服务端按整本册找。清关和追踪、索赔的几页共用。
import { useMemo, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { placeLabel } from '../network/place-names';
import { RecordDetailPanel, SectionTabs, techRows, type RowStatus } from '../network/route-workbench';
import { usePlaceNames } from '../network/use-place-names';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { operatorWords } from '../settlement/supplier-bills';
import { useRefdataNames } from '../use-refdata-names';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import type { QueryDomain } from '../../query/resources';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { customsAnswersDomain } from './use-customs-book';

/** 各册的一条：几格字、在不在用。`subject` 是它说的那一个东西，改起来开哪张表单照它找。 */
export interface BookRow {
  key: string;
  subject: string;
  cells: Readonly<Record<string, string>>;
  status?: RowStatus;
  technical?: readonly { label: string; value: string | undefined }[];
}
export interface Names {
  place: (code: string) => string;
  person: (by?: string) => string;
  /** 往来单位、我方公司的名称；不在册的照写的那几个字。 */
  name: (reference: string) => string;
}
export interface Book {
  label: string;
  /** 检索框里写什么。 */
  keyword: string;
  columns: readonly (readonly [key: string, header: string])[];
  load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<{ page: CataloguePage }>>;
  rowsOf: (body: unknown, names: Names) => BookRow[];
  /** 总数数的是什么；一版收好几条的册子数的是版。 */
  totalNoun?: string;
}
export const book = <Body extends { page: CataloguePage }>(label: string, keyword: string, columns: Book['columns'], load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body, names: Names) => BookRow[]): Book => ({ label, keyword, columns, load, rowsOf: (body, names) => rowsOf(body as Body, names) });

const columnsOf = ({ columns }: Book, statuses: boolean): WorkbenchColumn<BookRow>[] => [
  ...columns.map(([key, header], i): WorkbenchColumn<BookRow> => ({
    key,
    header,
    hideWhenDetailOpen: i > 2,
    render: (row) => (
      <span className={'block truncate ' + (i ? '' : 'font-medium text-[color:var(--ds-text-link-hover)]')} title={row.cells[key]}>
        {row.cells[key]}
      </span>
    ),
  })),
  ...(statuses ? [{ key: 'status', header: '现在', render: (row: BookRow) => (row.status ? <RowStatusPill status={row.status} /> : '') }] : []),
];

export function BookRegister<Id extends string>({
  books,
  title,
  moduleId,
  viewKey,
  nameOf = (reference) => reference,
  whole = [],
  undated = [],
  domain = customsAnswersDomain,
  id,
  onBook,
  search,
  onSearch,
  aside,
  frame,
  editOf,
  opened,
}: {
  books: Readonly<Record<Id, Book>>;
  title: string;
  moduleId: string;
  /** 存视图、选列记在哪一页名下。 */
  viewKey: string;
  nameOf?: (reference: string) => string;
  /** 一次读全、不翻页的几册。 */
  whole?: readonly Id[];
  /** 登过就不能改的几册。 */
  undated?: readonly Id[];
  /** 登了什么以后要重读。 */
  domain?: QueryDomain;
  id: Id;
  onBook: (id: Id) => void;
  search: string;
  onSearch: (search: string) => void;
  /** 右边正摆着一张表单：本页自己的详情先让开。 */
  aside: boolean;
  frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode;
  /** 这一条改起来开哪张表单；登了不能改的答空。 */
  editOf: (id: Id, row: BookRow) => { label: string; run: () => void } | undefined;
  /** 这一条在页里有自己的右栏时，点一下开那一张，不摆这里的详情。 */
  opened?: { subject: string | null; open: (row: BookRow | null) => void };
}) {
  const spec = books[id];
  const ids = Object.keys(books) as Id[];
  const [selected, setSelected] = useTabViewState<string | null>(`${viewKey}.selected`, null, false);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(domain, conditions, spec.load, `${viewKey}.${id}`);
  const places = usePlaceNames();
  const operators: OperatorNames = useOperatorNames();
  useRefdataNames();
  const rows = answer?.kind === 'outcome' ? spec.rowsOf(answer.body, { place: (code) => placeLabel(places, code), person: (by) => (by ? operatorWords(by, operators) : '没记'), name: nameOf }) : [];
  const dates = spec.columns.some(([key]) => key === 'period');
  const statuses = dates || rows.some((row) => row.status);
  const columns = useMemo(() => columnsOf(spec, statuses), [spec, statuses]);
  const tabs = ids.length < 2 ? null : (
    <span role="group" aria-label="哪本册" className="flex flex-wrap gap-1">
      <SectionTabs
        sections={ids.map((each) => ({ id: each, label: books[each].label }))}
        active={id}
        onChange={(next) => {
          setSelected(null);
          onBook(next);
        }}
      />
    </span>
  );
  return (
    <WorkbenchPageTemplate<BookRow>
      key={id}
      title={title}
      viewStateKey={`${viewKey}.${id}`}
      head={(parts) => frame(parts, tabs)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: spec.keyword }}
      extraFilters={tabs ?? undefined}
      pagination={whole.includes(id) || !pagination ? undefined : { ...pagination, totalNoun: spec.totalNoun }}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.key}
      aside={aside}
      selectedKey={opened ? (rows.find((row) => row.subject === opened.subject)?.key ?? null) : aside ? null : selected}
      onSelect={opened ? (key) => opened.open(rows.find((row) => row.key === key) ?? null) : setSelected}
      renderDetail={(key) => {
        const row = rows.find((r) => r.key === key);
        const edit = row && editOf(id, row);
        const [first, ...rest] = spec.columns;
        return row ? (
          <RecordDetailPanel
            title={row.cells[first[0]]}
            status={row.status}
            subtitle={spec.label}
            facts={rest.map(([name, label]) => ({ label, value: row.cells[name] })).filter((fact) => fact.value)}
            technical={techRows([...(row.technical ?? [])])}
            actions={
              edit ? (
                <Button variant="outline" size="sm" onClick={edit.run}>
                  {edit.label}
                </Button>
              ) : undefined
            }
            onClose={() => setSelected(null)}
          >
            {edit === undefined && undated.includes(id) ? <p>登过就不能改：之前放过、卡住的货都照着当时那一条。</p> : null}
          </RecordDetailPanel>
        ) : null;
      }}
      noMatchText="没有匹配的"
      onClearFilters={() => onSearch('')}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: moduleInfoById[moduleId],
        endpoint: `${title} ${id}`,
        emptyTitle: `「${spec.label}」还一条都没登`,
        emptyDescription: '登记以后每一条列在这里。',
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
