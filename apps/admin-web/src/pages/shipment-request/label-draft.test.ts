import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { LabelTransactionRow } from './api';
import { fileDigest } from '../party/agreement-file';
import { transactionsOf } from './label-book';
import {
  channelVoidJob,
  fileJob,
  fileParcel,
  followUpJob,
  followUpTries,
  issueJob,
  laterOf,
  missingText,
  momentOf,
  resultJob,
  sameSourcing,
  settleJob,
  sourcingJob,
  stillStanding,
  type IssuePlan,
  type IssueTools,
  type SourcingDraft,
} from './label-draft';
import { runShipmentJobs, type Settled, type ShipmentJob } from './shipment-draft';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
interface Sent {
  path: string;
  body: Record<string, unknown>;
}
type Answer = { status?: number; body: unknown } | 'down';
/** 按次序答；答 'down' 就是断网。 */
function answering(...answers: Answer[]): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: String(input), body: init?.body ? JSON.parse(String(init.body)) : {} });
    const next = answers.shift();
    if (!next || next === 'down') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const at = '2026-08-05T00:00:00.000Z';
const run = (job: ShipmentJob, landed = new Map<string, Settled>()) => runShipmentJobs([job], at, landed).then(() => landed.get(job.key)!);

const book = (transactionId: string, parcelId: string, extra: Partial<LabelTransactionRow> = {}) =>
  ({ transactionId, parcelId, transactionResult: 'SUCCEEDED', finalized: true, hasParcelResult: true, parcelAccepted: true, followUpKinds: [], channelAccount: 'SYN-ACCT', channelServicer: 'SYN-SUP', establishedAt: at, labelDocuments: [], ...extra }) as LabelTransactionRow;
const listed = (...rows: LabelTransactionRow[]): Answer => ({ body: { outcome: 'LABEL_TRANSACTIONS_LISTED', rows, page: { size: 200, next: null, total: rows.length } } });
const wanting = (...parcels: string[]): Answer => ({ body: { outcome: 'UNLABELLED_SHIPMENTS_LISTED', entries: [{ shipmentRequestId: 'SHR-SYN-1', parcels: parcels.map((parcelId) => ({ parcelId })) }], page: { size: 200, next: null, total: 1 } } });

const plan = (extra: Partial<IssuePlan> = {}): IssuePlan => ({ key: 'K', name: '', shipmentNo: 'SYN001', parcels: ['DPCL-A'], route: { by: 'cheapest', scope: 'SYN-SCOPE', mapping: 'SYN-MAP' }, ...extra });
const tools = (connected = false): IssueTools => ({ tries: new Map(), connected: () => connected, channelName: (channel) => `名 ${channel}` });
const made = (state: string, extra: object = {}) => ({ transactionId: 'SYN-LT-1', state, parcels: ['DPCL-A'], basis: { channelAccount: 'SYN-ACCT', channelServicer: 'SYN-SUP' }, ...extra });
const established = (state = 'ESTABLISHED', extra: object = {}): Answer => ({ status: 201, body: { outcome: 'ESTABLISHED', establishment: { outcome: 'APPLIED', transaction: made(state, extra) } } });
const accepted = { parcelResults: [{ parcel: 'DPCL-A', accepted: true, identifier: 'SYN-NO-1' }] };

// Covers: 渠道账号没接接口的，建好就停在「到渠道那边下单」；接了的接着发，面单号照渠道答的说。
test('出一张：没接接口的停在建好，接了的接着发给渠道', async () => {
  const byHand = answering(wanting('DPCL-A'), established());
  const first = await run(issueJob(plan(), tools()));
  equal(first.done, true);
  match(first.text, /到渠道那边下好单/);
  deepEqual(byHand.map((each) => each.path.split('?')[0]), ['/unlabelled-shipments', '/label-transactions/selected-establishments']);
  deepEqual({ ...byHand[1].body, transaction: '' }, { transaction: '', parcels: ['DPCL-A'], scope: 'SYN-SCOPE', mapping: 'SYN-MAP' });
  match(String(byHand[1].body.transaction), /^LT-SYN001-/);

  answering(wanting('DPCL-A'), established(), { status: 201, body: { outcome: 'RESULT_RECORDED', transaction: made('SUCCEEDED', accepted) } });
  const sent = await run(issueJob(plan(), tools(true)));
  equal(sent.text, '面单出好了：SYN-NO-1');
  equal(sent.transaction, 'SYN-LT-1');
});

// Covers: 发给渠道没拿到答复的，不能再买一张：停在这里，叫人去渠道那边核对。
test('发给渠道没答复的，不再发第二次', async () => {
  answering(wanting('DPCL-A'), established(), { status: 502, body: { code: 'LABEL_CHANNEL_CALL_FAILED' } });
  const job = issueJob(plan(), tools(true));
  const landed = new Map<string, Settled>();
  const first = await run(job, landed);
  equal(first.done, false);
  equal(first.over, true);
  match(first.text, /先别再出一张/);
  const again = answering();
  await run(job, landed);
  equal(again.length, 0);
});

// Covers: 没等到答复、内容没变的，沿用同一个号再问，不会建出两笔；内容改过的先查上一次建成没有。
test('没等到答复再按一次，不会给同一件货建两笔', async () => {
  const kit = tools();
  const landed = new Map<string, Settled>();
  const lost = answering(wanting('DPCL-A'), 'down');
  equal((await run(issueJob(plan(), kit), landed)).stop, true);
  const retry = answering(listed(book(String(lost[1].body.transaction), 'DPCL-A')), { body: { outcome: 'ESTABLISHED', establishment: { outcome: 'ALREADY_APPLIED', transaction: made('ESTABLISHED') } } });
  equal((await run(issueJob(plan(), kit), landed)).done, true);
  equal(retry.length, 2);
  equal(retry[1].body.transaction, lost[1].body.transaction);

  const other = tools();
  const book2 = new Map<string, Settled>();
  const gone = answering(wanting('DPCL-A'), 'down');
  await run(issueJob(plan(), other), book2);
  const id = String(gone[1].body.transaction);
  const changed = plan({ route: { by: 'cheapest', scope: 'SYN-SCOPE', mapping: 'SYN-MAP-2' } });
  const looked = answering(listed(book(id, 'DPCL-A')));
  const held = await run(issueJob(changed, other), book2);
  match(held.text, /上一次按的其实建成了/);
  equal(held.transaction, id);
  equal(looked.length, 1);
  // 册上没有上一次的，才照现在填的另起一个号。
  const third = tools();
  const book3 = new Map<string, Settled>();
  const lost3 = answering(wanting('DPCL-A'), 'down');
  await run(issueJob(plan(), third), book3);
  const fresh = answering(listed(), wanting('DPCL-A'), established());
  equal((await run(issueJob(changed, third), book3)).done, true);
  ok(fresh[2].body.transaction !== lost3[1].body.transaction);
});

test('表单开着的工夫别人已经出好了，按下去之前拦住', async () => {
  const sent = answering(wanting('DPCL-B'));
  const said = await run(issueJob(plan(), tools()));
  equal(sent.length, 1);
  equal(said.done, false);
  match(said.text, /A 现在不用出面单了/);
  // 没读到就先不出：手工建的那一路服务端不拦，猜着办会买两张。
  answering('down');
  equal((await run(issueJob(plan(), tools()))).stop, true);
});
// Covers: 头一次没选出来、表单还开着，同事这时出好了的，再按一次也要先看册；没人出过的照旧用原来那个号。
test('头一次没选出来，再按一次还是先看有没有人出过', async () => {
  const kit = tools();
  const landed = new Map<string, Settled>();
  const none: Answer = { body: { outcome: 'NO_QUALIFIED_CANDIDATE', selectionDecision: { decisionId: 'SYN-CSDN-1', candidates: [] } } };
  const first = answering(wanting('DPCL-A'), none);
  await run(issueJob(plan(), kit), landed);
  const still = answering(wanting('DPCL-A'), none);
  await run(issueJob(plan(), kit), landed);
  equal(still[1].body.transaction, first[1].body.transaction);
  const mate = answering(wanting());
  match((await run(issueJob(plan(), kit), landed)).text, /刚有人出过/);
  equal(mate.length, 1);
});

test('没选出来的逐家说缘故，一样便宜的说是哪几家，都带着那一次比价', async () => {
  const candidates = [{ candidate: 'SYN-CH-A', outcome: 'EXCLUDED', exclusion: 'CONFLICT' }, { candidate: 'SYN-CH-B', outcome: 'EXCLUDED', exclusion: 'NOT_FORMED' }];
  answering(wanting('DPCL-A'), { body: { outcome: 'NO_QUALIFIED_CANDIDATE', selectionDecision: { decisionId: 'SYN-CSDN-1', candidates } } });
  const none = await run(issueJob(plan(), tools()));
  equal(none.decision, 'SYN-CSDN-1');
  deepEqual(none.parcels, ['DPCL-A']);
  equal(none.lines?.length, 2);
  match(none.lines?.[0] ?? '', /^名 SYN-CH-A：/);
  answering(wanting('DPCL-A'), { body: { outcome: 'SELECTION_TIED', selectionDecision: { decisionId: 'SYN-CSDN-2', candidates: candidates.map((each) => ({ ...each, outcome: 'TIED' })) } } });
  const tied = await run(issueJob(plan(), tools()));
  match(tied.text, /几家一样便宜：名 SYN-CH-A、名 SYN-CH-B/);
});

// Covers: 换单的新面单出好以后，原来那一张自动标成换掉；标不上的说清楚还差哪一步。
test('换一张：新的出好了，原来那一张标成换掉', async () => {
  const replacing = plan({ prior: { transaction: 'SYN-LT-0', link: 'REPLACEMENT' } });
  const link = { ...accepted, priorLink: { transaction: 'SYN-LT-0', kind: 'REPLACEMENT' } };
  const old = listed(book('SYN-LT-0', 'DPCL-A'));
  const sent = answering(old, established('SUCCEEDED', link), listed(book('SYN-LT-0', 'DPCL-A', { resultObservedAt: '2026-08-05T00:00:09.000Z' })), { status: 201, body: { outcome: 'APPLIED' } });
  const said = await run(issueJob(replacing, tools()));
  equal(said.text, '面单出好了：SYN-NO-1。原来那一张标成换掉了。');
  equal(sent[1].body.priorLink, 'REPLACEMENT');
  // 渠道的时间不能早于原来那一张出结果的时刻。
  deepEqual(sent[3].body, { transaction: 'SYN-LT-0', kind: 'REPLACEMENT', reason: '换成 SYN-LT-1', occurredAt: '2026-08-05T00:00:09.000Z', parcels: ['DPCL-A'] });
  answering(old, established('SUCCEEDED', link), 'down');
  match((await run(issueJob(replacing, tools()))).text, /还没标成换掉/);
});
// Covers: 同一张面单已经有一笔换单在等结果、或已经出好的，不再建第二笔；那一笔渠道没收的可以再换。
test('换一张：已经有一笔在换了，不再建一笔', async () => {
  const replacing = plan({ prior: { transaction: 'SYN-LT-0', link: 'REPLACEMENT' } });
  const next = (extra: Partial<LabelTransactionRow>) => listed(book('SYN-LT-9', 'DPCL-A', { priorTransactionId: 'SYN-LT-0', priorLinkKind: 'REPLACEMENT', ...extra }), book('SYN-LT-0', 'DPCL-A'));
  for (const extra of [{ transactionResult: 'ESTABLISHED', finalized: false, hasParcelResult: false, parcelAccepted: false }, {}]) {
    const sent = answering(next(extra));
    const said = await run(issueJob(replacing, tools()));
    equal(sent.length, 1);
    equal(said.over, true);
    equal(said.transaction, 'SYN-LT-9');
  }
  answering(next({ parcelAccepted: false }), established());
  equal((await run(issueJob(replacing, tools()))).done, true);
});
test('换单以后原来那一张还算着数的，认得出来', () => {
  const [now] = transactionsOf([book('SYN-LT-1', 'DPCL-A', { priorTransactionId: 'SYN-LT-0', priorLinkKind: 'REPLACEMENT' })]);
  const [old] = transactionsOf([book('SYN-LT-0', 'DPCL-A'), book('SYN-LT-0', 'DPCL-B')]);
  deepEqual(stillStanding(now, old).map((row) => row.parcelId), ['DPCL-A']);
  const [retired] = transactionsOf([book('SYN-LT-0', 'DPCL-A', { followUpKinds: ['REPLACEMENT'] })]);
  deepEqual(stillStanding(now, retired), []);
});

// Covers: 还没提交过的，录结果以前先标成已提交；上一次已经标过的接着录；结果时间不早于提交那一刻。
test('录结果：没提交过的先标成已提交', async () => {
  const [transaction] = transactionsOf([book('SYN-LT-1', 'DPCL-A', { transactionResult: 'ESTABLISHED', finalized: false, hasParcelResult: false, parcelAccepted: false })]);
  const draft = { parcels: [{ parcel: 'DPCL-A', accepted: true, identifier: ' SYN-NO-1 ', reason: '' }], observedAt: '', original: ' SYN-MAIL ' };
  const sent = answering({ status: 201, body: { outcome: 'APPLIED', transaction: made('SUBMITTED_TO_CHANNEL', { submittedAt: '2026-08-05T00:00:05.000Z' }) } }, { status: 201, body: { outcome: 'APPLIED', transaction: made('SUCCEEDED', accepted) } });
  equal((await run(resultJob(transaction, draft))).done, true);
  deepEqual(sent.map((each) => each.path), ['/label-transactions/channel-submissions', '/label-transactions/channel-results']);
  deepEqual(sent[1].body, { transaction: 'SYN-LT-1', outcome: 'SUCCEEDED', observedAt: '2026-08-05T00:00:05.000Z', parcels: [{ parcel: 'DPCL-A', accepted: true, identifier: 'SYN-NO-1' }], original: 'SYN-MAIL' });
  const again = answering({ body: { outcome: 'STATE_NOT_ADMITTED', transaction: made('SUBMITTED_TO_CHANNEL', { submittedAt: at }) } }, { status: 201, body: { outcome: 'APPLIED', transaction: made('SUCCEEDED', accepted) } });
  equal((await run(resultJob(transaction, draft))).done, true);
  equal(again.length, 2);
  // 结果录上了、只是没等到答复的：册上和手上这一份一样就算办好；不一样的是别人录的。
  const settled = (identifier: string): Answer => ({ body: { outcome: 'STATE_NOT_ADMITTED', transaction: made('SUCCEEDED', { submittedAt: at, parcelResults: [{ parcel: 'DPCL-A', accepted: true, identifier }] }) } });
  answering(settled('SYN-NO-1'), settled('SYN-NO-1'));
  equal((await run(resultJob(transaction, draft))).text, '结果录好了');
  answering(settled('SYN-NO-2'), settled('SYN-NO-2'));
  match((await run(resultJob(transaction, draft))).text, /已经有结果了/);
  // 标都没标上，结果不往下录。
  const refused = answering({ status: 403, body: { code: 'OPERATOR_NOT_GRANTED' } });
  equal((await run(resultJob(transaction, draft))).stop, true);
  equal(refused.length, 1);
});
test('查一次：渠道还是没说清的不当成没收', async () => {
  const [transaction] = transactionsOf([book('SYN-LT-1', 'DPCL-A', { transactionResult: 'RESULT_UNCERTAIN', finalized: false })]);
  answering({ body: { outcome: 'STILL_UNCERTAIN' } });
  const said = await run(settleJob(transaction));
  equal(said.done, false);
  match(said.text, /还是没说清/);
});
// Covers: 渠道作废了而系统没记上的，补记一笔，不再调一次渠道。
test('作废：渠道那边成了、系统没记上的，接着补记', async () => {
  const [transaction] = transactionsOf([book('SYN-LT-1', 'DPCL-A')]);
  const sent = answering({ body: { outcome: 'VOIDED_AT_CHANNEL_NOT_RECORDED' } }, { status: 201, body: { outcome: 'APPLIED' } });
  equal((await run(channelVoidJob(transaction, 'DPCL-A', '不寄了'))).text, '作废了');
  deepEqual(sent.map((each) => each.path), ['/label-transactions/channel-voids', '/label-transactions/follow-up-actions']);
});

test('渠道点名缺的英文短句译成人话，认不得的原样示出', () => {
  equal(missingText('recipient.street1'), '收件街道地址');
  equal(missingText('sender address'), '寄件地址');
  equal(missingText('parcel DPCL-A weight'), '包裹 A 的重量');
  equal(missingText('credential variable SYN_VAR'), '服务器上的密钥 SYN_VAR');
  match(missingText('parcel DPCL-A: label NO-1 on transaction SYN-LT-1 still stands'), /已经有一张算数的面单 NO-1/);
  equal(missingText('something else entirely'), 'something else entirely');
});
test('文件名里带着哪一件的号就是哪一件的，对不上、对上两件的由人选', () => {
  const parcels = [{ parcel: 'A', numbers: ['9400-1000-01'] }, { parcel: 'B', numbers: ['9400-1000-02'] }];
  equal(fileParcel('label_9400100002.pdf', parcels), 'B');
  equal(fileParcel('labels.pdf', parcels), '');
  equal(fileParcel('9400100001_9400100002.pdf', parcels), '');
  equal(fileParcel('12.pdf', [{ parcel: 'A', numbers: ['12'] }]), '');
});
// Covers: 文件与作废、退款册上只增不改——上一次记上了、只是没等到答复的，看册认出来，不再记一条。
test('传文件、记退款：册上已经有这一条的不再记', async () => {
  const [transaction] = transactionsOf([book('SYN-LT-1', 'DPCL-A', { followUpKinds: ['CHANNEL_REFUND'] })]);
  const file = new Blob(['SYN']);
  // Node 里没有 FileReader，这里只替它交出一段本体。
  Object.assign(globalThis, {
    FileReader: class {
      result = 'data:,U1lO';
      onload = () => undefined;
      readAsDataURL() {
        queueMicrotask(() => this.onload());
      }
    },
  });
  const digest = `sha256:${await fileDigest(file)}`;
  const upload = () => run(fileJob(transaction, { file, name: 'SYN.pdf', size: 3, parcels: ['DPCL-A'] }, '面单', at, 'SYN'));
  const held = (role: string) => listed(book('SYN-LT-1', 'DPCL-A', { labelDocuments: [{ role, format: 'PDF', granularity: 'PER_PARCEL', digest, bodyStored: true, observedAt: at }] }));
  const kept = answering(held('面单'));
  equal((await upload()).done, true);
  equal(kept.length, 1);
  const other = answering(held('报关单'), { status: 201, body: { outcome: 'APPLIED' } });
  equal((await upload()).done, true);
  equal(other[1].path, '/label-transactions/label-documents');
  answering('down');
  equal((await upload()).stop, true);
});
test('记退款：没等到答复的看册认出来；同事刚记的不当成自己这一笔', async () => {
  const [transaction] = transactionsOf([book('SYN-LT-1', 'DPCL-A', { followUpKinds: ['CHANNEL_REFUND'] })]);
  const refunded = (times: number) => listed(book('SYN-LT-1', 'DPCL-A', { followUpKinds: Array.from({ length: times }, () => 'CHANNEL_REFUND') }));
  const form = () => {
    const tries = followUpTries();
    return () => run(followUpJob(transaction, 'CHANNEL_REFUND', { parcels: ['DPCL-A'], reason: 'SYN', occurredAt: '' }, tries));
  };
  const mine = form();
  answering(refunded(1), 'down');
  equal((await mine()).stop, true);
  const kept = answering(refunded(2));
  equal((await mine()).text, '退款记上了');
  equal(kept.length, 1);
  const other = form();
  const asked = answering(refunded(2));
  const said = await other();
  equal(asked.length, 1);
  equal(said.done, false);
  match(said.text, /A 记过一笔退款/);
  const again = answering(refunded(2), { status: 201, body: { outcome: 'APPLIED' } });
  equal((await other()).text, '退款记上了');
  deepEqual(again[1].body.parcels, ['DPCL-A']);
  // 作废只要有一条就够：同事记过了的不再记。
  const voided = answering(listed(book('SYN-LT-1', 'DPCL-A', { followUpKinds: ['CHANNEL_VOID'] })));
  equal((await run(followUpJob(transaction, 'CHANNEL_VOID', { parcels: ['DPCL-A'], reason: 'SYN', occurredAt: '' }, followUpTries()))).over, true);
  equal(voided.length, 1);
});
test('渠道的时间不早于册上那一刻', () => {
  equal(laterOf('2026-08-05T00:00:00Z', '2026-08-05T00:00:01Z'), '2026-08-05T00:00:01Z');
  equal(laterOf('2026-08-05T00:00:02Z', '2026-08-05T00:00:01Z'), '2026-08-05T00:00:02Z');
  equal(laterOf('2026-08-05T00:00:02Z', undefined), '2026-08-05T00:00:02Z');
  // 空着的、比此刻还晚的都按此刻；填得早的照填的。
  equal(momentOf('', at), at);
  equal(momentOf('2026-08-05T00:00:30Z', at), at);
  equal(momentOf('2026-08-04T00:00:00Z', at), '2026-08-04T00:00:00Z');
  equal(momentOf('2026-08-04T00:00:00Z', at, '2026-08-04T00:00:09Z'), '2026-08-04T00:00:09Z');
});

// Covers: 整份换掉之前先看册上是不是改的时候那一份；册上已经是要登的样子的不再登一版。
test('定渠道：同事刚改过的不盖掉，册上已经一样的不重登', async () => {
  const draft: SourcingDraft = { scope: 'SYN-SCOPE', constraint: 'UNCONSTRAINED', allowedChannels: [], pricingScope: 'SYN-PRICING', candidates: [{ candidate: 'SYN-CH-A', authorization: 'SYN-CAU', agreement: 'SYN-AGR', buyPlan: 'SYN-PLAN' }] };
  const held = (revision: number, extra: object = {}): Answer => ({ body: { outcome: 'X', rows: [{ ...draft, revision, registeredAt: at, registeredBy: 'OPERATOR/SYN', ...extra }] } });
  const fresh = answering(held(1, { pricingScope: 'SYN-OLD' }), { status: 201, body: { outcome: 'REGISTERED' } });
  equal((await run(sourcingJob(draft, 1, '/channel-selection-sourcing-registrations'))).done, true);
  equal(fresh.length, 2);
  const raced = answering(held(2, { pricingScope: 'SYN-OLD' }));
  const said = await run(sourcingJob(draft, 1, '/channel-selection-sourcing-registrations'));
  equal(said.over, true);
  match(said.text, /刚才有人改过/);
  equal(raced.length, 1);
  const same = answering(held(2, { candidates: [{ ...draft.candidates[0], agreementVersion: '' }] }));
  equal((await run(sourcingJob(draft, 1, '/channel-selection-sourcing-registrations'))).done, true);
  equal(same.length, 1);
  equal(sameSourcing(draft, { ...draft, candidates: [{ ...draft.candidates[0], buyPlanVersion: 'v1' }] }), false);
});
