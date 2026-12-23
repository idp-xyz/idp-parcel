// 列表看法：清关各册登过的每一条，翻着页看，能选列、存视图。检索由服务端按整本册找。
import { useMemo, type ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { WorkbenchPageTemplate, type WorkbenchColumn, type WorkbenchHeadParts } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions, type CataloguePage } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { momentText, rangeText } from '../network/network-fields';
import { validityOf } from '../network/network-rows';
import { placeLabel } from '../network/place-names';
import { RecordDetailPanel, SectionTabs, techRows, type RowStatus } from '../network/route-workbench';
import { usePlaceNames } from '../network/use-place-names';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { matchesSearch } from '../party/list-order';
import { countryLabel } from '../refdata-names';
import { operatorWords } from '../settlement/supplier-bills';
import { useRefdataNames } from '../use-refdata-names';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { codeStatus } from '../visibility/exception-list';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { listComplianceRules, listGateConditions, listGateRules, listJurisdictionCoverages, listPortsPaths, registryConditions, type JurisdictionCoverageRecord } from './api';
import { coverageStanding } from './coverage-rows';
import { everyBatch, stepLabel } from './customs-book';
import { customsAnswersDomain } from './use-customs-book';

/** 各册的一条：几格字、在不在用。`subject` 是它说的那一个东西，改起来开哪张表单照它找。 */
export interface BookRow {
  key: string;
  subject: string;
  cells: Readonly<Record<string, string>>;
  status?: RowStatus;
  technical?: readonly { label: string; value: string | undefined }[];
}
interface Names {
  place: (code: string) => string;
  person: (by?: string) => string;
}
interface Book {
  label: string;
  /** 检索框里写什么。 */
  keyword: string;
  columns: readonly (readonly [key: string, header: string])[];
  load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<{ page: CataloguePage }>>;
  rowsOf: (body: unknown, names: Names) => BookRow[];
}
const book = <Body extends { page: CataloguePage }>(label: string, keyword: string, columns: Book['columns'], load: (conditions: CatalogueConditions, after: string | null) => Promise<ApiResult<Body>>, rowsOf: (body: Body, names: Names) => BookRow[]): Book => ({ label, keyword, columns, load, rowsOf: (body, names) => rowsOf(body as Body, names) });

const dated = (from: string, until?: string): RowStatus | undefined => {
  const code = validityOf(from, until, new Date());
  return code ? codeStatus(code) : undefined;
};
const batchText = (scope: string) => (scope === everyBatch ? '全部批次' : scope);
const period = ['period', '起止'] as const;
const who = ['who', '谁登的'] as const;
const when = ['when', '登记时间'] as const;
const gateColumns = [['procedure', '清关方式'], ['step', '哪一步'], ['batch', '哪一批']] as const;
const gateCells = (r: { boundary: string; action: string; scope: string; registeredAt: string }) => ({ procedure: r.boundary, step: stepLabel(r.action), batch: batchText(r.scope), when: momentText(r.registeredAt) });

/** 辖区覆盖一次读全，不分页；检索在到手的整册里找。 */
async function coverages(conditions: CatalogueConditions): Promise<ApiResult<{ page: CataloguePage; coverages: JurisdictionCoverageRecord[] }>> {
  const answer = await listJurisdictionCoverages();
  if (answer.kind !== 'outcome') return answer;
  const found = answer.body.coverages.filter((r) => matchesSearch(conditions.q ?? '', [r.jurisdiction, r.basis, ...r.countries, ...r.countries.map((code) => countryLabel(code))]));
  return { ...answer, body: { coverages: found, page: { size: found.length, next: null, total: found.length } } };
}

export const customsBooks = {
  ports: book('口岸', '口岸名称或编码', [['name', '口岸'], ['country', '在哪个国家'], period], (c, after) => listPortsPaths(registryConditions('candidate-port', c), after), (body) =>
    body.ports.map((r) => ({ key: `${r.port}:${r.appliesFrom}`, subject: r.port, status: dated(r.appliesFrom, r.appliesUntil), cells: { name: r.displayName ?? r.port, country: r.country ? countryLabel(r.country) : '没写', period: rangeText(r.appliesFrom, r.appliesUntil) }, technical: [{ label: '口岸编码', value: r.port }] })),
  ),
  paths: book('申报路径', '路径、口岸编码或申报模式', [['path', '申报路径'], ['port', '经哪个口岸'], ['direction', '方向'], ['mode', '申报模式'], period], (c, after) => listPortsPaths(registryConditions('declaration-path', c), after), (body, names) =>
    body.paths.map((r) => ({ key: `${r.path}:${r.appliesFrom}`, subject: r.path, status: dated(r.appliesFrom, r.appliesUntil), cells: { path: r.path, port: names.place(r.port), direction: labelFor(r.direction), mode: r.declarationMode, period: rangeText(r.appliesFrom, r.appliesUntil) }, technical: [{ label: '口岸编码', value: r.port }] })),
  ),
  zones: book('网点归在哪国', '网点编码或国家码', [['node', '网点'], ['zone', '归在哪国'], period, who, when], (c, after) => listPortsPaths(registryConditions('node-zone', c), after), (body, names) =>
    body.zones.map((r) => ({ key: `${r.node}:${r.appliesFrom}`, subject: r.node, status: dated(r.appliesFrom, r.appliesUntil), cells: { node: names.place(r.node), zone: countryLabel(r.zone), period: rangeText(r.appliesFrom, r.appliesUntil), who: names.person(r.registeredBy), when: r.registeredAt ? momentText(r.registeredAt) : '没记' }, technical: [{ label: '网点编码', value: r.node }, { label: '关务区域', value: r.zone }] })),
  ),
  rules: book('要不要立清关单', '辖区、清关方式或依据', [['procedure', '清关方式'], ['direction', '方向'], ['area', '归哪个海关管'], ['required', '要不要立清关单'], ['basis', '依据']], (c, after) => listComplianceRules(registryConditions('case-requirement', c), after), (body) =>
    body.rules.map((r) => ({ key: `${r.jurisdiction}:${r.direction}:${r.procedure}`, subject: r.procedure, cells: { procedure: r.procedure, direction: labelFor(r.direction), area: r.jurisdiction, required: r.required ? '要立' : '不用立', basis: r.basis } })),
  ),
  coverages: book('管哪些国家', '辖区、国家或依据', [['area', '归哪个海关管'], ['countries', '管哪些国家'], ['from', '从何时起'], ['now', '现在'], ['basis', '依据'], who], coverages, (body, names) =>
    body.coverages.map((r) => ({ key: `${r.jurisdiction}:${r.appliesFrom}`, subject: r.jurisdiction, cells: { area: r.jurisdiction, countries: r.countries.map((code) => countryLabel(code)).join('、'), from: momentText(r.appliesFrom), now: coverageStanding(r, new Date()), basis: r.basis, who: names.person(r.registeredBy) }, technical: [{ label: '国家码', value: r.countries.join(' ') }] })),
  ),
  readings: book('回执读法', '辖区或说明编号', [['layer', '哪种回执'], ['area', '归哪个海关管'], ['rule', '照哪份说明'], period], (c, after) => listComplianceRules(registryConditions('interpretation', c), after), (body) =>
    body.rules.map((r) => ({ key: `${r.layer}:${r.jurisdiction}:${r.appliesFrom}`, subject: r.jurisdiction, status: dated(r.appliesFrom, r.appliesUntil), cells: { layer: labelFor(r.layer), area: r.jurisdiction, rule: r.rule, period: rangeText(r.appliesFrom, r.appliesUntil) } })),
  ),
  gates: book('等不等放行', '报关批次或清关方式', [...gateColumns, ['gate', '等不等放行'], when], listGateConditions, (body) =>
    body.gates.map((r) => ({ key: `${r.scope}:${r.action}:${r.boundary}`, subject: r.boundary, cells: { ...gateCells(r), gate: r.notGuarded ? '不用等' : ['等放行', ...r.findings.map((f) => `${f.precondition} ${labelFor(f.state)}`)].join('；') } })),
  ),
  duty: book('税费规则', '报关批次或清关方式', [...gateColumns, ['rule', '税费怎么看'], who, when], (c, after) => listGateRules(registryConditions('duty-payment', c), after), (body, names) =>
    body.rules.map((r) => ({
      key: `${r.scope}:${r.action}:${r.boundary}`,
      subject: r.boundary,
      cells: { ...gateCells(r), who: names.person(r.registeredBy), rule: r.notAPrecondition ? '不看税费' : [r.acceptCoverage.map((code) => labelFor(code, 'duty-coverage')), r.acceptDelta.map((code) => labelFor(code)), r.acceptValidity.map((code) => labelFor(code))].map((words) => words.join('或')).join('，') },
    })),
  ),
  weight: book('毛重规则', '报关批次或清关方式', [...gateColumns, ['rule', '毛重怎么比'], who, when], (c, after) => listGateRules(registryConditions('weight-discrepancy', c), after), (body, names) =>
    body.rules.map((r) => ({ key: `${r.scope}:${r.action}:${r.boundary}`, subject: r.boundary, cells: { ...gateCells(r), who: names.person(r.registeredBy), rule: r.notAPrecondition ? '不比毛重' : `最多差 ${r.maxDelta} ${r.unit}` } })),
  ),
} as const;
export type CustomsBookId = keyof typeof customsBooks;
export const customsBookIds = Object.keys(customsBooks) as CustomsBookId[];

const columnsOf = ({ columns }: Book, dates: boolean): WorkbenchColumn<BookRow>[] => [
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
  ...(dates ? [{ key: 'status', header: '现在', render: (row: BookRow) => (row.status ? <RowStatusPill status={row.status} /> : '') }] : []),
];

export function CustomsRegister({
  id,
  onBook,
  search,
  onSearch,
  aside,
  frame,
  editOf,
}: {
  id: CustomsBookId;
  onBook: (id: CustomsBookId) => void;
  search: string;
  onSearch: (search: string) => void;
  /** 右边正摆着一张表单：本页自己的详情先让开。 */
  aside: boolean;
  frame: (parts: WorkbenchHeadParts, filters?: ReactNode) => ReactNode;
  /** 这一条改起来开哪张表单；登了不能改的答空。 */
  editOf: (id: CustomsBookId, row: BookRow) => { label: string; run: () => void } | undefined;
}) {
  const spec: Book = customsBooks[id];
  const [selected, setSelected] = useTabViewState<string | null>('customs.register.selected', null, false);
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor(customsAnswersDomain, conditions, spec.load, `customs.${id}`);
  const places = usePlaceNames();
  const operators: OperatorNames = useOperatorNames();
  useRefdataNames();
  const rows = answer?.kind === 'outcome' ? spec.rowsOf(answer.body, { place: (code) => placeLabel(places, code), person: (by) => (by ? operatorWords(by, operators) : '没记') }) : [];
  const dates = spec.columns.some(([key]) => key === 'period');
  const columns = useMemo(() => columnsOf(spec, dates), [spec, dates]);
  const tabs = (
    <span role="group" aria-label="哪本册" className="flex flex-wrap gap-1">
      <SectionTabs
        sections={customsBookIds.map((each) => ({ id: each, label: customsBooks[each].label }))}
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
      title="清关设置"
      viewStateKey={`customs-setup.${id}`}
      head={(parts) => frame(parts, tabs)}
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: onSearch, placeholder: spec.keyword }}
      extraFilters={tabs}
      pagination={id === 'coverages' ? undefined : pagination}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.key}
      aside={aside}
      selectedKey={aside ? null : selected}
      onSelect={setSelected}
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
            {edit === undefined && ['rules', 'gates', 'duty', 'weight'].includes(id) ? <p>登过就不能改：之前放过、卡住的货都照着当时那一条。</p> : null}
          </RecordDetailPanel>
        ) : null;
      }}
      noMatchText="没有匹配的"
      onClearFilters={() => onSearch('')}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: moduleInfoById['compliance-rules'],
        endpoint: `清关设置 ${id}`,
        emptyTitle: `「${spec.label}」还一条都没登`,
        emptyDescription: '登记以后每一条列在这里。',
        narrowed: catalogueConditionsNarrow(conditions),
      })}
    />
  );
}
