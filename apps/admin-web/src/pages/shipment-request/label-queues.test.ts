import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { countOffChannel, readLabelQueue } from './label-queues';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function answering(body: unknown, status = 200): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return urls;
}
const page = (total: number) => ({ size: 200, next: null, total });

// Covers: 等渠道结果的按笔数，不按件数；从提交那一刻起算，没提交的从建立算。
test('等渠道结果的按笔算', async () => {
  const row = (transactionId: string, parcelId: string, submittedAt?: string) => ({ transactionId, parcelId, establishedAt: '2026-08-01T00:00:00Z', submittedAt });
  const urls = answering({ outcome: 'LABEL_TRANSACTIONS_LISTED', rows: [row('L1', 'A', '2026-08-02T00:00:00Z'), row('L1', 'B', '2026-08-02T00:00:00Z'), row('L2', 'C')], page: page(2) });
  deepEqual(await readLabelQueue('awaiting'), { kind: 'count', total: 2, since: ['2026-08-02T00:00:00Z', '2026-08-01T00:00:00Z'], oldestInHand: true });
  deepEqual(urls, ['/label-transactions?sort=establishedAt&transactionResult=ESTABLISHED&transactionResult=RESULT_UNCERTAIN&transactionResult=SUBMITTED_TO_CHANNEL']);
});

// Covers: 一份渠道映射都没有的产品走自己的网络，它的票不算要出面单，另外数得出有几票；没报产品的照算。没读到映射时不收窄。
test('要出面单的按票算，从受理那一刻起等；产品没设渠道的不算在内', async () => {
  const urls: string[] = [];
  const serve = (mappings: { status: number; body: unknown }) => {
    urls.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const { status, body } = url.startsWith('/unlabelled-shipments')
        ? { status: 200, body: { outcome: 'UNLABELLED_SHIPMENTS_LISTED', entries: [{ shipmentRequestId: 'SHR-1', acceptedAt: '2026-08-01T00:00:00Z', parcels: [] }], page: page(url.includes('serviceProduct') ? 1 : 4) } }
        : mappings;
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  };
  const mapping = (productObjectId: string) => ({ productObjectId });
  serve({ status: 200, body: { mappings: [mapping('SYN-P2'), mapping('SYN-P1'), mapping('SYN-P2')], page: page(3) } });
  deepEqual(await readLabelQueue('unlabelled'), { kind: 'count', total: 1, since: ['2026-08-01T00:00:00Z'] });
  equal(urls[1], '/unlabelled-shipments?sort=submittedAt&serviceProduct=*&serviceProduct=SYN-P1&serviceProduct=SYN-P2');
  const off = await countOffChannel('');
  deepEqual(off.kind === 'outcome' && off.body, { count: 3 });
  serve({ status: 503, body: { code: 'X' } });
  equal((await readLabelQueue('unlabelled')).kind, 'count');
  equal(urls[1], '/unlabelled-shipments?sort=submittedAt');
});

test('没有权限与没读到分开说，不写成没有', async () => {
  answering({ code: 'OPERATOR_NOT_GRANTED' }, 403);
  equal((await readLabelQueue('tied')).kind, 'denied');
  answering({ code: 'X' }, 503);
  equal((await readLabelQueue('unlabelled')).kind, 'unavailable');
});
