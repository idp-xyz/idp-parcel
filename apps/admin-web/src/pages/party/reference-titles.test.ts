import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import type { ReferenceConfigurationListResponseBody } from './api';
import { deliveryMethodDirectory, latestReferenceOptionsIn, referenceTitlesOf } from './reference-titles';

const record = (key: string, version: number, title: string, directory = deliveryMethodDirectory) => ({
  citation: `REFCFG-1:${directory}${key}@${version}`,
  identifier: `${directory}${key}`,
  version,
  title,
});

const body: ReferenceConfigurationListResponseBody = {
  outcome: 'REFERENCE_CONFIGURATIONS_LISTED',
  references: [
    record('IN-PERSON', 1, '当面交付'),
    record('PARCEL-LOCKER', 1, '放入智能柜'),
    record('PARCEL-LOCKER', 2, '放入智能柜或快递柜'),
    record('submission-receipt', 1, '提交接收', 'parcel-shipment/as-of-semantics/'),
  ],
};

test('候选只列这一格目录里每份最新的一版，标签是标题', () => {
  deepEqual(latestReferenceOptionsIn(body, deliveryMethodDirectory), [
    { value: 'REFCFG-1:party-commercial/delivery-methods/IN-PERSON@1', label: '当面交付' },
    { value: 'REFCFG-1:party-commercial/delivery-methods/PARCEL-LOCKER@2', label: '放入智能柜或快递柜' },
  ]);
});

test('已经被引用的旧版照样认得名称；租户自己写的不在表里', () => {
  const titles = referenceTitlesOf(body);
  equal(titles.get('REFCFG-1:party-commercial/delivery-methods/PARCEL-LOCKER@1'), '放入智能柜');
  equal(titles.get('SYN-METHOD-LOCKER'), undefined);
});
