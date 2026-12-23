import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { PricingEvaluationContent } from './api';
import { estimateCardsOf, estimateParcelOf } from './estimate-address';
import { evaluationConditions, repairOf, tryHash, weightText, zoneTrouble } from './evaluation-records';

const look = { side: 'BOTH', open: false } as const;

// Covers: 运单号认成了包裹就按那几件点名要；没认到、认到的太多，按字面去对；两边与「还没算成」各是一维筛选。
test('检索词怎么问', () => {
  deepEqual(evaluationConditions({ term: '', parcels: null }, look), { filters: { subject: [], direction: [], open: [] } });
  deepEqual(evaluationConditions({ term: 'SYN-DOC-1', parcels: ['SYN-P1', 'SYN-P2'] }, { side: 'BUY', open: true }), { filters: { subject: ['SYN-P1', 'SYN-P2'], direction: ['BUY'], open: ['true'] } });
  // 整票收的那一笔记在运单上，搜运单号时一起要。
  deepEqual(evaluationConditions({ term: 'SYN-DOC-1', parcels: ['SYN-P1'], shipments: ['SYN-SR-1'] }, look).filters!.subject, ['SYN-P1', 'SYN-SR-1']);
  equal(evaluationConditions({ term: 'SYN-EVAL-1', parcels: null }, look).q, 'SYN-EVAL-1');
  equal(evaluationConditions({ term: 'SYN-DOC-1', parcels: Array.from({ length: 201 }, (_, i) => `SYN-P${i}`) }, look).q, 'SYN-DOC-1');
});

// Covers: 重量说明是申报的还是实测的；没声明来源的不说。
test('重量按哪一种', () => {
  equal(weightText({ weight: { value: '1.2', unit: 'KG' }, weightSource: 'declared-measurement' }), '1.2 千克（申报）');
  equal(weightText({ weight: { value: '1.23', unit: 'KG' }, weightSource: 'actual-measurement' }), '1.23 千克（实测）');
  equal(weightText({ weight: { value: '2', unit: 'LB' } }), '2 磅');
});

// Covers: 缺汇率去登汇率，查不到分区去看分区表（没带邮编的去看运单），缺尺寸去看运单（认不出运单就不给），价卡的毛病去看价卡；规则本就不收、要找管理员的不给去处。
test('没算成去哪儿补', () => {
  equal(repairOf('EXCHANGE_RATE_UNRESOLVED', 'SYN-P', undefined)?.href, '#/reference-series');
  equal(repairOf('ZONE_UNRESOLVED', 'SYN-P', undefined, { postalRoute: { origin: '', destination: '90001' } })?.label, '看分区表');
  equal(repairOf('ZONE_UNRESOLVED', 'SYN-P', 'SYN-SR-1', {})?.label, '看运单');
  equal(zoneTrouble('ZONE_UNRESOLVED', { postalRoute: { origin: '', destination: '90001' } }), '');
  equal(zoneTrouble('ZONE_UNRESOLVED', {}), '没有收件邮编，查不到分区');
  // 一袋几件各有各的邮编，不是没带邮编。
  equal(repairOf('ZONE_UNRESOLVED', 'SYN-P', undefined, { memberRoutes: [{ origin: '', destination: '90001' }, { origin: '', destination: '10001' }] })?.label, '看分区表');
  equal(repairOf('DIMENSIONS_REQUIRED', 'SYN-P', undefined), null);
  equal(repairOf('DIMENSIONS_REQUIRED', 'SYN-P', 'SYN-SR-1')?.href, '#/shipment-request-inquiry/SYN-SR-1');
  equal(repairOf('RATE_NOT_FOUND', 'SYN-P', undefined)?.href, '#/price-card-catalog?q=SYN-P');
  equal(repairOf('EXCLUDED_BY_RATE_CARD', 'SYN-P', 'SYN-SR-1'), null);
  equal(repairOf('CALCULATION_FAILED', 'SYN-P', 'SYN-SR-1'), null);
});

// Covers: 带去试算的是那一笔的包裹、价卡和计价时间；照邮编查出来的分区不带，直接给的带；几件合着算的、不是货的不给。
test('拿这一笔去试算', () => {
  const record = {
    subject: { kind: 'ACCEPTED_PACKAGE', id: 'SYN-P1' },
    plan: { id: 'SYN-PLAN', version: 'v2' },
    basisAt: '2026-12-01T00:00:00Z',
    weight: { value: '1.2', unit: 'KG' },
    input: { sides: ['25', '18', '10'], lengthUnit: 'CM', postalRoute: { origin: '518000', destination: '90001' }, zone: 'Z2', zoneTable: { id: 'SYN-ZONE', version: 'v1' }, addressNature: 'RESIDENTIAL' },
  } as unknown as PricingEvaluationContent;
  const hash = tryHash(record)!;
  deepEqual(estimateCardsOf(hash), ['SYN-PLAN@v2']);
  const parcel = estimateParcelOf(hash)!;
  deepEqual([parcel.weightValue, parcel.length, parcel.destination, parcel.zone, parcel.addressNature, parcel.basisAt], ['1.2', '25', '90001', '', 'RESIDENTIAL', '2026-12-01T00:00:00Z']);
  equal(estimateParcelOf(tryHash({ ...record, input: { zone: 'Z9' } })!)!.zone, 'Z9');
  equal(tryHash({ ...record, input: { ...record.input, pieces: ['SYN-P1', 'SYN-P2'] } }), null);
  equal(tryHash({ ...record, subject: { kind: 'TRANSPORT_CHARGE_OCCURRENCE', id: 'SYN-T1' } }), null);
  const bag = { ...record, subject: { kind: 'CONSOLIDATION_UNIT', id: 'SYN-BAG' } };
  ok(tryHash(bag));
  // 一袋几件邮编不同：都在同一区的拿其中一条去算，不在同一区的一个邮编代表不了整袋。
  const memberRoutes = [{ origin: '200000', destination: '018989' }, { origin: '200120', destination: '018990' }];
  equal(estimateParcelOf(tryHash({ ...bag, input: { memberRoutes, zone: 'Z1', zoneTable: { id: 'SYN-ZONE', version: 'v1' } } })!)!.destination, '018989');
  equal(tryHash({ ...bag, input: { memberRoutes } }), null);
  // 试算页的时间格不收小数秒。
  equal(estimateParcelOf(tryHash({ ...record, basisAt: '2026-12-01T00:00:00.123456Z' })!)!.basisAt, '2026-12-01T00:00:00Z');
});
