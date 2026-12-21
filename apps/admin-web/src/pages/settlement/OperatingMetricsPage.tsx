import { ViewTabs } from '../../templates/ViewTabs';
import { useTabViewState } from '../../templates/workspace-view-state';
import { Fragment, useMemo } from 'react';
import { TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import {
  listSettlementOperatingResults,
  registryConditions,
  type CostAllocationRecord,
  type DirectOperatingDispositionRecord,
  type OperatingResultRecord,
  type RegistryConditions,
} from './api';
import {
  allocationText,
  classifyOperatingMetrics,
  componentFacts,
  conversionText,
  dispositionClauses,
  operatingLineGroups,
  operatingMetricsRowKey,
  operatingMetricsSummary,
  operatingResultTotalNoun,
  operatingSearchConditions,
  operatingSearchNote,
  rederiveBannerText,
  type OperatingBasisLine,
  type OperatingParcelRow,
} from './operating-metrics';
import { formatMoney, technicalRows } from './ops-ui';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import type { ParcelNumberCell } from '../shipment-request/parcel-numbers';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { useRefdataNames } from '../use-refdata-names';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { usePartyNames, type PartyNames } from './party-names';
import { useFeeItemNames } from './use-fee-item-names';

// 经营核算页（主责上下文 settlement-accounting，UC-SA-006 按口径、版本、币种与截至时点派生经营毛利）。两签都接
// GET /settlement-operating-results 按 registry 分派。成本分摊在本页而不在费用页：分摊只改变经营归因、不转移原债权债务责任。
//
// 两本册已迁到 ADR-0144，各按游标翻页（模板的翻页条）。检索都在读口做、页内不再筛：经营结果签的检索词先经照号认包裹认成包裹，按
// 包裹一维筛，认不到才下推成 `q`；成本分摊签直接下推成 `q`。读口另有的可排维（落库时刻）与经营结果的 basis 一维，页面今天没有
// 对应的表头排序与筛选条，不为此新加控件。条数只数这一页，字面写「本页」。
const info = moduleInfoById['operating-metrics'];

// 组成项逐项呈现而不按角色合计成四栏：求和这一层放在页面就成了第二处定义，而「审核应付与贷项按各自借贷方向分别计入
// 一次、不得净含贷项」要人看见的恰恰是逐项。毛利一栏带符号呈现，负值即经营损失，不另设「损失」栏（「零」会落进两栏都
// 不占的缝里）。

// —— 经营结果签 ——
//
// 一票一行，已确认与预估在同一行里对着看：同一件包裹拆成两行时，答不出的原因要读两遍，赚了多少也要上下找。包裹先显运单号（照号
// 认包裹的读口取回，点开是运单详情），包裹号小字跟着；读不到运单号的只显包裹号。答不出的原因里点名的段号、报关批次就是去处。

function lineTechnicalRows(line: OperatingBasisLine) {
  const basis = labelFor(line.record.basis);
  if (line.kind === 'disposition') {
    return [
      { label: `${labelFor(line.record.basis)} · 答案`, value: labelFor(line.record.disposition) },
      { label: `${labelFor(line.record.basis)} · 原因`, value: line.record.reason },
      { label: `${labelFor(line.record.basis)} · 登记时间`, value: formatInstant(line.record.recordedAt) },
    ];
  }
  return [
    { label: `${labelFor(line.record.basis)} · 账期`, value: line.record.period },
    { label: `${labelFor(line.record.basis)} · 计算版本`, value: line.record.version },
    { label: `${labelFor(line.record.basis)} · 纠错自`, value: line.record.corrects },
    { label: `${labelFor(line.record.basis)} · 登记时间`, value: formatInstant(line.record.recordedAt) },
    // 组成项的来源标识只在这里：正文已按供应商、段与费用项目说清是哪一笔，标识留给对账与排查。
    ...line.record.components.map((component) => ({
      label: `${basis} · ${labelFor(component.role)}`,
      value: component.source,
    })),
  ];
}

function resultTechnicalRows(row: OperatingParcelRow) {
  return technicalRows([{ label: '分析范围', value: row.scope }, ...row.lines.flatMap(lineTechnicalRows)]);
}

function ComponentList({ record, partyName }: { record: OperatingResultRecord; partyName: PartyNames['party'] }) {
  // 角色照册转写，不是页面判出来的。每一项说是谁的、哪一段、什么费用；来源标识收在技术详情里。
  if (record.components.length === 0) return <span className="text-idpxyz-textMuted">无组成项</span>;
  return (
    <>
      {record.components.map((component) => {
        const facts = componentFacts(component, partyName);
        return (
          <div key={`${component.role}:${component.source}:${component.effect}:${component.amount}`}>
            <p>
              {labelFor(component.role)}
              <span className="text-idpxyz-textMuted">（{labelFor(component.effect)}）</span> {formatMoney(component.amount, '', record.currency)}
              {component.allocation ? <span className="ml-1 text-idpxyz-textMuted">{allocationText(component.allocation)}</span> : null}
              {component.conversion ? <span className="ml-1 text-idpxyz-textMuted">= {conversionText(component.conversion)}</span> : null}
            </p>
            {facts.supplier || facts.place || facts.feeItem ? (
              <p className="type-caption text-idpxyz-textMuted">
                {[
                  facts.supplier ? <span key="supplier">{facts.supplier}</span> : null,
                  facts.place ? (
                    <span key="place">
                      {facts.place.lead}{' '}
                      <a href={facts.place.href} className="font-mono text-idpxyz-accent hover:underline">
                        {facts.place.label}
                      </a>
                    </span>
                  ) : null,
                  facts.feeItem ? <span key="fee">费用项目 {facts.feeItem}</span> : null,
                ]
                  .filter((part) => part !== null)
                  .flatMap((part, index) => (index === 0 ? [part] : [<Fragment key={`sep:${index}`}>，</Fragment>, part]))}
              </p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function DispositionReason({ record }: { record: DirectOperatingDispositionRecord }) {
  return (
    <>
      {dispositionClauses(record).map((clause, index) => (
        <p key={index}>
          {clause.lead}
          {clause.refs.map((ref, refIndex) => (
            <Fragment key={`${ref.label}:${refIndex}`}>
              {refIndex > 0 ? '、' : null}
              {ref.href ? (
                <a href={ref.href} className="font-mono text-idpxyz-accent hover:underline">
                  {ref.label}
                </a>
              ) : (
                <span className="font-mono">{ref.label}</span>
              )}
            </Fragment>
          ))}
          {clause.rest}
          {clause.link ? (
            <a href={clause.link.href} className="ml-1 whitespace-nowrap text-idpxyz-accent hover:underline">
              {clause.link.label}
            </a>
          ) : null}
        </p>
      ))}
    </>
  );
}

/**
 * 一行里各口径的那几条：口径、毛利或答案、组成或原因（带截至时点），三格成一张小表。前两格定宽，各行的小表各算各的宽度时，
 * 金额与原因在上下几行里也落在同一条竖线上。
 */
function BasisLines({ row, partyName }: { row: OperatingParcelRow; partyName: PartyNames['party'] }) {
  return (
    <div className="grid grid-cols-[4.5rem_6.5rem_minmax(18rem,1fr)] items-start gap-x-3 gap-y-2.5 type-body leading-5">
      {operatingLineGroups(row).map((group) =>
        group.kind === 'result' ? (
          <Fragment key={`result:${group.basis}`}>
            <StatusPill code={group.basis} />
            {/* 快照带符号照实呈现，负值即经营损失，不另设「损失」栏。 */}
            <span
              className={`text-right font-mono tabular-nums ${group.record.margin.startsWith('-') ? 'text-[color:var(--ds-status-danger-fg)]' : 'text-idpxyz-textBright'}`}
            >
              {formatMoney(group.record.margin, group.record.currency)}
            </span>
            <div className="min-w-0">
              <ComponentList record={group.record} partyName={partyName} />
              <p className="type-caption text-idpxyz-textMuted">截至 {formatInstant(group.record.asOf)}</p>
            </div>
          </Fragment>
        ) : (
          <Fragment key={`disposition:${group.bases.join('+')}`}>
            <span className="flex flex-col items-start gap-1">
              {group.bases.map((basis) => (
                <StatusPill key={basis} code={basis} />
              ))}
            </span>
            {/* 答不出毛利的那一条不写数字：判不出、成本不全、待判断都不是把缺的一侧当零。 */}
            <span className="flex justify-end">
              <StatusPill code={group.record.disposition} />
            </span>
            <div className="min-w-0 text-idpxyz-text">
              <DispositionReason record={group.record} />
              <p className="type-caption text-idpxyz-textMuted">登记于 {formatInstant(group.record.recordedAt)}</p>
            </div>
          </Fragment>
        ),
      )}
    </div>
  );
}

function operatingResultColumns(
  numberOf: (parcel: string) => ParcelNumberCell,
  partyName: PartyNames['party'],
): ListColumn<OperatingParcelRow>[] {
  return [
    {
      id: 'parcel',
      header: '包裹',
      className: 'align-top',
      render: (row) => {
        const cell = numberOf(row.scope);
        return (
          <div className="min-w-44 leading-5">
            {cell.documentNumber && cell.shipmentRequestId ? (
              <a href={shipmentDetailHash(cell.shipmentRequestId)} className="type-body text-idpxyz-accent hover:underline">
                {cell.documentNumber}
              </a>
            ) : null}
            <p className="font-mono type-caption text-idpxyz-textMuted">
              {row.scope}
              {cell.cancelled ? '（已取消）' : ''}
            </p>
            {cell.note ? <p className="type-caption text-idpxyz-textMuted">{cell.note}</p> : null}
          </div>
        );
      },
    },
    {
      id: 'lines',
      header: '毛利（已确认 / 预估）',
      className: 'align-top',
      render: (row) => <BasisLines row={row} partyName={partyName} />,
    },
    {
      id: 'technical',
      header: '',
      className: 'align-top',
      render: (row) => <TechnicalDetails rows={resultTechnicalRows(row)} className="max-w-md open:min-w-[18rem]" />,
    },
  ];
}

const loadOperatingResults = (conditions: RegistryConditions<'operating-result'>, after: string | null) =>
  listSettlementOperatingResults(conditions, after);

function OperatingResultsTable() {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const [search, setSearch] = useTabViewState('OperatingResultsTable.search', '');
  // 人手里拿的是运单号或客户包裹号：先认成包裹再按包裹筛，认不到的退回字面检索。
  const found = useParcelSearch(useSettledKeyword(search));
  const conditions = registryConditions('operating-result', operatingSearchConditions(found));
  const { answer, pagination, retry } = useCatalogueCursor('settlement', conditions, loadOperatingResults, 'loadOperatingResults');
  const classified = answer?.kind === 'outcome' ? classifyOperatingMetrics(answer.body) : null;
  const rows = classified?.kind === 'listed' ? classified.rows : [];
  const unconfigured = classified?.kind === 'unconfigured';
  const rederiving = answer?.kind === 'outcome' ? rederiveBannerText(answer.body.rederive) : null;
  const numberOf = useParcelNumbers(rows.map((row) => row.scope));
  const names = usePartyNames();
  const columns = useMemo(() => operatingResultColumns(numberOf, names.party), [numberOf, names.party]);
  const searchNote = operatingSearchNote(found);

  return (
    <>
      {rederiving ? (
        <p role="status" className="mx-4 mt-3 shrink-0 rounded border border-idpxyz-border px-3 py-2 type-body leading-5 text-idpxyz-text">
          {rederiving}
        </p>
      ) : null}
      <ListPageTemplate<OperatingParcelRow>
        title="经营结果"
        description="按包裹的直接毛利：客户费用减去指到这一票的各段供应商成本，不含自营的收寄、分拣等作业成本。一票一行，已确认与预估对着看；算不出的写明缺什么，点段号或报关批次去补"
        search={{ value: search, onChange: setSearch, placeholder: '搜运单号、客户包裹号或包裹号' }}
        filterSummary={
          classified?.kind === 'listed' ? [searchNote, operatingMetricsSummary(rows)].filter(Boolean).join('；') : undefined
        }
        columns={columns}
        rows={rows}
        rowKey={operatingMetricsRowKey}
        emptyRowsNote="没有匹配的包裹"
        pagination={pagination && { ...pagination, totalNoun: operatingResultTotalNoun }}
        viewState={
          unconfigured
            ? {
                kind: 'unconfigured',
                title: '经营口径还没有采用',
                description:
                  '这一户还没有登记采用预估或已确认。这不是已经采用、只是还没有结果：没有这一行，系统不派生毛利。',
              }
            : catalogueViewState(answer, rows.length, retry, {
                module: info,
                endpoint: 'GET /settlement-operating-results?registry=operating-result',
                emptyTitle: '还没有经营结果',
                emptyDescription:
                  '已经采用的口径下，费用与成本成对之后这里会出现组成项。只有一侧是判不出；网络服务的包裹终局之前、有一段成本没到或挂着共享成本是成本不全，都不会写成一条毛利。',
                narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
              })
        }
      />
    </>
  );
}

// —— 成本分摊签 ——

function allocationTechnicalRows(row: CostAllocationRecord) {
  return technicalRows([
    { label: '分摊', value: row.allocation },
    { label: '来源金额', value: row.source },
    { label: '规则版本', value: row.rule },
    { label: '版本', value: row.version },
    { label: '纠错自', value: row.corrects },
    { label: '登记时间', value: formatInstant(row.recordedAt) },
  ]);
}

const costAllocationColumns: ListColumn<CostAllocationRecord>[] = [
  { id: 'source', header: '来源成本', className: 'font-mono type-body leading-4 text-idpxyz-textBright', render: (row) => row.source },
  {
    id: 'source-amount',
    header: '金额',
    align: 'right',
    className: 'font-mono type-body leading-4 tabular-nums',
    render: (row) => formatMoney(row.sourceAmount, row.currency),
  },
  {
    id: 'portions',
    header: '分到哪里',
    // 空数组即「全额未分摊」——与未分摊余额栏互相印证，不折进份额里凑平。
    render: (row) =>
      row.portions.length > 0 ? (
        <div className="min-w-48 type-body leading-4">
          {row.portions.map((portion) => (
            <p key={`${portion.target}:${portion.amount}`} className="whitespace-nowrap">
              <span className="font-mono">{portion.target}</span> {formatMoney(portion.amount, '', row.currency)}
            </p>
          ))}
        </div>
      ) : (
        <span className="text-idpxyz-textMuted">全额未分摊</span>
      ),
  },
  {
    id: 'unallocated',
    header: '未分摊',
    align: 'right',
    className: 'font-mono type-body leading-4 tabular-nums',
    // 单独成栏：未分摊余额是第一类结果不是尾差——没有合格对象或分母为零时来源金额整笔留在这里等新依据。
    render: (row) => formatMoney(row.unallocatedAmount, '', row.currency),
  },
  {
    id: 'allocated-at',
    header: '分摊时间',
    className: 'whitespace-nowrap font-mono type-body leading-4',
    render: (row) => formatInstant(row.allocatedAt),
  },
  {
    id: 'technical',
    header: '',
    className: 'align-top',
    render: (row) => <TechnicalDetails rows={allocationTechnicalRows(row)} className="max-w-md open:min-w-[18rem]" />,
  },
];

const loadCostAllocations = (conditions: RegistryConditions<'cost-allocation'>, after: string | null) =>
  listSettlementOperatingResults(conditions, after);

function CostAllocationsTable() {
  const [search, setSearch] = useTabViewState('CostAllocationsTable.search', '');
  const conditions = registryConditions('cost-allocation', { q: useSettledKeyword(search) });
  const { answer, pagination, retry } = useCatalogueCursor('settlement', conditions, loadCostAllocations, 'loadCostAllocations');
  const allocations = answer?.kind === 'outcome' ? answer.body.allocations : [];

  return (
    <ListPageTemplate<CostAllocationRecord>
      title="成本分摊"
      description="把一笔成本按规则分到各个分析对象上；只改经营归因，不改谁欠谁的钱"
      search={{ value: search, onChange: setSearch, placeholder: '搜分摊、来源成本、规则' }}
      filterSummary={answer?.kind === 'outcome' ? `本页 ${allocations.length} 次分摊` : undefined}
      columns={costAllocationColumns}
      rows={allocations}
      // 行键循分摊标识加版本：纠错重算换版本，原分摊保留。
      rowKey={(row) => `${row.allocation}:${row.version}`}
      emptyRowsNote="没有匹配的分摊"
      pagination={pagination}
      viewState={catalogueViewState(answer, allocations.length, retry, {
        module: info,
        endpoint: 'GET /settlement-operating-results?registry=cost-allocation',
        emptyTitle: '还没有成本分摊',
        emptyDescription: '分摊规则登记后系统按规则分摊成本，这里会随之出现；页面不会预置分摊。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/**
 * 经营核算。两册各自成签：经营结果快照（按口径、计算版本、币种与截至时点派生的指标）与成本分摊（经营归因）。
 * 指标只能派生不能直接修改，本页是查阅面，不设任何指标编辑动作。
 */
export function OperatingMetricsPage() {
  // 金额按币种目录的小数位写成主单位（formatMoney）：目录读回时整页重绘一次。
  useRefdataNames();
  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      <ViewTabs defaultValue="results" className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="results">经营结果</TabsTrigger>
          <TabsTrigger value="allocations">成本分摊</TabsTrigger>
        </TabsList>
        <TabsContent value="results" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <OperatingResultsTable />
        </TabsContent>
        <TabsContent value="allocations" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <CostAllocationsTable />
        </TabsContent>
      </ViewTabs>
    </div>
  );
}
