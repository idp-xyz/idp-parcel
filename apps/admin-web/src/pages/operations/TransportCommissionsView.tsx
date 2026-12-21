import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { MultiRegistrationPanel } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { listSupplierAgreements } from '../party/api';
import { usePartyNames } from '../settlement/party-names';
import {
  commissionPrefill,
  commissionProblemNote,
  commissionTargets,
  readCommissionWorkbench,
  segmentStandingText,
  segmentsAwaitingCommission,
  serviceActionLabels,
  workbenchOmissionNote,
  type AgreementChoice,
  type CommissionWorkbenchResponseBody,
  type WorkbenchSegment,
} from './transport-commissions';

const info = moduleInfoById['transport-fulfillment-review'];

/**
 * 运输委托签：上面是最近的实际履约段，默认只看还没指定委托的；点一段，下面各张表带上这段的承运方、货、委托与发生项链头。提交委托
 * 与逐段采用之后点「刷新」：已运完的段采用之后由补形成回头形成发生项，形成了几项、或卡在哪，段那一行照实说。协议改了条款时，委托
 * 换版、发生项失效与再登三步也在这里，次序就是选册键的次序。
 */
export function TransportCommissionsView() {
  const names = usePartyNames();
  const [answer, setAnswer] = useState<ApiResult<CommissionWorkbenchResponseBody> | null>(null);
  const [agreements, setAgreements] = useState<AgreementChoice[]>([]);
  const [awaitingOnly, setAwaitingOnly] = useTabViewState('TransportCommissionsView.awaitingOnly', true);
  const [picked, setPicked] = useState<WorkbenchSegment | null>(null);
  const [pickNonce, setPickNonce] = useState(0);
  const load = useCallback(() => {
    setAnswer(null);
    void readCommissionWorkbench().then(setAnswer);
    void listSupplierAgreements().then((result) => {
      if (result.kind !== 'outcome') return;
      setAgreements(
        result.body.agreements
          // 已退役、已截止、已到期与还没生效的版本，委托凭它只会答未生效；只摆在用的。
          .filter((agreement) => agreement.contentRegistered && !agreement.successorVersion && agreement.status === 'EFFECTIVE')
          .map((agreement) => ({
            objectId: agreement.objectId,
            version: agreement.version,
            supplier: agreement.supplier,
            chargeConditions: agreement.chargeConditions,
          })),
      );
    });
  }, []);
  useEffect(load, [load]);

  const segments = answer?.kind === 'outcome' ? answer.body.segments : [];
  const commissions = answer?.kind === 'outcome' ? answer.body.commissions : [];
  const awaiting = segmentsAwaitingCommission(segments);
  const shown = awaitingOnly ? awaiting : segments;
  const omission = answer?.kind === 'outcome' ? workbenchOmissionNote(answer.body) : null;
  const awaitingTotal = answer?.kind === 'outcome' ? answer.body.awaitingTotal : awaiting.length;
  const segmentTotal = answer?.kind === 'outcome' ? answer.body.segmentTotal : segments.length;
  const carrierText = (id?: string) => (id ? (names.party(id) ? `${names.party(id)} · ${id}` : id) : '承运方未知');

  const columns: ListColumn<WorkbenchSegment>[] = [
    {
      id: 'segment',
      header: '段',
      className: 'whitespace-nowrap',
      render: (row) => <span className="font-mono type-body leading-4 text-idpxyz-textBright">{row.segment}</span>,
    },
    { id: 'carrier', header: '承运方', className: 'type-body', render: (row) => carrierText(row.carrier) },
    {
      id: 'action',
      header: '做什么',
      className: 'whitespace-nowrap type-body',
      render: (row) => (row.serviceAction ? (serviceActionLabels[row.serviceAction] ?? row.serviceAction) : '—'),
    },
    { id: 'objects', header: '货', className: 'font-mono type-body', render: (row) => row.objects.join('、') },
    {
      id: 'started',
      header: '开始',
      className: 'whitespace-nowrap font-mono type-body',
      render: (row) => (row.startedAt ? formatInstant(row.startedAt) : '—'),
    },
    {
      id: 'standing',
      header: '委托',
      className: 'type-body text-idpxyz-textBright',
      render: (row) => (row.commission ? `${row.commission}（第 ${row.generation ?? 1} 代）· ${segmentStandingText(row)}` : segmentStandingText(row)),
    },
  ];

  return (
    <div className="flex flex-col gap-4 p-4">
      {omission ? (
        <p role="status" className="type-body text-idpxyz-textMuted">
          {omission}
        </p>
      ) : null}
      <div className="min-h-[18rem] flex flex-col">
        <ListPageTemplate<WorkbenchSegment>
          title="实际履约段"
          description="段在哪份委托下履约要逐段指定：没指定的段运完也不形成供应商成本，供应商账单无从核对；声明了本公司自营的段不等委托，不列在这里。点一段，下面的表带上它的承运方与货。"
          headerActions={
            <div className="flex gap-2">
              <Button type="button" variant={awaitingOnly ? 'default' : 'outline'} size="sm" onClick={() => setAwaitingOnly(true)}>
                还没指定（{awaitingTotal}）
              </Button>
              <Button type="button" variant={awaitingOnly ? 'outline' : 'default'} size="sm" onClick={() => setAwaitingOnly(false)}>
                全部（{segmentTotal}）
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={load}>
                刷新
              </Button>
            </div>
          }
          columns={columns}
          rows={shown}
          rowKey={(row) => row.segment}
          onRowClick={(row) => {
            setPicked(row);
            setPickNonce((nonce) => nonce + 1);
          }}
          viewState={catalogueViewState(answer, shown.length, load, {
            module: info,
            endpoint: 'GET /transport-fulfillment-commission-workbench',
            emptyTitle: awaitingOnly ? '每一段都已指定委托' : '还没有实际履约段',
            emptyDescription: awaitingOnly ? '切到「全部」看各段形成了几项发生项。' : '货交给承运方、登了交接之后，段会出现在这里。',
            narrowed: awaitingOnly && segments.length > 0,
          })}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>已提交的委托（{commissions.length}）</CardTitle>
        </CardHeader>
        <CardContent>
          {commissions.length === 0 ? (
            <p className="type-body text-idpxyz-textMuted">还没有提交过委托。</p>
          ) : (
            <table className="w-full border-collapse text-left type-body leading-6">
              <thead className="border-b border-idpxyz-border text-idpxyz-breadcrumb">
                <tr>
                  {['委托', '服务方', '协议', '货', '发出', '状态'].map((header) => (
                    <th key={header} scope="col" className="py-2 pr-3 font-medium">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {commissions.map((commission) => (
                  <tr key={commission.commission} className="border-b border-idpxyz-border last:border-0">
                    <td className="py-2 pr-3 font-mono">{commission.documentNumber ?? commission.commission}</td>
                    <td className="py-2 pr-3">{carrierText(commission.provider)}</td>
                    <td className="py-2 pr-3 font-mono">
                      {commission.agreementObject ?? '—'}@{commission.agreementVersion ?? '—'}
                      {commission.revisedVersion ? (
                        <span className="block font-sans text-idpxyz-textMuted">
                          已换到 {commission.revisedVersion}，自 {commission.revisedFrom ? formatInstant(commission.revisedFrom) : '—'} 起
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 font-mono">{commission.members.length} 件</td>
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">{formatInstant(commission.submittedAt)}</td>
                    <td className="py-2 pr-3">{commission.cancelled ? '已取消' : commission.startedAt ? '运输已开始' : '已提交'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>提交委托、指定与更正</CardTitle>
          {picked ? <p className="type-body text-idpxyz-textMuted">已带入 {picked.segment}：{carrierText(picked.carrier)}，{picked.objects.length} 件。</p> : null}
        </CardHeader>
        <CardContent className="flex flex-col p-0">
          <MultiRegistrationPanel
            moduleId="transport-fulfillment-review"
            targets={commissionTargets(segments, commissions, agreements, names.party)}
            problemNote={commissionProblemNote}
            prefillByTarget={commissionPrefill(picked, commissions, agreements)}
            pickNonce={pickNonce}
          />
        </CardContent>
      </Card>
    </div>
  );
}
