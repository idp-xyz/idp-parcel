import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ModuleInfo } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import type {
  ChannelSelectionDecisionRecord,
  ChannelSelectionDecisionResponseBody,
  TiedChannelSelectionDecisionsResponseBody,
} from './api';
import {
  candidateRowsOf,
  decisionDetailState,
  decisionRowsOf,
  exclusionAdvice,
  exclusionLabels,
  exclusionWithAdvice,
  rulerWords,
  shipmentDetailHash,
  unselectedStandingNote,
  unselectedStandingWords,
  tiedListViewState,
  tieRulable,
  tieStandingNote,
  tieStandingWords,
} from './channel-selection-decisions';

// 渠道择优决定页的判读（票 label-channel/23）。最容易错的三格：把「此刻没有并列冲突」与「接入渠道未配置」
// 演成同一个空态；把按标识查不到（终局答案）当成故障重试；把四种出局因由折成一句「不可计价」。

const info: ModuleInfo = {
  title: '渠道择优决定',
  owner: 'parcel-shipment',
  source: 'CONTEXT.md',
};
const options = { module: info, endpoint: 'GET /channel-selection-decisions?view=tied' };
const noRetry = () => {};

const tied: ChannelSelectionDecisionRecord = {
  decisionId: 'CSDN-1',
  scope: 'scope-a',
  mapping: 'mapping-1',
  assembledAsOf: '2026-09-04T18:29:00Z',
  rule: 'COST_ONLY',
  decidedAt: '2026-09-04T18:30:00Z',
  conclusion: 'TIED',
  candidates: [
    { candidate: 'cand-a', evaluation: 'eval-a', outcome: 'TIED' },
    { candidate: 'cand-b', outcome: 'TIED' },
    { candidate: 'cand-c', outcome: 'EXCLUDED', exclusion: 'PENDING_EVIDENCE' },
    { candidate: 'cand-d', outcome: 'EXCLUDED', exclusion: 'RATECARD_EXCLUSION' },
  ],
};

const resolved: ChannelSelectionDecisionRecord = {
  ...tied,
  decisionId: 'CSDN-2',
  decidedAt: '2026-09-04T19:30:00Z',
  conclusion: 'SELECTED',
  selectedCandidate: 'cand-a',
  candidates: [
    { candidate: 'cand-a', evaluation: 'eval-a2', outcome: 'SELECTED' },
    { candidate: 'cand-b', evaluation: 'eval-b2', outcome: 'NOT_SELECTED' },
  ],
};

function outcome<Body>(body: Body): ApiResult<Body> {
  return { kind: 'outcome', status: 200, body };
}

test('并列冲突行：结论译回原词，并列的那几家单独列出，出局与落选的不混进去', () => {
  const body: TiedChannelSelectionDecisionsResponseBody = {
    outcome: 'TIED_CHANNEL_SELECTION_DECISIONS_LISTED',
    decisions: [tied],
    page: { size: 200, next: null, total: 1 },
  };
  const rows = decisionRowsOf(body);
  equal(rows.length, 1);
  equal(rows[0].key, 'decision:CSDN-1');
  equal(rows[0].decisionId, 'CSDN-1');
  equal(rows[0].values.conclusion, '几家并列');
  equal(rows[0].values.rule, '只比成本');
  equal(rows[0].values.tiedCandidates, 'cand-a、cand-b');
  equal(rows[0].values.parcel, '');
  equal(rows[0].values.standing, '—');
  const awaiting = decisionRowsOf({
    ...body,
    decisions: [{ ...tied, parcel: 'DPCL-1', tieStanding: 'AWAITING' }],
  });
  equal(awaiting[0].values.parcel, 'DPCL-1');
  equal(awaiting[0].values.standing, '等人裁');
  equal(rows[0].values.candidateCount, '4');
  equal(rows[0].values.decidedAt, '2026-09-04 18:30:00 UTC');
  equal(rows[0].values.assembledAsOf, '2026-09-04 18:29:00 UTC');
});

test('并列的去向：四格各有说法，裁了没建成与已建成各带上裁给了谁，只有等人裁与判不出的还摆裁决', () => {
  const ruling = { candidate: 'cand-b', basis: 'SYN-BASIS', ruledBy: 'OPERATOR/syn-issuer#syn-ruler', ruledAt: '2026-09-04T18:35:00Z' };
  equal(tieStandingWords({ tieStanding: 'AWAITING' }), '等人裁');
  equal(tieStandingWords({ tieStanding: 'AWAITING', ruling }), '已裁给 cand-b,交易还没建成');
  equal(tieStandingWords({ tieStanding: 'ESTABLISHED', establishedTransaction: 'LT-1' }), '已建立交易 LT-1');
  equal(tieStandingWords({ tieStanding: 'ESTABLISHED', establishedTransaction: 'LT-1', ruling }), '已建立交易 LT-1(裁给 cand-b)');
  equal(tieStandingWords({ tieStanding: 'SUPERSEDED' }), '此后又比过一次');
  equal(tieStandingWords({ tieStanding: 'UNTRACEABLE' }), '没记包裹,判不出');
  equal(tieStandingWords({ tieStanding: 'SOMETHING_NEW' }), 'SOMETHING_NEW');
  equal(tieStandingWords({ ruling }), '已裁给 cand-b');

  for (const [standing, rulable] of [['AWAITING', true], ['UNTRACEABLE', true], ['ESTABLISHED', false], ['SUPERSEDED', false]] as const) {
    equal(tieRulable({ conclusion: 'TIED', tieStanding: standing }), rulable, standing);
    ok(tieStandingNote({ tieStanding: standing }), standing);
  }
  equal(tieRulable({ conclusion: 'SELECTED' }), false);
  equal(tieRulable({ conclusion: 'TIED' }), false);
  equal(tieStandingNote({}), null);
  ok(tieStandingNote({ tieStanding: 'AWAITING', ruling })?.includes('没有建成'));
  ok(tieStandingNote({ tieStanding: 'ESTABLISHED', establishedTransaction: 'LT-1' })?.includes('LT-1'));
  equal(rulerWords('OPERATOR/http://127.0.0.1:5556/dex#syn-ruler'), 'syn-ruler');
  equal(rulerWords('SYN-OTHER'), 'SYN-OTHER');
});

test('逐候选明细：评价引用缺席显 —，出局因由四格各自成句、非出局行留空', () => {
  const rows = candidateRowsOf(tied);
  deepEqual(
    rows.map((row) => row.values),
    [
      { candidate: 'cand-a', outcome: '并列', evaluation: 'eval-a', exclusion: '', advice: '' },
      { candidate: 'cand-b', outcome: '并列', evaluation: '—', exclusion: '', advice: '' },
      {
        candidate: 'cand-c',
        outcome: '出局',
        evaluation: '—',
        exclusion: exclusionLabels.PENDING_EVIDENCE,
        advice: exclusionAdvice.PENDING_EVIDENCE,
      },
      {
        candidate: 'cand-d',
        outcome: '出局',
        evaluation: '—',
        exclusion: exclusionLabels.RATECARD_EXCLUSION,
        advice: exclusionAdvice.RATECARD_EXCLUSION,
      },
    ],
  );
  equal(rows[0].key, 'candidate:CSDN-1#cand-a');

  const resolvedRows = candidateRowsOf(resolved);
  equal(resolvedRows[0].values.outcome, '选中');
  equal(resolvedRows[1].values.outcome, '落选');
});

test('词表没收录的词原样示出，不冒充既有一格', () => {
  const rows = candidateRowsOf({
    ...tied,
    candidates: [{ candidate: 'cand-z', outcome: 'WITHDRAWN', exclusion: 'SOMETHING_NEW' }],
  });
  equal(rows[0].values.outcome, 'WITHDRAWN');
  equal(rows[0].values.exclusion, 'SOMETHING_NEW');
});

test('空册是答案：两种看法、不收窄与收窄各一句，与未配置分开', () => {
  const empty = outcome<TiedChannelSelectionDecisionsResponseBody>({
    outcome: 'TIED_CHANNEL_SELECTION_DECISIONS_LISTED',
    decisions: [],
    page: { size: 200, next: null, total: 0 },
  });
  const subject = { scope: 'scope-a', mapping: 'mapping-1' };
  const titles = [
    tiedListViewState(empty, 'awaiting', undefined, 0, noRetry, options),
    tiedListViewState(empty, 'awaiting', subject, 0, noRetry, options),
    tiedListViewState(empty, 'tied', undefined, 0, noRetry, options),
    tiedListViewState(empty, 'tied', subject, 0, noRetry, options),
  ].map((state) => (state.kind === 'empty' ? state.title : state.kind));
  deepEqual(titles, [
    '现在没有等人裁的并列',
    '这个范围与映射下现在没有等人裁的并列',
    '还没有并列过的渠道择优',
    '这个范围与映射下还没有并列过',
  ]);

  const unconfigured = tiedListViewState({ kind: 'unconfigured' }, 'awaiting', undefined, 0, noRetry, options);
  equal(unconfigured.kind, 'unconfigured');

  const ready = tiedListViewState(
    outcome<TiedChannelSelectionDecisionsResponseBody>({
      outcome: 'TIED_CHANNEL_SELECTION_DECISIONS_LISTED',
      decisions: [tied],
      page: { size: 200, next: null, total: 1 },
    }),
    'awaiting',
    undefined,
    1,
    noRetry,
    options,
  );
  equal(ready.kind, 'ready');
  equal(tiedListViewState(null, 'awaiting', undefined, 0, noRetry, options).kind, 'loading');
});

test('单份查阅：查不到是终局答案自成一格，未配置与故障各归各格', () => {
  const found = decisionDetailState(
    outcome<ChannelSelectionDecisionResponseBody>({ outcome: 'CHANNEL_SELECTION_DECISION', decision: resolved }),
    'CSDN-2',
  );
  ok(found.kind === 'decision' && found.decision.selectedCandidate === 'cand-a');

  const notVisible = decisionDetailState(
    { kind: 'callerProblem', status: 404, code: 'CHANNEL_SELECTION_DECISION_NOT_VISIBLE' },
    'CSDN-404',
  );
  deepEqual(notVisible, { kind: 'notVisible', decisionId: 'CSDN-404' });

  const malformed = decisionDetailState({ kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST' }, 'x');
  ok(malformed.kind === 'error' && !malformed.canRetry);

  const noAnswer = decisionDetailState({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' }, 'CSDN-1');
  ok(noAnswer.kind === 'error' && noAnswer.canRetry);

  equal(decisionDetailState({ kind: 'unconfigured' }, 'CSDN-1').kind, 'unconfigured');
  equal(decisionDetailState({ kind: 'loginRequired' }, 'CSDN-1').kind, 'loginRequired');
  equal(decisionDetailState({ kind: 'notGranted' }, 'CSDN-1').kind, 'notGranted');
  equal(decisionDetailState(null, 'CSDN-1').kind, 'loading');
});

test('没选出的决定：行上写运单与各渠道为什么出局，去向说「还没出面单」；面板那一句指人照续办补齐再出面单', () => {
  const unselected: ChannelSelectionDecisionRecord = {
    ...tied,
    decisionId: 'CSDN-9',
    conclusion: 'NONE_QUALIFIED',
    parcel: 'DPCL-9',
    shipmentRequest: 'SR-9',
    documentNumber: 'SYN-WB-9',
    unselectedStanding: 'AWAITING',
    candidates: [
      { candidate: 'cand-a', outcome: 'EXCLUDED', exclusion: 'PENDING_EVIDENCE' },
      { candidate: 'cand-b', outcome: 'EXCLUDED', exclusion: 'CONFLICT' },
    ],
  };
  const [row] = decisionRowsOf({ outcome: 'UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED', decisions: [unselected], page: { size: 50, next: null, total: 1 } });
  equal(row.values.shipment, 'SYN-WB-9');
  equal(row.values.standing, '还没出面单');
  deepEqual(row.values.exclusions.split('\n'), [`cand-a:${exclusionLabels.PENDING_EVIDENCE}`, `cand-b:${exclusionLabels.CONFLICT}`]);
  ok(unselectedStandingNote(unselected)?.includes('出面单'));
  equal(unselectedStandingNote(tied), null);
  equal(unselectedStandingWords({ unselectedStanding: 'ESTABLISHED', establishedTransaction: 'LT-9' }), '已建立交易 LT-9');
  equal(shipmentDetailHash('SR/9'), '#/shipment-request-inquiry/SR%2F9');
  // 两版同时在用指去价格表的后继截止，价卡没登指去登卡或登记取数；四格都有续办。
  ok(exclusionWithAdvice('CONFLICT').includes('后继截止'));
  ok(exclusionWithAdvice('PENDING_EVIDENCE').includes('登记取数'));
  for (const grade of ['PENDING_EVIDENCE', 'RATECARD_EXCLUSION', 'CONFLICT', 'NOT_FORMED']) ok(exclusionAdvice[grade], grade);
  equal(exclusionWithAdvice('SOMETHING_NEW'), 'SOMETHING_NEW');
  equal(exclusionWithAdvice(undefined), '');
  // 屏上不说系统的话：四格因由与续办里没有英文原名。
  for (const words of [...Object.values(exclusionLabels), ...Object.values(exclusionAdvice)]) ok(!/[A-Z_]{4,}/.test(words), words);
});

test('没选出的空清单说清什么会停在这里，不与并列的空态混', () => {
  const empty = tiedListViewState(outcome({ outcome: 'UNSELECTED_CHANNEL_SELECTION_DECISIONS_LISTED', decisions: [], page: { size: 50, next: null, total: 0 } }), 'unselected', undefined, 0, noRetry, options);
  ok(JSON.stringify(empty).includes('没有没选出的'), JSON.stringify(empty));
});
