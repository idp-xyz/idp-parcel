import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Tabs, TabsContent, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { MultiRegistrationPanel, useEntryHiddenHint, type RegistrationTarget } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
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
import { problemNote } from './presentation';

// 结算参数页（主责上下文 settlement-accounting）。计费时点、费用项目映射、确认条件、对账安排、供应商应付账户与审核授权这些
// 都是租户取值：没登，运单走完了也不出费用、对账单发不出来、供应商账单审不了。页面把各本册登了什么摆出来，连同因为缺参数而
// 停着的计费——财务先看「待处理」里停在哪一格，再去对应的签补登。补登之后停着的计费自己续办，不用逐件重推。
const info = moduleInfoById['settlement-parameters'];

const groups: ParameterGroup[] = ['accounts', 'billing', 'confirmation', 'payable-audit', 'operating'];

function targetOf(register: ParameterRegister): RegistrationTarget {
  return {
    id: register.id,
    label: register.label,
    title: `登记${register.label}`,
    endpoint: 'POST /settlement-parameter-registrations',
    snapshotHint: `${register.purpose} 登记册不覆盖：同一格登了不同内容会答冲突。`,
    form: register.form,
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
  // 升级上限按币种目录的小数位写成主单位：目录读回时整页重绘一次。
  useRefdataNames();
  const mayWrite = useMayWriteRegistry();
  const [answer, setAnswer] = useState<ApiResult<SettlementParametersResponseBody> | null>(null);
  const load = useCallback(() => {
    setAnswer(null);
    void listSettlementParameters().then(setAnswer);
  }, []);
  useEffect(load, [load]);

  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];
  const stalls = rowsOfRegister(rows, 'billing-stall');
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
      <Tabs defaultValue="stalls" className="flex-1 flex flex-col overflow-hidden gap-0">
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
            <ParameterGroupView group={group} rows={rows} loaded={answer?.kind === 'outcome'} refresh={refresh} mayWrite={mayWrite} />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function ParameterGroupView({
  group,
  rows,
  loaded,
  refresh,
  mayWrite,
}: {
  group: ParameterGroup;
  rows: SettlementParameterRow[];
  loaded: boolean;
  refresh: ReactNode;
  mayWrite: boolean;
}) {
  const registers = registersOfGroup(group);
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <p className="type-body text-idpxyz-textMuted">
          {loaded ? '已登记的内容。登记册不覆盖、不删除：要改先核对既有一行。' : '正在读取，或读取没有成功（见「待处理」签）。'}
        </p>
        {refresh}
      </div>
      {registers.map((register) => (
        <RegisterCard key={register.id} register={register} rows={rowsOfRegister(rows, register.id)} />
      ))}
      {mayWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>登记</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col p-0">
            <MultiRegistrationPanel moduleId="settlement-parameters" targets={registers.map(targetOf)} problemNote={problemNote} />
          </CardContent>
        </Card>
      ) : (
        <p className="type-body text-idpxyz-textMuted">登记结算参数要持有「登记册配置写」授予。</p>
      )}
    </div>
  );
}

function RegisterCard({ register, rows }: { register: ParameterRegister; rows: SettlementParameterRow[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{register.label}</CardTitle>
        <p className="type-body text-idpxyz-textMuted">{register.purpose}</p>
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
                  {register.columns.map((column) => (
                    <td key={column.field} className="py-2 pr-3 font-mono">
                      {parameterCellText(column.field, row.fields[column.field], row.fields)}
                    </td>
                  ))}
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
