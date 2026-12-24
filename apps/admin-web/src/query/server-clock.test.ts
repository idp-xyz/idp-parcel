import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { hearServerClock, serverNow } from './server-clock';

// Covers: 浏览器的钟快了，推出来的此刻照服务端的，而且不晚于它；哪一头的钟拨过了就照新的；没带时刻的答复不算数。
test('服务端的此刻照答复带回来的那一刻推', () => {
  const server = Date.parse('2026-08-05T00:00:10Z');
  const fast = server + 30_000;
  equal(serverNow(fast).getTime(), fast);
  hearServerClock('Wed, 05 Aug 2026 00:00:10 GMT', fast + 700);
  equal(serverNow(fast + 700).getTime(), server);
  hearServerClock('Wed, 05 Aug 2026 00:00:11 GMT', fast + 1_100);
  equal(serverNow(fast + 1_100).getTime(), server + 1_000);
  hearServerClock('Wed, 05 Aug 2026 00:00:11 GMT', fast + 1_900);
  equal(serverNow(fast + 1_900).getTime(), server + 1_800);
  hearServerClock(null, fast);
  hearServerClock('不是时刻', fast);
  equal(serverNow(fast + 1_900).getTime(), server + 1_800);
  hearServerClock('Wed, 05 Aug 2026 00:00:20 GMT', server + 10_000);
  equal(serverNow(server + 10_000).getTime(), server + 10_000);
});
