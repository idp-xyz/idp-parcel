// Covers: 一项结法从提交走到旧版让位，断在哪一步就从哪一步接着走，再来一次不会办出两份。
import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { MasterRule } from '../document-numbering/master-codes';
import { newItem } from './settle-form';
import { doneWords, finished, runJobs, settleJob, stageWords, submitJob, waitsForStart, type Coding } from './publication-run';
import { newJob, type SettleJob } from './settle-run';
import type { Term } from './settlement-cover';

const now = Date.parse('2026-03-01T00:00:00Z');
const rule = { kind: 'SETTLEMENT_POLICY', prefix: 'ST', width: 6, next: 'ST-000001', revision: 1 } as unknown as MasterRule;
const coding: Coding = { rule, reread: () => Promise.resolve(rule) };
type Reply = { status?: number; body: unknown } | 'lost';
/** 照口给答复；一口给几条就依次用，最后一条用到底。 */
function serve(replies: Record<string, Reply | Reply[]>) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://local').pathname;
    sent.push({ path, body: init?.body ? JSON.parse(String(init.body)) : {} });
    const key = Object.keys(replies).find((k) => path.endsWith(k))!;
    const all = replies[key];
    const reply = Array.isArray(all) ? (all.length > 1 ? all.shift()! : all[0]) : all;
    if (!reply || reply === 'lost') throw new TypeError('lost');
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}
const assigned = { body: { outcome: 'ASSIGNED', code: 'ST-000001' } };
const numbered = (more: object = {}) => ({ body: { outcome: 'COMMERCIAL_VERSION_NUMBERING_READ', nextVersion: 'v1', replacesPendingDraft: false, takenVersions: [], ...more } });
const submitted = { body: { outcome: 'DRAFT_SUBMITTED', contentDigest: 'c', shellDigest: 's' } };
const old = (version: string, startsAt: string) => ({ key: 'SYN-ST1@' + version, record: { objectId: 'SYN-ST1', version, scope: 'SYN-SCOPE', effectiveStartsAt: startsAt }, startsAt: Date.parse(startsAt) }) as unknown as Term;
const ofItem = (item: SettleJob['item'], yields: readonly Term[] = []): Parameters<typeof newJob>[0] => ({
  item,
  payload: (objectId, version) => ({ kind: 'SETTLEMENT_POLICY', objectId, version, scope: 'SYN-SCOPE', effectiveStartsAt: '2026-03-01T00:00:00Z' }),
  yields,
  reference: 'SYN-DOC',
  startsAt: '2026-03-01T00:00:00Z',
});
const job = ({ yields, ...more }: Partial<SettleJob> & { yields?: readonly Term[] } = {}, item = newItem({ chargeScope: '运费', method: 'TERMS', currency: 'CNY' })): SettleJob => ({ ...newJob(ofItem(item, yields)), ...more });

test('取号、排版本号、提交：没等到答复再来一次，还是那个编号那一版', async () => {
  const sent = serve({ '/master-codes/assignments': assigned, 'ST-000001': numbered(), '/commercial-publication-drafts': ['lost', { body: { ...submitted.body, outcome: 'DRAFT_REPLAYED' } }] });
  const { job: first } = await submitJob(job(), coding);
  deepEqual([first.stage, first.objectId, first.version], ['ready', 'ST-000001', 'v1']);
  ok(first.issue.includes('再试一次'));
  const { job: again } = await submitJob(first, coding);
  deepEqual([again.stage, again.issue, again.digests], ['submitted', '', { content: 'c', shell: 's' }]);
  equal(sent.filter((s) => s.path.endsWith('/master-codes/assignments')).length, 1);
  // 回去改了内容再来：编号、版本号接着用。
  const edited = newJob(ofItem({ ...first.item, method: 'PREPAID' }), first);
  deepEqual([edited.objectId, edited.version, edited.codeKey], ['ST-000001', 'v1', first.codeKey]);
});

test('规则刚改过就读回新的再取一次；取不到就停下说清楚', async () => {
  serve({ '/master-codes/assignments': [{ body: { outcome: 'STALE_RULE' } }, assigned], 'ST-000001': numbered(), '/commercial-publication-drafts': submitted });
  equal((await submitJob(job(), coding)).job.stage, 'submitted');
  serve({ '/master-codes/assignments': { body: { outcome: 'STALE_RULE' } } });
  equal((await submitJob(job(), coding)).job.issue, '没取到编号，请再试一次');
  equal((await submitJob(job(), { ...coding, rule: null })).job.stage, 'ready');
});

test('这条政策已有一份审批稿就停下，不去换掉它；自己填的编号有人用过也停下', async () => {
  const sent = serve({ 'SYN-ST1': numbered({ nextVersion: 'v2', replacesPendingDraft: true, takenVersions: ['v1'] }), 'SYN-OWN': numbered({ nextVersion: 'v2', takenVersions: ['v1'] }) });
  const amend = (await submitJob(job({ objectId: 'SYN-ST1' }, newItem({ from: old('v1', '2026-01-01T00:00:00Z') })), coding)).job;
  deepEqual([amend.stage, amend.elsewhere, amend.issue], ['ready', true, 'SYN-ST1 已有一份审批稿，先把它批了或改掉']);
  equal((await submitJob(job({}, newItem({ code: 'SYN-OWN' })), coding)).job.issue, '编号 SYN-OWN 已经用过，换一个');
  ok(!sent.some((s) => s.path.endsWith('/commercial-publication-drafts')));
  // 改的就是那一份稿：不排号，照它的版本号存。
  const revised = serve({ '/commercial-publication-drafts': { body: { ...submitted.body, outcome: 'DRAFT_REVISED' } } });
  const draft = { objectId: 'SYN-ST9', version: 'v3', status: 'PENDING_APPROVAL', startsAt: '', digests: { content: '', shell: '' } };
  equal((await submitJob(job({}, newItem({ draft })), coding)).job.stage, 'submitted');
  deepEqual([revised[0].body.objectId, revised[0].body.version], ['SYN-ST9', 'v3']);
});

test('批准、发布、让位一路走完：起点更早的截住，起点相同的整版退役', async () => {
  const sent = serve({ '/commercial-publication-draft-approvals': { body: { outcome: 'DRAFT_APPROVED' } }, '/commercial-publication-draft-publications': { body: { outcome: 'DRAFT_PUBLISHED' } }, '/commercial-version-successor-cuts': { body: { outcome: 'REGISTERED' } }, '/commercial-version-retirements': { body: { outcome: 'REGISTERED' } } });
  const seen: string[] = [];
  const done = await settleJob(job({ stage: 'submitted', objectId: 'SYN-ST1', version: 'v3', digests: { content: 'c', shell: 's' }, yields: [old('v1', '2026-01-01T00:00:00Z'), old('v2', '2026-03-01T00:00:00Z')] }), now, (j) => seen.push(j.stage + (j.busy ? '…' : '')));
  equal(done.stage, 'settled');
  deepEqual(seen, ['submitted…', 'approved', 'approved…', 'published', 'published…', 'settled']);
  deepEqual(sent[0].body, { kind: 'SETTLEMENT_POLICY', objectId: 'SYN-ST1', version: 'v3', expectedDigest: 'c', expectedShellDigest: 's' });
  deepEqual(sent[2].body.cuts, [{ kind: 'SETTLEMENT_POLICY', scope: 'SYN-SCOPE', objectId: 'SYN-ST1', version: 'v1', successorVersion: 'v3', reference: 'SYN-DOC', correctedAt: '2026-03-01T00:00:00.000Z' }]);
  deepEqual(sent[3].body.retirements, [{ kind: 'SETTLEMENT_POLICY', scope: 'SYN-SCOPE', objectId: 'SYN-ST1', version: 'v2', successorVersion: 'v3', reference: 'SYN-DOC' }]);
});

test('要换人批就停在提交；起点没到就停在批准；让位没成只补让位，更正时刻不变', async () => {
  serve({ '/commercial-publication-draft-approvals': { body: { outcome: 'NEEDS_ANOTHER_APPROVER' } } });
  const other = await settleJob(job({ stage: 'submitted', digests: { content: 'c', shell: 's' } }), now, () => {});
  deepEqual([other.stage, other.elsewhere, other.issue], ['submitted', true, '要换一位同事批准，提交的人不能自己批']);
  const sent = serve({ '/commercial-publication-draft-approvals': { body: { outcome: 'DRAFT_APPROVED' } } });
  const later = await settleJob(job({ stage: 'submitted', startsAt: '2026-05-01T00:00:00Z', digests: { content: 'c', shell: 's' } }), now, () => {});
  deepEqual([later.stage, later.issue, sent.length, waitsForStart(later, now)], ['approved', '', 1, true]);
  const cuts = serve({ '/commercial-version-successor-cuts': ['lost', { body: { outcome: 'ALREADY_REGISTERED' } }] });
  const stuck = await settleJob(job({ stage: 'published', yields: [old('v1', '2026-01-01T00:00:00Z')] }), now, () => {});
  equal(stuck.stage, 'published');
  ok(stuck.issue.startsWith('旧版 v1 还没让位：'));
  equal((await settleJob(stuck, now + 60000, () => {})).stage, 'settled');
  const at = (n: number) => (cuts[n].body.cuts as { correctedAt: string }[])[0].correctedAt;
  equal(at(0), at(1));
});

test('没发布成时说服务端给的原因', async () => {
  serve({ '/commercial-publication-draft-publications': { body: { outcome: 'PUBLICATION_NOT_LANDED', publication: { outcome: 'PENDING', pendingCause: '合同还没发布' } } } });
  const job1 = await settleJob(job({ stage: 'approved', digests: { content: 'c', shell: 's' } }), now, () => {});
  equal(job1.stage, 'approved');
  ok(job1.issue.includes('发布暂未完成') && job1.issue.includes('合同还没发布'));
  serve({ '/commercial-publication-draft-publications': { status: 403, body: { code: 'OPERATOR_NOT_GRANTED' } } });
  equal((await settleJob(job({ stage: 'approved', digests: { content: 'c', shell: 's' } }), now, () => {})).issue, '你没有发布的权限');
});

test('几项一起办：一项没成不耽误别的，再点一次只从卡住的那一步接着', async () => {
  const digests = { content: 'c', shell: 's' };
  const jobs = [job({ stage: 'published', objectId: 'SYN-ST1', version: 'v2', yields: [old('v1', '2026-01-01T00:00:00Z')] }), job({ stage: 'approved', objectId: 'SYN-ST2', version: 'v1', digests })];
  const sent = serve({ '/commercial-version-successor-cuts': ['lost', { body: { outcome: 'REGISTERED' } }], '/commercial-publication-draft-publications': { body: { outcome: 'DRAFT_PUBLISHED' } } });
  const first = await runJobs(jobs, true, coding, () => {});
  deepEqual(first.map((j) => [j.stage, !!j.issue, j.busy]), [['published', true, false], ['settled', false, false]]);
  const again = await runJobs(first, true, coding, () => {});
  deepEqual(again.map((j) => [j.stage, j.issue]), [['settled', ''], ['settled', '']]);
  equal(sent.filter((s) => s.path.endsWith('/commercial-publication-draft-publications')).length, 1);
  // 只提交审批的：交上去就到头，不去批。
  const only = serve({ '/master-codes/assignments': assigned, 'ST-000001': numbered(), '/commercial-publication-drafts': submitted });
  equal((await runJobs([job()], false, coding, () => {}))[0].stage, 'submitted');
  ok(!only.some((s) => s.path.endsWith('approvals')));
});

test('只提交审批的断了再试，还是只到提交为止', async () => {
  const sent = serve({ '/master-codes/assignments': assigned, 'ST-000001': numbered(), '/commercial-publication-drafts': ['lost', submitted] });
  const first = await runJobs([job(), job({ stage: 'submitted', objectId: 'SYN-ST2', version: 'v1', digests: { content: 'c', shell: 's' } })], false, coding, () => {});
  deepEqual(first.map((j) => [j.stage, !!j.issue]), [['ready', true], ['submitted', false]]);
  const again = await runJobs(first, false, coding, () => {});
  deepEqual(again.map((j) => [j.stage, j.issue]), [['submitted', ''], ['submitted', '']]);
  ok(!sent.some((s) => /approvals|draft-publications/.test(s.path)));
});

test('中途停下：正在办的那一步做完就停，后面的不再办；已经发布的照旧让旧版让位', async () => {
  const digests = { content: 'c', shell: 's' };
  const of = () => [job({ stage: 'submitted', objectId: 'SYN-ST1', version: 'v2', digests, yields: [old('v1', '2026-01-01T00:00:00Z')] }), job({ stage: 'submitted', objectId: 'SYN-ST2', version: 'v1', digests })];
  const answers = () => ({
    '/commercial-publication-draft-approvals': { body: { outcome: 'DRAFT_APPROVED' } },
    '/commercial-publication-draft-publications': { body: { outcome: 'DRAFT_PUBLISHED' } },
    '/commercial-version-successor-cuts': { body: { outcome: 'REGISTERED' } },
  });
  const stopAfter = async (path: string) => {
    const sent = serve(answers());
    const after = await runJobs(of(), true, coding, () => {}, () => !sent.some((s) => s.path.endsWith(path)));
    return [after.map((j) => j.stage), sent.map((s) => s.path.split('/').pop())];
  };
  deepEqual(await stopAfter('/commercial-publication-draft-approvals'), [['approved', 'submitted'], ['commercial-publication-draft-approvals']]);
  deepEqual(await stopAfter('/commercial-publication-draft-publications'), [['settled', 'submitted'], ['commercial-publication-draft-approvals', 'commercial-publication-draft-publications', 'commercial-version-successor-cuts']]);
});

test('发布以前还有事要先办的，批准以后停下说清是什么事，不去撞一次发布', async () => {
  const sent = serve({ '/commercial-publication-draft-approvals': { body: { outcome: 'DRAFT_APPROVED' } } });
  const paused = await settleJob({ ...job({ stage: 'submitted', digests: { content: 'c', shell: 's' } }), before: '登了证据再发布' }, now, () => {});
  deepEqual([paused.stage, paused.issue, sent.length, finished(paused, true, now)], ['approved', '', 1, true]);
  equal(stageWords(paused, now), '已批准，登了证据再发布');
  equal(doneWords([paused], { unit: '份', live: '' }).next, '登了证据再发布，点这一行的「发布」');
});
