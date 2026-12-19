import {
  nextLocalDay,
  effectiveTime,
  nextBoundary,
  pendingVersions,
  previewEligible,
  reasonText,
  sequenceWarning,
  zoneAt,
} from './planning';
import { test } from 'node:test';
import { equal, deepEqual } from 'node:assert/strict';
import { timeZoneHistoryOf, ruleHistoryOf, usageViewOf } from './rows';
import type { DocumentTypeRecord, DocumentNumberingReadBody } from './api';
const at = '2026-12-02T00:00:00Z';
const version = {
  effectiveFrom: '2026-12-03T00:00:00Z',
  registeredBy: 'SYN-A',
  registeredAt: at,
  timeZone: 'Asia/Shanghai',
  template: 'SYN-{seq:6}',
  withdrawal: { at, by: 'SYN-A', reason: '调整' },
};
const record: DocumentTypeRecord = {
  documentType: 'SHIPMENT',
  versions: [version],
  template: 'P{seq:6}',
  defaultTemplate: 'P{seq:6}',
  source: 'PRODUCT_DEFAULT',
  resetPeriod: 'CONTINUOUS',
  dateTimeZone: { source: 'TENANT_NUMBERING_TIME_ZONE', numberingTimeZoneStatus: 'NOT_CONFIGURED' },
};
test('撤回记录既不会排期也不会占用生效中的位置', () => {
  for (const instant of [at, '2027-01-01T00:00:00Z']) {
    equal(timeZoneHistoryOf([version], instant)[0].standing, 'WITHDRAWN');
    deepEqual(
      ruleHistoryOf(record, instant).map((v) => v.standing),
      ['WITHDRAWN', 'IN_FORCE'],
    );
  }
});
test('最近二十条不能代替完整号段，不能把未见本期用量误报成没出号', () => {
  const usage = Array.from({ length: 20 }, (_, i) => ({ period: '202611', lastSequence: i + 1, series: [], lastIssuedAt: at }));
  equal(usageViewOf({ ...record, currentPeriod: '202612', usage }).short, '查看完整号段');
});

test('未来时区按生效顺序计算，撤回后不参与，过去时间不能冒充立即生效', () => {
  const upcoming = { ...version, timeZone: 'America/New_York', withdrawal: undefined };
  const versions = [version, upcoming];
  equal(pendingVersions(versions, at).length, 1);
  equal(zoneAt({ numberingTimeZoneVersions: versions } as unknown as DocumentNumberingReadBody, version.effectiveFrom), 'America/New_York');
  equal(nextBoundary('2026-12-31T16:30:00Z', 'Asia/Shanghai', 'year'), '2028-01-01T00:00');
  equal(nextBoundary('2026-12-31T16:30:00Z', 'America/New_York', 'month'), '2027-01-01T00:00');
  equal(effectiveTime(null, 'Asia/Shanghai', at).error, '');
  equal(!!effectiveTime('2026-11-01T10:00', 'Asia/Shanghai', at).error, true);
});
test('预览缺失、未配置时区、模拟预览、重叠未确认均不可提交', () => {
  const sample = {
    outcome: 'PREVIEW_RENDERED' as const,
    sample: 'SYN',
    timeZone: 'Asia/Shanghai',
    at,
    resetPeriod: 'DAILY',
    overlaps: [{ source: 'PRODUCT_DEFAULT' as const, template: 'P{seq:6}' }],
  };
  equal(previewEligible(undefined, true), false);
  equal(previewEligible({ outcome: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED', resetPeriod: 'DAILY' }, true), false);
  equal(previewEligible(sample, true), false);
  equal(previewEligible({ ...sample, review: 'SYN' }, false), false);
  equal(previewEligible({ ...sample, review: 'SYN' }, true), true);
  equal(reasonText('其他', '  '), '');
  equal(reasonText('编号规则纠正', ' SYN-1 '), '编号规则纠正 · SYN-1');
  equal(sequenceWarning('P{seq:6}', 999999), '');
  equal(!!sequenceWarning('P{seq:6}', 1000000), true);
});

test('指定时间遇到跳时或两次出现的钟点，不能默默挪到别的时刻', () => {
  equal(effectiveTime('2027-03-14T02:30', 'America/New_York', at).instant, undefined);
  equal(effectiveTime('2027-03-14T00:00', 'America/Havana', at).instant, undefined);
  equal(effectiveTime('2027-11-07T01:30', 'America/New_York', at).instant, undefined);
  equal(effectiveTime('2027-03-14T03:30', 'America/New_York', at).instant, '2027-03-14T07:30:00Z');
});

test('午夜跳时时按新日历的第一个有效时刻刷新', () => {
  equal(new Date(nextLocalDay('2027-03-14T04:45:00Z', 'America/Havana')).toISOString(), '2027-03-14T05:00:00.000Z');
  equal(new Date(nextLocalDay('2026-12-31T15:59:59Z', 'Asia/Shanghai')).toISOString(), '2026-12-31T16:00:00.000Z');
});

test('同一天更换分段方式后，不在旧号段上推算下一流水', () => {
  const old = usageViewOf({
    ...record,
    template: 'SYN-{owner}{yyyy}{mm}{dd}{seq:6}',
    currentPeriod: '20261202',
    usage: [{ period: '20261202', series: [], lastSequence: 102, lastIssuedAt: at }],
  });
  equal(old.rows[0].nextSequence, undefined);
});
