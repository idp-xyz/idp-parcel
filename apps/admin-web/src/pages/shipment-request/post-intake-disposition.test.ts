import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
const doesNotMatch = (text: string, pattern: RegExp) => ok(!pattern.test(text), `不该匹配 ${pattern}: ${text}`);
import {
  decisionClearsRequest,
  decisionDraftOf,
  decisionNoteOf,
  directionBlockedReason,
  directionOptions,
  manualItemKeyOf,
  manualItemLineOf,
  manualResultBlockedReason,
  manualNodeBlockedReason,
  manualNodeChoiceOf,
  manualResultDraftOf,
  manualResultNoteOf,
  manualSummaryText,
  requestDetailRows,
  requesterLabel,
  parcelStopLineOf,
  redecisionDraftOf,
  chainEntryLineOf,
  completionBlockedReason,
  completionDraftOf,
  completionNoteOf,
  completionOptionsOf,
  requestQueueRowOf,
  requestQueueViewState,
  requestSummaryText,
  requestTechnicalRows,
  whereaboutsText,
} from './post-intake-disposition';
import { mayMakeDecision, heldGrantsOf, postIntakeDispositionDecision, postIntakeManualItemDecision } from '../operator-grants';
import type { ApiResult, PostIntakeDispositionDecisionResponseBody, PostIntakeDispositionRequestRow, PostIntakeManualItemRow } from './api';

// 本文件钉货物处置页的呈现逻辑(UC-PS-006;ADR-0332、ADR-0341)。屏上的话是运营的话:码不进正文,只进技术详情。

const moduleInfo = { title: '货物处置', owner: '小包托运(parcel-shipment)', source: 'docs/adr/0332' };

function requestOf(overrides: Partial<PostIntakeDispositionRequestRow> = {}): PostIntakeDispositionRequestRow {
  return { requestKey: 'RK-1', parcelId: 'DPCL-PARCEL1', origin: 'BOUNDARY_CROSSED_AT_REQUEST', recordedAt: '2026-10-27T09:00:00Z', currentVersion: 0, ...overrides };
}
function itemOf(overrides: Partial<PostIntakeManualItemRow> = {}): PostIntakeManualItemRow {
  return {
    parcelId: 'DPCL-PARCEL1', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL', direction: 'INTERCEPT',
    decidedAt: '2026-10-27T10:00:00Z', currentVersion: 1, supersededByLaterDecision: false,
    nodeQuestion: 'HANDLED_AT', whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T09:00:00Z' }], ...overrides,
  };
}

test('列表:去向集恰是五种;队列行带去前缀的包裹号、为什么等处置与处置次数;摘要只报积压数,截断交给翻页条', () => {
  deepEqual(directionOptions.map((o) => o.id), ['CONTINUE', 'INTERCEPT', 'REDIRECT', 'RETURN', 'TERMINATE_SERVICE']);
  const line = requestQueueRowOf(requestOf({ currentVersion: 2, reason: '客户改主意' }));
  equal(line.title, 'PARCEL1');
  equal(line.parcelId, 'DPCL-PARCEL1');
  equal(line.subtitle, '申请取消时货已收寄 · 客户改主意');
  equal(line.statusText, '已处置 2 次');
  equal(requestQueueRowOf(requestOf()).statusText, '尚未处置');
  equal(requestSummaryText({ outcome: 'POST_INTAKE_DISPOSITION_REQUESTS_LISTED', pendingCount: 5, truncated: true, requests: [requestOf()], page: { size: 1, next: 'c1', total: 5 } }), '待处置 5 票');
});

test('列表:业务行不带英文码与请求键,那些进技术详情;没记下的字段如实说没记下', () => {
  const rows = requestDetailRows(requestOf());
  match(rows.find((r) => r.label === '请求方')!.value, /没有记下/);
  ok(!rows.some((r) => /BOUNDARY_CROSSED|RK-1/.test(r.value)));
  const technical = requestTechnicalRows(requestOf({ authority: 'AUTH-1' }));
  deepEqual(technical.map((r) => r.label), ['包裹标识', '请求键', '来源', '授权', '取消边界前', '取消记录', '决定链尾版本']);
  equal(technical.find((r) => r.label === '请求键')!.value, 'RK-1');
});

test('请求方:客服代录的操作者示姓名,没登姓名示账号标识那一截,不摆发行方那一长串', () => {
  const issuer = 'http://issuer.example/dex';
  const names = new Map([[`${issuer}#SYN-SUB-ANNA`, '合成甲']]);
  equal(requesterLabel(`${issuer}#SYN-SUB-ANNA`, names), '代录 合成甲');
  equal(requesterLabel(`${issuer}#SYN-SUB-BO`, names), '代录 SYN-SUB-BO');
  equal(requesterLabel('CUSTOMER_ACCOUNT:SYN-ACCOUNT-01', names), '客户 SYN-ACCOUNT-01');
});

test('运单详情:客户收寄后要停的那一件说得出何时要停、现在定的是什么去向;都没有答 null', () => {
  const at = (instant: string) => `@${instant}`;
  equal(parcelStopLineOf({}, at), null);
  equal(parcelStopLineOf({ stopRequestedAt: 'T1' }, at), '客户 @T1 要停，货已收寄，等「运单 › 货物处置」定去向');
  equal(
    parcelStopLineOf({ stopRequestedAt: 'T1', disposition: { direction: 'RETURN', version: 2, decidedAt: 'T2' } }, at),
    '客户 @T1 要停；已定退运（第 2 次决定 · @T2）',
  );
  // 运营自己发起的处置没有客户申请那半句。
  equal(parcelStopLineOf({ disposition: { direction: 'INTERCEPT', version: 1, decidedAt: 'T3' } }, at), '已定拦截（第 1 次决定 · @T3）');
});

test('改处置:草案不带请求键(记成运营发起),取代链尾那一份;改送才带目的地;链上一行说清第几次、去向、谁、为什么', () => {
  const chain = [
    { version: 1, supersedes: 0, direction: 'RETURN', source: 'CUSTOMER_REQUEST', requestKey: 'RK-1', decidedBy: 'https://issuer#SYN-SUB-ANNA', basis: '客户要退', decidedAt: '2026-12-09T05:27:19Z' },
    { version: 2, supersedes: 1, direction: 'INTERCEPT', source: 'OPERATOR_INITIATED', decidedBy: 'https://issuer#SYN-SUB-BO', basis: '先扣住', decidedAt: '2026-12-09T06:00:00Z' },
  ];
  deepEqual(redecisionDraftOf('DPCL-1', chain, 'CONTINUE', ' 客户改主意 ', 'X'), { parcel: 'DPCL-1', supersedes: 2, direction: 'CONTINUE', basis: '客户改主意' });
  deepEqual(redecisionDraftOf('DPCL-1', [], 'REDIRECT', '改送', ' 新地址 '), { parcel: 'DPCL-1', supersedes: 0, direction: 'REDIRECT', basis: '改送', destination: '新地址' });
  const line = chainEntryLineOf(chain[0], new Map([['https://issuer#SYN-SUB-ANNA', '合成甲']]));
  match(line, /^第 1 次 · 退运 · /);
  match(line, /合成甲\(回应客户申请\):客户要退$/);
  match(chainEntryLineOf(chain[1]), /SYN-SUB-BO\(运营发起\):先扣住$/);
});

test('列表:空清单是答案,读不到不画成空;翻过第一页的零行不算空清单', () => {
  const emptyAnswer = {
    kind: 'outcome' as const,
    status: 200,
    body: {
      outcome: 'POST_INTAKE_DISPOSITION_REQUESTS_LISTED' as const,
      pendingCount: 0,
      truncated: false,
      requests: [],
      page: { size: 200, next: null, total: 0 },
    },
  };
  equal(requestQueueViewState(emptyAnswer, () => undefined, moduleInfo).kind, 'empty');
  equal(requestQueueViewState(emptyAnswer, () => undefined, moduleInfo, true).kind, 'ready');
  equal(requestQueueViewState({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' }, () => undefined, moduleInfo).kind, 'error');
  equal(requestQueueViewState({ kind: 'unconfigured' } as never, () => undefined, moduleInfo).kind, 'unconfigured');
});

test('决定:草案回应请求、前一版本取链尾,只有改送带目的地', () => {
  const draft = decisionDraftOf(requestOf({ currentVersion: 3 }), 'INTERCEPT', ' 核对后拦截 ', '不该带');
  deepEqual(draft, { parcel: 'DPCL-PARCEL1', supersedes: 3, direction: 'INTERCEPT', requestKey: 'RK-1', basis: '核对后拦截' });
  equal(decisionDraftOf(requestOf(), 'REDIRECT', 'x', ' DEST-1 ').destination, 'DEST-1');
  ok(directionBlockedReason('REDIRECT', '  '));
  equal(directionBlockedReason('REDIRECT', 'D'), undefined);
  equal(directionBlockedReason('RETURN', ''), undefined);
});

test('决定:每格业务答案说人话,结果码只在技术详情;前一份已变不清请求', () => {
  const decided: ApiResult<PostIntakeDispositionDecisionResponseBody> = { kind: 'outcome', status: 201, body: { outcome: 'DECIDED', decision: { version: 1, supersedes: 0, direction: 'INTERCEPT', source: 'CUSTOMER_REQUEST', responsibilityStart: '1', decidedAt: 't', ownerRequests: [{ owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL' }] } } };
  const note = decisionNoteOf('决定', decided);
  equal(note.tone, 'outcome');
  doesNotMatch(note.text, /DECIDED/);
  match(note.text, /第 1 次,拦截/);
  match(note.text, /网点:在网点扣件/);
  equal(note.technical.find((r) => r.label === '结果码')!.value, 'DECIDED');
  ok(decisionClearsRequest(decided));
  const moved: ApiResult<PostIntakeDispositionDecisionResponseBody> = { kind: 'outcome', status: 200, body: { outcome: 'PREDECESSOR_MOVED' } };
  match(decisionNoteOf('决定', moved).text, /刷新清单/);
  ok(!decisionClearsRequest(moved));
  match(decisionNoteOf('决定', { kind: 'outcome', status: 200, body: { outcome: 'FINAL_OUTCOME_STANDS', finalBasis: 'FINAL-1' } }).text, /FINAL-1/);
  equal(decisionNoteOf('决定', { kind: 'notGranted' } as never).tone, 'refused');
  const gone = decisionNoteOf('决定', { kind: 'callerProblem', status: 404, code: 'POST_INTAKE_DISPOSITION_REQUEST_NOT_VISIBLE' });
  match(gone.text, /刷新清单/);
  doesNotMatch(gone.text, /404|NOT_VISIBLE/);
  equal(gone.technical.find((r) => r.label === 'HTTP 状态')!.value, '404');
});

test('登记:被取代的项带标志文案、已登记项带结果;键四段拼成;码进技术详情', () => {
  const superseded = manualItemLineOf(itemOf({ currentVersion: 2, supersededByLaterDecision: true }));
  ok(superseded.superseded);
  match(superseded.supersededText, /第 2 次/);
  equal(manualItemLineOf(itemOf()).supersededText, '');
  const line = manualItemLineOf(itemOf());
  equal(line.parcelNo, 'PARCEL1');
  equal(line.task, '网点:在网点扣件');
  equal(line.decisionText, '第 1 次决定(拦截)');
  equal(line.technical.find((r) => r.label === '动作')!.value, 'HOLD_AT_CONTROL');
  equal(manualItemKeyOf(itemOf()), 'DPCL-PARCEL1#1#NODE_OPERATIONS#HOLD_AT_CONTROL');
  const done = manualItemLineOf(itemOf({ result: { outcome: 'UNABLE', note: '现场找不到', handledBy: 'op-1', handledAt: '2026-10-27T11:00:00Z' } }));
  match(done.resultText, /办不了 · 现场找不到/);
});

test('登记:说明必填;草案带四段键、结果与说明;重放与冲突如实呈现', () => {
  ok(manualResultBlockedReason('  '));
  equal(manualResultBlockedReason('已扣留'), undefined);
  deepEqual(manualResultDraftOf(itemOf(), 'HANDLED', ' 已扣留 '), { parcel: 'DPCL-PARCEL1', decisionVersion: 1, owner: 'NODE_OPERATIONS', action: 'HOLD_AT_CONTROL', outcome: 'HANDLED', note: '已扣留' });
  const item = itemOf({ result: { outcome: 'HANDLED', note: '已扣留', handledBy: 'op', handledAt: 't' } });
  const registered = manualResultNoteOf('登记', { kind: 'outcome', status: 201, body: { outcome: 'REGISTERED', item } });
  match(registered.text, /已登记/);
  doesNotMatch(registered.text, /REGISTERED/);
  match(manualResultNoteOf('登记', { kind: 'outcome', status: 200, body: { outcome: 'ALREADY_REGISTERED', item } }).text, /此前已登记/);
  match(manualResultNoteOf('登记', { kind: 'callerProblem', status: 409, code: 'X' }).text, /另一个结果/);
  match(manualResultNoteOf('登记', { kind: 'callerProblem', status: 404, code: 'POST_INTAKE_MANUAL_ITEM_NOT_VISIBLE' }).text, /刷新清单/);
});

test('读回:按包裹摘要说名下项数与未登记数;待登记清单只报积压数,截断交给翻页条', () => {
  equal(manualSummaryText({ outcome: 'POST_INTAKE_MANUAL_ITEMS_LISTED', pendingCount: 1, truncated: false, items: [itemOf(), itemOf({ owner: 'NETWORK_ROUTING' })] }, 'DPCL-PARCEL1'), '包裹 PARCEL1 共 2 项,其中 1 项还没登记结果');
  equal(manualSummaryText({ outcome: 'POST_INTAKE_MANUAL_ITEMS_LISTED', pendingCount: 250, truncated: true, items: [itemOf()] }), '待办 250 项');
});

test('写入口按授予收起:明确没有才收起,不知道就摆;两种运营决定分开授予', () => {
  equal(mayMakeDecision(undefined, postIntakeDispositionDecision), true);
  const held = heldGrantsOf({ kind: 'outcome', status: 200, body: { outcome: 'OPERATOR_GRANTS_RESOLVED', grants: [], decisions: [postIntakeDispositionDecision] } });
  equal(mayMakeDecision(held, postIntakeDispositionDecision), true);
  equal(mayMakeDecision(held, postIntakeManualItemDecision), false);
});

// Covers: 处置收尾——能登哪几种由现行处置定，登的是现行那一版；没有终局规则如实说未配置，签收还在时指去撤销签收。
test('登记办完:结果随现行处置定,未配置与终局成立各有说法', () => {
  const entry = (version: number, direction: string) => ({
    version, supersedes: version - 1, direction, source: 'OPERATOR_INITIATED', decidedBy: 'x', basis: 'b', decidedAt: '2026-12-01T00:00:00Z',
  });
  deepEqual(completionOptionsOf([entry(1, 'TERMINATE_SERVICE'), entry(2, 'RETURN')]).map((option) => option.id), ['RETURN_COMPLETED']);
  deepEqual(completionOptionsOf([entry(1, 'TERMINATE_SERVICE')]).map((option) => option.id), ['SERVICE_TERMINATED', 'PARCEL_LOST']);
  deepEqual(completionOptionsOf([entry(1, 'INTERCEPT')]), []);
  equal(completionBlockedReason(' ', '2026-12-02T00:00:00Z') === undefined, false);
  equal(completionBlockedReason('SYN-1', null) === undefined, false);
  deepEqual(completionDraftOf('DPCL-1', [entry(1, 'RETURN'), entry(3, 'RETURN')], 'RETURN_COMPLETED', ' SYN-1 ', '2026-12-02T00:00:00Z'), {
    parcel: 'DPCL-1', dispositionVersion: 3, outcome: 'RETURN_COMPLETED', evidence: 'SYN-1', occurredAt: '2026-12-02T00:00:00Z',
  });
  match(completionNoteOf({ kind: 'outcome', status: 200, body: { outcome: 'FINAL_RULE_NOT_DECLARED' } }).text, /^未配置/);
  match(completionNoteOf({ kind: 'outcome', status: 200, body: { outcome: 'FINAL_OUTCOME_STANDS' } }).text, /撤销签收/);
});

test('登记:货在哪先摆出来;已办要选货所在的网点,决定之前就离开的只能登办不了', () => {
  const nameOf = (code: string) => (code === 'SYN-NODE-SIN' ? '新加坡网点' : code);
  match(whereaboutsText(itemOf(), nameOf), /^货在哪:新加坡网点\(/);
  match(whereaboutsText(itemOf({ whereabouts: [] }), nameOf), /没有这件货的记录/);

  const here = manualNodeChoiceOf(itemOf(), nameOf)!;
  deepEqual(here.options, ['SYN-NODE-SIN']);
  match(manualNodeBlockedReason(here, 'HANDLED', '')!, /在哪个网点办的/);
  equal(manualNodeBlockedReason(here, 'HANDLED', 'SYN-NODE-SIN'), undefined);
  equal(manualNodeBlockedReason(here, 'UNABLE', ''), undefined);

  const leftBefore = itemOf({ whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T09:30:00Z' }] });
  match(manualNodeBlockedReason(manualNodeChoiceOf(leftBefore, nameOf), 'HANDLED', '')!, /离开了新加坡网点/);
  const leftAfter = itemOf({ whereabouts: [{ node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T11:30:00Z' }] });
  deepEqual(manualNodeChoiceOf(leftAfter, nameOf)!.options, ['SYN-NODE-SIN']);

  // 装车交出之后货到了下一个网点:先前那个网点照样选得到,摆的仍是此刻在哪;先前选的网点不在选项里就要重选。
  const movedOn = itemOf({
    whereabouts: [
      { node: 'SYN-NODE-KUL', since: '2026-10-27T15:00:00Z' },
      { node: 'SYN-NODE-SIN', since: '2026-10-27T08:00:00Z', leftAt: '2026-10-27T11:30:00Z' },
    ],
  });
  deepEqual(manualNodeChoiceOf(movedOn, nameOf)!.options, ['SYN-NODE-KUL', 'SYN-NODE-SIN']);
  equal(whereaboutsText(movedOn, nameOf).includes('新加坡'), false);
  match(manualNodeBlockedReason(here, 'HANDLED', 'SYN-NODE-KUL')!, /在哪个网点办的/);
  ok(manualNodeChoiceOf(itemOf({ whereabouts: [] }), nameOf)!.unknown);

  // 规划路线:货在路上时没有起运网点可报;不用报网点的动作不问。
  equal(manualNodeChoiceOf({ ...leftAfter, nodeQuestion: 'DEPARTS_FROM' }, nameOf), null);
  equal(manualNodeChoiceOf(itemOf({ nodeQuestion: undefined }), nameOf), null);

  equal(manualResultDraftOf(itemOf(), 'HANDLED', '已扣留', 'SYN-NODE-SIN').node, 'SYN-NODE-SIN');
  equal('node' in manualResultDraftOf(itemOf(), 'UNABLE', '现场找不到', 'SYN-NODE-SIN'), false);
  match(manualResultNoteOf('登记', { kind: 'callerProblem', status: 409, code: 'GOODS_ELSEWHERE' }).text, /货不在你报的那个网点/);
});
