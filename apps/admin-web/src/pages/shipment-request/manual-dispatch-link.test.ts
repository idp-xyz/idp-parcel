import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { entryLinkOf } from '../../templates/entry-link';
import type { InitialRouteRecord, PlannedLegRecord } from '../network/api';
import { deliveryPlaceReferenceWords, manualDispatchGuideOf, manualDispatchTaskHash, manualDispatchTaskPrefillOf } from './manual-dispatch-link';

function leg(reference: string, earliest: string, latest: string): PlannedLegRecord {
  return { reference, kind: 'LINEHAUL', from: 'A', to: 'B', responsible: 'SYN-CARRIER-01', earliest, latest, windowBasis: 'PLAN' };
}

function route(parcelId: string, recordedAt: string, legs: PlannedLegRecord[] | undefined): InitialRouteRecord {
  return {
    customerAccountId: 'SYN-CUST-01',
    shipmentRequestId: 'SYN-REQ-1',
    acceptanceBaseline: 'baseline',
    declaredParcelId: parcelId,
    servicePurpose: 'STANDARD',
    conclusion: legs ? 'ROUTE_FORMED' : 'NO_CURRENT_ROUTE',
    ...(legs ? { planVersion: 'v1', legs } : {}),
    recordedAt,
  };
}

const place = 'DPR-1:SYN-TENANT-01/SYN-REQ-1/DELIVERY_PLACE/baseline';

test('手工建派送任务：货是还在走的各件，地点与交付条件取接受时固定的引用，窗口取各件最后一段里最早的起与最晚的止', () => {
  const routes = [
    route('SYN-P1', '2026-12-01T00:00:00Z', [leg('L1', '2026-12-02T00:00:00Z', '2026-12-02T06:00:00Z'), leg('L2', '2026-12-03T08:00:00Z', '2026-12-03T12:00:00Z')]),
    route('SYN-P2', '2026-12-01T00:00:00Z', [leg('L3', '2026-12-03T10:00:00+08:00', '2026-12-03T21:00:00+08:00')]),
  ];
  const prefill = manualDispatchTaskPrefillOf({ deliveryPlace: place, commercialResolution: 'CLO-1', liveParcelIds: ['SYN-P1', 'SYN-P2'], routes });
  deepEqual(prefill, {
    values: {
      kind: 'DELIVERY',
      objects: ['SYN-P1', 'SYN-P2'],
      place,
      windowFrom: '2026-12-03T10:00:00+08:00',
      windowTo: '2026-12-03T21:00:00+08:00',
      conditions: 'CLO-1',
    },
    gaps: [],
  });
  const link = entryLinkOf(manualDispatchTaskHash(prefill));
  equal(link?.targetId, 'dispatch-task');
  deepEqual(link?.values.objects, ['SYN-P1', 'SYN-P2']);
  equal(link?.values.task, undefined, '任务标识由那一口自己起');
  equal(manualDispatchTaskHash(prefill).startsWith('#/transport-fulfillment-review?'), true);
  match(manualDispatchGuideOf(prefill, place), /2 件货、收件地点（接受时那一版）、路线最后一段的派送窗口、受理时固定的商业解析/);
});

test('有一件没有成计划的路线就整格不带窗口；地点与商业解析不在场也照实留空，各说一句', () => {
  const routes = [route('SYN-P1', '2026-12-01T00:00:00Z', [leg('L1', '2026-12-02T00:00:00Z', '2026-12-02T06:00:00Z')]), route('SYN-P2', '2026-12-01T00:00:00Z', undefined)];
  const prefill = manualDispatchTaskPrefillOf({ liveParcelIds: ['SYN-P1', 'SYN-P2'], routes });
  equal(prefill.values.windowFrom, '');
  equal(prefill.values.windowTo, '');
  equal(prefill.values.place, '');
  equal(prefill.values.conditions, '');
  equal(prefill.gaps.length, 3);
  equal(manualDispatchTaskPrefillOf({ liveParcelIds: ['SYN-P1'], routes: null }).values.windowFrom, '', '路线没读回不猜');
  const link = entryLinkOf(manualDispatchTaskHash(prefill));
  deepEqual(Object.keys(link?.values ?? {}).sort(), ['kind', 'objects'], '空格不写进地址');
});

test('收件地点引用的说法：接受时那一版、修订版本、指名包裹；认不出的串不说', () => {
  equal(deliveryPlaceReferenceWords(place), '收件地点（接受时那一版）');
  equal(deliveryPlaceReferenceWords('DPR-1:T/R/DELIVERY_PLACE/version;REV%2F2'), '收件地点（修订版本 REV/2）');
  equal(deliveryPlaceReferenceWords('DPR-1:T/R/DELIVERY_PLACE;DPCL-77/baseline'), '包裹 77 的收件地点（接受时那一版）');
  equal(deliveryPlaceReferenceWords('DPR-2:T/R/DELIVERY_PLACE/baseline'), undefined);
  equal(deliveryPlaceReferenceWords('DPR-1:T/R/baseline'), undefined);
});
