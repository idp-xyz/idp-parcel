import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { readRouteQueue } from './route-queues';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Covers: 各队按等了多久取，头一件就是最久的。
test('四队各读自己那一格', async () => {
  const urls: string[] = [];
  let status = 200;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ outcome: 'PARCEL_ROUTE_STANDINGS_LISTED', standings: [{ judgedAt: '2026-11-01T00:00:00Z', waitingSince: '2026-12-01T00:00:00Z' }, { judgedAt: '2026-11-01T00:00:00Z', waitingSince: '2026-12-03T00:00:00Z' }], page: { size: 25, next: 'c', total: 40 } }), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  deepEqual(await readRouteQueue('choice'), { kind: 'count', total: 40, since: ['2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z'], oldestInHand: true });
  deepEqual(await readRouteQueue('reroute'), { kind: 'count', total: 40, since: ['2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z'], oldestInHand: true });
  deepEqual(urls, ['/route-parcel-standings?sort=waitingSince&standing=CHOICE_PENDING', '/route-parcel-standings?sort=waitingSince&standing=REROUTE_PENDING']);
  status = 503;
  equal((await readRouteQueue('blocked')).kind, 'unavailable');
});
