import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PendingCaseParcelBody, PendingCaseParcelsResponseBody } from './api';
import { endedCaseSummary, pendingCaseEmpty, pendingCaseRows, pendingCaseSummary, possiblyPartialShipments } from './pending-case-rows';
import { customsDecisionPrefill } from './decision-forms';

const exportSide: PendingCaseParcelBody = {
  shipmentRequest: 'SYN-SR-01',
  documentNumber: 'SYN-P-0001',
  customer: 'SYN-ACCOUNT-01',
  parcel: 'SYN-PCL-01',
  direction: 'EXPORT',
  country: 'CN',
  senderCountry: 'CN',
  deliveryCountry: 'SG',
  submittedAt: '2026-12-10T08:00:00Z',
  candidates: [{ jurisdiction: 'SYN-JUR-CN', procedure: 'SYN-PROC-CN-EXPORT', basis: 'SYN-BASIS', coverageRegistered: true }],
};

const importSide: PendingCaseParcelBody = {
  ...exportSide,
  documentNumber: undefined,
  direction: 'IMPORT',
  country: 'SG',
  candidates: [
    { jurisdiction: 'SYN-JUR-SG', procedure: 'SYN-PROC-SG-IMPORT', basis: 'SYN-BASIS', coverageRegistered: true },
    { jurisdiction: 'SYN-JUR-MY', procedure: 'SYN-PROC-MY-IMPORT', basis: 'SYN-BASIS', coverageRegistered: false },
  ],
};

function body(
  parcels: PendingCaseParcelBody[],
  requiredRules = 3,
  truncated = false,
  olderUnscanned = false,
  endedParcels: PendingCaseParcelBody[] = [],
  endedCount = endedParcels.length,
): PendingCaseParcelsResponseBody {
  return { outcome: 'PENDING_CASE_PARCELS_LISTED', requiredRules, truncated, olderUnscanned, parcels, endedCount, endedParcels };
}

test('一侧一条规则一行：运单号、包裹号、哪一侧、两国与辖区程序都在行上', () => {
  const [row] = pendingCaseRows([exportSide]);
  equal(row.values.waybill, 'SYN-P-0001');
  equal(row.values.parcel, 'SYN-PCL-01');
  equal(row.values.side, '出口');
  equal(row.values.route, 'CN → SG');
  equal(row.values.jurisdiction, 'SYN-JUR-CN');
  equal(row.values.procedure, 'SYN-PROC-CN-EXPORT');
  equal(row.values.candidates, '');
});

test('同一侧有几条可用的规则就几行，各行注明要选；辖区没登覆盖的另说要核对国家；没有运单号写横线', () => {
  const rows = pendingCaseRows([importSide]);
  equal(rows.length, 2);
  deepEqual(
    rows.map((row) => row.values.jurisdiction),
    ['SYN-JUR-SG', 'SYN-JUR-MY'],
  );
  equal(rows[0].values.waybill, '—');
  equal(rows[0].values.candidates, '这一侧有 2 条可用的规则，选对的那一条');
  equal(rows[1].values.candidates, '这个辖区没登覆盖哪些国家，请核对它管不管SG；这一侧有 2 条可用的规则，选对的那一条');
  equal(new Set(rows.map((row) => row.key)).size, 2);
});

test('建立清关单带这一侧的辖区、方向、程序与包裹号，没读到先例时义务留空、角色留一行空的', () => {
  const [row] = pendingCaseRows([exportSide]);
  deepEqual(customsDecisionPrefill(row), {
    'case-establishment': {
      jurisdiction: 'SYN-JUR-CN',
      direction: 'EXPORT',
      procedure: 'SYN-PROC-CN-EXPORT',
      obligation: '',
      parcels: 'SYN-PCL-01',
      roles: [{ role: '', party: '', authority: '' }],
    },
  });
});

// Covers: 四项相同即同一张清关单——义务按运单号写，同一票的几件要一起带，分开建第二件就撞上。
test('同一票同一侧的几件一起带；另一侧、别的委托的不带', () => {
  const second = { ...exportSide, parcel: 'SYN-PCL-02' };
  const other = { ...exportSide, parcel: 'SYN-PCL-03', shipmentRequest: 'SHR-OTHER' };
  const rows = pendingCaseRows([exportSide, second, other, importSide]);
  equal(rows.find((row) => row.values.parcel === 'SYN-PCL-02')?.values.waybillParcels, 'SYN-PCL-01\nSYN-PCL-02');
  equal(rows.find((row) => row.values.parcel === 'SYN-PCL-03')?.values.waybillParcels, 'SYN-PCL-03');
  equal(rows.find((row) => row.values.direction === 'IMPORT')?.values.waybillParcels, importSide.parcel);
});

// Covers: 清单从末尾截、同一委托相邻——只带得出一部分包裹的那一票要说出来，不然余下的会另成一张。
test('清单没列全时，可能缺件的那一票在行上写明', () => {
  const first = { ...exportSide, parcel: 'SYN-PCL-A', shipmentRequest: 'SHR-A' };
  const last = { ...exportSide, parcel: 'SYN-PCL-Z', shipmentRequest: 'SHR-Z' };
  deepEqual([...possiblyPartialShipments(body([first, last]))], []);
  deepEqual([...possiblyPartialShipments(body([first, last], 1, true))], ['SHR-Z']);
  deepEqual([...possiblyPartialShipments(body([first, last], 1, true, true))], ['SHR-Z', 'SHR-A']);
  const rows = pendingCaseRows([first, last], new Set(['SHR-Z']));
  equal(rows[0].values.candidates.includes('清单没列全'), false);
  equal(rows[1].values.candidates.startsWith('清单没列全，这一票可能还有别的包裹'), true);
});

test('摘要数包裹与侧，截断时照实说还有没列出的', () => {
  equal(pendingCaseSummary(body([exportSide, importSide])), '1 件包裹 · 2 侧待建 · 要建清关单的规则 3 条');
  equal(pendingCaseSummary(body([exportSide], 1, true)), '1 件包裹 · 1 侧待建 · 要建清关单的规则 1 条 · 还有没列出的，先建完这些再刷新');
});

test('更早受理的没查时，摘要只说没查、指去按包裹号建，不说还有没列出的', () => {
  const summary = pendingCaseSummary(body([exportSide], 1, true, true));
  equal(
    summary,
    '1 件包裹 · 1 侧待建 · 要建清关单的规则 1 条 · 只查了最近受理的一批跨境运单，更早受理的没有再查，那几件若还没建，到「运营决定」签用「建立清关单」按包裹号建',
  );
  equal(summary.includes('还有没列出的'), false);
});

test('空态分开「没登规则」「更早的没查」与「都建了」', () => {
  equal(pendingCaseEmpty(body([], 0)).title, '还没有登记要建清关单的规则');
  equal(pendingCaseEmpty(body([], 2)).title, '没有待建的清关单');
  equal(pendingCaseEmpty(body([], 2)).description, '已受理的跨境运单，凡登了要建清关单的那一侧，都已经建了清关单。');
  equal(pendingCaseEmpty(null).title, '没有待建的清关单');

  const unscanned = pendingCaseEmpty(body([], 2, true, true));
  equal(unscanned.title, '最近受理的一批里没有待建的清关单');
  equal(
    unscanned.description,
    '只查了最近受理的一批，其中还没走完、登了要建清关单的那一侧都已经建了；更早受理的没有再查，那几件若还没建，到「运营决定」签用「建立清关单」按包裹号建。',
  );
  equal(unscanned.description.includes('都已经建了清关单。'), false);
});

test('已走完没建过单的那一组：行上写怎么走完的、什么时候，建单按钮带的格不变；摘要与空态都不把它说成待建', () => {
  const ended: PendingCaseParcelBody = { ...exportSide, finalOutcome: 'EFFECTIVE_DELIVERY', finalAt: '2026-12-15T08:00:00Z' };
  const [row] = pendingCaseRows([ended]);
  equal(row.values.finalOutcome, '已签收');
  for (const finalOutcome of ['REGULATORY_DISPOSITION_EXECUTED', 'LABEL_SERVICE_OUTCOME', 'LABEL_SERVICE_FAILURE']) {
    const [other] = pendingCaseRows([{ ...ended, finalOutcome }]);
    equal(other.values.finalOutcome === finalOutcome, false, finalOutcome);
  }
  equal(row.values.finalAt === '', false);
  equal(customsDecisionPrefill(row)['case-establishment']?.parcels, 'SYN-PCL-01');

  equal(endedCaseSummary(body([], 1, false, false, [ended])), '1 侧已走完、没建过清关单');
  equal(endedCaseSummary(body([], 1, false, false, [ended], 9)), '9 侧已走完、没建过清关单 · 这里列最近走完的 1 侧');
  equal(pendingCaseSummary(body([exportSide], 1, false, false, [ended])), '1 件包裹 · 1 侧待建 · 要建清关单的规则 1 条');
  const empty = pendingCaseEmpty(body([], 1, false, false, [ended], 9));
  equal(empty.title, '没有待建的清关单');
  equal(empty.description.includes('另有 9 侧已经走完'), true);

  // 只扫了最近一批时，走完的那几侧照样要说到，两处都不把它们说成全部。
  equal(pendingCaseEmpty(body([], 1, true, true, [ended], 9)).description.includes('另有 9 侧已经走完'), true);
  equal(endedCaseSummary(body([], 1, true, true, [ended], 1)), '最近受理的一批里，1 侧已走完、没建过清关单');
});
