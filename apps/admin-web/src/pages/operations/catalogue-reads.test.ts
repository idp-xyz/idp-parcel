import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { listDeliveryHandoverNotes, listDeliveryPreAdvices } from './delivery-scope-api';
import { externalTrackingFactConditions, listExternalTrackingFacts } from './effective-time-judgment-api';
import { effectiveBasisStatus, reviewListConditions } from './list-conditions';
import {
  listNodeOperationsRecords,
  listTransportFulfillmentRecords,
  nodeOperationsConditions,
  transportFulfillmentConditions,
} from './records-api';

// 本文件钉运输履约与外部轨迹几条列表读口在 api 层带上的查询参数与答复的 page（契约 ADR-0144 决定一、四、五）：registry、
// source / view 是选择器，按参数名排在最前；排序、筛选维、检索词、游标经 catalogueRequestPath 拼成同一个查询串。条件经页面用的
// 那几个拼法（reviewListConditions）组出来，钉的是页面真会发出去的那一串。

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const page = { size: 2, next: 'c2', total: 3 };

function captureRequests(): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ outcome: 'ANY', page }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return urls;
}

// Covers: 运输履约各册——registry 选册；筛选维、检索词与游标跟在后面，按参数名排定。
test('运输履约各册以 registry 选册，筛选维、检索词与游标跟在后面', async () => {
  const urls = captureRequests();
  await listTransportFulfillmentRecords(transportFulfillmentConditions('transport-schedule'));
  await listTransportFulfillmentRecords(transportFulfillmentConditions('transport-handover', { filters: { scope: ['SYN-HOS-1'] }, pageSize: 200 }), 'c1');
  await listTransportFulfillmentRecords(transportFulfillmentConditions('carrier-master-document', { q: ' SYN-DOC ', filters: { standing: ['IN_FORCE'] } }));
  deepEqual(urls, [
    '/transport-fulfillment-records?registry=transport-schedule',
    '/transport-fulfillment-records?registry=transport-handover&scope=SYN-HOS-1&pageSize=200&after=c1',
    '/transport-fulfillment-records?registry=carrier-master-document&standing=IN_FORCE&q=SYN-DOC',
  ]);
});

// Covers: 外部轨迹——source、view 两个选择器按参数名排；effectiveBasis 胶囊下推；不翻页的视图也带着选择器。
test('外部轨迹以 source、view 选册，确认方式、检索词与游标跟在后面', async () => {
  const urls = captureRequests();
  await listExternalTrackingFacts(externalTrackingFactConditions('SYN-SRC-01', 'pending'));
  await listExternalTrackingFacts(
    externalTrackingFactConditions('SYN-SRC-01', 'current', reviewListConditions('SYN-DPCL', effectiveBasisStatus, 'JUDGED_BY_RULE')),
    'c1',
  );
  deepEqual(urls, [
    '/transport-fulfillment-external-tracking-facts?source=SYN-SRC-01&view=pending',
    '/transport-fulfillment-external-tracking-facts?source=SYN-SRC-01&view=current&effectiveBasis=JUDGED_BY_RULE&q=SYN-DPCL&after=c1',
  ]);
});

// Covers: 答复的 page 原样交出，翻页条据它算页数与下一页。
test('答复的 page 原样交出', async () => {
  captureRequests();
  for (const result of [
    await listTransportFulfillmentRecords(transportFulfillmentConditions('booking-answer-bounce')),
    await listNodeOperationsRecords(nodeOperationsConditions('unidentified-item')),
    await listDeliveryPreAdvices({}),
    await listDeliveryHandoverNotes({}),
    await listExternalTrackingFacts(externalTrackingFactConditions('SYN-SRC-01', 'current')),
  ]) {
    if (result.kind !== 'outcome') throw new Error(`读口答 ${result.kind}`);
    deepEqual(result.body.page, page);
  }
});

// Covers: 读口对集外的词、坏游标答 400 并带一句理由散文，原样进 detail。
test('400 带回的理由散文原样进 detail', async () => {
  const detail = '游标与本次的排序或筛选不符，请从第一页重取';
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'MALFORMED_REQUEST', detail } }), { status: 400 })) as typeof fetch;
  const answer = await listTransportFulfillmentRecords(transportFulfillmentConditions('transport-handover'), 'stale');
  deepEqual(answer, { kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST', detail });
  equal((await listNodeOperationsRecords(nodeOperationsConditions('reception'), 'stale')).kind, 'callerProblem');
});
