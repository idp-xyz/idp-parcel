import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  releaseBasisBlockedReason,
  signalEpisodeEndConfirmText,
  signalEpisodeEndDraftOf,
  signalEpisodeEndOutcomeText,
} from './signal-episode-end';

test('结束信号：依据必填；载荷指名包裹、类型与哪一期，依据去掉首尾空白', () => {
  equal(releaseBasisBlockedReason('   '), '请先写明凭什么说这条信号已经过去');
  equal(releaseBasisBlockedReason(' SYN-RELEASE/FULL-1 '), undefined);
  deepEqual(signalEpisodeEndDraftOf({ parcel: 'SYN-DPCL-1', kind: 'DEPARTURE_GATE_BLOCKED', episodeId: 'SYN-EPS-1' }, ' SYN-RELEASE/FULL-1 '), {
    parcel: 'SYN-DPCL-1',
    signalKind: 'DEPARTURE_GATE_BLOCKED',
    episodeId: 'SYN-EPS-1',
    releaseBasis: 'SYN-RELEASE/FULL-1',
  });
  match(signalEpisodeEndConfirmText('SYN-DPCL-1', '放行检查拦下出发', ' SYN-RELEASE/FULL-1 '), /依据：SYN-RELEASE\/FULL-1。结束之后不能撤回/);
});

test('结束信号的答复：已结束的那一格写出先落下的依据，不让人以为这次填的生效了', () => {
  equal(signalEpisodeEndOutcomeText({ outcome: 'ENDED', releaseBasis: 'SYN-A', endedAt: '2026-12-01T07:40:00Z' }), '已结束这条信号。');
  match(
    signalEpisodeEndOutcomeText({ outcome: 'ALREADY_ENDED', releaseBasis: 'SYN-FIRST', endedAt: '2026-12-01T07:40:00Z' }),
    /此前已经结束（.+），这次没有改动；在册的依据是：SYN-FIRST。/,
  );
  equal(signalEpisodeEndOutcomeText({ outcome: 'NOT_FOUND' }), '找不到这条信号，可能列表已经过时，请刷新后再看。');
  match(signalEpisodeEndOutcomeText({ outcome: 'NOT_ACCEPTED' }), /没有受理/);
  equal(signalEpisodeEndOutcomeText({ outcome: 'SOMETHING_NEW' }), '结束信号已处理，结果见技术详情。');
});
