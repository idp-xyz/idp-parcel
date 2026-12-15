import { test } from 'node:test';
import { deepEqual, equal, notEqual } from 'node:assert/strict';
import type { ServiceProductListResponseBody } from './api';
import { mergedOptions, objectOptionsOf, referenceConfigurationOptionsIn, serviceProductVersionChoices, versionChoiceKey } from './picker-options';

test('参考配置只列指定目录下的各版，值是引用串', () => {
  const body = {
    outcome: 'REFERENCE_CONFIGURATIONS_LISTED',
    references: [
      { citation: 'REFCFG-1:parcel-shipment/as-of-semantics/syn-receipt@1', identifier: 'parcel-shipment/as-of-semantics/syn-receipt', version: 1, title: '合成接收' },
      { citation: 'REFCFG-1:parcel-shipment/submission-conditions/SYN-A@2', identifier: 'parcel-shipment/submission-conditions/SYN-A', version: 2, title: '合成甲' },
    ],
  };
  deepEqual(referenceConfigurationOptionsIn(body, 'parcel-shipment/submission-conditions/'), [
    { value: 'REFCFG-1:parcel-shipment/submission-conditions/SYN-A@2', label: '合成甲 · 第 2 版' },
  ]);
  deepEqual(referenceConfigurationOptionsIn(body, 'network-routing/network-catalog/'), []);
});

test('一版一行去重成一对象一项，写出各版与在用的那版，按标识排', () => {
  deepEqual(
    objectOptionsOf([
      { objectId: 'SYN-PROD-B', version: 'v1', status: 'RETIRED' },
      { objectId: 'SYN-PROD-A', version: 'v1', status: 'EFFECTIVE' },
      { objectId: 'SYN-PROD-B', version: 'v10', status: 'EFFECTIVE' },
      { objectId: 'SYN-PROD-B', version: 'v2', status: 'RETIRED' },
    ]),
    [
      { value: 'SYN-PROD-A', label: 'SYN-PROD-A · v1 · 在用 v1' },
      { value: 'SYN-PROD-B', label: 'SYN-PROD-B · v10、v2、v1 · 在用 v10' },
    ],
  );
});

test('登过名称的对象把名称写在最前，取最新一版登了的那个', () => {
  deepEqual(
    objectOptionsOf([
      { objectId: 'P', version: 'v1', status: 'RETIRED', displayName: '旧名称' },
      { objectId: 'P', version: 'v2', status: 'RETIRED', displayName: '新名称' },
      { objectId: 'P', version: 'v3', status: 'EFFECTIVE' },
    ]),
    [{ value: 'P', label: '新名称 · P · v3、v2、v1 · 在用 v3' }],
  );
});

test('两本册上同一个标识只留一项，用前一本的说法', () => {
  deepEqual(mergedOptions([{ value: 'LE', label: '公司主体那本' }], [{ value: 'LE', label: '往来单位那本' }, { value: 'CP', label: '客户' }]), [
    { value: 'LE', label: '公司主体那本' },
    { value: 'CP', label: '客户' },
  ]);
});

test('没有在用的版本就不写在用', () => {
  deepEqual(objectOptionsOf([{ objectId: 'C', version: 'v1', status: 'PUBLISHED' }]), [{ value: 'C', label: 'C · v1' }]);
});

test('对象加版本一起选：一版一项，有名称的写名称，状态写中文，新版在上', () => {
  const body = {
    products: [
      { objectId: 'P', version: 'v1', status: 'RETIRED' },
      { objectId: 'P', version: 'v2', status: 'EXPIRED', selectionEndsAt: '2026-06-01T00:00:00Z', displayName: 'SYN 中新快递' },
      { objectId: 'P', version: 'v3', status: 'EFFECTIVE' },
    ],
  } as unknown as ServiceProductListResponseBody;
  deepEqual(serviceProductVersionChoices(body), [
    { objectId: 'P', version: 'v3', label: 'P · v3 · 已生效' },
    { objectId: 'P', version: 'v2', label: 'SYN 中新快递 · P · v2 · 已截止' },
    { objectId: 'P', version: 'v1', label: 'P · v1 · 已退役' },
  ]);
});

test('选单键能区分标识里带分隔符的两项', () => {
  notEqual(versionChoiceKey({ objectId: 'A·B', version: 'v1' }), versionChoiceKey({ objectId: 'A', version: 'B·v1' }));
  equal(versionChoiceKey({ objectId: 'A', version: 'v1' }), versionChoiceKey({ objectId: 'A', version: 'v1' }));
});
