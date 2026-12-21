import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  caseDecisionTargets,
  customsDecisionEndpoints,
  customsDecisionHints,
  customsDecisionTitles,
  restrictionDecisionTargets,
  submitDeclarationWithHandling,
} from './decisions';
import { casesTabOf } from './cases-address';

// 每个口都是逐格表单，报文键名在页面上没有地方可填：说明里出现键名，读的人找不到它指哪一格。
test('清关的每个运营决定口都有路径、标题与说明，说明里不出现报文键名', () => {
  for (const kind of Object.keys(customsDecisionEndpoints) as (keyof typeof customsDecisionEndpoints)[]) {
    match(customsDecisionEndpoints[kind], /^\/customs-[a-z-]+$/);
    ok(customsDecisionTitles[kind].length > 0, kind);
    ok(customsDecisionHints[kind].length > 0, kind);
    equal(/[a-z]/.test(customsDecisionHints[kind]), false, kind);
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
  for (const word of ['放行种类', '放行机构', '条件原文', 'MANUAL/']) ok(hint.includes(word), word);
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

// Covers: dox/contexts/customs-compliance.md「报关费」——申报的报文是封闭的，由谁报关另走一口；申报没落册就不写，写不成不改申报的答复。
test('申报提交带着由谁报关：先交申报、再写由谁报关，第二口没写成说去哪里补', async () => {
  const calls: { path: string; body: unknown }[] = [];
  const post = (answers: Record<string, unknown>) =>
    (<Body>(path: string, body: unknown) => {
      calls.push({ path, body });
      return Promise.resolve({ kind: 'outcome', status: 200, body: answers[path] as Body } as const);
    });
  const submission = customsDecisionEndpoints['declaration-submission'];
  const snapshot = { unitId: 'SYN-DU-1', caseId: 'SYN-CASE', handling: 'ENTRUSTED/SYN-BROKER' };

  const landed = await submitDeclarationWithHandling(
    snapshot,
    post({ [submission]: { outcome: 'DECLARATION_SUBMITTED' }, '/customs-declaration-handlings': { outcome: 'HANDLING_STATED' } }),
  );
  deepEqual(calls, [
    { path: submission, body: { unitId: 'SYN-DU-1', caseId: 'SYN-CASE' } },
    { path: '/customs-declaration-handlings', body: { unitId: 'SYN-DU-1', handling: 'ENTRUSTED', agreement: 'SYN-BROKER' } },
  ]);
  ok(landed.kind === 'outcome' && landed.body.outcome === 'DECLARATION_SUBMITTED' && landed.body.pageLines?.[0].includes('已一起写下'));

  const refused = await submitDeclarationWithHandling(
    snapshot,
    post({ [submission]: { outcome: 'EXISTING_VERSION' }, '/customs-declaration-handlings': { outcome: 'HANDLING_NOT_ACCEPTED', cause: '改写要说明原因。' } }),
  );
  ok(refused.kind === 'outcome' && refused.body.outcome === 'EXISTING_VERSION');
  ok(refused.kind === 'outcome' && refused.body.pageLines?.[0].includes('改写要说明原因。到「报关批次」签'));

  calls.length = 0;
  await submitDeclarationWithHandling(snapshot, post({ [submission]: { outcome: 'NOT_AUTHORIZED' } }));
  await submitDeclarationWithHandling({ unitId: 'SYN-DU-1' }, post({ [submission]: { outcome: 'DECLARATION_SUBMITTED' } }));
  deepEqual(calls.map((call) => call.path), [submission, submission]);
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
