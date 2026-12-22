// 勾选的供应商协议导出成一张表，一份协议一行：催续签的人看到期与还能不能续，核成本的人看用哪张价格表、算不算得出来。
// 纯拼表，下载由页面做；列是固定的，表头不随勾了哪几份变。

import { rowsToCsv } from '../../templates/list-selection';
import type { PriceCardRecord } from '../pricing/api';
import { agreementPricing } from './agreement-management';
import { endLabel, startLabel } from './agreement-period';
import { chargeSummary, pricingMode } from './agreement-terms';
import { companyById, cooperationBetween, readinessOf, serviceName, type SupplyAgreement, type SupplyNetwork } from './supplier-network';
import { byEnd } from './supplier-tree';

interface SupplyExportContext {
  network: SupplyNetwork;
  /** 价格表那本册没读到时是 null，计价状态写没核对。 */
  cards: PriceCardRecord[] | null;
  now: number;
  /** 续不了的缘由，空串是可以续；与页面上续签按钮同一个判法。 */
  renewalIssueOf: (a: SupplyAgreement) => string;
}

interface Column {
  id: string;
  header: string;
  text: (a: SupplyAgreement, context: SupplyExportContext) => string;
}

const inDraft = '在审批稿里核对';

/** 一张价格表怎么写：编号之外说清跟不跟着调价，锁价的说锁在哪一版。 */
function planText(plan: string): string {
  const [planId, version] = plan.split('@');
  return `${planId}（${pricingMode(plan)}${version ? ' ' + version : ''}）`;
}

const columns: Column[] = [
  { id: 'id', header: '协议编号', text: (a) => a.record.objectId },
  { id: 'version', header: '版本', text: (a) => a.record.version },
  { id: 'name', header: '协议名称', text: (a) => a.record.profile?.name ?? '' },
  { id: 'company', header: '签约主体', text: (a, { network }) => companyById(network, a.companyId)?.name ?? a.companyId },
  { id: 'supplier', header: '供应商', text: (a, { network }) => network.units.get(a.supplierId)?.name ?? a.supplierId },
  { id: 'services', header: '采购服务', text: (a) => a.services.map(serviceName).join('、') },
  {
    id: 'scope',
    header: '业务范围',
    text: (a, { network }) => {
      const scope = a.record.agreementScope ?? a.record.scope;
      return network.scopes.get(scope) ?? scope;
    },
  },
  { id: 'external', header: '外部合同号', text: (a) => a.record.profile?.contractNumber ?? '' },
  { id: 'state', header: '协议状态', text: (a) => a.state },
  { id: 'starts', header: '生效日期', text: (a) => startLabel(a.startsAt) },
  { id: 'ends', header: '有效至（含）', text: (a) => endLabel(a.endsAt) },
  { id: 'alert', header: '到期提醒', text: (a) => (a.due ? '即将到期' : a.lapsed ? '已到期，还没续签' : '') },
  { id: 'renewal', header: '续签提示', text: (a, { renewalIssueOf }) => renewalIssueOf(a) || '可续签' },
  { id: 'evidence', header: '签署凭证', text: (a) => (a.draft ? inDraft : a.record.signingEvidenceRegistered ? '已登记' : '未登记') },
  { id: 'plans', header: '采购价格表', text: (a) => a.plans.map(planText).join('；') || '未指定' },
  { id: 'charges', header: '计费条件', text: (a) => (a.draft ? inDraft : chargeSummary(a.record)) },
  {
    id: 'pricing',
    header: '计价状态',
    text: (a, { network, cards, now }) =>
      a.draft ? '尚未发布' : agreementPricing(a.record, cards, now, cooperationBetween(network, a.supplierId, a.companyId).state === 'EFFECTIVE'),
  },
  { id: 'ready', header: '准备情况', text: (a) => a.steps.flatMap((s) => (s.gap ? [s.gap] : [])).join('、') || readinessOf(a.steps).text },
];

/** 导出的 CSV 文本（带 BOM，Excel 直接打开不乱码）。同一家主体、同一家供应商的排在一起，先到期的在前。 */
export function supplyExportCsv(agreements: readonly SupplyAgreement[], context: SupplyExportContext): string {
  const order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  const sorted = [...agreements].sort((a, b) => order(a.companyId, b.companyId) || order(a.supplierId, b.supplierId) || byEnd(a, b));
  return rowsToCsv(sorted, columns, (a, column) => column.text(a, context));
}

/** 下载的文件名：「供应商协议-20261222.csv」。 */
export function supplyExportFileName(today: string): string {
  return `供应商协议-${today.replace(/-/g, '')}.csv`;
}
