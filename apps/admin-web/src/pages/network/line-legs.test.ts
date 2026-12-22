import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { cardBindsZoneCatalogue, legZoneRequestOf, legZoneText, lineLegsOf, legTitle, planOfReference } from './line-legs';
import type { NetworkVersionRecord } from './api';

const line: NetworkVersionRecord = {
  code: 'SYN-LINE-1',
  version: 2,
  segments: ['SYN-CONN-A-B', 'SYN-CONN-B-C', 'SYN-CONN-C-D'],
  costBases: [
    { segmentIndex: 0, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-PLAN-1/v1' },
    { segmentIndex: 1, kind: 'INTERNAL_POLICY', reference: 'SYN-POLICY-1/v2' },
  ],
  legPricingZones: [{ segmentIndex: 0, zone: 'SYN-ZONE-A', basis: 'SYN-BASIS-1' }],
};

const unbound = new Map([['SYN-POLICY-1/v2', false]]);

test('段链各段逐段列出：登过、要登、没挂成本；空的交付段不列；段名按页面给的连接写法', () => {
  const legs = lineLegsOf(line, unbound);
  deepEqual(
    legs.map((leg) => [leg.index, leg.connection, leg.state]),
    [
      [0, 'SYN-CONN-A-B', 'registered'],
      [1, 'SYN-CONN-B-C', 'needs-zone'],
      [2, 'SYN-CONN-C-D', 'no-cost'],
    ],
  );
  equal(legTitle(legs[1]), '第 2 段 · SYN-CONN-B-C');
  equal(legTitle(legs[1], (code) => (code === 'SYN-CONN-B-C' ? '乙站 → 丙站' : code)), '第 2 段 · 乙站 → 丙站');
  match(legZoneText(legs[0]), /SYN-ZONE-A/);
  match(legZoneText(legs[1]), /^要登区域/);
  match(legZoneText(legs[2]), /登一个新的线路版本/);
});

test('要不要登区域由这一段的价卡定：绑了分区目录不用登，卡还在读、读不回各说各的', () => {
  const state = (bindings: Map<string, boolean | null>) => lineLegsOf(line, bindings)[1].state;
  equal(state(new Map([['SYN-POLICY-1/v2', true]])), 'by-catalogue');
  equal(state(new Map()), 'checking');
  equal(state(new Map([['SYN-POLICY-1/v2', null]])), 'unknown');
  match(legZoneText(lineLegsOf(line, new Map([['SYN-POLICY-1/v2', true]]))[1]), /^不用登区域/);
  equal(cardBindsZoneCatalogue({ referenceCatalogues: [{ kind: 'REMOTE_TIER' }, { kind: 'ZONE', catalogueId: 'SYN-ZONES' }] }), true);
  equal(cardBindsZoneCatalogue({ referenceCatalogues: [{ kind: 'REMOTE_TIER' }] }), false);
  equal(cardBindsZoneCatalogue({}), false);
  deepEqual(planOfReference('SYN-PLAN/A/v2'), { planId: 'SYN-PLAN/A', planVersion: 'v2' });
  equal(planOfReference('SYN-PLAN'), null);
});

test('交付段挂了成本才列；只派送的线路总列它那一段', () => {
  const withDelivery = lineLegsOf({ ...line, costBases: [...(line.costBases ?? []), { segmentIndex: 3, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-PLAN-2/v1' }] });
  equal(withDelivery.length, 4);
  equal(withDelivery[3].delivery, true);
  equal(legTitle(withDelivery[3]), '第 4 段 · 末端派送（交付段）');

  const soleNode = lineLegsOf({ code: 'SYN-LINE-LM', version: 1, segments: [], soleNode: 'SYN-NODE-LM', costBases: [], legPricingZones: [] });
  deepEqual(soleNode.map((leg) => [leg.index, leg.delivery, leg.state]), [[0, true, 'no-cost']]);
});

test('登记请求只收可登的段，区域与依据去首尾空白；空白的段这次不登；不用登的段不收', () => {
  const legs = lineLegsOf(line, unbound);
  const result = legZoneRequestOf(line, legs, { zones: { 0: 'SYN-ZONE-X', 1: ' SYN-ZONE-B ', 2: 'SYN-ZONE-C' }, basis: ' SYN-BASIS-2 ' });
  deepEqual(result, {
    kind: 'ready',
    count: 1,
    request: { line_code: 'SYN-LINE-1', version: 2, zones: [{ segment_index: 1, zone: 'SYN-ZONE-B', basis: 'SYN-BASIS-2' }] },
  });
  const bound = lineLegsOf(line, new Map([['SYN-POLICY-1/v2', true]]));
  deepEqual(legZoneRequestOf(line, bound, { zones: { 1: 'SYN-ZONE-B' }, basis: 'SYN-BASIS-2' }), { kind: 'incomplete', reason: '至少给一段填区域' });
});

test('一段都没填、或没填依据，不发请求并说缺哪样', () => {
  const legs = lineLegsOf(line, unbound);
  deepEqual(legZoneRequestOf(line, legs, { zones: { 1: '  ' }, basis: 'SYN-BASIS-2' }), { kind: 'incomplete', reason: '至少给一段填区域' });
  const noBasis = legZoneRequestOf(line, legs, { zones: { 1: 'SYN-ZONE-B' }, basis: ' ' });
  equal(noBasis.kind, 'incomplete');
});
