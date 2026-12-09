import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { caseDecisionTargets, customsDecisionEndpoints, customsDecisionHints, customsDecisionTitles, restrictionDecisionTargets } from './decisions';
import { casesTabOf } from './cases-address';

test('清关的每个运营决定口都有路径、标题与填写提示', () => {
  for (const kind of Object.keys(customsDecisionEndpoints) as (keyof typeof customsDecisionEndpoints)[]) {
    match(customsDecisionEndpoints[kind], /^\/customs-[a-z-]+$/);
    ok(customsDecisionTitles[kind].length > 0, kind);
    ok(customsDecisionHints[kind].includes('请填'), kind);
  }
});

test('清关单页挂十三个口、限制页挂两个口，选册键不重复', () => {
  deepEqual(
    caseDecisionTargets.map((target) => target.id),
    [
      'case-establishment',
      'readiness-registration',
      'readiness-revocation',
      'submission-authorization',
      'declaration-submission',
      'manual-lodgement',
      'external-result-entry',
      'manifest-reference-entry',
      'manifest-revision-entry',
      'release-gate-verification',
      'obligation-catalog',
      'obligation-item',
      'case-closure',
    ],
  );
  deepEqual(
    restrictionDecisionTargets.map((target) => target.endpoint),
    ['POST /customs-regulatory-restrictions', 'POST /customs-regulatory-restriction-releases'],
  );
  const ids = [...caseDecisionTargets, ...restrictionDecisionTargets].map((target) => target.id);
  equal(new Set(ids).size, ids.length);
});

test('运营决定签在地址里认得出来', () => {
  equal(casesTabOf('#/customs-cases?tab=decisions'), 'decisions');
});

test('录入海关结果的提示说清放行内容怎么填、标识会加前缀，答复词用它自己的那一份', () => {
  const hint = customsDecisionHints['external-result-entry'];
  for (const word of ['release', 'FULL', 'PARTIAL', 'CONDITIONAL', 'authority', 'original', 'MANUAL/']) ok(hint.includes(word), word);
  const target = caseDecisionTargets.find((candidate) => candidate.id === 'external-result-entry');
  equal(target?.outcomeLabels.EXISTING_RESULT, '这条结果已经录过，内容相同');
  ok(target?.undecidedReasonLabels?.RELEASE_SEMANTICS_UNINTERPRETED);
});

test('申报提交的未决把实测定不下和读不到分开，并说出恢复动作', () => {
  const target = caseDecisionTargets.find((candidate) => candidate.id === 'declaration-submission');
  ok(target?.undecidedReasonLabels?.MEMBER_MEASUREMENT_UNDETERMINED?.includes('采用'));
  ok(target?.undecidedReasonLabels?.MEMBER_MEASUREMENT_UNDETERMINED?.includes('作废'));
  ok(target?.undecidedReasonLabels?.MEMBER_MEASUREMENT_UNAVAILABLE?.includes('重试'));
});

// Covers: 建清关单答 ESTABLISHED 时说「已建立清关单」，不借限制口那句；放行检查与关闭的未决原因有中文。
test('同名答复码各口各说各的，未决原因不露原名', () => {
  const words = (id: string) => [...caseDecisionTargets, ...restrictionDecisionTargets].find((candidate) => candidate.id === id);
  equal(words('case-establishment')?.outcomeLabels.ESTABLISHED, '已建立清关单');
  equal(words('regulatory-restriction')?.outcomeLabels.ESTABLISHED, '已建立限制');
  ok(words('case-establishment')?.undecidedReasonLabels?.CASE_REQUIREMENT_UNCONFIGURED);
  ok(words('submission-authorization')?.undecidedReasonLabels?.READINESS_UNCONFIGURED);
  ok(words('declaration-submission')?.undecidedReasonLabels?.AUTHORITY_UNCONFIGURED);
  ok(words('release-gate-verification')?.undecidedReasonLabels?.GATE_CATALOG_NOT_CONFIGURED);
  ok(words('case-closure')?.undecidedReasonLabels?.OBLIGATION_INVENTORY_UNCONFIGURED);
  for (const id of ['case-establishment', 'release-gate-verification', 'case-closure']) ok(words(id)?.outcomeLabels.UNDECIDED, id);
});
