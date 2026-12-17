import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { claimKindWord } from '../party/claim-deadline-terms';
import { noReferenceTitles } from '../party/reference-titles';
import type { ClaimTermRecord } from './claim-api';
import { claimKindOptions, claimMaterialOptions, claimTermNameProblem, claimTermNames, claimTermSaveText, titlesWithClaimTerms } from './claim-terms';

const terms: ClaimTermRecord[] = [
  { kind: 'CLAIM_KIND', ref: 'CLK-1', name: '受潮' },
  { kind: 'CLAIM_MATERIAL', ref: 'CLM-1', name: '开箱视频' },
];

test('租户登记的类型按名字念；随产品的照词典，哪一处都没有的照原样', () => {
  const names = claimTermNames(terms);
  equal(claimKindWord('CLK-1', names), '受潮');
  equal(claimKindWord('LOSS', names), '丢失');
  equal(claimKindWord('SYN-CLAIM-OTHER', names), 'SYN-CLAIM-OTHER');
});

test('索赔类型的候选：随产品的在前，租户登记的接着，别处早先手写的垫底，不重复', () => {
  const options = claimKindOptions(terms, ['LOSS', 'SYN-CLAIM-OTHER', 'CLK-1']);
  deepEqual(options.slice(-2), [
    { value: 'CLK-1', label: '受潮' },
    { value: 'SYN-CLAIM-OTHER', label: 'SYN-CLAIM-OTHER' },
  ]);
  equal(options.filter((option) => option.value === 'LOSS').length, 1);
  equal(options.some((option) => option.value === 'CLM-1'), false);
});

test('参考配置读不到时材料的候选仍有租户登记的与早先写过的', () => {
  deepEqual(claimMaterialOptions(null, terms, ['SYN-MATERIAL-OLD', 'CLM-1']), [
    { value: 'CLM-1', label: '开箱视频' },
    { value: 'SYN-MATERIAL-OLD', label: 'SYN-MATERIAL-OLD' },
  ]);
});

test('名字并进标题表；参考配置还没读回时不掺，空表照旧是「还没读到」', () => {
  equal(titlesWithClaimTerms(noReferenceTitles, terms), noReferenceTitles);
  equal(titlesWithClaimTerms(new Map([['C/a@v1', '索赔函']]), terms).get('CLM-1'), '开箱视频');
});

test('登名字前拦空的、过长的、与随产品或本公司已有的重名；改名不与自己比', () => {
  const own = [terms[0]];
  equal(claimTermNameProblem('  ', ['丢失'], own), '请写一个名字。');
  equal(claimTermNameProblem('长'.repeat(61), ['丢失'], own), '名字最多 60 个字。');
  equal(claimTermNameProblem(' 丢失 ', ['丢失'], own), '「丢失」系统里已经有了，直接选用。');
  equal(claimTermNameProblem('受潮', ['丢失'], own), '「受潮」已经登记过了。');
  equal(claimTermNameProblem('受潮', ['丢失'], own, 'CLK-1'), null);
  equal(claimTermNameProblem('包装破损', ['丢失'], own), null);
});

test('登记的答复：登上、改名与先前已有都算成了，重名与找不到不算', () => {
  equal(claimTermSaveText({ outcome: 'TERM_REGISTERED', term: terms[0] }).saved, true);
  equal(claimTermSaveText({ outcome: 'TERM_RENAMED', term: terms[0] }).saved, true);
  equal(claimTermSaveText({ outcome: 'TERM_ALREADY_REGISTERED', term: terms[0] }).saved, true);
  equal(claimTermSaveText({ outcome: 'TERM_NAME_TAKEN' }).saved, false);
  equal(claimTermSaveText({ outcome: 'TERM_NOT_FOUND' }).saved, false);
});
