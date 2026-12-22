import { Button } from '@idpxyz/ui-primitives';
import { downloadTextFile } from '../../templates/download-text-file';
import { rowsToCsv } from '../../templates/list-selection';
import type { WorkbenchColumn } from '../../templates';
import { statusWordBadge } from './detail-primitives';
import { agreementStartHash } from './agreement-detail-view';
import { planRefs, chargeText } from './agreement-terms';
import { supplierAgreementColumns, type SupplierAgreementRow as Row } from './supplier-agreement-rows';
import { agreementDue } from './agreement-management';
import { renewalIssue } from './agreement-options';
import type { SupplierAgreementRecord } from './api';
import type { ReactNode } from 'react';

export type BatchItem = Pick<SupplierAgreementRecord, 'objectId' | 'version'>;
export function AgreementBatch({
  chosen,
  records,
  mayWrite,
  pendingIds,
  now,
  start,
}: {
  chosen: Row[];
  records: SupplierAgreementRecord[];
  mayWrite: boolean;
  pendingIds: ReadonlySet<string>;
  now: number;
  start: (items: BatchItem[]) => void;
}) {
  const eligible = chosen.filter((r) => !renewalIssue(r.source, records, pendingIds, now));
  const csv = (price: boolean) => {
    const lines = chosen.flatMap(({ values: v, source: r }) =>
      (price ? planRefs(r) : ['']).map((ref) => ({
        协议编号: r.objectId,
        版本: r.version,
        协议名称: v.name,
        签约主体: v.companyName,
        供应商: v.supplierName,
        协议状态: v.status,
        有效至: v.ends,
        到期提醒: v.alert || '—',
        计费条件: v.chargeConditions,
        ...(price
          ? {
              业务范围: r.agreementScope ?? r.scope,
              方案编号: ref.split('@')[0],
              价格方式: ref.includes('@') ? '锁价' : '随价',
              指定版本: ref.split('@')[1] ?? '',
              计价状态: v.pricing,
            }
          : { 外部合同号: v.external, 续签提示: renewalIssue(r, records, pendingIds, now) || '可续签' }),
      })),
    );
    if (!lines.length) return;
    const headers = Object.keys(lines[0]).map((id) => ({ id, header: id }));
    const text = rowsToCsv(lines, headers, (line, col) => String((line as Record<string, string>)[col.id] ?? ''));
    downloadTextFile(price ? '采购价卡对照.csv' : '协议到期清单.csv', text, 'text/csv;charset=utf-8');
  };
  return (
    <>
      {mayWrite ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!eligible.length}
          onClick={() => start(eligible.map(({ source: r }) => ({ objectId: r.objectId, version: r.version })))}
        >
          逐份续签（{eligible.length}）
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => csv(false)}>
        导出到期清单
      </Button>
      <Button size="sm" variant="ghost" disabled={!chosen.some((x) => !!x.source.purchasePlan)} onClick={() => csv(true)}>
        导出配价清单
      </Button>
    </>
  );
}

export function compactColumns(
  now: number,
  mayWrite: boolean,
  records: SupplierAgreementRecord[],
  pendingIds: ReadonlySet<string>,
  open: (key: string) => void,
): WorkbenchColumn<Row>[] {
  const primary = (r: Row) => (
    <div className="sa-ident">
      <button
        type="button"
        title={r.values.name || r.source.objectId}
        onClick={(e) => {
          e.stopPropagation();
          open(r.key);
        }}
      >
        {r.values.name || r.source.objectId}
      </button>
      <span>
        {r.source.objectId} · {r.source.version}
      </span>
    </div>
  );
  const compact = (value: string, full = value) => (
    <span className="sa-short" title={full}>
      {value || '—'}
    </span>
  );
  const columns: WorkbenchColumn<Row>[] = [
    { key: 'identity', header: '协议名称', width: '220px', sortKey: 'identity', render: primary, csvText: (r) => r.values.identity },
    {
      key: 'supplier',
      header: '供应商',
      width: '101px',
      sortKey: 'supplierName',
      render: ({ values: v, source: r }) => compact(v.vendor, v.supplierName + ' · ' + (r.supplier ?? '')),
      csvText: (r) => r.values.supplierName,
    },
    {
      key: 'legalEntity',
      header: '签约主体',
      width: '105px',
      sortKey: 'companyName',
      render: ({ values: v, source: r }) => compact(v.buyer, v.companyName + ' · ' + (r.legalEntity ?? '')),
      csvText: (r) => r.values.companyName,
    },
    {
      key: 'status',
      header: '协议状态',
      width: '89px',
      sortKey: 'status',
      render: (r) => statusWordBadge(r.values.status),
      csvText: (r) => r.values.status,
    },
    {
      key: 'ends',
      header: '有效至（含）',
      width: '123px',
      sortKey: 'endSort',
      hideWhenDetailOpen: true,
      render: (r) => (
        <div className="sa-end">
          {r.values.ends}
          {r.values.alert ? <span className="sa-alert">{r.values.alert}</span> : null}
        </div>
      ),
      csvText: (r) => r.values.ends,
    },
    {
      key: 'purchasePlan',
      header: '计费与价格',
      width: '153px',
      sortKey: 'priceMode',
      hideWhenDetailOpen: true,
      render: (r) => (
        <div className="sa-ident">
          {compact(r.values.priceMode, planRefs(r.source).join('、'))}
          <span title={r.values.chargeConditions}>
            {(r.source.chargeConditions?.length ?? 0) > 1
              ? chargeText(r.source.chargeConditions![0]) + ' 等 ' + r.source.chargeConditions!.length + ' 项'
              : r.values.chargeConditions}
          </span>
        </div>
      ),
      csvText: (r) => [r.values.chargeConditions, ...planRefs(r.source)].join(' · '),
    },
    {
      key: 'pricing',
      header: '计价状态',
      width: '115px',
      sortKey: 'pricing',
      hideWhenDetailOpen: true,
      render: (r) => compact(r.values.pricing),
      csvText: (r) => r.values.pricing,
    },
  ];
  const extra: Record<string, (r: Row) => ReactNode> = {
    chargeConditions: (r) => compact(r.values.chargeConditions),
    service: (r) => compact(r.values.service),
  };
  for (const c of supplierAgreementColumns) {
    if (columns.some((o) => o.key === c.id) || c.id === 'liability') continue;
    columns.push({
      key: c.id,
      header: c.header,
      sortKey: c.id,
      hideWhenDetailOpen: true,
      defaultHidden: true,
      render: extra[c.id] ?? ((r) => compact(r.values[c.id])),
      csvText: (r) => r.values[c.id],
    });
  }
  columns.push({
    key: 'commands',
    header: '操作',
    width: '74px',
    hideWhenDetailOpen: true,
    render: (r) => {
      const canRenew = mayWrite && !renewalIssue(r.source, records, pendingIds, now);
      const label = canRenew ? '续签' : r.values.pricing === '尚未发布' ? '审批稿' : '详情';
      return (
        <Button
          className="sa-command"
          size="sm"
          variant={canRenew && agreementDue(r.source, now) ? 'default' : 'ghost'}
          aria-label={label + ' ' + r.source.objectId}
          onClick={(e) => {
            e.stopPropagation();
            if (canRenew) window.location.hash = agreementStartHash('renew', r.source);
            else open(r.key);
          }}
        >
          {label}
        </Button>
      );
    },
  });
  return columns;
}
