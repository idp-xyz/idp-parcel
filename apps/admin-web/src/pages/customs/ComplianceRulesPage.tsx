import { ViewTabs } from '../../templates/ViewTabs';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useMemo, useState } from 'react';
import { TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { ListPageTemplate, type ListColumn } from '../../templates';
import {
  RegistrationRefreshScope,
  MultiRegistrationPanel,
  chipClass,
  useReloadOnRegistration,
  type RegistrationTarget,
} from '../../components/registration';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState, formatRange } from '../catalogue-view';
import { matchesSearch } from '../party/list-order';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { pageEmptyNote } from '../settlement/list-conditions';
import { PageOnlySearch } from '../visibility/page-only';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { useAnswer } from '../../query/answers';
import { countryLabel } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import {
  customsRegistrationEndpoints,
  listComplianceRules,
  listJurisdictionCoverages,
  registerCustomsConfiguration,
  registryConditions,
  registrationOutcomeLabels,
  type ComplianceRegistry,
  type ComplianceRulesListResponseBody,
  type CustomsRegistrationKind,
} from './api';
import { coverageRows, type CoverageRow } from './coverage-rows';
import { problemNote, registrationFormHints, registrationSnapshotHints, registrationTitles, registryLabels } from './presentation';
import { customsRegistrationForm, type CustomsFormChoices } from './registration-forms';
import { useJurisdictionCoverageChoices } from './use-customs-choices';
import { labelFor } from '../../vocabulary/status';
import { RefreshAction } from '../refresh-action';

const info = moduleInfoById['compliance-rules'];

// 两册已迁到 ADR-0144，各按游标翻页（模板的翻页条），行照答复的次序上列、页内不再排：解释规则缺省按结果层升序，同一选择键下的
// 各版按生效起点旧的在前（ports.InterpretationRulePages），这一序在页上原样看得见。检索框下推成 `q`：建案要求规则覆盖辖区、
// 程序与依据，解释规则覆盖辖区与读法规则。方向、结果层是码的中文词，「要不要立」与适用期间是页面转写的，读口检索不到——按它们找
// 留一个只筛本页的小框，字面写明。两册另有 direction、layer 一维，页面今天没有对应的筛选条，不为此新加控件。条数只数这一页。

interface RuleRow {
  key: string;
  values: Readonly<Record<string, string>>;
}

function col(id: string, header: string, mono = false): ListColumn<RuleRow> {
  return {
    id,
    header,
    className: mono ? 'font-mono type-body leading-4' : undefined,
    render: (row) => row.values[id] ?? '—',
  };
}

// 两本册子两套列(MCP-3 裁决⑤):案件要求规则答「是否要求建案」,解释规则答
// 「外部结果如何按层解释」,列向各随其登记册行形,不折成一套。
const registries: ReadonlyArray<{
  id: ComplianceRegistry;
  columns: ListColumn<RuleRow>[];
  keywordHint: string;
  pageOnly: string;
}> = [
  {
    id: 'case-requirement',
    columns: [
      col('jurisdiction', '辖区', true),
      col('direction', '方向'),
      col('procedure', '监管程序', true),
      col('required', '要不要立清关单'),
      col('basis', '依据', true),
    ],
    keywordHint: '搜辖区、程序、依据',
    pageOnly: '方向、要不要立',
  },
  {
    id: 'interpretation',
    columns: [
      col('layer', '海关结果层'),
      col('jurisdiction', '辖区', true),
      col('rule', '读法', true),
      col('applies', '适用期间', true),
    ],
    keywordHint: '搜辖区、读法规则',
    pageOnly: '结果层、适用期间',
  },
];

function rowsOf(body: ComplianceRulesListResponseBody): RuleRow[] {
  switch (body.outcome) {
    case 'CASE_REQUIREMENT_RULES_LISTED':
      return body.rules.map((record) => ({
        key: `case:${record.jurisdiction}:${record.direction}:${record.procedure}`,
        values: {
          jurisdiction: record.jurisdiction,
          direction: labelFor(record.direction),
          procedure: record.procedure,
          required: record.required ? '要立' : '不用立',
          basis: record.basis,
        },
      }));
    case 'INTERPRETATION_RULES_LISTED':
      return body.rules.map((record) => ({
        key: `interpretation:${record.layer}:${record.jurisdiction}:${record.rule}:${record.appliesFrom}`,
        values: {
          layer: labelFor(record.layer),
          jurisdiction: record.jurisdiction,
          rule: record.rule,
          applies: formatRange(record.appliesFrom, record.appliesUntil),
        },
      }));
  }
}

// 两本登记册分别呈现,避免把「是否建案」与「如何解释外部结果」折成一套规则。
function ComplianceRulesTable() {
  const [registry, setRegistry] = useState<ComplianceRegistry>('case-requirement');
  const [search, setSearch] = useTabViewState('ComplianceRulesTable.search', '');
  const [refine, setRefine] = useTabViewState('ComplianceRulesTable.refine', '');
  const selected = registries.find((candidate) => candidate.id === registry) ?? registries[0];
  // 册名在条件里：换册即换了条件签名，回第一页，旧册的游标不会带到新册上。
  const conditions = registryConditions(registry, { q: useSettledKeyword(search) });
  const { answer, pagination, retry } = useCatalogueCursor('customs', conditions, listComplianceRules, 'listComplianceRules');
  const rows = answer?.kind === 'outcome' ? rowsOf(answer.body) : [];
  const visibleRows = rows.filter((row) => matchesSearch(refine, Object.values(row.values)));

  return (
    <ListPageTemplate<RuleRow>
      title="合规规则"
      description="按辖区和程序定下的两类规则：什么情况要立清关单、海关回执怎么读；新规则只管以后的判断，同一条规则的几版按生效先后排"
      headerActions={<RefreshAction onRefresh={retry} />}
      search={{ value: search, onChange: setSearch, placeholder: selected.keywordHint }}
      filters={
        <>
          {registries.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className={chipClass(candidate.id === registry)}
              onClick={() => setRegistry(candidate.id)}
            >
              {registryLabels[candidate.id]}
            </button>
          ))}
          <PageOnlySearch value={refine} onChange={setRefine} subject={selected.pageOnly} />
        </>
      }
      filterSummary={
        // 计数只在拿到业务答案后显示,未配置态不报「0 条」(与 pricing 两页同一守卫)。
        answer?.kind === 'outcome'
          ? `本页${registryLabels[registry]} ${rows.length} 条`
          : undefined
      }
      columns={selected.columns}
      rows={visibleRows}
      rowKey={(row) => row.key}
      emptyRowsNote={pageEmptyNote('规则', rows.length)}
      pagination={pagination}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: `GET /customs-compliance-rules?registry=${registry}`,
        emptyTitle: `还没有登记「${registryLabels[registry]}」的规则`,
        emptyDescription: '在「登记合规规则」里新增后在这里出现；页面不会预置规则。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

// —— 辖区覆盖签 ——
//
// 一个辖区自哪一天起管哪些国家和地区。它另起一签而不是合规规则那一签里的第三册：那两册按游标翻页、各有检索维，这一册
// 一家租户几个辖区、一个辖区几版，一次列全，状态（生效中 / 还没到起点 / 已被新版取代）也只有它有。

const coverageColumns: ListColumn<CoverageRow>[] = [
  { id: 'jurisdiction', header: '辖区', className: 'whitespace-nowrap font-mono type-body leading-4', render: (row) => row.values.jurisdiction },
  {
    id: 'countries',
    header: '覆盖的国家 / 地区',
    render: (row) => <span title={row.values.codes}>{row.values.countries}</span>,
  },
  { id: 'appliesFrom', header: '从何时起', className: 'whitespace-nowrap', render: (row) => row.values.appliesFrom },
  { id: 'standing', header: '状态', className: 'whitespace-nowrap', render: (row) => row.values.standing },
  { id: 'basis', header: '依据', className: 'font-mono type-body leading-4', render: (row) => row.values.basis },
  { id: 'registrant', header: '登记人', className: 'whitespace-nowrap', render: (row) => row.values.registrant || '—' },
];

function JurisdictionCoverageTable() {
  const [search, setSearch] = useTabViewState('JurisdictionCoverageTable.search', '');
  const { answer, retry } = useAnswer(['customs', 'jurisdiction-coverages'], listJurisdictionCoverages);
  useReloadOnRegistration(retry);
  const refdata = useRefdataNames();
  const operators = useOperatorNames();
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body
    ? coverageRows(
        body.coverages,
        new Date(),
        (code) => countryLabel(code, refdata),
        (registeredBy) => operatorLabel(registeredBy, operators) ?? registeredBy,
      )
    : [];
  const visibleRows = rows.filter((row) => matchesSearch(search, Object.values(row.values)));

  return (
    <ListPageTemplate<CoverageRow>
      title="辖区覆盖"
      description="每个辖区从哪一天起管哪些国家和地区。待建清关单只把辖区的规则列给它管得到的国家；没登覆盖的辖区照旧对所有国家都列，由人核对。成员有增减就登一条起点更晚的，旧的留着"
      headerActions={<RefreshAction onRefresh={retry} />}
      search={{ value: search, onChange: setSearch, placeholder: '搜辖区、国家、依据' }}
      filterSummary={
        body ? `辖区覆盖 ${rows.length} 版${body.truncated ? ' · 还有没列出的' : ''}` : undefined
      }
      columns={coverageColumns}
      rows={visibleRows}
      rowKey={(row) => row.key}
      emptyRowsNote={pageEmptyNote('覆盖', rows.length)}
      viewState={catalogueViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /customs-jurisdiction-coverages',
        emptyTitle: '还没有登记辖区覆盖',
        emptyDescription: '在「登记合规规则」里选「辖区覆盖哪些国家」登记。没登之前，待建清关单对每个国家都列出同方向的全部规则。',
      })}
    />
  );
}

// —— 登记签(ADR-0085,票 admin-write-faces/02 切片 02b)——
//
// 各册的顺序与读签一致：先是合规规则签里的两册，辖区覆盖夹在「何时要立清关单」之后——它管的就是那些规则各对哪些国家作数。
//
// 选册按钮取读面已有的 `registryLabels`,不为写签另造说法;但键要转一道——读口的册词是
// `interpretation`,写口与 CLI 的册词是 `interpretation-rule`,两处各随自己的端点,谁也
// 不迁就谁。这一行转换就是那道差异的全部落点,写在这里而不是在词表里改名。
//
// 各册逐格填写，表单底下留着粘贴快照的原文框。程序、读法都是租户的引用，没有现成的读口可挑；辖区覆盖那一张的候选（目录里的
// 国家、国家组、规则里出现过的辖区）由页面读回后传进来。
const registrationKinds: ReadonlyArray<readonly [CustomsRegistrationKind, string]> = [
  ['case-requirement', registryLabels['case-requirement']],
  ['jurisdiction-coverage', '辖区覆盖哪些国家'],
  ['interpretation-rule', registryLabels.interpretation],
];

function registrationTargetsOf(choices: CustomsFormChoices): RegistrationTarget[] {
  return registrationKinds.map(([kind, label]) => ({
    id: kind,
    label,
    title: registrationTitles[kind],
    endpoint: `POST ${customsRegistrationEndpoints[kind]}`,
    snapshotHint: registrationFormHints[kind],
    form: customsRegistrationForm(kind, choices),
    snapshotFallback: registrationSnapshotHints[kind],
    submit: (snapshot: unknown) => registerCustomsConfiguration(kind, snapshot),
    outcomeLabels: registrationOutcomeLabels,
  }));
}

/**
 * 合规规则库(customs-compliance):两本册子查阅一签,两本册子登记一签(ADR-0085,
 * 票 admin-write-faces/02 切片 02b)。
 *
 * **建案要求规则的登记口比另一本晚一步到。** 票 02 的关务片把十二个用例分成「配置四类」
 * 与「案件事实七类」,四加七只有十一个,漏掉的第十二个正是它;它按判据明明白白是配置——
 * 登的是「某辖区+方向+程序要不要建案」加依据,答案代数与另四类同为 `CaseConfigurationOutcome`,
 * 受控 CLI 里也有 `case-requirement` 一命令。端点补建后本签随之从一册变两册,签名也从
 * 「登记解释规则」改回「登记合规规则」——**在它到位之前签名是写死单册的**,为的是不让
 * 一个不存在的端点在页面上长出入口(那会答 404,而 404 与今天必然的 403「接入渠道未配置」
 * 长得像却是两件事:后者是诚实答案,前者是页面自己编出来的路)。
 *
 * 登记签只有登记一个动作,两册的理由却不同形:解释规则不可覆盖,更正是登一个更晚法定
 * 起点的新版、开放前版终点随之落定(ADR-0070);建案要求规则没有版本维,是键上的当前
 * 判断,同键重登异内容由登记册答冲突。辖区覆盖按（辖区，起点）登版本，改名单是登一版起点更晚的。三者都没有行级编辑或删除面。
 */
export function ComplianceRulesPage() {
  const mayWrite = useMayWriteRegistry();
  const coverageChoices = useJurisdictionCoverageChoices();
  const registrationTargets = useMemo(() => registrationTargetsOf(coverageChoices), [coverageChoices]);
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <ViewTabs defaultValue="rules" className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value="rules">合规规则</TabsTrigger>
            <TabsTrigger value="coverage">辖区覆盖</TabsTrigger>
            {mayWrite ? <TabsTrigger value="register">登记合规规则</TabsTrigger> : null}
          </TabsList>
          <TabsContent
            value="rules"
            className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <ComplianceRulesTable />
          </TabsContent>
          <TabsContent
            value="coverage"
            className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden"
          >
            <JurisdictionCoverageTable />
          </TabsContent>
          {mayWrite ? (
            <TabsContent
              value="register"
              className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden"
            >
              <MultiRegistrationPanel
                moduleId="compliance-rules"
                targets={registrationTargets}
                problemNote={problemNote}
              />
            </TabsContent>
          ) : null}
        </ViewTabs>
      </div>
    </RegistrationRefreshScope>
  );
}
