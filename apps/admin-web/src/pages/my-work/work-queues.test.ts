import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  abandonedDeliveryTally,
  acceptanceReviewTally,
  billingStallTally,
  byUrgency,
  cancellationConflictTally,
  claimItemTally,
  compensationToPayTally,
  countText,
  customsHeldTally,
  customsNotConfiguredTally,
  disputedStatementTally,
  draftApprovalTally,
  draftReleaseTally,
  exceptionCaseTally,
  groupedQueues,
  longestWaitOf,
  mergedReading,
  overdueClaimTally,
  ownPendingDrafts,
  priceApprovalTally,
  priceReleaseTally,
  ownPendingProposals,
  pendingCaseParcelTally,
  pendingEffectiveTimeTally,
  proposalToConfirmTally,
  queueIsMine,
  readingOf,
  recoveryTally,
  segmentAwaitingClosureTally,
  seriesRegistrationTally,
  seriesReviewTally,
  stalledObjectTally,
  standingSentence,
  waitIsLowerBound,
  waitingShipmentTally,
  waitText,
  unagedCountOf,
  waitBucketCounts,
  type QueueReading,
} from './work-queues';

const now = Date.parse('2026-12-11T12:00:00Z');

test('运单页几队的件数用读口给的总数，停在路上的第一行就是最久的', () => {
  const at = '2026-12-01T00:00:00Z';
  deepEqual(waitingShipmentTally({ page: { total: 70 }, requests: [{ waitingSince: at, submittedAt: ago(1) }, { submittedAt: at }] }), { total: 70, since: [at, at] });
  deepEqual(cancellationConflictTally({ unresolvedCount: 2, conflicts: [{ detectedAt: at }] }), { total: 2, since: [at] });
  deepEqual(stalledObjectTally({ page: { total: 3 }, objects: [{ since: at }] }), { total: 3, since: [at], oldestInHand: true });
});
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const counted = (total: number, hours: number[]): QueueReading => ({ kind: 'count', total, since: hours.map(ago) });

// Covers: 读不到不报 0——未接通、无权查看、暂时读不到各是各的；0 只在读口真答了 0 时出现。
test('读口的各种答复各落各的格', () => {
  const tally = () => ({ total: 0, since: [] });
  deepEqual(readingOf(null, tally), { kind: 'loading' });
  deepEqual(readingOf({ kind: 'outcome', body: {} }, tally), { kind: 'count', total: 0, since: [] });
  deepEqual(readingOf({ kind: 'unconfigured' }, tally), { kind: 'unconfigured' });
  deepEqual(readingOf({ kind: 'notGranted' }, tally), { kind: 'denied' });
  deepEqual(readingOf({ kind: 'loginRequired' }, tally), { kind: 'denied' });
  deepEqual(readingOf({ kind: 'transport' }, tally), { kind: 'unavailable' });
  deepEqual(readingOf({ kind: 'callerProblem' }, tally), { kind: 'unavailable' });
});

// Covers: 一行没带时刻、或时刻写坏了，这一件照算进件数，只是不进等待条。
test('没带时刻的行算件数、不算等待', () => {
  const reading = readingOf({ kind: 'outcome', body: {} }, () => ({ total: 3, since: [ago(2), undefined, 'not-a-time'] }));
  deepEqual(reading, { kind: 'count', total: 3, since: [ago(2)] });
  ok(waitIsLowerBound(reading));
});

// Covers: 等人复核那一队数的是还没复核的——总数里减掉这一页上已录完成的；总数缺席就数行。
test('等人复核不数已录完成的行', () => {
  const entries = [
    { reviewCompleted: false, submittedAt: ago(3) },
    { reviewCompleted: true, submittedAt: ago(9) },
    { reviewCompleted: false, submittedAt: ago(1) },
  ];
  deepEqual(acceptanceReviewTally({ entries, page: { total: 60 } }), { total: 59, since: [ago(3), ago(1)] });
  deepEqual(acceptanceReviewTally({ entries }), { total: 2, since: [ago(3), ago(1)] });
});

// Covers: 两个读口合成一行时，一边读不到不拿另一边的数冒充全部；一边还在读就还在读。
test('两个读口合成一行', () => {
  deepEqual(mergedReading(counted(2, [5]), counted(1, [1])), counted(3, [5, 1]));
  deepEqual(mergedReading(counted(2, [5]), { kind: 'loading' }), { kind: 'loading' });
  deepEqual(mergedReading(counted(2, [5]), { kind: 'unavailable' }), { kind: 'unavailable' });
  deepEqual(mergedReading({ kind: 'denied' }, counted(1, [1])), { kind: 'denied' });
});

// Covers: 放行检查答「未配置」的不是关务的待办——从卡关里分出去，归配置缺口。
test('卡关与配置没配完分开数', () => {
  const body = {
    unadmittedCount: 5,
    judgements: [
      { answer: 'NOT_CONFIGURED', judgedAt: ago(48) },
      { answer: 'BLOCKED', judgedAt: ago(6) },
      { answer: 'NOT_CONFIGURED', judgedAt: ago(40) },
    ],
  };
  deepEqual(customsHeldTally(body), { total: 3, since: [ago(6)] });
  deepEqual(customsNotConfiguredTally(body), { total: 2, since: [ago(48), ago(40)] });
});

test('卡了多久从那次动作起算，重新检查过不从头计；动作还没到的从判断起算', () => {
  const judgements = [
    { answer: 'BLOCKED', actionAt: ago(300), judgedAt: ago(1) },
    { answer: 'BLOCKED', actionAt: ago(-24), judgedAt: ago(2) },
  ];
  deepEqual(customsHeldTally({ unadmittedCount: 2, judgements }), { total: 2, since: [ago(300), ago(2)] });
});

// Covers: 一张对账单从它最早那项没了结的异议算起；已了结的异议不算。
test('对账单从最早的未了结异议算起', () => {
  const tally = disputedStatementTally({
    disputedCount: 1,
    statements: [{ disputes: [{ openedAt: ago(200), resolvedAt: ago(100) }, { openedAt: ago(20) }, { openedAt: ago(50) }] }],
  });
  deepEqual(tally, { total: 1, since: [ago(50)] });
});

test('异常案件不数已关闭的', () => {
  const tally = exceptionCaseTally({ cases: [{ establishedAt: ago(4) }, { establishedAt: ago(9), closedAt: ago(1) }], page: { total: 2 } });
  deepEqual(tally, { total: 1, since: [ago(4)], oldestInHand: true });
});

// Covers: 审批规则要求换一个人批时，自己提交、等批准的不是自己的待办，是「在等别人的」；许一个人又交又批时照算。批过的不混进等批准的数里。
test('等批准的分出自己提交、在等别人的', () => {
  const me = 'http://issuer#alice';
  const drafts = [
    { status: 'PENDING_APPROVAL', submitter: 'OPERATOR/http://issuer#alice', submittedAt: ago(30) },
    { status: 'PENDING_APPROVAL', submitter: 'OPERATOR/http://issuer#bob', submittedAt: ago(5) },
    { status: 'APPROVED', submitter: 'http://issuer#alice', submittedAt: ago(40), approvedAt: ago(2) },
  ];
  deepEqual(draftApprovalTally({ drafts, page: { total: 3 } }, me, true), { total: 1, since: [ago(5)] });
  equal(draftApprovalTally({ drafts }, me, false).total, 2);
  deepEqual(draftReleaseTally({ drafts, page: { total: 3 } }, me, now), { total: 1, since: [ago(2)] });
  // 列表没取完：数得出的只是至少有这么多。
  equal(draftApprovalTally({ drafts, page: { total: 300 } }, me, true).atLeast, true);
  equal(ownPendingDrafts({ drafts }, me).length, 1);
  // 认不出自己是谁：都算在待办里，不猜。
  equal(draftApprovalTally({ drafts }, null, true).total, 2);
  equal(ownPendingDrafts({ drafts }, null).length, 0);
});

// Covers: 价卡一样分两队：等批准的（要换人批时自己录的不算），批过了等发布的和自己没填对的。
test('价卡等批准的和等录的人接着办的分开数', () => {
  const me = 'http://issuer#alice';
  const drafts = [
    { status: 'VALIDATED', submitter: me, submittedAt: ago(30) },
    { status: 'VALIDATED', submitter: 'http://issuer#bob', submittedAt: ago(5) },
    { status: 'APPROVED', submitter: 'http://issuer#bob', submittedAt: ago(40), approvedAt: ago(2) },
    { status: 'DRAFT', submitter: me, submittedAt: ago(3) },
    { status: 'DRAFT', submitter: 'http://issuer#bob', submittedAt: ago(4) },
  ].map((draft) => ({ ...draft, plan: { id: 'SYN-P' } }));
  deepEqual(priceApprovalTally({ drafts }, me, true), { total: 1, since: [ago(5)] });
  equal(priceApprovalTally({ drafts }, me, false).total, 2);
  deepEqual(priceReleaseTally({ drafts }, me), { total: 2, since: [ago(2), ago(3)] });
  // 没填对的那份撤不下来：后来换别的版本登上了，就不再催它。
  equal(priceReleaseTally({ drafts }, me, [{ planId: 'SYN-P', registeredAt: ago(1) }]).total, 1);
  equal(priceReleaseTally({ drafts }, me, [{ planId: 'SYN-P', registeredAt: ago(9) }, { planId: 'SYN-Q', registeredAt: ago(1) }]).total, 2);
});

// Covers: 退回的改动等提交的人改——自己被退回的是自己的待办，不再算在等别人；别人被退回的不是我的。批过了没到开始日子的发布不了，不催。
test('退回的归提交的人，没到日子的不催', () => {
  const me = 'http://issuer#alice';
  const drafts = [
    { status: 'PENDING_APPROVAL', returnReason: '额度写错了', submitter: 'OPERATOR/http://issuer#alice', submittedAt: ago(30) },
    { status: 'PENDING_APPROVAL', returnReason: '范围不对', submitter: 'OPERATOR/http://issuer#bob', submittedAt: ago(5) },
    { status: 'APPROVED', submitter: 'OPERATOR/http://issuer#bob', submittedAt: ago(5), effectiveStartsAt: ago(-24) },
  ];
  deepEqual(draftReleaseTally({ drafts, page: { total: 3 } }, me, now), { total: 1, since: [ago(30)] });
  equal(draftApprovalTally({ drafts }, me, false).total, 0);
  // 正文读不出来的批不了也发不了，只等提交的人重填。
  const unread = [
    { status: 'PENDING_APPROVAL', readable: false, submitter: 'OPERATOR/http://issuer#bob', submittedAt: ago(3) },
    { status: 'APPROVED', readable: false, submitter: 'OPERATOR/http://issuer#alice', submittedAt: ago(4), approvedAt: ago(2) },
  ];
  equal(draftApprovalTally({ drafts: unread }, me, true).total, 0);
  equal(draftReleaseTally({ drafts: unread }, me, now).total, 1);
  equal(ownPendingDrafts({ drafts }, me).length, 0);
});

// Covers: 治理提议一人提、另一位确认——自己提的不在自己的待确认里。
test('待确认的提议不含自己提的', () => {
  const me = 'http://issuer#alice';
  const proposals = [
    { state: 'PENDING', proposedBy: 'OPERATOR/http://issuer#alice', proposedAt: ago(3) },
    { state: 'PENDING', proposedBy: 'OPERATOR/http://issuer#bob', proposedAt: ago(1) },
    { state: 'WITHDRAWN', proposedBy: 'OPERATOR/http://issuer#bob', proposedAt: ago(9) },
  ];
  deepEqual(proposalToConfirmTally({ proposals }, me), { total: 1, since: [ago(1)] });
  equal(ownPendingProposals({ proposals }, me).length, 1);
  equal(proposalToConfirmTally({ proposals }, null).total, 2);
});

test('待关运输段从最晚一次离场起算，没有离场的那一段只算件数', () => {
  const reading = readingOf(
    { kind: 'outcome', body: { segments: [{ awaitingClosureSince: ago(30) }, {}], page: { total: 2 } } } as never,
    segmentAwaitingClosureTally,
  );
  deepEqual(reading, { kind: 'count', total: 2, since: [ago(30)] });
  equal(waitIsLowerBound(reading), true);
});

// Covers: 开了自动关段，有离场的段到时由系统关，不算在等人；货全部改判失效的那一段系统关不了，照数。
test('开了自动关段，待关的只数系统关不了的那些', () => {
  const body = { segments: [{ awaitingClosureSince: ago(30) }, {}], page: { total: 2 } } as never;
  deepEqual(segmentAwaitingClosureTally(body, true), { total: 1, since: [undefined] });
});

// Covers: 外部轨迹时间确认按来源汇总——件数是各来源之和，最久的一件必在各来源最早那一刻里；两个读口合成一行时，
// 有一边拿不准最久的一件，合起来就拿不准。
// Covers: 读口自己说清单不全（截断，或更早的一批没扫）——件数带「+」，最久的一件只说「至少」，页头那一句跟着说。
test('清单不全时件数与最久都是下限', () => {
  const answer = { kind: 'outcome' as const, body: { parcels: [{ submittedAt: ago(3) }, { submittedAt: ago(1) }], truncated: true, olderUnscanned: true } };
  const reading = readingOf(answer, pendingCaseParcelTally);
  deepEqual(reading, { kind: 'count', total: 2, since: [ago(3), ago(1)], atLeast: true });
  equal(countText(reading), '2+');
  equal(waitIsLowerBound(reading), true);
  equal(waitIsLowerBound(mergedReading(reading, counted(0, []))), true);
  const whole = readingOf({ kind: 'outcome' as const, body: { parcels: [{ submittedAt: ago(3) }], truncated: false } }, pendingCaseParcelTally);
  equal(countText(whole), '1');
  equal(waitIsLowerBound(whole), false);
  const groups = groupedQueues([{ spec: 'a', reading }], now);
  equal(standingSentence(groups, now), '有 2+ 件事在等你处理，最久的一件至少等了 3 小时');
});

test('按来源汇总的队列拿得准最久的一件', () => {
  const answer = { kind: 'outcome' as const, body: { sources: [{ pending: 40, oldestReceivedAt: ago(50) }, { pending: 2, oldestReceivedAt: ago(3) }] } };
  const reading = readingOf(answer, pendingEffectiveTimeTally);
  deepEqual(reading, { kind: 'count', total: 42, since: [ago(50), ago(3)], oldestInHand: true });
  equal(waitIsLowerBound(reading), false);
  deepEqual(readingOf({ kind: 'outcome' as const, body: { sources: [] } }, pendingEffectiveTimeTally), { kind: 'count', total: 0, since: [] });
  equal(waitIsLowerBound(mergedReading(reading, counted(60, [1]))), true);
  equal(waitIsLowerBound(mergedReading(reading, counted(0, []))), false);
});

test('事件投递只数已放弃重试的，计费停摆只数停着的那一册', () => {
  equal(abandonedDeliveryTally({ entries: [{ status: 'ABANDONED', parkedAt: ago(9) }, { status: 'WAITING', parkedAt: ago(1) }] }).total, 1);
  // 读口按「已放弃」筛过、一次给不完：件数取它的总数，最久的一件可能在页外。
  const parked = readingOf({ kind: 'outcome' as const, body: { total: 230, entries: [{ status: 'ABANDONED', parkedAt: ago(2) }] } }, abandonedDeliveryTally);
  equal(parked.kind === 'count' ? parked.total : -1, 230);
  equal(waitIsLowerBound(parked), true);
  deepEqual(
    billingStallTally({ rows: [{ register: 'billing-stall', fields: { stoppedAt: ago(1) } }, { register: 'credit-line', fields: {} }] }),
    { total: 1, since: [ago(1)] },
  );
});

test('等了多久的写法', () => {
  equal(waitText(20_000), '不到 1 分钟');
  equal(waitText(40 * 60_000), '40 分钟');
  equal(waitText(90 * 60_000), '1 小时 30 分钟');
  equal(waitText(5 * 3_600_000 + 20 * 60_000), '5 小时');
  equal(waitText(30 * 3_600_000), '1 天 6 小时');
  equal(waitText(100 * 3_600_000), '4 天');
});

// Covers: 账龄分档——各件按等了多久落进五档之一，档界上的归后一档；没取回时刻的件不进任何一档，另数。
test('账龄分档', () => {
  const reading = counted(9, [0.5, 1, 3.9, 4, 23, 24, 71, 72, 400]);
  deepEqual(waitBucketCounts(reading, now), [1, 2, 2, 2, 2]);
  equal(unagedCountOf(reading), 0);
  equal(waitBucketCounts(counted(4, []), now), null);
  equal(unagedCountOf(counted(60, [1, 7])), 58);
  // 时刻在将来：按刚到算，不掉出表外。
  deepEqual(waitBucketCounts({ kind: 'count', total: 1, since: [new Date(now + 60_000).toISOString()] }, now), [1, 0, 0, 0, 0]);
  equal(waitBucketCounts({ kind: 'unavailable' }, now), null);
});

test('最久的一件与「至少」', () => {
  equal(longestWaitOf(counted(2, [1, 7]), now), 7 * 3_600_000);
  equal(longestWaitOf(counted(4, []), now), null);
  equal(longestWaitOf({ kind: 'unavailable' }, now), null);
  ok(!waitIsLowerBound(counted(2, [1, 7])));
  ok(waitIsLowerBound(counted(60, [1, 7])));
  // 读口按时刻从早到晚给、或直接答了最早那一刻：件数比时刻多，最久的一件也拿得准，不说「至少」。
  ok(!waitIsLowerBound({ kind: 'count', total: 60, since: [ago(7)], oldestInHand: true }));
  // 时钟对不上、时刻在将来：按 0 算，不出负数。
  equal(longestWaitOf({ kind: 'count', total: 1, since: [new Date(now + 60_000).toISOString()] }, now), 0);
});

// Covers: 归谁办看授予——持队列要的运营决定之一，或队列要登记册配置写而他有。
test('队列归不归这个人办', () => {
  const holds = (...decisions: string[]) => ({ mayMakeDecision: (decision: string) => decisions.includes(decision), mayWriteRegistry: false, mayCallEntry: () => false });
  ok(queueIsMine({ decisions: ['A', 'B'] }, holds('B')));
  ok(!queueIsMine({ decisions: ['A', 'B'] }, holds('C')));
  ok(!queueIsMine({ registryWrite: true }, holds('A')));
  ok(queueIsMine({ registryWrite: true }, { mayMakeDecision: () => false, mayWriteRegistry: true, mayCallEntry: () => false }));
  ok(!queueIsMine({}, { mayMakeDecision: () => true, mayWriteRegistry: false, mayCallEntry: () => true }));
  const reviews = { mayMakeDecision: () => false, mayWriteRegistry: false, mayCallEntry: (endpoint: string) => endpoint === '/pricing-reference-series-reviews' };
  ok(queueIsMine({ entry: '/pricing-reference-series-reviews' }, reviews));
  ok(!queueIsMine({ entry: '/pricing-reference-series-registrations' }, reviews));
});

// Covers: 索赔从客户提出算起；补充期限已过的从过期那一刻算起，读口不按期限排，件数多过一页时最久的一件只能说「至少」。
test('客户索赔的两种等法', () => {
  const waiting = claimItemTally({ page: { total: 3 }, items: [{ submittedAt: ago(30) }] });
  deepEqual(waiting, { total: 3, since: [ago(30)], oldestInHand: true });
  const overdue = readingOf({ kind: 'outcome', body: { page: { total: 2 }, items: [{ supplementDeadline: ago(5) }] } }, overdueClaimTally);
  equal(longestWaitOf(overdue, now), 5 * 3_600_000);
  deepEqual(compensationToPayTally({ page: { total: 1 }, compensations: [{ decidedAt: ago(2) }] }), { total: 1, since: [ago(2)], oldestInHand: true });
  ok(waitIsLowerBound(overdue));
});

// Covers: 追偿从走到这一步算起——金额定了之后才轮到去提，立项那天不是它等人的起点。
test('追偿停在某一步的等法', () => {
  deepEqual(recoveryTally({ page: { total: 3 }, matters: [{ stageSince: ago(6) }] }), { total: 3, since: [ago(6)], oldestInHand: true });
});

// Covers: 压得最久的排最上面，件数多少不决定先后；答不出等了多久的排在后面。
test('按急缓排', () => {
  const lines = [
    { spec: 'many-fresh', reading: counted(18, [0.5, 0.2]) },
    { spec: 'unknown-wait', reading: counted(9, []) },
    { spec: 'one-old', reading: counted(1, [30]) },
  ];
  deepEqual(byUrgency(lines, now).map((line) => line.spec), ['one-old', 'many-fresh', 'unknown-wait']);
});

test('分组与页头那一句', () => {
  const groups = groupedQueues(
    [
      { spec: 'a', reading: counted(6, [33, 2]) },
      { spec: 'b', reading: counted(0, []) },
      { spec: 'c', reading: counted(3, [1]) },
    ],
    now,
  );
  deepEqual(groups.waiting.map((line) => line.spec), ['a', 'c']);
  deepEqual(groups.empty, ['b']);
  // a 有 6 件只拿到 2 个时刻：最久的可能不在手上，说「至少」。
  equal(standingSentence(groups, now), '有 9 件事在等你处理，最久的一件至少等了 1 天 9 小时');
  equal(standingSentence(groupedQueues([{ spec: 'a', reading: counted(2, [33, 2]) }], now), now), '有 2 件事在等你处理，最久的一件已经等了 1 天 9 小时');
  equal(standingSentence(groupedQueues([{ spec: 'a', reading: counted(4, []) }], now), now), '有 4 件事在等你处理');
  equal(standingSentence(groupedQueues([{ spec: 'b', reading: counted(0, []) }], now), now), '现在没有在等你处理的事');
  equal(
    standingSentence(groupedQueues([{ spec: 'b', reading: counted(0, []) }, { spec: 'x', reading: { kind: 'unavailable' } }], now), now),
    '读到的队列里没有在等你处理的事，另有 1 支队列没读到',
  );
  equal(standingSentence(groupedQueues([{ spec: 'a', reading: counted(2, [1]) }, { spec: 'l', reading: { kind: 'loading' } }], now), now), '正在看有什么在等你处理…');
});

// Covers: 一项算一件，几版在等也只算一件；读口不给总数，一页没装下时只说「至少」。
test('汇率与费率的两支队列', () => {
  const series = [
    { unreviewedVersionCount: 2, waitingReviewSince: ago(5), needsRegistration: false },
    { unreviewedVersionCount: 0, needsRegistration: true, needsRegistrationSince: ago(48) },
    { unreviewedVersionCount: 0 },
  ];
  deepEqual(seriesReviewTally({ series, page: { next: null } }), { total: 1, since: [ago(5)], oldestInHand: true });
  deepEqual(seriesRegistrationTally({ series, page: { next: null } }), { total: 1, since: [ago(48)], oldestInHand: true });
  deepEqual(seriesRegistrationTally({ series, page: { next: 'cursor' } }), { total: 1, since: [ago(48)], atLeast: true });
});
