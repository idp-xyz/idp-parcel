// Covers: 服务产品那张表单——几种打开方式各预填什么、哪几样要填对、送上去的载荷，以及发布以后挨着办的几步带对了东西、断了怎么说。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord } from './api';
import { channelCoverOf, type ChannelCover, type ProductDraft } from './channel-cover';
import { bookOf } from './party-network';
import { bodyCarries, carriedChannels, formCodesOf, openProduct, productPayloadOf, productProblems, productSteps, yieldsTo, type ProductFormDraft, type ProductOpening, type ProductStart } from './product-form';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2026-01-01T00:00:00Z';
const label = 'LABEL_CHANNEL_SERVICE';
const book = bookOf({ parties: [], relations: [], entities: [], accounts: null, contracts: null, keys: null, agreements: null, uses: null, contacts: null }, now);
const product = (version = 'v1', more: Partial<ServiceProductRecord> = {}): ServiceProductRecord => ({ objectId: 'SYN-P', version, scope: 'SYN-SCOPE', status: 'EFFECTIVE', form: label, displayName: '合成快递', effectiveStartsAt: since, publishedAt: since, ...more });
const channel = (id: string, more: Partial<ChannelProductRecord> = {}): ChannelProductRecord => ({ tenantId: 'SYN-T', channelProductId: id, revision: 1, name: id + ' 渠道', providerPartyId: 'SYN-S1', basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const mapping = (channels: string[], more: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord => ({ tenantId: 'SYN-T', mappingId: 'SYN-M1', revision: 3, productObjectId: 'SYN-P', productVersionLabel: 'v1', channels, basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more });
const draftOf = (version: string, more: Partial<ProductDraft> = {}): ProductDraft => ({ objectId: 'SYN-P', version, scope: 'SYN-SCOPE', status: 'PENDING_APPROVAL', startsAt: '2026-02-20T00:00:00Z', references: [], digests: { content: 'SYN-D', shell: 'SYN-S' }, readable: true, name: '合成快递新版', form: label, ...more });
const cover = ({ products = [product()], channels = ['A', 'B'].map((id) => channel(id)), mappings = [mapping(['A', 'B'])], drafts = [] }: { products?: ServiceProductRecord[]; channels?: ChannelProductRecord[]; mappings?: ProductChannelMappingRecord[]; drafts?: ProductDraft[] } = {}): ChannelCover =>
  channelCoverOf({ registers: { products, channels, mappings, uses: [], agreements: [], cards: [], sourcings: [] }, drafts, book, scopes: new Map() });
const open = (c: ChannelCover, start: ProductStart = { kind: 'next', key: 'SYN-P@v1' }): ProductOpening => openProduct(c, start, now)!;
const rules = { needsCode: false, closes: true };
const problems = (c: ChannelCover, { draft, ...of }: ProductOpening, change: Partial<ProductFormDraft> = {}, more: Partial<typeof rules> = {}) => productProblems(c, of, { ...draft, ...change }, { ...rules, ...more });
/** 照口给答复，记下送了什么。 */
function serve(reply: (path: string, body: Record<string, unknown>) => unknown) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path } = new URL(String(input), 'http://local');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    sent.push({ path: path.slice(path.lastIndexOf('/') + 1), body });
    const answer = reply(path, body);
    if (answer === 'lost') throw new TypeError('lost');
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const at = { objectId: 'SYN-P', version: 'v2', startedAt: '2026-03-01T00:00:00.000Z' };

test('新增：只用过一个业务范围就替人选上，从此刻起、长期有效', () => {
  const { draft, objectId, from } = open(cover(), { kind: 'new' });
  deepEqual([draft.scope, draft.startsAt, draft.endsAt, draft.name, draft.form, objectId, from], ['SYN-SCOPE', '2026-03-01T00:00:00Z', '', '', '', '', undefined]);
  equal(open(cover({ products: [product(), product('v1', { objectId: 'SYN-Q', scope: 'SYN-OTHER' })] }), { kind: 'new' }).draft.scope, '');
});

test('出新版：名称、形态、范围照这一版，渠道默认带过去；这一版没登形态就往前找', () => {
  const { draft, objectId, from } = open(cover());
  deepEqual([draft.name, draft.form, draft.scope, draft.carry, objectId, from?.version], ['合成快递', label, 'SYN-SCOPE', true, 'SYN-P', 'v1']);
  equal(open(cover({ mappings: [] })).draft.carry, false, '没有渠道可带');
  const bare = open(cover({ products: [product('v2', { form: undefined, displayName: undefined, effectiveStartsAt: '2026-02-01T00:00:00Z' }), product()] }), { kind: 'next', key: 'SYN-P@v2' });
  deepEqual([bare.draft.name, bare.draft.form], ['合成快递', label]);
  equal(openProduct(cover(), { kind: 'next', key: 'SYN-NONE@v1' }, now), null);
});

test('改审批稿、发布批过的稿：照稿填；稿上没写的名称与形态照上一版', () => {
  const c = cover({ drafts: [draftOf('v2', { references: [{ kind: 'NETWORK', objectId: 'SYN-N' }] })] });
  const revise = open(c, { kind: 'revise', key: 'SYN-P@v1' });
  deepEqual([revise.draft.name, revise.draft.startsAt, revise.draft.references, revise.pending?.version, revise.from?.version], ['合成快递新版', '2026-02-20T00:00:00Z', [{ kind: 'NETWORK', objectId: 'SYN-N' }], 'v2', 'v1']);
  const old = open(cover({ drafts: [draftOf('v2', { status: 'APPROVED', name: '', form: '' })] }), { kind: 'publish', key: 'SYN-P@v1' });
  deepEqual([old.draft.name, old.draft.form, bodyCarries(old.pending!)], ['合成快递', label, { name: false, form: false }]);
  deepEqual(bodyCarries(draftOf('v2', { readable: false, name: '', form: '' })), { name: true, form: true }, '读不出来的不当没写');
  // 有两份稿时照点名的那一份来。
  const two = cover({ drafts: [draftOf('v2'), draftOf('v3', { name: '另一份' })] });
  equal(open(two, { kind: 'revise', key: 'SYN-P@v1', version: 'v3' }).draft.name, '另一份');
  equal(openProduct(two, { kind: 'revise', key: 'SYN-P@v1', version: 'v9' }, now), null);
});

test('没填对的一处一句；自己发布又要旧版让位或带渠道的，要写明凭什么改', () => {
  const blank = open(cover({ products: [], mappings: [] }), { kind: 'new' });
  deepEqual(problems(cover({ products: [] }), blank, { startsAt: '' }, { needsCode: true }), { name: '写一个给人看的名称', form: '选一种', scope: '选业务范围', startsAt: '写从哪天起', code: '给它起一个编号' });
  const c = cover();
  deepEqual(problems(c, open(c)), { reference: '写明凭什么改' });
  deepEqual(problems(c, open(c), {}, { closes: false }), {}, '只交审批的，发布那时再写');
  deepEqual(problems(c, open(c), { reference: 'SYN-DOC' }), {});
  deepEqual(problems(c, open(c), { scope: 'SYN-OTHER', carry: false }), {}, '换了业务范围就不是接替');
  equal(problems(c, open(c), { reference: 'x', endsAt: '2026-03-01T00:00:00Z' }).endsAt, '最后一天要在开始那天以后');
  equal(problems(c, open(c), { reference: 'x', startsAt: '2025-12-01T00:00:00Z' }).startsAt, 'v1 是 2026-01-01 开始的，新的不能比它早');
  const rows = [{ kind: 'NETWORK', objectId: 'SYN-1' }, { kind: '', objectId: ' ' }, { kind: 'NETWORK', objectId: 'SYN-2' }];
  deepEqual(problems(c, open(c), { reference: 'x', references: rows }), { 'references.NETWORK': '同一类对象只能关联一个，去掉多出来的' });
});

test('让位的是同一业务范围里还算数、不比新版晚开始的几版', () => {
  const c = cover({ products: [product(), product('v2', { effectiveStartsAt: '2026-05-01T00:00:00Z' }), product('v0', { effectiveStartsAt: '2025-06-01T00:00:00Z', effectiveEndsAt: '2025-12-01T00:00:00Z' })] });
  const versions = (startsAt: string, scope = 'SYN-SCOPE') => yieldsTo(c, 'SYN-P', { scope, startsAt }).map((p) => p.version);
  deepEqual([versions('2026-03-01T00:00:00Z'), versions('2026-06-01T00:00:00Z'), versions('2026-06-01T00:00:00Z', 'SYN-OTHER')], [['v1'], ['v2', 'v1'], []]);
  deepEqual(yieldsTo(c, '', { scope: 'SYN-SCOPE', startsAt: '2026-06-01T00:00:00Z' }), [], '新增的没有旧版');
});

test('载荷：认得名称与形态的服务端随正文送，不认的不送；空行不送', () => {
  const { draft } = open(cover());
  const filled = { ...draft, name: ' 合成快递 ', references: [{ kind: 'NETWORK', objectId: 'SYN-N ' }, { kind: '', objectId: '' }] };
  const { serviceProduct, references, ...shell } = productPayloadOf(filled, 'SYN-P', 'v2', true);
  deepEqual([serviceProduct, references], [{ name: '合成快递', form: label }, { NETWORK: 'SYN-N' }]);
  deepEqual(shell, { kind: 'SERVICE_PRODUCT', objectId: 'SYN-P', version: 'v2', scope: 'SYN-SCOPE', effectiveStartsAt: '2026-03-01T00:00:00Z' });
  ok(!('serviceProduct' in productPayloadOf(draft, 'SYN-P', 'v2', false)));
  const conditions = { ...draft.conditions, methodsText: '当面交付' };
  deepEqual(productPayloadOf({ ...draft, conditions }, 'SYN-P', 'v2', false).serviceProduct, { deliveryConditions: { methods: ['当面交付'], recipientScopeRule: '', proofOfDeliveryRule: '' } });
  deepEqual([formCodesOf([]), formCodesOf([{ name: 'form', codes: [label] }])], [null, [label]]);
});

test('发布以后：登名称、登形态、带渠道、旧版让位，挨着来', async () => {
  const c = cover({ channels: [channel('A', { effectiveStartsAt: '2026-04-01T00:00:00Z' }), channel('B'), channel('C', { effectiveEndsAt: '2026-02-01T00:00:00Z' })], mappings: [mapping(['A', 'B', 'C'])] });
  const carried = carriedChannels(c, 'SYN-P')!;
  deepEqual([carried.channels, carried.waiting, carried.stopped].map((list) => list.map((x) => x.id)), [['B'], ['A'], ['C']]);
  const { draft, ...of } = open(c);
  const steps = productSteps(c, of, { ...draft, reference: ' SYN-DOC-2 ' }, { name: false, form: false });
  const sent = serve((path) => ({ outcome: path.includes('display-name') ? 'SAVED' : 'REGISTERED' }));
  for (const step of steps) equal(await step.run(at), '');
  deepEqual(sent.map((s) => s.path), ['commercial-service-product-display-name-registrations', 'commercial-service-product-form-registrations', 'commercial-product-channel-mapping-registrations', 'commercial-version-successor-cuts']);
  deepEqual(sent[1].body, { scope: 'SYN-SCOPE', forms: [{ productId: 'SYN-P', version: 'v2', form: label }] });
  // 停用了的不带；四月才开始用的也不带，带上它 B 就得跟着等到四月，而旧版当场就让位了。
  deepEqual(sent[2].body, { scope: 'SYN-SCOPE', mappings: [{ mappingId: 'MAP-SYN-P-v2', revision: 1, productId: 'SYN-P', productVersion: 'v2', channels: ['B'], basis: 'SYN-DOC-2', effectiveStartsAt: '2026-03-01T00:00:00.000Z' }] });
  deepEqual(sent[3].body.cuts, [{ kind: 'SERVICE_PRODUCT', scope: 'SYN-SCOPE', objectId: 'SYN-P', version: 'v1', successorVersion: 'v2', reference: 'SYN-DOC-2', correctedAt: at.startedAt }]);
  // 名称形态随稿送上去了，又不带渠道：只剩让位。
  equal(productSteps(c, of, { ...draft, carry: false }, { name: true, form: true }).length, 1);
});

test('上一版的渠道一个都还没开始：照带，从最晚的那天算起', async () => {
  const c = cover({ channels: [channel('A', { effectiveStartsAt: '2026-04-01T00:00:00Z' }), channel('B', { effectiveStartsAt: '2026-05-01T00:00:00Z' })] });
  const carried = carriedChannels(c, 'SYN-P')!;
  deepEqual([carried.channels, carried.waiting].map((list) => list.map((x) => x.id)), [['A', 'B'], []]);
  const { draft, ...of } = open(c);
  const sent = serve(() => ({ outcome: 'REGISTERED' }));
  equal(await productSteps(c, of, draft, { name: true, form: true })[0].run(at), '');
  equal((sent[0].body.mappings as { effectiveStartsAt: string }[])[0].effectiveStartsAt, '2026-05-01T00:00:00.000Z');
});

test('发布以后的一步没成：说清卡在哪；没等到答复的让人再试', async () => {
  const c = cover();
  const { draft, ...of } = open(c);
  const [name, form, carry] = productSteps(c, of, draft, { name: false, form: false });
  serve(() => ({ outcome: 'CONTENT_CONFLICT' }));
  ok((await name.run(at)).includes('已经登过另一个名称'));
  equal(await form.run(at), '服务形态还没登：这一版已经登过另一种，改不了；要换再出一版');
  ok((await carry.run(at)).includes('刚被别人设过渠道'));
  serve(() => 'lost');
  ok((await name.run(at)).startsWith('名称还没登：没等到答复'));
  ok((await carry.run(at)).startsWith('渠道还没带过来：没等到答复'));
  serve(() => ({ outcome: 'ALREADY_REGISTERED' }));
  deepEqual([await name.run(at), await form.run(at), await carry.run(at)], ['', '', ''], '再来一次认得出是同一次');
});
