import { test } from 'node:test';
import { equal, notEqual, deepEqual } from 'node:assert/strict';
import { agreementSections, agreementSection, agreementDetailKey, agreementDetailHash, reviewOrigin } from './agreement-detail-view';
import { versionObjectOf } from './version-object-address';
import { hashQueryValue } from '../../templates/address-query';
import { safeViewText } from '../../templates/view-memory';

test('详情页签可从右栏传入独立标签，地址不能注入未定义的页签', () => {
  const record = { objectId: 'SYN / A?#', version: 'v1' };
  for (const section of agreementSections) {
    const hash = agreementDetailHash(record, section);
    deepEqual(versionObjectOf(hash, 'supplier-agreements'), record);
    equal(agreementSection(hashQueryValue(hash, 'section')), section);
  }
  equal(agreementSection(''), undefined);
  equal(agreementSection('edit'), undefined);
});
test('同编号不同版本、不同编号的详情不共用页签或滚动快照', () => {
  const a = { objectId: 'SYN-0001', version: 'v1' };
  const key = agreementDetailKey(a);
  notEqual(key, agreementDetailKey({ ...a, objectId: 'SYN-0002' }));
  notEqual(key, agreementDetailKey({ ...a, version: 'v2' }));
  notEqual(agreementDetailKey({ objectId: 'A/B', version: 'C' }), agreementDetailKey({ objectId: 'A', version: 'B/C' }));
  equal(safeViewText(key + '.files.layout'), true);
});

test('审批稿全屏只允许返回点进来的那一页，断开来源的地址仍按已发布协议处理', () => {
  const item = { objectId: 'SYN-A', version: 'v2' };
  for (const origin of ['supplier-workspace', 'pending-publications'] as const) {
    const hash = agreementDetailHash(item, 'files', origin);
    equal(reviewOrigin(hashQueryValue(hash, 'stage')), origin);
    equal(agreementSection(hashQueryValue(hash, 'section')), 'files');
  }
  equal(reviewOrigin('other'), undefined);
  equal(reviewOrigin(hashQueryValue(agreementDetailHash(item, 'files'), 'stage')), undefined);
});
test('右栏携带指定对比版本打开独立详情，审批稿不接受跨版本对比参数', () => {
  const a = { objectId: 'SYN-1', version: 'v3' };
  equal(hashQueryValue(agreementDetailHash(a, 'history', undefined, 'v1'), 'compare'), 'v1');
  equal(hashQueryValue(agreementDetailHash(a, 'summary', 'pending-publications', 'v2'), 'compare'), '');
});
