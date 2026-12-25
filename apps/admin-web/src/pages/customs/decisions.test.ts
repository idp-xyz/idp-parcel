import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { restrictionForms } from './decision-forms';
import { customsDecisionEndpoints, customsDecisionTitles, decisionWords, restrictionDecisionTargets, type CustomsDecisionKind } from './decisions';

test('每个决定口都有地址、叫法与答复词，答复词里没有英文代码', () => {
  for (const kind of Object.keys(customsDecisionEndpoints) as CustomsDecisionKind[]) {
    match(customsDecisionEndpoints[kind], /^\/customs-[a-z-]+$/);
    ok(customsDecisionTitles[kind]);
    const { outcomes, undecided = {} } = decisionWords[kind];
    for (const said of [...Object.values(outcomes), ...Object.values(undecided)]) equal(/[A-Za-z]{3,}/.test(said), false, `${kind}：${said}`);
  }
  equal(new Set(Object.values(customsDecisionTitles)).size, Object.keys(customsDecisionTitles).length);
});

test('同名的答复码各口各说各的，未决的缘故都有话说', () => {
  equal(decisionWords['case-establishment'].outcomes.ESTABLISHED, '已建立清关单');
  equal(decisionWords['regulatory-restriction'].outcomes.ESTABLISHED, '已建立限制');
  ok(decisionWords['case-establishment'].undecided?.CASE_REQUIREMENT_UNCONFIGURED);
  ok(decisionWords['submission-authorization'].undecided?.READINESS_UNCONFIGURED);
  ok(decisionWords['release-gate-verification'].undecided?.GATE_CATALOG_NOT_CONFIGURED);
  ok(decisionWords['case-closure'].undecided?.OBLIGATION_INVENTORY_UNCONFIGURED);
  // 实测定不下和读不到要做的不是一件事。
  const { undecided } = decisionWords['declaration-submission'];
  ok(undecided?.MEMBER_MEASUREMENT_UNDETERMINED.includes('作废'));
  ok(undecided?.MEMBER_MEASUREMENT_UNAVAILABLE.includes('重试'));
});

test('限制页的两个口：地址对，空表交不出去，步骤一个以上照列', () => {
  deepEqual(
    restrictionDecisionTargets.map(({ endpoint }) => endpoint),
    ['POST /customs-regulatory-restrictions', 'POST /customs-regulatory-restriction-releases'],
  );
  for (const form of Object.values(restrictionForms)) equal(buildGuidedPayload(form, initialGuidedValues(form.fields)).ok, false);
  const built = buildGuidedPayload(restrictionForms['regulatory-restriction'], { restrictionId: 'R', decision: 'D', constrains: ['OUTBOUND_RELEASE', 'FINAL_DELIVERY'] });
  deepEqual(built.ok && built.payload.constrains, ['OUTBOUND_RELEASE', 'FINAL_DELIVERY']);
});
