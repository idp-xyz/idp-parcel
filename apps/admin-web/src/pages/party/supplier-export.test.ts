import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { BusinessPartyRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import type { PublicationDraftRecord } from './publication-draft-api';
import { supplyExportCsv, supplyExportFileName } from './supplier-export';
import { supplyNetworkOf } from './supplier-network';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const party = (partyId: string) => ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, status: 'EFFECTIVE', serviceCategories: [] }) as unknown as BusinessPartyRecord;
const agreement = (objectId: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({
  objectId,
  version: 'v1',
  supplier: 'SYN-S1',
  legalEntity: 'SYN-C1',
  scope: 'SYN-SCOPE',
  purchasePlan: 'SYN-BUY',
  status: 'EFFECTIVE',
  contentRegistered: true,
  signingEvidenceRegistered: true,
  effectiveStartsAt: since,
  effectiveEndsAt: '2027-01-01T00:00:00Z',
  publishedAt: since,
  profile: { name: objectId + ' 协议', services: ['AIR_LINEHAUL'], reminderDays: 30, contractNumber: 'SYN-EXT-1' },
  chargeConditions: [{ reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' }],
  ...more,
});
const draft = {
  kind: 'SUPPLIER_AGREEMENT',
  objectId: 'SYN-A3',
  version: 'v1',
  scope: 'SYN-OTHER',
  status: 'PENDING_APPROVAL',
  effectiveStartsAt: since,
  submittedAt: since,
  supplierSummary: { supplier: 'SYN-S1', legalEntity: 'SYN-C1', profile: { name: '合成在审', services: ['PICKUP'], reminderDays: 30 } },
} as unknown as PublicationDraftRecord;

function sheet(agreements: SupplierAgreementRecord[], cards: PriceCardRecord[] | null = [{ planId: 'SYN-BUY', planVersion: 'v1', direction: 'BUY', scope: 'SYN-SCOPE', effectiveFrom: since } as PriceCardRecord]) {
  const network = supplyNetworkOf(
    {
      agreements,
      drafts: [draft],
      directory: {
        entities: [{ legalEntityId: 'SYN-C1', partyId: 'SYN-P1', partyName: '合成主体', effectiveFrom: since } as GroupLegalEntityRecord],
        parties: [party('SYN-P1'), party('SYN-S1')],
        relations: [{ relationshipId: 'R', holderId: 'SYN-S1', counterpartyId: 'SYN-P1', role: 'SUPPLIER', status: 'EFFECTIVE', effectiveStartsAt: since } as PartyRelationshipRecord],
      },
      cards,
      channels: [],
      scopes: new Map([['SYN-SCOPE', '合成业务范围']]),
    },
    now,
  );
  const csv = supplyExportCsv(network.agreements, { network, cards, now, renewalIssueOf: (a) => (a.draft ? '还在审批' : '') });
  ok(csv.startsWith('\ufeff'));
  const [header, ...lines] = csv.slice(1).trimEnd().split('\r\n').map((line) => line.split(','));
  return lines.map((line) => Object.fromEntries(header.map((name, i) => [name, line[i]])));
}

test('导出一份协议一行，先到期的在前；名称、范围与价格表写成人读的', () => {
  const rows = sheet([agreement('SYN-A2'), agreement('SYN-A1', { purchasePlan: 'SYN-BUY@v1', additionalPurchasePlans: ['SYN-MORE'], effectiveEndsAt: '2026-03-20T00:00:00Z' })]);
  deepEqual(rows.map((r) => r.协议编号), ['SYN-A1', 'SYN-A2', 'SYN-A3']);
  deepEqual(rows[1], {
    协议编号: 'SYN-A2',
    版本: 'v1',
    协议名称: 'SYN-A2 协议',
    签约主体: '合成主体',
    供应商: 'SYN-S1 合成单位',
    采购服务: '空运干线',
    业务范围: '合成业务范围',
    外部合同号: 'SYN-EXT-1',
    协议状态: '已生效',
    生效日期: rows[1].生效日期,
    '有效至（含）': rows[1]['有效至（含）'],
    到期提醒: '',
    续签提示: '可续签',
    签署凭证: '已登记',
    采购价格表: 'SYN-BUY（随价）',
    计费条件: '实际履约 · 按件',
    计价状态: '已配置计价条件',
    准备情况: '已齐',
  });
  equal(rows[0].到期提醒, '即将到期');
  equal(rows[0].采购价格表, 'SYN-BUY（锁价 v1）；SYN-MORE（随价）');
  equal(rows[0].计价状态, '待配置价格表');
  equal(rows[0].准备情况, '缺价格表');
});

test('在审的那一行不替审批稿下结论；价格表没读到时说没核对', () => {
  const rows = sheet([agreement('SYN-A1')], null);
  deepEqual(
    [rows[1].协议状态, rows[1].业务范围, rows[1].续签提示, rows[1].签署凭证, rows[1].采购价格表, rows[1].计费条件, rows[1].计价状态],
    ['待审批', 'SYN-OTHER', '还在审批', '在审批稿里核对', '未指定', '在审批稿里核对', '尚未发布'],
  );
  equal(rows[0].准备情况, '价格表没核对');
});

test('导出的文件名带日期', () => {
  equal(supplyExportFileName('2026-12-22'), '供应商协议-20261222.csv');
});
