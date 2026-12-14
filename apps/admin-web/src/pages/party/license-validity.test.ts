import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { localDateOf, validityNote, validityReminders, validityStateOf } from './license-validity';

test('没标有效期是长期有效；标了读不成日历日的不猜', () => {
  deepEqual(validityStateOf(undefined, '2026-12-14'), { kind: 'open' });
  deepEqual(validityStateOf(' ', '2026-12-14'), { kind: 'open' });
  deepEqual(validityStateOf('2027-02-30', '2026-12-14'), { kind: 'unreadable' });
  deepEqual(validityStateOf('明年', '2026-12-14'), { kind: 'unreadable' });
});

test('到期日当天仍有效，次日起算过期；六十天以内算快到期', () => {
  deepEqual(validityStateOf('2026-12-14', '2026-12-14'), { kind: 'soon', days: 0 });
  deepEqual(validityStateOf('2026-12-13', '2026-12-14'), { kind: 'expired', days: 1 });
  deepEqual(validityStateOf('2027-02-12', '2026-12-14'), { kind: 'soon', days: 60 });
  deepEqual(validityStateOf('2027-02-13', '2026-12-14'), { kind: 'valid', days: 61 });
  // 跨闰日照算。
  deepEqual(validityStateOf('2028-03-01', '2028-02-28'), { kind: 'soon', days: 2 });
});

test('只有快到期与已过期有话说', () => {
  equal(validityNote({ kind: 'open' }), null);
  equal(validityNote({ kind: 'valid', days: 200 }), null);
  equal(validityNote({ kind: 'soon', days: 0 }), '今天到期');
  equal(validityNote({ kind: 'soon', days: 12 }), '还有 12 天到期');
  equal(validityNote({ kind: 'expired', days: 3 }), '已过期 3 天');
});

test('提醒只挑快到期与已过期的：过期久的在前，其次按到期先后', () => {
  const rows = [
    { number: 'SYN-A', validUntil: '2027-01-10' },
    { number: 'SYN-B' },
    { number: 'SYN-C', validUntil: '2026-12-01' },
    { number: 'SYN-D', validUntil: '2028-01-01' },
    { number: 'SYN-E', validUntil: '2026-11-01' },
    { number: 'SYN-F', validUntil: '2026-12-20' },
  ];
  deepEqual(validityReminders(rows, '2026-12-14').map((item) => item.row.number), ['SYN-E', 'SYN-C', 'SYN-F', 'SYN-A']);
});

test('今天取本机时区的日历日', () => {
  equal(localDateOf(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  equal(localDateOf(new Date(2026, 11, 14, 0, 0)), '2026-12-14');
});
