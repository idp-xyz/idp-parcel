import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { instantFromWallTime, instantNowText, instantWallTime } from './instant-input';

// Covers: 时刻一格存的是带时区的写法、人看到的是显示时区的墙钟，两头往返回到同一秒；空的与解析不了的显示为未填。
test('时刻在存的写法与墙钟之间往返', () => {
  equal(instantWallTime('2026-12-10T08:00:00Z', 'Asia/Shanghai'), '2026-12-10T16:00:00');
  equal(instantFromWallTime('2026-12-10T16:00:00', 'Asia/Shanghai'), '2026-12-10T08:00:00Z');
  equal(instantFromWallTime('2026-12-10T16:00', 'Asia/Shanghai'), '2026-12-10T08:00:00Z');
  equal(instantWallTime('2026-12-10T16:00:00+08:00', 'UTC'), '2026-12-10T08:00:00');
  equal(instantWallTime('', 'UTC'), '');
  equal(instantWallTime('SYN-NOT-A-TIME', 'UTC'), '');
  equal(instantFromWallTime('', 'UTC'), '');
  equal(instantNowText(new Date('2026-12-10T08:00:00.123Z')), '2026-12-10T08:00:00Z');
});

// Covers: 用键盘敲年份时浏览器逐位交回的半截年份不算填全——「0202 年」换得成时刻，但那是敲到一半的「2027」。
test('半截年份不算一个时刻', () => {
  for (const year of ['0002', '0020', '0202']) equal(instantFromWallTime(`${year}-12-11T08:00:00`, 'Asia/Shanghai'), '');
  equal(instantFromWallTime('2027-12-11T08:00:00', 'Asia/Shanghai'), '2027-12-11T00:00:00Z');
});
