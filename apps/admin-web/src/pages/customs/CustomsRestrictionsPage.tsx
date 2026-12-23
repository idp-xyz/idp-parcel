import { ViewTabs } from '../../templates/ViewTabs';
import { useTabViewState } from '../../templates/workspace-view-state';
import { restrictionDecisionTargets } from './decisions';
import { useMemo } from 'react';
import { TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { RegistrationRefreshScope, MultiRegistrationPanel, type RegistrationTarget } from '../../components/registration';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useMayWriteRegistry } from '../use-operator-grants';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { matchesSearch } from '../party/list-order';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { pageEmptyNote } from '../settlement/list-conditions';
import { PageOnlySearch } from '../visibility/page-only';
import {
  dutyRegistrationEndpoints,
  dutyRegistrationOutcomeLabels,
  dutyUndecidedReasonLabels,
  listDutyCollaborations,
  listDutyVerifications,
  registerDutyReconciliation,
  type DutyRegistrationKind,
} from './api';
import {
  dutyRegistrationFormHints,
  dutyRegistrationSnapshotHints,
  dutyRegistrationTitles,
  problemNote,
} from './presentation';
import { customsRegistrationForm, type CustomsFormChoices } from './registration-forms';
import { useCustomsFormChoices } from './use-customs-choices';
import { collaborationRows, verificationRows, type RegisterRow } from './register-rows';
import { technicalRows } from '../settlement/ops-ui';
import { RefreshAction } from '../refresh-action';

// 合规限制与税费页（主责上下文 customs-compliance：关务限制及解除、监管核定税费）。逐步的放行规则在「清关设置」里定。
// 界面词与领域词的对照：税费付款事项 = 税费付款协作事项，税费付款核对同名；
// 内部限制与监管核定税费两族的列表端点未建，如实占位。
const info = moduleInfoById['customs-restrictions'];

// 已接线的读签都按 ADR-0144 游标翻页（模板的翻页条），条数只数这一页。检索框下推成 `q`：付款事项册覆盖申报
// 范围、税费与法定义务人，付款核对册覆盖税费、收付款流水与申报范围。码的中文词与交接对象这几格读口检索不到，按它们找留一个只筛
// 本页的小框，字面写明。两册另有 kind 与核对三轴各一维，页面今天没有对应的筛选条，不为此新加控件。
//
// CONTEXT 硬句落进表形：「外部放行不自动解除内部限制，内部限制解除也不证明监管机构已经放行」——限制表把两类解除分成两列，永不
// 合并为一个「已解除」。

interface GateRow {
  key: string;
  values: Readonly<Record<string, string>>;
}

function gateCol(id: string, header: string, mono = false, nowrap = false): ListColumn<GateRow> {
  return {
    id,
    header,
    className: [mono ? 'font-mono type-body leading-4' : '', nowrap ? 'whitespace-nowrap' : ''].filter(Boolean).join(' ') || undefined,
    render: (row) => row.values[id] ?? '—',
  };
}

function pillCol(id: string, header: string, codeId: string, scope?: string): ListColumn<GateRow> {
  return {
    id,
    header,
    align: 'center',
    render: (row) => (row.values[codeId] ? <StatusPill code={row.values[codeId]} scope={scope} label={row.values[id]} /> : (row.values[id] ?? '—')),
  };
}

function techCol(pairs: [label: string, key: string][]): ListColumn<GateRow> {
  return {
    id: 'technical',
    header: '',
    className: 'align-top',
    render: (row) => <TechnicalDetails rows={technicalRows(pairs.map(([label, key]) => ({ label, value: row.values[key] })))} className="max-w-md open:min-w-[18rem]" />,
  };
}

/** 一行里的各格都在页内补充检索的范围里：读口检索不覆盖的那几格（码的中文词、交接给谁）正在其中。 */
function onPage<Row extends GateRow>(rows: Row[], refine: string): Row[] {
  return rows.filter((row) => matchesSearch(refine, Object.values(row.values)));
}

// —— 税费付款事项与税费付款核对两册 ——
//
// 两册分两签而不并成一张「税费付款」表：它们是 UC-CC-009「七层对象必须分离」里的两层，谁都不是「税费状态」——并成一张就得
// 给每份事项配一个「当前核对」，那正是读面替编排下的判。

const collaborationColumns: ListColumn<RegisterRow>[] = [
  gateCol('scope', '申报范围', true, true) as ListColumn<RegisterRow>,
  pillCol('kind', '怎么付', 'kindCode') as ListColumn<RegisterRow>,
  gateCol('basis', '税费 / 无需付款依据', true) as ListColumn<RegisterRow>,
  gateCol('obligor', '法定义务人', true, true) as ListColumn<RegisterRow>,
  gateCol('target', '交接给谁', true, true) as ListColumn<RegisterRow>,
  gateCol('formedAt', '形成时间', true, true) as ListColumn<RegisterRow>,
  techCol([['付款要求来源', 'requirement']]) as ListColumn<RegisterRow>,
];

function DutyCollaborationsTable() {
  const [search, setSearch] = useTabViewState('DutyCollaborationsTable.search', '');
  const [refine, setRefine] = useTabViewState('DutyCollaborationsTable.refine', '');
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('customs', conditions, listDutyCollaborations, 'listDutyCollaborations');
  const collaborations = answer?.kind === 'outcome' ? answer.body.collaborations : [];
  const rows = collaborationRows(collaborations);
  const notRequired = collaborations.filter((item) => item.kind === 'EXPLICITLY_NOT_REQUIRED').length;

  return (
    <ListPageTemplate<RegisterRow>
      title="税费付款事项"
      description="每个申报范围的税费该不该付、由谁付、交给谁办；没有海关税费结果不等于不用付"
      headerActions={<RefreshAction onRefresh={retry} />}
      search={{ value: search, onChange: setSearch, placeholder: '搜申报范围、税费、义务人' }}
      filters={<PageOnlySearch value={refine} onChange={setRefine} subject="怎么付、交接给谁" />}
      filterSummary={answer?.kind === 'outcome' ? `本页 ${collaborations.length} 项 · 明确无需付款 ${notRequired} 项` : undefined}
      columns={collaborationColumns}
      rows={onPage(rows, refine)}
      rowKey={(row) => row.key}
      emptyRowsNote={pageEmptyNote('事项', rows.length)}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /customs-duty-collaborations',
        emptyTitle: '还没有税费付款事项',
        emptyDescription: '海关核定税费或登记了明确无需付款的依据之后，在「登记」里登记付款事项；没有事项时放行检查的税费那一道停在未决。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

// 三轴三列并列，是「分别判断覆盖状态、差额和事实有效性……不能实现为一组互斥总状态」这条硬句的表形。刻意不设「付款状态」列。
const verificationColumns: ListColumn<RegisterRow>[] = [
  gateCol('duty', '税费版本', true, true) as ListColumn<RegisterRow>,
  gateCol('funds', '收付款流水', true, true) as ListColumn<RegisterRow>,
  gateCol('scope', '申报范围', true, true) as ListColumn<RegisterRow>,
  pillCol('coverage', '覆盖', 'coverageCode', 'duty-coverage') as ListColumn<RegisterRow>,
  pillCol('delta', '差额', 'deltaCode') as ListColumn<RegisterRow>,
  pillCol('validity', '有效性', 'validityCode') as ListColumn<RegisterRow>,
  gateCol('verifiedAt', '核对时间', true, true) as ListColumn<RegisterRow>,
  techCol([
    ['收付款版本', 'fundsVersion'],
    ['按哪个程序判', 'procedure'],
    ['核对版本', 'version'],
    ['关联依据', 'basis'],
  ]) as ListColumn<RegisterRow>,
];

function DutyVerificationsTable() {
  const [search, setSearch] = useTabViewState('DutyVerificationsTable.search', '');
  const [refine, setRefine] = useTabViewState('DutyVerificationsTable.refine', '');
  const conditions = { q: useSettledKeyword(search) };
  const { answer, pagination, retry } = useCatalogueCursor('customs', conditions, listDutyVerifications, 'listDutyVerifications');
  const verifications = answer?.kind === 'outcome' ? answer.body.verifications : [];
  const rows = verificationRows(verifications);

  return (
    <ListPageTemplate<RegisterRow>
      title="税费付款核对"
      description="每笔税费对上了哪笔收付款：盖住多少、差多少、这笔钱还算不算数，三项分开记"
      headerActions={<RefreshAction onRefresh={retry} />}
      search={{ value: search, onChange: setSearch, placeholder: '搜税费版本、收付款流水、申报范围' }}
      filters={<PageOnlySearch value={refine} onChange={setRefine} subject="覆盖、差额、有效性" />}
      // 摘要只报版本数，不数「几版悬着 / 几版可放」：那两个数都要先把三轴折一次，正是本签不做的事。
      filterSummary={answer?.kind === 'outcome' ? `本页 ${verifications.length} 版` : undefined}
      columns={verificationColumns}
      rows={onPage(rows, refine)}
      rowKey={(row) => row.key}
      emptyRowsNote={pageEmptyNote('核对', rows.length)}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /customs-duty-verifications',
        emptyTitle: '还没有税费付款核对',
        emptyDescription: '收付款登记后在「登记」里核对到税费上；没有核对时放行检查的税费那一道停在未决，不会当作已付。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

// —— 内部限制与监管核定税费：列表端点未建，如实占位 ——

const unconfigured = {
  kind: 'unconfigured' as const,
  title: '这一签的数据还没有接通',
  description: '内部限制与海关核定税费的查询入口还在建设中；本签不发请求，也不显示任何示意数据。',
  facts: {
    owner: info.owner,
    source: info.source,
    unlock: '限制与税费的查询端点建成并经 ADR-0017 准入闸门放行后接线',
  },
};

interface PlaceholderRow {
  id: string;
}

// 「限制解除决定（内部）」与「海关放行（外部引用）」两列的分离是本表的存在理由：任何把两者折成一列「解除状态」的改动都会让
// 读表的人把外部放行读成内部限制已解除，或把内部解除读成海关已放行。
const restrictionColumns: ListColumn<PlaceholderRow>[] = [
  { id: 'id', header: '限制编号', render: (row) => row.id },
  { id: 'source', header: '谁设的限制', render: () => '—' },
  { id: 'coverage', header: '限制什么', render: () => '—' },
  { id: 'period', header: '适用时间', render: () => '—' },
  { id: 'internal-release', header: '内部解除', render: () => '—' },
  { id: 'external-release', header: '海关放行', render: () => '—' },
];

// 核对三轴各占一列，互斥总状态是 CONTEXT 明禁的形状。
const dutyColumns: ListColumn<PlaceholderRow>[] = [
  { id: 'id', header: '税费编号', render: (row) => row.id },
  { id: 'scope', header: '申报范围', render: () => '—' },
  { id: 'obligor', header: '法定义务人', render: () => '—' },
  { id: 'supplement', header: '补缴要求', render: () => '—' },
  { id: 'refund', header: '退税决定', render: () => '—' },
  { id: 'coverage', header: '覆盖', render: () => '—' },
  { id: 'difference', header: '差额', render: () => '—' },
  { id: 'validity', header: '有效性', render: () => '—' },
];

function ComplianceRestrictionsTable() {
  const [search, setSearch] = useTabViewState('ComplianceRestrictionsTable.search', '');
  return (
    <ListPageTemplate<PlaceholderRow>
      title="内部限制"
      description="公司自己给货物设的限制（如扣货、暂停派送）；海关放行不会自动解除它，解除它也不等于海关放行"
      search={{ value: search, onChange: setSearch, placeholder: '搜限制编号、设限来源' }}
      columns={restrictionColumns}
      rows={[]}
      rowKey={(row) => row.id}
      viewState={unconfigured}
    />
  );
}

function RegulatoryDutiesTable() {
  const [search, setSearch] = useTabViewState('RegulatoryDutiesTable.search', '');
  return (
    <ListPageTemplate<PlaceholderRow>
      title="海关核定税费"
      description="海关核定的每笔税费、补缴要求与退税决定；核定了不等于付了，退税决定了不等于钱回来了"
      search={{ value: search, onChange: setSearch, placeholder: '搜税费编号、申报范围' }}
      columns={dutyColumns}
      rows={[]}
      rowKey={(row) => row.id}
      viewState={unconfigured}
    />
  );
}

// —— 登记签：税费付款事项与核对 ——
//
// 本页有在线登记口的是这两本；内部限制与海关核定税费两族连查阅端点都还没有，更没有登记用例可接。两本一页多册，按
// MultiRegistrationPanel 选册——换册即换草稿，各册输入形状互不相容。
const dutyRegistrationTarget = (kind: DutyRegistrationKind, choices: CustomsFormChoices): RegistrationTarget => ({
  id: kind,
  label: dutyRegistrationTitles[kind],
  title: dutyRegistrationTitles[kind],
  endpoint: `POST ${dutyRegistrationEndpoints[kind]}`,
  snapshotHint: dutyRegistrationFormHints[kind],
  form: customsRegistrationForm(kind, choices),
  snapshotFallback: dutyRegistrationSnapshotHints[kind],
  submit: (snapshot: unknown) => registerDutyReconciliation(kind, snapshot),
  outcomeLabels: dutyRegistrationOutcomeLabels,
  undecidedReasonLabels: dutyUndecidedReasonLabels,
});

function registrationTargetsOf(choices: CustomsFormChoices): RegistrationTarget[] {
  return [
    dutyRegistrationTarget('duty-collaboration', choices),
    dutyRegistrationTarget('duty-payment-verification', choices),
    // 监管限制的建立与解除是运营决定，不是配置登记；后端口都在，先挂在这一签上。
    ...restrictionDecisionTargets,
  ];
}

/** 登记签：逐格填写，表单底下留着粘贴快照的原文框。挑选候选在这里读，没摆登记签就不读。 */
function RestrictionsRegistration() {
  const choices = useCustomsFormChoices();
  const targets = useMemo(() => registrationTargetsOf(choices), [choices]);
  return <MultiRegistrationPanel moduleId="customs-restrictions" targets={targets} problemNote={problemNote} />;
}

/**
 * 合规限制与税费。已接线的读签在前（税费付款事项、税费付款核对）；内部限制与海关核定税费两族列表端点未建，如实占位在后；登记签排在
 * 所有读签之后。
 */
export function CustomsRestrictionsPage() {
  const mayWrite = useMayWriteRegistry();
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <ViewTabs defaultValue="duty-collaborations" className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="duty-collaborations">税费付款事项</TabsTrigger>
            <TabsTrigger value="duty-verifications">税费付款核对</TabsTrigger>
            <TabsTrigger value="restrictions">内部限制</TabsTrigger>
            <TabsTrigger value="duties">海关核定税费</TabsTrigger>
            {mayWrite ? <TabsTrigger value="register">登记</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="duty-collaborations" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <DutyCollaborationsTable />
          </TabsContent>
          <TabsContent value="duty-verifications" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <DutyVerificationsTable />
          </TabsContent>
          <TabsContent value="restrictions" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <ComplianceRestrictionsTable />
          </TabsContent>
          <TabsContent value="duties" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
            <RegulatoryDutiesTable />
          </TabsContent>
          {mayWrite ? (
            <TabsContent value="register" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
              <RestrictionsRegistration />
            </TabsContent>
          ) : null}
        </ViewTabs>
      </div>
    </RegistrationRefreshScope>
  );
}
