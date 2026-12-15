import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ProductChannelMappingRecord } from './api';
import {
  predecessorFormOf,
  predecessorNameOf,
  productChannelMappingsHash,
  serviceProductFormAbsentText,
  serviceProductFormHashFor,
  successionWarnings,
} from './service-product-succession';
import { serviceProductFormTargetOf } from './service-products-address';
import { serviceProductFormAbsentNote } from './service-product-readiness';

const v1 = { objectId: 'SYN-PROD-CN-SG', version: 'v1', scope: 'SYN-SCOPE-01', effectiveStartsAt: '2026-11-01T00:00:00Z', form: 'NETWORK_SERVICE' };
const v2 = { objectId: 'SYN-PROD-CN-SG', version: 'v2', scope: 'SYN-SCOPE-01', effectiveStartsAt: '2026-12-11T03:50:00Z' };
const now = new Date('2026-12-10T00:00:00Z');

const mapping = (version: string, extra: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord => ({
  tenantId: 'SYN-TENANT-01',
  mappingId: `SYN-MAP-${version}`,
  revision: 1,
  productObjectId: 'SYN-PROD-CN-SG',
  productVersionLabel: version,
  channels: ['SYN-CHANNEL-01'],
  basis: 'SYN-BASIS',
  effectiveStartsAt: '2026-11-01T00:00:00Z',
  registeredAt: '2026-11-01T00:00:00Z',
  ...extra,
});

test('没登形态的一版点名同一产品前面最近一版登过的形态；自己登了、前面没有登过的都不找', () => {
  const v0 = { ...v1, version: 'v0', effectiveStartsAt: '2026-10-01T00:00:00Z', form: 'LABEL_CHANNEL_SERVICE' };
  deepEqual(predecessorFormOf(v2, [v0, v1, v2]), { version: 'v1', form: 'NETWORK_SERVICE' });
  equal(predecessorFormOf(v1, [v0, v1, v2]), null, '自己登了形态不找');
  equal(predecessorFormOf(v2, [{ ...v1, form: undefined }, v2]), null, '前面一版也没登');
  equal(predecessorFormOf(v2, [{ ...v1, scope: 'SYN-SCOPE-02' }, v2]), null, '另一范围不是同一产品');
  equal(serviceProductFormAbsentText({ version: 'v1', form: 'NETWORK_SERVICE' }), '上一版 v1 是网络服务产品；这一版还没登，还不能按网络服务或面单渠道被选中。');
  equal(serviceProductFormAbsentText(null), serviceProductFormAbsentNote);
});

test('没名称的一版点名同一产品前面最近一版的名称；自己有名称、前面都没登过的不找', () => {
  const named = { ...v1, displayName: 'SYN 中新快递' };
  deepEqual(predecessorNameOf(v2, [{ ...named, version: 'v0', effectiveStartsAt: '2026-10-01T00:00:00Z', displayName: 'SYN 旧名' }, named, v2]), {
    version: 'v1',
    name: 'SYN 中新快递',
  });
  equal(predecessorNameOf({ ...v2, displayName: 'SYN 新名' }, [named, v2]), null);
  equal(predecessorNameOf(v2, [v1, v2]), null);
});

test('去登记的地址带上照哪一版预填；没有上一版的形态不带', () => {
  const target = serviceProductFormTargetOf(serviceProductFormHashFor('#/service-products', v2, { version: 'v1', form: 'NETWORK_SERVICE' }));
  deepEqual(target, { productId: 'SYN-PROD-CN-SG', version: 'v2', scope: 'SYN-SCOPE-01', prefill: { form: 'NETWORK_SERVICE', from: 'v1' } });
  deepEqual(serviceProductFormTargetOf(serviceProductFormHashFor('#/service-products', v2, null)), {
    productId: 'SYN-PROD-CN-SG',
    version: 'v2',
    scope: 'SYN-SCOPE-01',
  });
});

test('收尾时后继没登形态：说清截止点之后不能再按网络服务被选中，并给去登记的入口（照旧版预填）', () => {
  const warnings = successionWarnings({ old: v1, successor: v2, mode: 'cut', mappings: [], now });
  equal(warnings.length, 1);
  equal(warnings[0].key, 'form');
  match(warnings[0].text, /^v2 还没登服务形态（v1 是网络服务产品）：截止点 .+ 之后，这个产品不能再按网络服务产品被选中。$/);
  deepEqual(serviceProductFormTargetOf(warnings[0].action?.hash ?? '')?.prefill, { form: 'NETWORK_SERVICE', from: 'v1' });
});

test('后继登了别的形态也提醒，但不给登记入口：形态登了不能换', () => {
  const [warning] = successionWarnings({ old: v1, successor: { ...v2, form: 'LABEL_CHANNEL_SERVICE' }, mode: 'retirement', mappings: [], now });
  match(warning.text, /v2 登的是面单渠道服务，v1 是网络服务产品：退役之后，这个产品不能再按网络服务产品被选中/);
  equal(warning.action, undefined);
  deepEqual(successionWarnings({ old: v1, successor: { ...v2, form: 'NETWORK_SERVICE' }, mode: 'cut', mappings: [], now }), []);
  deepEqual(successionWarnings({ old: { ...v1, form: undefined }, successor: v2, mode: 'cut', mappings: [], now }), [], '旧版也没登形态，没有可丢的');
});

test('旧版此刻有生效的渠道设置、后继接手那一刻没有：提醒并指去产品渠道设置；后继接得上不提醒；读不到如实说没核', () => {
  const labelOld = { ...v1, form: 'LABEL_CHANNEL_SERVICE' };
  const labelNew = { ...v2, form: 'LABEL_CHANNEL_SERVICE' };
  const [warning] = successionWarnings({ old: labelOld, successor: labelNew, mode: 'cut', mappings: [mapping('v1')], now });
  equal(warning.key, 'channels');
  match(warning.text, /v1 此刻有 1 份生效的产品渠道设置，v2 在 .+ 接手时一份都没有：截止点 .+ 之后，这个产品选不出渠道，面单出不来。/);
  equal(warning.action?.hash, productChannelMappingsHash);
  deepEqual(
    successionWarnings({ old: labelOld, successor: labelNew, mode: 'cut', mappings: [mapping('v1'), mapping('v2', { effectiveStartsAt: v2.effectiveStartsAt })], now }),
    [],
  );
  // 后继的设置还没到接手那一刻才起效，照样接不上；旧版的设置已被新修订截止的不算此刻生效。
  equal(
    successionWarnings({ old: labelOld, successor: labelNew, mode: 'cut', mappings: [mapping('v1'), mapping('v2', { effectiveStartsAt: '2026-12-20T00:00:00Z' })], now }).length,
    1,
  );
  deepEqual(
    successionWarnings({
      old: labelOld,
      successor: labelNew,
      mode: 'cut',
      mappings: [mapping('v1'), mapping('v1', { revision: 2, effectiveEndsAt: '2026-12-01T00:00:00Z' })],
      now,
    }),
    [],
  );
  deepEqual(
    successionWarnings({ old: labelOld, successor: labelNew, mode: 'cut', mappings: null, now }).map((item) => item.key),
    ['channels-unread'],
  );
});
