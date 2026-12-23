import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { configureDisplayTimeZone } from '../moment';
import { nextVersionOf, normalizeMoment } from './series-form';

// Covers: 没写时区的日期与时刻按呈现时区算，写明时区的原样。
test('没写时区的按页面的时区算', () => {
  equal(normalizeMoment(' 2026-08-01 '), '2026-08-01T00:00:00Z');
  configureDisplayTimeZone('Asia/Shanghai');
  try {
    equal(normalizeMoment('2026-08-01'), '2026-07-31T16:00:00Z');
    equal(normalizeMoment('2026-08-01 08:30'), '2026-08-01T00:30:00Z');
    equal(normalizeMoment('2026-08-01T08:00:00-05:00'), '2026-08-01T08:00:00-05:00');
  } finally {
    configureDisplayTimeZone('UTC');
  }
});

// Covers: 版本号只接「字母 + 数字」的写法，占用了的跳过；日期式的不猜。
test('版本号接着往下编，日期式的留空', () => {
  equal(nextVersionOf('v9', ['v9', 'v10']), 'v11');
  equal(nextVersionOf('r007', ['r007']), 'r008');
  equal(nextVersionOf('2026-12', ['2026-12']), '');
});
