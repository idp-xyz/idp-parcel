import { useCallback, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { StatusPill } from '../../components/StatusPill';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { labelFor } from '../../vocabulary/status';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { hiddenDecisionHint, manualSupplierCostDecision } from '../operator-grants';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { useMayMakeDecision } from '../use-operator-grants';
import { useRegisterRead } from '../use-register-read';
import { feeItemLabel } from './ops-refs';
import { formatMoney } from './ops-ui';
import { namedRef, type PartyNames } from './party-names';
import { operatorWords } from './supplier-bills';
import { SupplierCostRegistrationDialog, SupplierCostWithdrawalDialog } from './SupplierCostAdjustmentDialogs';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import {
  adjustmentKindLabels,
  adjustmentNameOf,
  adjustmentScopeText,
  listSupplierCostAdjustments,
  type SupplierCostAdjustmentRecord,
} from './supplier-cost-adjustments';
import { useFeeItemNames } from './use-fee-item-names';

const info = moduleInfoById['supplier-bills'];

function columns(
  names: PartyNames,
  operatorNames: OperatorNames,
  onWithdraw: ((row: SupplierCostAdjustmentRecord) => void) | null,
): ListColumn<SupplierCostAdjustmentRecord>[] {
  return [
    {
      id: 'kind',
      header: '费用',
      className: 'w-[190px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="type-body text-idpxyz-text">{adjustmentKindLabels[row.kind] ?? row.kind}</span>
          <span className="type-caption text-idpxyz-textMuted" title={row.feeItem}>
            {feeItemLabel(row.feeItem)}
          </span>
          <CodeRef value={adjustmentNameOf(row.version)} title="这一笔的标识" />
        </div>
      ),
    },
    {
      id: 'supplier',
      header: '供应商',
      className: 'w-[180px]',
      render: (row) => {
        const ref = namedRef(names.party(row.supplier), row.supplier);
        return (
          <div className="flex flex-col gap-0.5">
            <span className="type-body text-idpxyz-text">{ref.primary}</span>
            {ref.secondary ? <span className="whitespace-nowrap font-mono type-caption text-idpxyz-textMuted">{ref.secondary}</span> : null}
          </div>
        );
      },
    },
    {
      id: 'amount',
      header: '金额',
      align: 'right',
      className: 'w-[120px]',
      render: (row) => <span className="whitespace-nowrap">{formatMoney(row.amountMinor, row.currency)}</span>,
    },
    {
      id: 'scope',
      header: '算在哪里',
      className: 'min-w-[180px]',
      render: (row) => (
        <span className="break-all" title={row.parcels.length > 1 ? row.parcels.join('、') : undefined}>
          {adjustmentScopeText(row)}
        </span>
      ),
    },
    {
      id: 'incurred',
      header: '发生时间',
      className: 'whitespace-nowrap font-mono type-body',
      render: (row) => (row.incurredAt ? formatInstant(row.incurredAt) : '—'),
    },
    {
      id: 'basis',
      header: '怎么算的 / 单据',
      className: 'min-w-[200px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5 type-caption">
          <span className="text-idpxyz-text">{row.basis}</span>
          <span className="text-idpxyz-textMuted">单据 {row.original}</span>
        </div>
      ),
    },
    {
      id: 'registered',
      header: '登记',
      className: 'w-[170px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5 type-caption">
          <span className="text-idpxyz-text">{operatorWords(row.enteredBy, operatorNames)}</span>
          <span className="text-idpxyz-textMuted">{formatInstant(row.registeredAt)}</span>
        </div>
      ),
    },
    {
      id: 'state',
      header: '状态',
      className: 'w-[170px]',
      render: (row) =>
        row.withdrawnAt ? (
          <div className="flex flex-col gap-0.5 type-caption">
            <StatusPill label="已撤下" tone="muted" />
            <span className="text-idpxyz-textMuted">{row.withdrawalReason}</span>
            <span className="text-idpxyz-textMuted">
              {operatorWords(row.withdrawnBy, operatorNames)} · {formatInstant(row.withdrawnAt)}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <StatusPill label="在册" tone="good" />
            {onWithdraw ? (
              <Button variant="outline" size="sm" onClick={() => onWithdraw(row)}>
                撤下
              </Button>
            ) : null}
          </div>
        ),
    },
  ];
}

/**
 * 「人工登记的成本」签：近的这些，可按包裹号只看一件的。登记与撤下都在这张表上开对话框，按授予收起；已经凭它形成应付的撤不下，
 * 这张表上看不出哪一笔已成应付，由撤下那一口答。`requested` 是别处指过来要登的那个报关批次，来一次开一张表单。
 */
export function SupplierCostAdjustmentsView({
  names,
  requested,
  onRequestTaken,
}: {
  names: PartyNames;
  requested: string;
  onRequestTaken: () => void;
}) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const [parcel, setParcel] = useState('');
  const operatorNames = useOperatorNames();
  const mayRegister = useMayMakeDecision(manualSupplierCostDecision);
  const [registering, setRegistering] = useState(false);
  const [withdrawing, setWithdrawing] = useState<SupplierCostAdjustmentRecord | null>(null);
  const settled = useSettledKeyword(parcel);
  const read = useCallback(() => listSupplierCostAdjustments(settled), [settled]);
  const { answer, reload } = useRegisterRead(read);
  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];
  const open = mayRegister && (registering || requested !== '');

  return (
    <>
      <ListPageTemplate<SupplierCostAdjustmentRecord>
        title="人工登记的成本"
        description="系统照协议算不出来、但要付给供应商的钱：仓租、查验、操作这类服务费，协议没写清时的报关费，承运商事后的补收。登了之后登记供应商账单时可以选它"
        headerActions={
          mayRegister ? (
            <Button type="button" size="sm" className={primaryActionClass} onClick={() => setRegistering(true)}>
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              登记一笔
            </Button>
          ) : (
            <span className="type-body text-idpxyz-breadcrumb">{hiddenDecisionHint('登记一笔', labelFor(manualSupplierCostDecision))}</span>
          )
        }
        search={{ value: parcel, onChange: setParcel, placeholder: '按包裹号只看一件的（填完整包裹号）' }}
        filterSummary={answer?.kind === 'outcome' ? `${rows.length} 笔${settled.trim() ? '' : '，近的在前'}` : undefined}
        columns={columns(names, operatorNames, mayRegister ? setWithdrawing : null)}
        rows={rows}
        rowKey={(row) => row.version}
        emptyRowsNote="这件包裹没有人工登记过的成本"
        viewState={catalogueViewState(answer, rows.length, reload, {
          module: info,
          endpoint: 'GET /settlement-supplier-cost-adjustments',
          emptyTitle: '还没有人工登记过成本',
          emptyDescription: '收到仓租、查验、补收这类账单或通知，而系统没有算出对应的成本时，点右上角「登记一笔」。',
          narrowed: settled.trim() !== '',
        })}
      />
      {open ? (
        <SupplierCostRegistrationDialog
          key={requested}
          declaration={requested}
          onClose={() => {
            setRegistering(false);
            onRequestTaken();
          }}
          onRegistered={reload}
        />
      ) : null}
      {withdrawing ? (
        <SupplierCostWithdrawalDialog
          row={withdrawing}
          supplier={namedRef(names.party(withdrawing.supplier), withdrawing.supplier).primary}
          onClose={() => setWithdrawing(null)}
          onWithdrawn={reload}
        />
      ) : null}
    </>
  );
}
