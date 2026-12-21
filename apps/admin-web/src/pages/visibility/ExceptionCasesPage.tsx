import { useTabViewState } from '../../templates/workspace-view-state';
import { useMemo, useState } from 'react';
import { Button, Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { RegistrationRefreshScope, MultiRegistrationPanel } from '../../components/registration';
import { exceptionDecisionTargets } from './decisions';
import { caseDecisionTargetOf, exceptionDecisionPrefill } from './decision-forms';
import { exceptionProblemNote } from './case-presentation';
import {
  WorkbenchPageTemplate,
  toggleWorkbenchSort,
  useAddressKeyword,
  type WorkbenchChip,
  type WorkbenchColumn,
  type WorkbenchSort,
} from '../../templates';
import { moduleInfoById } from '../../navigation';
import { labelFor } from '../../vocabulary/status';
import { objectNouns } from '../../vocabulary/objects';
import { formatInstant } from '../moment';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { recoveryHandlingDecision } from '../operator-grants';
import { useMayMakeDecision } from '../use-operator-grants';
import { listExceptionCaseRecords, type ExceptionCaseRecord } from './case-api';
import { casePhaseCodes } from './case-presentation';
import { ExceptionDetailPanel, RowStatusPill } from './ExceptionDetailPanel';
import { absenceText, caseNumberName, primaryReference } from './document-number';
import { DocumentNumberCell } from './DocumentNumberCell';
import { codeStatus } from './exception-list';
import { exceptionViewState } from './exception-view-state';
import { RecoveryEntry } from './RecoveryEntry';
import { allStatuses, defaultCaseSort, exceptionCaseConditions, type CasePhaseFilter } from './list-conditions';

// 页面标题与主责出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['exception-cases'];

// 异常案件（visibility-exception），对 GET /exception-case-records 取数；改版换成工作台形态（设计源「五、改版示意」）。
// 列只放人要看的：案件号（单据号，ADR-0355 决定十一）、包裹号（案件的根对象是包裹）、状态胶囊、处理团队、立案时间、首次响应；
// 案件内部标识、影响范围、归并指向与结论原码进右栏「技术详情」。没有单据号的案件主列照旧显内部标识，技术详情说为什么没有。
// 首页「今日待办」异常那一格点进来就落在这一页。
//
// 严重度、处置优先级、当前工作条件与响应周期不上列：案件行在存储上刻意只落精简主生命周期（0008），那几维结构上不存在，
// 列出来只能代填，代填会把工作条件升格成第二套主状态。归并与关闭是案件命令面的判断，本页只查阅、不推进。
// 改版前的「导出所选（CSV）」随列表模板一起退场：工作台没有多选。
//
// 读口已迁到 ADR-0144，按游标翻页（工具条右端）。检索词（地址上的 `?q=`，停稳后）、状态胶囊（phase）与包裹号、立案时间两列的
// 先后下推（list-conditions 的 exceptionCaseConditions）。案件号列不给排：单据号可空，读口不放它作可排维。胶囊不带计数、命令头
// 不摆指标——一页里数出来的不是各状态的总数，当前条件下共几件由翻页条说。

const caseStatus = (record: ExceptionCaseRecord) => codeStatus(record.phase);

/** 关闭结论：并入其他案件经词典；其余结论是开放引用，词典查不到就原样显示。 */
function conclusionText(record: ExceptionCaseRecord): string | undefined {
  return record.conclusion ? labelFor(record.conclusion, 'case-conclusion') : undefined;
}

const columns: WorkbenchColumn<ExceptionCaseRecord>[] = [
  {
    key: 'number',
    header: caseNumberName,
    render: (row) => <DocumentNumberCell documentNumber={row.documentNumber} internal={row.caseId} absence={row.documentNumberAbsence} />,
  },
  {
    key: 'parcel',
    header: objectNouns.parcelNumber,
    sortKey: 'parcel',
    render: (row) => (
      <span className="truncate font-mono font-medium text-[color:var(--ds-text-link-hover)]" title={row.rootParcel}>
        {row.rootParcel}
      </span>
    ),
  },
  { key: 'status', header: objectNouns.status, render: (row) => <RowStatusPill status={caseStatus(row)} /> },
  {
    key: 'team',
    header: '处理团队',
    render: (row) => <span className="truncate font-mono type-body text-idpxyz-text">{row.responsibleTeam}</span>,
  },
  {
    key: 'established',
    header: '立案时间',
    sortKey: 'established',
    render: (row) => (
      <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.establishedAt}>
        {formatInstant(row.establishedAt)}
      </time>
    ),
  },
  {
    key: 'first-response',
    header: '首次响应',
    hideWhenDetailOpen: true,
    render: (row) =>
      row.firstResponse ? (
        <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.firstResponse}>
          {formatInstant(row.firstResponse)}
        </time>
      ) : (
        <span className="text-idpxyz-breadcrumb">还没有响应</span>
      ),
  },
];

/**
 * 案件右栏：立案依据（哪条异常、谁登的、经过）在信号那一侧，按包裹号带去「异常处理」看；接单、关闭在「运营决定」签上做，
 * 这一件已经带过去——不在右栏里另做一套表单，两处各管一事。
 */
function CaseDetail({ record, onClose, onDecide }: { record: ExceptionCaseRecord; onClose: () => void; onDecide: () => void }) {
  const conclusion = conclusionText(record);
  const reference = primaryReference(record.documentNumber, record.caseId, record.documentNumberAbsence);
  const mayRecover = useMayMakeDecision(recoveryHandlingDecision);
  // 一份对象给到底：立项窗口按它认「还是同一次打开」。
  const recoverySeed = useMemo(() => ({ parcel: record.rootParcel, caseId: record.caseId }), [record.rootParcel, record.caseId]);
  return (
    <ExceptionDetailPanel
      ariaLabel={`${objectNouns.exceptionCase} ${reference.text}`}
      title={reference.text}
      status={caseStatus(record)}
      subtitle={`立案于 ${formatInstant(record.establishedAt)}`}
      facts={[
        { label: objectNouns.parcelNumber, value: <span className="font-mono">{record.rootParcel}</span> },
        { label: '处理团队', value: <span className="font-mono">{record.responsibleTeam}</span> },
        { label: '首次响应', value: record.firstResponse ? formatInstant(record.firstResponse) : '还没有响应' },
        { label: '关闭时间', value: record.closedAt ? formatInstant(record.closedAt) : '未关闭' },
        { label: '处理结果', value: conclusion ?? '未关闭' },
      ]}
      technical={[
        { label: caseNumberName, value: record.documentNumber ?? absenceText(record.documentNumberAbsence) },
        { label: '案件内部标识', value: record.caseId },
        { label: '包裹标识', value: record.rootParcel },
        { label: '影响范围', value: record.impactScope },
        { label: '团队编码', value: record.responsibleTeam },
        { label: '状态码', value: record.phase },
        { label: '结论码', value: record.conclusion ?? '' },
        { label: '并入案件', value: record.mergedInto ?? '' },
      ]}
      onClose={onClose}
    >
      {record.mergedInto ? (
        <p>这件案件已并入另一件案件继续处理；原案件、它的案件号和处理记录都保留，并入的案件在下方技术详情里。</p>
      ) : null}
      <p>
        为什么立这件案件（哪类异常、凭什么原件、经过怎样）记在异常信号上：
        <a className="text-[color:var(--ds-text-link-hover)] hover:underline" href={`#/exception-triage?q=${encodeURIComponent(record.rootParcel)}`}>
          到「异常处理」看这件包裹的信号
        </a>
        。
      </p>
      <p>关闭案件不会改动运单上已经发生的事；要重新处理时，案件重新打开，之前的记录都保留。</p>
      {record.closedAt ? null : (
        <Button variant="secondary" onClick={onDecide}>
          {record.firstResponse ? '关闭这件案件…' : '接单或关闭…'}
        </Button>
      )}
      {mayRecover ? (
        <RecoveryEntry seed={recoverySeed} note="责任在供应商或别人一方的，可以现在就向它追；关不关案件都不影响追偿。" />
      ) : null}
    </ExceptionDetailPanel>
  );
}

export function ExceptionCasesPage() {
  const [search, setSearch] = useAddressKeyword();
  const [phase, setPhase] = useTabViewState<CasePhaseFilter>('ExceptionCasesPage.phase', allStatuses);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('ExceptionCasesPage.sort', defaultCaseSort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('ExceptionCasesPage.selectedKey', null);
  const [pickNonce, setPickNonce] = useState(0);
  // 详情上那颗钮指名的口；只点行时不指名，运营决定签上人自己选的口不被换掉。
  const [decideTarget, setDecideTarget] = useState<string | undefined>(undefined);
  const [tab, setTab] = useTabViewState('ExceptionCasesPage.tab', 'cases');
  const conditions = exceptionCaseConditions(useSettledKeyword(search), phase, sort);
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, listExceptionCaseRecords, 'listExceptionCaseRecords');
  const rows = answer?.kind === 'outcome' ? answer.body.cases : [];
  const togglePhase = (code: CasePhaseFilter) => setPhase(phase === code ? allStatuses : code);
  const statusChips: WorkbenchChip[] = [
    { id: allStatuses, label: '全部', active: phase === allStatuses, onClick: () => setPhase(allStatuses) },
    ...casePhaseCodes.map((code) => ({ id: code, label: labelFor(code), active: phase === code, onClick: () => togglePhase(code) })),
  ];

  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="cases">案件</TabsTrigger>
            <TabsTrigger value="decisions">运营决定</TabsTrigger>
          </TabsList>
          <TabsContent value="cases" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <WorkbenchPageTemplate<ExceptionCaseRecord>
              title={info.title}
              subtitle="已立案的异常：哪票货出了问题、谁在处理、处理到哪一步。待响应的案件行首亮灯。"
              onRefresh={retry}
              refreshing={answer === null}
              search={{ value: search, onChange: setSearch, placeholder: '搜案件号、包裹号、处理团队…' }}
              statusChips={statusChips}
              pagination={pagination}
              columns={columns}
              rows={rows}
              rowKey={(row) => row.caseId}
              selectedKey={selectedKey}
              onSelect={(key) => {
                setSelectedKey(key);
                setDecideTarget(undefined);
                setPickNonce((nonce) => nonce + 1);
              }}
              rowAttention={(row) => row.phase === 'AWAITING_RESPONSE'}
              sort={sort}
              onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
              noMatchText="当前筛选条件下没有匹配的案件"
              onClearFilters={() => {
                setSearch('');
                setPhase(allStatuses);
              }}
              renderDetail={(key) => {
                const record = rows.find((row) => row.caseId === key);
                return record ? (
                  <CaseDetail
                    record={record}
                    onClose={() => setSelectedKey(null)}
                    onDecide={() => {
                      setDecideTarget(caseDecisionTargetOf(record));
                      setPickNonce((nonce) => nonce + 1);
                      setTab('decisions');
                    }}
                  />
                ) : null;
              }}
              viewState={exceptionViewState(answer, rows.length, retry, {
                module: info,
                endpoint: 'GET /exception-case-records',
                subject: '异常案件',
                emptyTitle: '还没有异常案件',
                emptyDescription: '异常信号经分诊决定立案后会出现在这里；要看刚进来的异常信号，去「异常处理」。',
                narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
              })}
            />
          </TabsContent>
          {/* forceMount：回案件签选一件再回来，选的口与填了一半的格都还在。 */}
          <TabsContent value="decisions" forceMount className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            {/* 选中的案件带进接单与关闭；别的口要的标识不在案件行上，手填。 */}
            {selectedKey === null ? (
              <p className="px-4 pt-3 type-body text-idpxyz-textMuted">先在「案件」签选中一件案件，接单和关闭会自动带上它。</p>
            ) : null}
            <MultiRegistrationPanel
              moduleId="exception-cases"
              targets={exceptionDecisionTargets}
              problemNote={exceptionProblemNote}
              prefillByTarget={exceptionDecisionPrefill(selectedKey)}
              pickNonce={pickNonce}
              seedTargetId={decideTarget}
            />
          </TabsContent>
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
