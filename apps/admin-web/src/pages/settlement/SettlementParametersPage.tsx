import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { moduleInfoById } from '../../navigation';
import { MultiRegistrationPanel, useEntryHiddenHint, type RegistrationTarget } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { listOperators } from '../operator-access/api';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { listCommercialPolicies, listCustomerAccounts, listCustomerContracts, listGroupLegalEntities, listSupplierAgreements } from '../party/api';
import { listCurrencyEnablements } from '../reference-data/api';
import { enabledCodesOf, enabledCurrencyOptions } from '../reference-data/enabled-codes';
import { currentRefdataNames } from '../refdata-names';
import {
  auditAuthorityFormWith,
  auditAuthorityRegister,
  auditorCellText,
  auditorOptionsOf,
  auditorOptionsOfNames,
  isOperatorAuditor,
  nonOperatorAuditorNote,
} from './audit-authority';
import { settlementParametersTabOf, STALLS_TAB } from './charge-stalls';
import { evaluationResumeEndpoint, listSettlementParameters, registerSettlementParameter, type SettlementParametersResponseBody } from './api';
import { EvaluationResumeDialog } from './EvaluationResumeDialog';
import {
  parameterCellText,
  parameterGroupLabels,
  parameterOutcomeLabels,
  registersOfGroup,
  rowsOfRegister,
  stallCauseText,
  stallSourceLabels,
  type ParameterGroup,
  type ParameterRegister,
  type SettlementParameterRow,
} from './parameters';
import { noParameterReferences, parameterFormWith, type ParameterReferences } from './parameter-references';
import { problemNote } from './presentation';
import { refreshFeeItemNames, useFeeItemNames } from './use-fee-item-names';
import { useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';

// 结算参数页（主责上下文 settlement-accounting）。计费时点、费用项目映射、确认条件、对账安排、供应商应付账户与审核授权这些
// 都是租户取值：没登，运单走完了也不出费用、对账单发不出来、供应商账单审不了。页面把各本册登了什么摆出来，连同因为缺参数而
// 停着的计费——财务先看「待处理」里停在哪一格，再去对应的签补登。补登之后停着的计费自己续办，不用逐件重推。
const info = moduleInfoById['settlement-parameters'];

const groups: ParameterGroup[] = ['accounts', 'billing', 'confirmation', 'payable-audit', 'operating'];

const tabs: readonly string[] = [STALLS_TAB, ...groups];

function targetOf(
  register: ParameterRegister,
  auditorOptions: readonly GuidedSelectOption[],
  references: ParameterReferences,
): RegistrationTarget {
  const form = parameterFormWith(register, references);
  return {
    id: register.id,
    label: register.label,
    title: `登记${register.label}`,
    endpoint: 'POST /settlement-parameter-registrations',
    snapshotHint:
      register.id === auditAuthorityRegister
        ? `${register.purpose} 登记册不覆盖：同一组已登了一位操作者，再登别人会答冲突；早先登的不是操作者的那一行，按操作者重登会换掉它。`
        : register.revisedBy
          ? `${register.purpose} ${register.revisedBy}`
          : `${register.purpose} 登记册不覆盖：同一格登了不同内容会答冲突。`,
    form: register.id === auditAuthorityRegister ? auditAuthorityFormWith(form, auditorOptions) : form,
    submit: (snapshot: unknown) => registerSettlementParameter(register.id, register.toSnapshot ? register.toSnapshot(snapshot) : snapshot),
    outcomeLabels: parameterOutcomeLabels,
  };
}

const stallColumns: ListColumn<SettlementParameterRow>[] = [
  {
    id: 'subject',
    header: '运单 / 发生项',
    className: 'whitespace-nowrap',
    render: (row) => <span className="font-mono type-body leading-4 text-idpxyz-textBright">{row.fields.subject}</span>,
  },
  { id: 'source', header: '停在', className: 'whitespace-nowrap type-body', render: (row) => stallSourceLabels[row.fields.source] ?? row.fields.source },
  { id: 'moment', header: '时点', className: 'whitespace-nowrap type-body', render: (row) => parameterCellText('moment', row.fields.moment) },
  { id: 'account', header: '账户', className: 'whitespace-nowrap font-mono type-body', render: (row) => row.fields.account ?? '—' },
  { id: 'cause', header: '缺什么', className: 'type-body text-idpxyz-textBright', render: (row) => stallCauseText(row.fields.cause) },
  {
    id: 'stopped-at',
    header: '停下时间',
    className: 'whitespace-nowrap font-mono type-body',
    render: (row) => (row.fields.stoppedAt ? formatInstant(row.fields.stoppedAt) : '—'),
  },
];

export function SettlementParametersPage() {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  // 费用项目映射一栏按「费用代码」目录上的名称显示计价费用代码：目录读回时重绘。
  useChargeCodeCatalogue();
  // 升级上限按币种目录的小数位写成主单位：目录读回时整页重绘一次。
  useRefdataNames();
  const mayWrite = useMayWriteRegistry();
  const [answer, setAnswer] = useState<ApiResult<SettlementParametersResponseBody> | null>(null);
  const load = useCallback(() => {
    setAnswer(null);
    void listSettlementParameters().then(setAnswer);
  }, []);
  useEffect(load, [load]);
  // 登记之后的重读不先清空：清空会让各签的册面与表单下的候选闪成「正在读取」，人刚看到的答复旁边空一下。
  const reload = useCallback(() => {
    void listSettlementParameters().then(setAnswer);
    // 刚在「费用项目」那本册上起了名或改了名：别的页也该马上按新名称显示。
    refreshFeeItemNames();
  }, []);

  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];
  const stalls = rowsOfRegister(rows, 'billing-stall');
  // 签放在地址上：客户费用页指过来的是「待处理」签，别处也能指名某一组。
  const [tab, setTab] = useState(() => settlementParametersTabOf(window.location.hash, tabs) ?? STALLS_TAB);
  useOwnAddressChange(() => {
    const named = settlementParametersTabOf(window.location.hash, tabs);
    if (named) setTab(named);
  });
  const operatorNames = useOperatorNames();
  const auditorOptions = useAuditorOptions(mayWrite, operatorNames);
  const references = useParameterReferences(mayWrite, rows, answer?.kind === 'outcome');
  // 续办入口按授予收起（ADR-0315）：明确没有登记册写授予时这一列不摆，页头那句说谁能续办。
  const resumeHidden = useEntryHiddenHint(evaluationResumeEndpoint, '续办停着的计费');
  const [resuming, setResuming] = useState<SettlementParameterRow | null>(null);
  const columns: ListColumn<SettlementParameterRow>[] =
    resumeHidden === null
      ? [
          ...stallColumns,
          {
            id: 'resume',
            header: '',
            className: 'whitespace-nowrap text-right',
            render: (row) => (
              <Button type="button" variant="outline" size="sm" onClick={() => setResuming(row)}>
                续办
              </Button>
            ),
          },
        ]
      : stallColumns;
  const refresh = (
    <Button type="button" variant="outline" size="sm" onClick={load}>
      刷新
    </Button>
  );

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="stalls">待处理{stalls.length > 0 ? `（${stalls.length}）` : ''}</TabsTrigger>
          {groups.map((group) => (
            <TabsTrigger key={group} value={group}>
              {parameterGroupLabels[group]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="stalls" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ListPageTemplate<SettlementParameterRow>
            title="停着的计费"
            description={`因为缺结算参数或计价依据而没算出来的客户费用与供应商成本。补登对应的参数之后会自己续办；缺的在别处补好了（运单归属、重量地址、价卡、代码修复），点那一行的「续办」。${resumeHidden ? ` ${resumeHidden}` : ''}`}
            headerActions={refresh}
            columns={columns}
            rows={stalls}
            rowKey={(row) => `${row.fields.source}:${row.fields.subject}:${row.fields.occurrenceVersion ?? ''}:${row.fields.moment}`}
            viewState={catalogueViewState(answer, stalls.length, load, {
              module: info,
              endpoint: 'GET /settlement-parameters',
              emptyTitle: '没有停着的计费',
              emptyDescription: '运单与运输发生项形成的计费都没有停下；停下的会在这里列出来，说清缺哪一格。',
              narrowed: false,
            })}
          />
        </TabsContent>
        {resuming ? <EvaluationResumeDialog row={resuming} onClose={() => setResuming(null)} onResumed={load} /> : null}
        {groups.map((group) => (
          <TabsContent key={group} value={group} className="flex-1 flex flex-col overflow-auto data-[state=inactive]:hidden">
            <ParameterGroupView
              group={group}
              rows={rows}
              loaded={answer?.kind === 'outcome'}
              refresh={refresh}
              mayWrite={mayWrite}
              operatorNames={operatorNames}
              auditorOptions={auditorOptions}
              references={references}
              onAnswered={reload}
            />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

/**
 * 审核授权表单里审核人的候选：能登记时才读名册。名册读不到（没有查阅操作者的授予）退到登了姓名的那些人；都没有就是空，表单
 * 仍是文本格。
 */
function useAuditorOptions(mayWrite: boolean, names: OperatorNames): readonly GuidedSelectOption[] {
  const [roster, setRoster] = useState<readonly GuidedSelectOption[] | null>(null);
  useEffect(() => {
    if (!mayWrite) return;
    let cancelled = false;
    void listOperators({ pageSize: 200 }).then((answer) => {
      if (!cancelled) setRoster(answer.kind === 'outcome' ? auditorOptionsOf(answer.body.operators) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [mayWrite]);
  return roster !== null && roster.length > 0 ? roster : auditorOptionsOfNames(names);
}

/**
 * 表单候选的来源（parameter-references）：能登记时才读商业侧那几本册的第一页与启用着的币种；读不到的那一本是空，对应的格退回手填。
 * 结算参数各本册取页面已经读回的那一份，登记之后跟着重读。
 */
function useParameterReferences(mayWrite: boolean, rows: readonly SettlementParameterRow[], feeItemsLoaded: boolean): ParameterReferences {
  const [loaded, setLoaded] = useState<Omit<ParameterReferences, 'rows' | 'currencies' | 'feeItemsLoaded'> & { currencyCodes: readonly string[] }>({
    ...noParameterReferences,
    currencyCodes: [],
  });
  useEffect(() => {
    if (!mayWrite) return;
    let cancelled = false;
    void Promise.all([
      listGroupLegalEntities(),
      listCustomerAccounts(),
      listCustomerContracts(),
      listCurrencyEnablements(),
      listCommercialPolicies('SETTLEMENT_POLICY'),
      listSupplierAgreements(),
    ]).then(([entities, accounts, contracts, currencies, policies, agreements]) => {
      if (cancelled) return;
      setLoaded({
        legalEntities: entities.kind === 'outcome' ? entities.body.entities : [],
        customerAccounts: accounts.kind === 'outcome' ? accounts.body.accounts : [],
        customerContracts: contracts.kind === 'outcome' ? contracts.body.contracts : [],
        currencyCodes: currencies.kind === 'outcome' ? enabledCodesOf(currencies.body.enablements) : [],
        policies: policies.kind === 'outcome' && policies.body.kind === 'SETTLEMENT_POLICY' ? policies.body.policies : [],
        agreements: agreements.kind === 'outcome' ? agreements.body.agreements : [],
      });
    });
    return () => {
      cancelled = true;
    };
  }, [mayWrite]);
  const { currencyCodes, ...rest } = loaded;
  // 币种的中文名随目录读回，每次绘制按此刻的名表写。
  return { ...rest, currencies: enabledCurrencyOptions(currencyCodes, currentRefdataNames()), rows, feeItemsLoaded };
}

function ParameterGroupView({
  group,
  rows,
  loaded,
  refresh,
  mayWrite,
  operatorNames,
  auditorOptions,
  references,
  onAnswered,
}: {
  group: ParameterGroup;
  rows: SettlementParameterRow[];
  loaded: boolean;
  refresh: ReactNode;
  mayWrite: boolean;
  operatorNames: OperatorNames;
  auditorOptions: readonly GuidedSelectOption[];
  references: ParameterReferences;
  onAnswered: () => void;
}) {
  const registers = registersOfGroup(group);
  // 在别的页维护的册（费用项目映射在「账务 › 费用代码」）这里只摆、不登。
  const registrable = registers.filter((register) => !register.maintainedOn);
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <p className="type-body text-idpxyz-textMuted">
          {loaded ? '已登记的内容。登记册不覆盖、不删除：要改先核对既有一行。' : '正在读取，或读取没有成功（见「待处理」签）。'}
        </p>
        {refresh}
      </div>
      {registers.map((register) => (
        <RegisterCard key={register.id} register={register} rows={rowsOfRegister(rows, register.id)} operatorNames={operatorNames} />
      ))}
      {mayWrite && registrable.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>登记</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col p-0">
            <MultiRegistrationPanel
              moduleId="settlement-parameters"
              targets={registrable.map((register) => targetOf(register, auditorOptions, references))}
              problemNote={problemNote}
              // 登成一笔就悄悄重读整页的册面：刚登的那一行要出现在这一签的册里，补登之后停着的计费也可能已经续办。
              onRegistered={() => onAnswered()}
            />
          </CardContent>
        </Card>
      ) : mayWrite ? null : (
        <p className="type-body text-idpxyz-textMuted">登记结算参数要持有「登记册配置写」授予。</p>
      )}
    </div>
  );
}

function RegisterCard({
  register,
  rows,
  operatorNames,
}: {
  register: ParameterRegister;
  rows: SettlementParameterRow[];
  operatorNames: OperatorNames;
}) {
  const auditAuthority = register.id === auditAuthorityRegister;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{register.label}</CardTitle>
        <p className="type-body text-idpxyz-textMuted">{register.purpose}</p>
        {register.maintainedOn ? (
          <p className="type-body">
            <a className="text-idpxyz-link hover:underline" href={register.maintainedOn.href}>
              {register.maintainedOn.what}：{register.maintainedOn.label}
            </a>
          </p>
        ) : null}
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="type-body text-idpxyz-textMuted">还没有登记。</p>
        ) : (
          <table className="w-full border-collapse text-left type-body leading-6">
            <thead className="border-b border-idpxyz-border text-idpxyz-breadcrumb">
              <tr>
                {register.columns.map((column) => (
                  <th key={column.field} scope="col" className="py-2 pr-3 font-medium">
                    {column.label}
                  </th>
                ))}
                <th scope="col" className="py-2 pr-3 font-medium">
                  登记时间
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-b border-idpxyz-border last:border-0">
                  {register.columns.map((column) =>
                    auditAuthority && column.field === 'auditor_id' ? (
                      <td key={column.field} className="py-2 pr-3">
                        <span className="font-mono">{auditorCellText(row.fields.auditor_id, operatorNames)}</span>
                        {isOperatorAuditor(row.fields.auditor_id) ? null : (
                          <span className="block type-caption text-idpxyz-danger">{nonOperatorAuditorNote}：审核会停在这一组上。</span>
                        )}
                      </td>
                    ) : (
                      <td key={column.field} className="py-2 pr-3 font-mono">
                        {parameterCellText(column.field, row.fields[column.field], row.fields, register.id)}
                      </td>
                    ),
                  )}
                  <td className="py-2 pr-3 font-mono whitespace-nowrap">
                    {formatInstant(row.fields.registered_at ?? row.fields.recorded_at ?? '')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
