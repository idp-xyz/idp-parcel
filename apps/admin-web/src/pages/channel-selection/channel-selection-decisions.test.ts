import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  candidateOutcomeLabels,
  costText,
  conclusionLabels,
  decisionTechnicalRows,
  exclusionAdvice,
  exclusionLabels,
  exclusionWithAdvice,
  nextOfDecision,
  shipmentDetailHash,
  tieRulable,
  tieStandingWords,
  unselectedStandingWords,
  wordOf,
} from './channel-selection-decisions';

// Covers: 服务端的结论三格、逐候选结果四格、出局因由七格都有说法；表外的词原样示出，不冒充既有一格。
test('结论、各家结果与出局因由每一格都有说法，认不得的原样示出', () => {
  deepEqual(Object.keys(conclusionLabels), ['SELECTED', 'TIED', 'NONE_QUALIFIED']);
  deepEqual(Object.keys(candidateOutcomeLabels), ['SELECTED', 'NOT_SELECTED', 'EXCLUDED', 'TIED']);
  const exclusions = ['CHANNEL_NOT_OFFERED', 'ACCOUNT_USE_NOT_IN_FORCE', 'AGREEMENT_NOT_IN_FORCE', 'PENDING_EVIDENCE', 'RATECARD_EXCLUSION', 'CONFLICT', 'NOT_FORMED'];
  deepEqual(Object.keys(exclusionLabels), exclusions);
  deepEqual(Object.keys(exclusionAdvice), exclusions);
  equal(new Set(Object.values(exclusionLabels)).size, exclusions.length);
  equal(new Set(Object.values(exclusionAdvice)).size, exclusions.length);
  equal(wordOf(exclusionLabels, 'SOMETHING_NEW'), 'SOMETHING_NEW');
});

// Covers: 说完出了什么事再说去哪里补；没有因由不编，认不得的因由只报原名、不给补法。
test('出局因由连同补法一句话说完', () => {
  equal(exclusionWithAdvice('NOT_FORMED'), `${exclusionLabels.NOT_FORMED}。${exclusionAdvice.NOT_FORMED}`);
  equal(exclusionWithAdvice('SOMETHING_NEW'), 'SOMETHING_NEW');
  equal(exclusionWithAdvice(undefined), '');
});

// Covers: 定了哪家与面单出没出成是两件事：定过而还在等的说「面单还没建成」，不说成等人定。
test('一样便宜的那一次后来怎样', () => {
  const ruling = { candidate: 'SYN-CHANNEL-A', basis: 'SYN-BASIS', ruledBy: 'OPERATOR/SYN', ruledAt: '2026-12-01T00:00:00Z' };
  equal(tieStandingWords({ tieStanding: 'AWAITING' }), '等人定');
  equal(tieStandingWords({ tieStanding: 'AWAITING', ruling }, () => '合成渠道甲'), '定了用合成渠道甲，面单还没建成');
  equal(tieStandingWords({ tieStanding: 'ESTABLISHED', ruling, establishedTransaction: 'SYN-LT-1' }), '定了用SYN-CHANNEL-A，出了面单 SYN-LT-1');
  equal(tieStandingWords({ tieStanding: 'SUPERSEDED', ruling }), '后来又比过一次');
  equal(tieStandingWords({ tieStanding: 'UNTRACEABLE' }), '没记是哪一件，判不出');
  equal(tieStandingWords({}), '—');
});

// Covers: 没选出的那一次后来怎样；已出面单的带出那一笔。
test('一家都用不了的那一次后来怎样', () => {
  equal(unselectedStandingWords({ unselectedStanding: 'AWAITING' }), '还没出面单');
  equal(unselectedStandingWords({ unselectedStanding: 'ESTABLISHED', establishedTransaction: 'SYN-LT-2' }), '后来出了面单 SYN-LT-2');
  equal(unselectedStandingWords({ unselectedStanding: 'SUPERSEDED' }), '后来又比过一次');
  equal(unselectedStandingWords({}), '—');
});

// Covers: 只有还等着人的那一次才说接下来做什么、才给定；后来又比过的、已经出了面单的都不再催。
test('还等着人的才给下一步', () => {
  equal(tieRulable({ conclusion: 'TIED', tieStanding: 'AWAITING' }), true);
  equal(tieRulable({ conclusion: 'TIED', tieStanding: 'SUPERSEDED' }), false);
  equal(tieRulable({ conclusion: 'SELECTED' }), false);
  equal(nextOfDecision({ conclusion: 'TIED', tieStanding: 'AWAITING' }), '等人定用哪家。');
  ok(nextOfDecision({ conclusion: 'TIED', tieStanding: 'AWAITING', ruling: { candidate: 'SYN-CHANNEL-A', basis: 'SYN-BASIS', ruledBy: 'OPERATOR/SYN', ruledAt: '2026-12-01T00:00:00Z' } }).includes('面单没建成'));
  ok(nextOfDecision({ conclusion: 'NONE_QUALIFIED', unselectedStanding: 'AWAITING' }).includes('再出一次面单'));
  equal(nextOfDecision({ conclusion: 'TIED', tieStanding: 'SUPERSEDED' }), '');
  equal(nextOfDecision({ conclusion: 'NONE_QUALIFIED', unselectedStanding: 'ESTABLISHED' }), '');
  equal(nextOfDecision({ conclusion: 'SELECTED' }), '');
});

// Covers: 各家用的计费编号逐家列出；比价没带计费编号的那家照列、留空。
test('技术详情逐家列计费编号，运单链接用委托标识整串', () => {
  const rows = decisionTechnicalRows({
    decisionId: 'CSDN-1',
    scope: 'SYN-SCOPE',
    mapping: 'SYN-MAP',
    parcel: 'DPCL-SYN1',
    assembledAsOf: '2026-09-04T18:29:00Z',
    rule: 'COST_ONLY',
    decidedAt: '2026-09-04T18:30:00Z',
    conclusion: 'TIED',
    candidates: [
      { candidate: 'SYN-CHANNEL-A', evaluation: 'SYN-EVAL-A', outcome: 'TIED' },
      { candidate: 'SYN-CHANNEL-B', outcome: 'EXCLUDED', exclusion: 'PENDING_EVIDENCE' },
    ],
  });
  equal(rows.find((row) => row.label === '比价编号')?.value, 'CSDN-1');
  equal(rows.find((row) => row.label.endsWith('SYN-CHANNEL-A'))?.value, 'SYN-EVAL-A');
  equal(rows.find((row) => row.label.endsWith('SYN-CHANNEL-B'))?.value, '');
  equal(shipmentDetailHash('SHR-SYN/1'), '#/shipment-request-inquiry/SHR-SYN%2F1');
});

// Covers: 各家当时比的成本照币种的小数位写；用不了的、早先没记的不写，也不写成零。
test('当时比的成本', () => {
  equal(costText({ cost: { amount: '1234.5', currency: 'SYN' } }), '1234.5 SYN');
  equal(costText({}), '');
  equal(costText(undefined), '');
});
