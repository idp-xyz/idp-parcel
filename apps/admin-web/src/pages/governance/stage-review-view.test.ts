import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import { deviationLines, stageLabel, verdictText } from './stage-review-view';

// Covers: 阶段评审册三组封闭码的读法；没收录的码原样显示。
test('执行阶段与结论按原词读出，No-Go 带上处理方式', () => {
  equal(stageLabel('SHADOW_RUN'), '影子运行');
  equal(stageLabel('LIMITED_PRODUCTION'), '限量生产');
  equal(stageLabel('SYN_UNKNOWN_STAGE'), 'SYN_UNKNOWN_STAGE');
  equal(verdictText({ verdict: 'GO' }), 'Go');
  equal(verdictText({ verdict: 'NO_GO', disposition: 'FIX_AND_REASSESS' }), 'No-Go · 修复后重评');
  equal(verdictText({ verdict: 'NO_GO', disposition: 'SYN_UNKNOWN' }), 'No-Go · SYN_UNKNOWN');
});

// Covers: 保留偏差一件一行、六件都在；一件不留时说「无」。
test('保留偏差六件照登，没有时说无', () => {
  deepEqual(deviationLines({ deviations: [] }), ['无']);
  const [line] = deviationLines({
    deviations: [
      {
        scope: 'SYN-DEVIATION/lane-latency',
        control: 'SYN-CONTROL/daily-check',
        owner: 'SYN-OWNER/ops',
        closeBy: '2026-09-20T04:00:00Z',
        residualRisk: 'SYN-RISK/visibility',
        acceptanceRef: 'SYN-ACCEPT/r1',
      },
    ],
  });
  match(line, /^SYN-DEVIATION\/lane-latency：SYN-CONTROL\/daily-check；责任人 SYN-OWNER\/ops；.+ 前关闭；残余风险 SYN-RISK\/visibility；接受引用 SYN-ACCEPT\/r1$/);
});
