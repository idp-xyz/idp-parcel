import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { configureMasterDataApi, dispositionFileName, exchangeMasterData, postMasterData, postMasterDataForm } from './catalogue-api';

// 五格结果代数的判读是所有主数据页共用的一道门，期望值取 ADR-0022（HTTP 状态只说答案有没有形成）
// 与 ADR-0055（接入渠道未配置 = 403 + ACCESS_CHANNEL_NOT_CONFIGURED）的原句，不从实现推。

interface CapturedRequest {
  url: string;
  init: RequestInit | undefined;
}

const realFetch = globalThis.fetch;

function stubFetch(respond: (request: CapturedRequest) => Response | Promise<Response>) {
  const captured: CapturedRequest[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = { url: String(input), init };
    captured.push(request);
    return respond(request);
  }) as typeof fetch;
  return captured;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  globalThis.fetch = realFetch;
  configureMasterDataApi({ basePrefix: '' });
});

test('2xx JSON 是形成了的业务答案，原样交回 outcome', async () => {
  stubFetch(() => jsonResponse(200, { outcome: 'PRICE_CARDS_LISTED', cards: [] }));

  const result = await exchangeMasterData<{ outcome: string; cards: unknown[] }>('/pricing-price-cards');

  ok(result.kind === 'outcome');
  equal(result.status, 200);
  deepEqual(result.body, { outcome: 'PRICE_CARDS_LISTED', cards: [] });
});

test('403 + ACCESS_CHANNEL_NOT_CONFIGURED 判为未配置，不是错误也不是空目录', async () => {
  stubFetch(() => jsonResponse(403, { error: { code: 'ACCESS_CHANNEL_NOT_CONFIGURED' } }));

  const result = await exchangeMasterData('/network-catalog?family=node');

  deepEqual(result, { kind: 'unconfigured' });
});

test('403 带别的问题码不是未配置，按调用方问题交回状态与码', async () => {
  stubFetch(() => jsonResponse(403, { error: { code: 'INTAKE_FAILED' } }));

  const result = await exchangeMasterData('/network-catalog?family=node');

  deepEqual(result, { kind: 'callerProblem', status: 403, code: 'INTAKE_FAILED' });
});

test('4xx 是调用方式问题，带回服务端问题码', async () => {
  stubFetch(() => jsonResponse(400, { error: { code: 'MALFORMED_REQUEST' } }));

  const result = await exchangeMasterData('/commercial-policies');

  deepEqual(result, { kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST' });
});

// 票 admin-web-group-legal-entities/11：写口的形状拒绝把理由散文放在 `error.detail`。它是散文不是代数——原样交回、
// 不译不裁、不据此分支；缺席即无此格（上一条已钉：不多出一个值为 undefined 的键，deepEqual 才对得上）。
test('4xx 带 detail 时 callerProblem 原样带回那句散文', async () => {
  const detail = 'tenantId must not be carried in the payload; the tenant grid is filled by the access channel, not by the request';
  stubFetch(() => jsonResponse(400, { error: { code: 'MALFORMED_REQUEST', detail } }));

  const result = await postMasterData('/commercial-legal-entity-registrations', {});

  deepEqual(result, { kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST', detail });
});

test('detail 不是字符串时当缺席，不把别的形状冒充散文', async () => {
  stubFetch(() => jsonResponse(400, { error: { code: 'MALFORMED_REQUEST', detail: { field: 'x' } } }));

  const result = await postMasterData('/commercial-legal-entity-registrations', {});

  deepEqual(result, { kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST' });
});

test('5xx 是没形成答案，可重试，与业务答案分格', async () => {
  stubFetch(() => jsonResponse(500, { error: { code: 'NO_ANSWER_FORMED' } }));

  const result = await exchangeMasterData('/settlement-charges?registry=customer-charge');

  deepEqual(result, { kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' });
});

test('5xx 带停因码时一并交回：服务端具名停在哪一格，页面据它说去哪里改', async () => {
  stubFetch(() => jsonResponse(503, { error: { code: 'CHANNEL_BASIS_TRANSLATION_STOPPED', reason: 'AGREEMENT_NOT_EFFECTIVE' } }));

  const result = await postMasterData('/label-transactions/selected-establishments', {});

  deepEqual(result, { kind: 'noAnswer', status: 503, code: 'CHANNEL_BASIS_TRANSLATION_STOPPED', reason: 'AGREEMENT_NOT_EFFECTIVE' });
});

test('非 2xx 且问题体缺 code 时以 UNKNOWN 占码，不吞掉状态', async () => {
  stubFetch(() => jsonResponse(502, {}));

  const result = await exchangeMasterData('/collection-subledgers');

  deepEqual(result, { kind: 'noAnswer', status: 502, code: 'UNKNOWN' });
});

test('响应不是 JSON 时判为传输层问题并带上状态，提示请求可能没到 parcel-api', async () => {
  stubFetch(() => new Response('<html>proxy error</html>', { status: 502 }));

  const result = await exchangeMasterData('/governance-registers?register=suspension');

  ok(result.kind === 'transport');
  match(result.message, /502/);
  match(result.message, /parcel-api/);
});

test('没有问题体的 404 是服务端没有这一条路：说它的版本旧，不说连不上', async () => {
  stubFetch(() => new Response('404 page not found', { status: 404 }));

  const result = await exchangeMasterData('/commercial-business-party-contacts');

  ok(result.kind === 'transport');
  match(result.message, /版本比页面旧/);
});

test('fetch 抛错（网络不通）判为传输层问题并带原始信息', async () => {
  stubFetch(() => {
    throw new TypeError('Failed to fetch');
  });

  const result = await exchangeMasterData('/label-transactions');

  deepEqual(result, { kind: 'transport', message: 'Failed to fetch' });
});

test('查阅请求带 basePrefix、GET 方法与 Accept JSON', async () => {
  configureMasterDataApi({ basePrefix: '/api/' });
  const captured = stubFetch(() => jsonResponse(200, { outcome: 'X' }));

  await exchangeMasterData('/pricing-price-cards');

  equal(captured.length, 1);
  equal(captured[0].url, '/api/pricing-price-cards');
  equal(captured[0].init?.method, 'GET');
  deepEqual(captured[0].init?.headers, { Accept: 'application/json' });
});

test('登记写面以 POST 送出 JSON 快照，并与查阅共用同一套结果代数', async () => {
  configureMasterDataApi({ basePrefix: '/api' });
  const captured = stubFetch(() => jsonResponse(200, { outcome: 'REGISTERED' }));

  const result = await postMasterData<{ outcome: string }>('/pricing-price-card-registrations', {
    tenantId: 'SYN-TENANT',
  });

  equal(captured[0].url, '/api/pricing-price-card-registrations');
  equal(captured[0].init?.method, 'POST');
  equal(captured[0].init?.body, '{"tenantId":"SYN-TENANT"}');
  ok(result.kind === 'outcome');
  equal(result.body.outcome, 'REGISTERED');
});

test('登记写面撞上未配置同样判为 unconfigured', async () => {
  stubFetch(() => jsonResponse(403, { error: { code: 'ACCESS_CHANNEL_NOT_CONFIGURED' } }));

  const result = await postMasterData('/commercial-publications', {});

  deepEqual(result, { kind: 'unconfigured' });
});

test('上传写面不自写 Content-Type，403 未配置与 JSON 写面同一格', async () => {
  configureMasterDataApi({ basePrefix: '/api' });
  const captured = stubFetch(() => jsonResponse(403, { error: { code: 'ACCESS_CHANNEL_NOT_CONFIGURED' } }));
  const form = new FormData();
  form.append('file', new Blob(['bytes']), 'card.xlsx');

  const result = await postMasterDataForm('/pricing-price-card-previews', form);

  equal(captured[0].url, '/api/pricing-price-card-previews');
  equal(captured[0].init?.method, 'POST');
  deepEqual(captured[0].init?.headers, { Accept: 'application/json' });
  ok(captured[0].init?.body instanceof FormData);
  deepEqual(result, { kind: 'unconfigured' });
});

test('附件名先认 filename*，编码坏了退回 filename，都没有给个能存的名字', () => {
  equal(dispositionFileName(`attachment; filename="vouchers.txt"; filename*=UTF-8''%E8%AE%B0%E8%B4%A6%E5%87%AD%E8%AF%81.txt`), '记账凭证.txt');
  equal(dispositionFileName(`attachment; filename="vouchers.txt"; filename*=UTF-8''%E8%AE`), 'vouchers.txt');
  equal(dispositionFileName('attachment; filename="price-card.xlsx"'), 'price-card.xlsx');
  equal(dispositionFileName(''), 'download');
});
