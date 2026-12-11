import { useCallback, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { CodeRef } from '../../components/CodeRef';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { useRegisterRead } from '../use-register-read';
import { formatMoney } from './ops-ui';
import { namedRef, type PartyNames } from './party-names';
import { operatorWords } from './supplier-bills';
import type { OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import {
  adjustmentKindLabels,
  adjustmentNameOf,
  listSupplierCostAdjustments,
  type SupplierCostAdjustmentRecord,
} from './supplier-cost-adjustments';

const info = moduleInfoById['supplier-bills'];

function columns(
  names: PartyNames,
  operatorNames: OperatorNames,
  onWithdraw: (row: SupplierCostAdjustmentRecord) => void,
): ListColumn<SupplierCostAdjustmentRecord>[] {
  return [
    {
      id: 'adjustment',
      header: '调整标识',
      className: 'w-[250px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <CodeRef value={adjustmentNameOf(row.version)} title="调整标识" />
          <span className="whitespace-nowrap font-mono type-caption text-idpxyz-textMuted" title={`账单行点名它时写 ${row.version}`}>
            {row.version}
          </span>
        </div>
      ),
    },
    {
      id: 'state',
      header: '状态',
      className: 'w-[200px]',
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
            <Button variant="outline" size="sm" onClick={() => onWithdraw(row)}>
              撤下
            </Button>
          </div>
        ),
    },
    {
      id: 'supplier',
      header: '供应商',
      className: 'w-[190px]',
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
    { id: 'parcel', header: '包裹号', render: (row) => <CodeRef value={row.parcel} title="包裹号" /> },
    {
      id: 'kind',
      header: '种类 / 费用项目',
      className: 'w-[200px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="type-body text-idpxyz-text">{adjustmentKindLabels[row.kind] ?? row.kind}</span>
          <span className="whitespace-nowrap font-mono type-caption text-idpxyz-textMuted">{row.feeItem}</span>
        </div>
      ),
    },
    {
      id: 'amount',
      header: '金额',
      align: 'right',
      className: 'w-[120px]',
      render: (row) => <span className="whitespace-nowrap">{formatMoney(row.amountMinor, row.currency)}</span>,
    },
    {
      id: 'basis',
      header: '理由 / 原件',
      className: 'min-w-[200px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5 type-caption">
          <span className="text-idpxyz-text">{row.basis}</span>
          <span className="text-idpxyz-textMuted">原件 {row.original}</span>
        </div>
      ),
    },
    {
      id: 'registered',
      header: '登记',
      className: 'w-[180px]',
      render: (row) => (
        <div className="flex flex-col gap-0.5 type-caption">
          <span className="text-idpxyz-text">{operatorWords(row.enteredBy, operatorNames)}</span>
          <span className="text-idpxyz-textMuted">{formatInstant(row.registeredAt)}</span>
        </div>
      ),
    },
  ];
}

/**
 * 「调整成本」签：近的这些承运商调整成本，可按包裹号只看一件的。在册的一行有「撤下」，点了带着标识去「撤下调整成本」签；
 * 已经凭它形成应付的，那一口会答撤不下——这张表上看不出哪一笔已成应付。签每次切回来都重读，登记或撤下之后回来看到的是新的。
 */
export function SupplierCostAdjustmentsView({ names, onWithdraw }: { names: PartyNames; onWithdraw: (row: SupplierCostAdjustmentRecord) => void }) {
  const [parcel, setParcel] = useState('');
  const operatorNames = useOperatorNames();
  const settled = useSettledKeyword(parcel);
  const read = useCallback(() => listSupplierCostAdjustments(settled), [settled]);
  const { answer, reload } = useRegisterRead(read);
  const rows = answer?.kind === 'outcome' ? answer.body.rows : [];

  return (
    <ListPageTemplate<SupplierCostAdjustmentRecord>
      title="承运商调整成本"
      description="承运商按实测改了计费依据、或加了附加费时，照它的通知登一笔。登了之后供应商账单的行可以点名它，审核通过即成应付，进这件包裹的毛利。"
      search={{ value: parcel, onChange: setParcel, placeholder: '按包裹号只看一件的（填完整包裹号）' }}
      filterSummary={answer?.kind === 'outcome' ? `${rows.length} 笔${settled.trim() ? '' : '，近的在前'}` : undefined}
      columns={columns(names, operatorNames, onWithdraw)}
      rows={rows}
      rowKey={(row) => row.version}
      emptyRowsNote="这件包裹没有登过调整成本"
      viewState={catalogueViewState(answer, rows.length, reload, {
        module: info,
        endpoint: 'GET /settlement-supplier-cost-adjustments',
        emptyTitle: '还没有登过承运商调整成本',
        emptyDescription: '承运商发来复称或附加费通知时，在「登记调整成本」签照通知登一笔。',
        narrowed: settled.trim() !== '',
      })}
    />
  );
}
