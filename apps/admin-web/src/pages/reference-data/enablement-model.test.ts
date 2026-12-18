import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { currentEnablement } from './enablement';
import type { EnablementRecord } from './api';
import { parseCodes, pendingChange, splitReason, changeSource, reconcile } from './enablement-model';

test('粘贴批量代码按国家去重，不做子串匹配，不丢未知项', () => {
  deepEqual(
    parseCodes('cn，SGP\nCHN;SG XX 123', [
      { code: 'CN', alpha3: 'CHN' },
      { code: 'SG', alpha3: 'SGP' },
    ]),
    { codes: ['CN', 'SG'], duplicates: ['CHN', 'SG'], invalid: ['XX', '123'] },
  );
});

const revision = {
  revision: 1,
  status: 'ENABLED' as const,
  effectiveFrom: '2030-01-02T00:00:00Z',
  recordedAt: '2030-01-01T00:00:00Z',
  registeredBy: 'user',
  source: '系统初始化',
};
const next: EnablementRecord = { code: 'CN', latestRevision: 1, standing: 'NOT_CONFIGURED', history: [revision] };
test('按服务端时点区分未来计划和已经生效，边界相等已生效', () => {
  equal(pendingChange(next, revision.recordedAt), revision);
  equal(pendingChange(next, revision.effectiveFrom), undefined);
});
test('原因、补充说明和早期自由文本均能读回', () => {
  deepEqual(splitReason(changeSource('系统初始化', ' 申请 · 123 ')), { reason: '系统初始化', note: '申请 · 123' });
  deepEqual(splitReason('历史单据 · 示例'), { note: '历史单据 · 示例' });
});
test('丢失答复先核验，成功不重发，原修订没变才可重试，冲突和未来生效需人工确认', () => {
  const intent = { code: 'CN', revision: 1, status: 'ENABLED' as const, source: '系统初始化' };
  equal(reconcile(intent, undefined, 'user'), 'retry');
  equal(reconcile(intent, { ...next, standing: 'ENABLED' }, 'another'), 'conflict');
  equal(reconcile(intent, next, 'user'), 'conflict');
  equal(reconcile(intent, { ...next, standing: 'ENABLED' }, 'user'), 'conflict');
  const immediate = { ...revision, effectiveFrom: revision.recordedAt };
  equal(reconcile(intent, { ...next, standing: 'ENABLED', history: [immediate] }, 'user'), 'done');
  equal(reconcile(intent, { ...next, standing: 'ENABLED', latestRevision: 2 }, 'user'), 'conflict');
  equal(reconcile({ ...intent, source: '其他' }, { ...next, standing: 'ENABLED' }, 'user'), 'conflict');
});

test('同毫秒内的定时变更不能提前当作生效，读回仍以服务器时刻为准', () => {
  const before = { ...revision, effectiveFrom: '2030-01-01T00:00:00.1231Z' };
  const after = { ...revision, revision: 2, effectiveFrom: '2030-01-01T00:00:00.1239Z' };
  const record = { ...next, latestRevision: 2, history: [after, before] };
  equal(pendingChange(record, before.effectiveFrom), after);
  equal(currentEnablement(record, before.effectiveFrom), before);
  equal(currentEnablement(record, after.effectiveFrom), after);
  equal(pendingChange(record, after.effectiveFrom), undefined);
});
