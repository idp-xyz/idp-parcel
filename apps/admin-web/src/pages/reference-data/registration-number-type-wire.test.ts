import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { deactivateRegistrationNumberType, listRegistrationNumberTypeReferences, registerRegistrationNumberType } from '../party/api';

// 本文件钉「基础数据 › 注册号类型」三个口的线格式（后端契约：读口 registrationNumberTypeReferenceListResponse；两个写口收
// registrationjson.RegistrationNumberTypeBatchDocument，恰好一项，不带 tenantId——带了服务端按自报租户拒）。

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function capture(status: number, body: unknown): { url: string; method: string; body: unknown }[] {
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

// Covers: 参考配置读口是裸路径的一问；采用与自己登记都把一项包进 types，停用包进 deactivations；载荷里没有 tenantId。
test('注册号类型三个口的线格式', async () => {
  const reads = capture(200, { outcome: 'REGISTRATION_NUMBER_TYPE_REFERENCES_LISTED', references: [] });
  const listed = await listRegistrationNumberTypeReferences();
  equal(listed.kind, 'outcome');
  deepEqual(
    reads.map((call) => [call.method, call.url]),
    [['GET', '/commercial-registration-number-type-references']],
  );

  const writes = capture(201, { outcome: 'REGISTERED' });
  const adopt = { countryCode: 'XA', typeCode: 'SYN-ID', revision: 1, adopt: 'party-commercial/registration-number-types/XA@2', effectiveFrom: '2026-12-03T00:00:00Z' };
  const custom = { countryCode: 'XA', typeCode: 'SYN-BIZ', revision: 1, name: '合成商业登记号', layer: 'IDENTITY', format: '[0-9]{8}', basis: 'SYN-BASIS-01', effectiveFrom: '2026-12-03T00:00:00Z' };
  const retire = { countryCode: 'XA', typeCode: 'SYN-BIZ', revision: 2, basis: 'SYN-BASIS-RETIRE', at: '2026-12-04T00:00:00Z' };
  await registerRegistrationNumberType(adopt);
  await registerRegistrationNumberType(custom);
  await deactivateRegistrationNumberType(retire);
  deepEqual(writes, [
    { url: '/commercial-registration-number-type-registrations', method: 'POST', body: { types: [adopt] } },
    { url: '/commercial-registration-number-type-registrations', method: 'POST', body: { types: [custom] } },
    { url: '/commercial-registration-number-type-deactivations', method: 'POST', body: { deactivations: [retire] } },
  ]);
});
