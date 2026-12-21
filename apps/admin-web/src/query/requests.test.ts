import { afterEach, test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { onlineManager, QueryObserver } from '@tanstack/react-query';
import { configureBearerSource } from '../auth/bearer';
import {
  exchangeMasterData, exchangeMasterDataFile, postMasterData, postMasterDataForm, postWorkFact,
} from '../pages/catalogue-api';
import { listShipmentRequestViews } from '../pages/shipment-request/api';
import { listTrackingProjections } from '../pages/visibility/api';
import { queryClient } from './client';
import { bindingKey } from './session';
import { affectedDomains } from './resources';
import { answerFreshForMs } from './freshness';

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});
const bind = (tenantId: string) => queryClient.setQueryData(bindingKey, {
  kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_BINDING_RESOLVED', tenantId },
});
function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

afterEach(() => {
  onlineManager.setOnline(true);
  configureBearerSource(async () => null);
  queryClient.clear();
  globalThis.fetch = realFetch;
});

test('主数据、运单和物流动态共用租户查询客户端，相同在途 GET 只消费一份响应', async () => {
  bind('SYN-A');
  let count = 0;
  globalThis.fetch = async () => json({ n: ++count });
  for (const read of [
    () => exchangeMasterData('/reference-data/countries'),
    () => listShipmentRequestViews(),
    () => listTrackingProjections(),
  ]) {
    const [a, b] = await Promise.all([read(), read()]);
    deepEqual(a, b);
    equal(a.kind, 'outcome');
  }
  equal(count, 3);
  equal(queryClient.getQueryCache().findAll({ queryKey: ['SYN-A', 'request'] }).length, 3);
  // 明确要求重读时不能在 HTTP 层再挡一次。
  await listTrackingProjections();
  equal(count, 4);
});

test('不同租户、检索词或响应格式不能互相复用', async () => {
  let calls = 0;
  globalThis.fetch = async () => json({ n: ++calls });
  bind('SYN-A');
  const first = exchangeMasterData('/label-documents?digest=SYN-A');
  bind('SYN-B');
  await Promise.all([first, exchangeMasterData('/label-documents?digest=SYN-A'), exchangeMasterData('/label-documents?digest=SYN-B'), exchangeMasterDataFile('/label-documents?digest=SYN-A')]);
  equal(calls, 4);
});

test('业务观察者新鲜期内复用成功读，拒绝或断网不缓存成空列表、不自动重试', async () => {
  bind('SYN-A');
  let reads = 0;
  globalThis.fetch = async () => {
    switch (++reads) {
      case 1: return json({ error: { code: 'OPERATOR_CREDENTIAL_REJECTED' } }, 401);
      case 2: throw new TypeError('SYN-offline');
      default: return json({ n: reads });
    }
  };
  const queryKey = ['SYN-A', 'party', 'list'];
  const load = () => queryClient.fetchQuery({ queryKey, queryFn: () => exchangeMasterData('/commercial-business-parties') });
  equal((await load()).kind, 'loginRequired');
  equal((await load()).kind, 'transport');
  equal((await load()).kind, 'outcome');
  equal((await load()).kind, 'outcome');
  equal(reads, 3);
  queryClient.setQueryData(queryKey, await load(), { updatedAt: Date.now() - answerFreshForMs - 1 });
  await load();
  equal(reads, 4);
});

test('写入只作废当前租户的关联查询，预览、拒绝、传输失败不作废', async () => {
  bind('SYN-A');
  const party = ['SYN-A', 'party', 'list'];
  const master = ['SYN-A', 'master-codes', 'rules'];
  const other = ['SYN-B', 'party', 'list'];
  const unrelated = ['SYN-A', 'pricing', 'list'];
  const keys = [party, master, other, unrelated];
  keys.forEach(key => queryClient.setQueryData(key, { kind: 'outcome' }));
  const invalid = () => keys.map(key => queryClient.getQueryState(key)?.isInvalidated);
  globalThis.fetch = async () => json({ outcome: 'PREVIEW' });
  await postMasterData('/master-codes/previews', {});
  await postMasterData('/commercial-publication-previews', {});
  globalThis.fetch = async () => json({}, 403);
  await postMasterData('/commercial-service-product-form-registrations', {});
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  await postMasterData('/commercial-service-product-form-registrations', {});
  deepEqual(invalid(), [false, false, false, false]);
  globalThis.fetch = async () => json({ outcome: 'REGISTERED' });
  await postMasterData('/commercial-service-product-form-registrations', {});
  deepEqual(invalid(), [true, true, false, false]);
});

test('写前慢读不能覆盖写后结果，活跃查询只重读一次', async () => {
  bind('SYN-A');
  const slow = gate();
  const started = gate();
  let reads = 0;
  globalThis.fetch = async (_, init) => {
    if (init?.method === 'POST') return json({ outcome: 'REGISTERED' });
    const n = ++reads;
    if (n === 1) { started.open(); await slow.wait; }
    return json({ n });
  };
  const queryKey = ['SYN-A', 'master-codes', 'rules'];
  const options = { queryKey, queryFn: () => exchangeMasterData<{ n: number }>('/master-codes/rules') };
  const observer = new QueryObserver(queryClient, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    await started.wait;
    await postMasterData('/master-codes/rule-registrations', {});
    const result = await queryClient.fetchQuery(options);
    equal(result.kind === 'outcome' && result.body.n, 2);
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 5));
    equal(reads, 2);
    deepEqual(queryClient.getQueryData(queryKey), result);
  } finally {
    slow.open();
    unsubscribe();
  }
});

test('命令不合并、不重放，设备头、文件、令牌和草稿不作为缓存变量保留', async () => {
  bind('SYN-A');
  const sent: RequestInit[] = [];
  const waitForCommands = gate();
  const release = gate();
  configureBearerSource(async () => 'SYN-BEARER');
  onlineManager.setOnline(false);
  globalThis.fetch = async (_, init) => {
    sent.push(init!);
    if (sent.length === 4) waitForCommands.open();
    await release.wait;
    throw new TypeError('SYN-offline');
  };
  const issue = () => postMasterData('/master-codes/assignments', { requestId: 'SYN-INTENT' });
  const file = new FormData();
  const pending = Promise.all([
    issue(), issue(), postMasterDataForm('/pricing-price-card-drafts', file),
    postWorkFact('/warehouse-fulfillment-wave-claims', {}, { deviceId: 'SYN-DEVICE', scopeKind: 'SYN-WORK', scopeReference: 'SYN-SCOPE' }),
  ]);
  await waitForCommands.wait;
  const mutations = queryClient.getMutationCache().getAll();
  equal(mutations.length, 4);
  for (const m of mutations) {
    equal(m.state.variables, undefined);
    equal(m.state.isPaused, false);
    ok(!JSON.stringify(m.options.mutationKey).includes('SYN-INTENT'));
  }
  release.open();
  const answers = await pending;
  equal(answers.every(a => a.kind === 'transport'), true);
  onlineManager.setOnline(true);
  await queryClient.resumePausedMutations();
  equal(sent.length, 4);
  equal(queryClient.getMutationCache().getAll().length, 0);
  const upload = sent.find(r => r.body === file);
  ok(upload);
  equal(new Headers(upload.headers).has('Content-Type'), false);
  const work = sent.find(r => r.signal);
  ok(work);
  const headers = new Headers(work.headers);
  equal(headers.get('Parcel-Device-Id'), 'SYN-DEVICE');
  equal(headers.get('Parcel-Work-Scope-Kind'), 'SYN-WORK');
  equal(headers.get('Parcel-Work-Scope-Reference'), 'SYN-SCOPE');
  equal(headers.get('Authorization'), 'Bearer SYN-BEARER');
});

test('不同业务域和只读预览的失效范围明确', () => {
  deepEqual(affectedDomains('/document-numbering/previews'), []);
  deepEqual(affectedDomains('/pricing-estimates'), []);
  deepEqual(affectedDomains('/shipment-requests/rejections'), ['shipment-request', 'document-numbering', 'visibility']);
  deepEqual(affectedDomains('/operator-grant-registrations'), ['operator-access']);
  deepEqual(affectedDomains('/master-codes/assignments'), ['master-codes']);
  deepEqual(affectedDomains('/document-numbering/rule-registrations'), ['document-numbering']);
});

test('只刷新离开页面的共享读，其他页面正在加载的队列仍能答到', async () => {
  const { forgetSharedAnswers } = await import('../pages/my-work/work-queue-registry');
  bind('SYN-A');
  const held = gate();
  const load = (page: string) => queryClient.fetchQuery({
    queryKey: ['SYN-A', 'queue', page],
    queryFn: async () => { await held.wait; return 'ok'; },
  }).catch(() => 'cancelled');
  const customs = load('customs-cases');
  const governance = load('stage-admission');
  forgetSharedAnswers('customs-cases');
  held.open();
  equal(await customs, 'cancelled');
  equal(await governance, 'ok');
});

test('文件查阅合并在途响应，保留下载名称与字节，下一次点击重新取文件', async () => {
  bind('SYN-A');
  let count = 0;
  globalThis.fetch = async () => {
    count++;
    return new Response('SYN-LABEL', { headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="SYN.pdf"',
    } });
  };
  const download = () => exchangeMasterDataFile('/label-documents?digest=SYN');
  const [first, second] = await Promise.all([download(), download()]);
  ok(first.kind === 'file' && second.kind === 'file');
  equal(await first.blob.text(), 'SYN-LABEL');
  equal(await second.blob.text(), 'SYN-LABEL');
  equal(first.fileName, 'SYN.pdf');
  equal(count, 1);
  await download();
  equal(count, 2);
});
