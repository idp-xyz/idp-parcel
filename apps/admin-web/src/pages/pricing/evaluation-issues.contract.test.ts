import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluationIssueCodesShownAsWritten, evaluationIssueLabels, evaluationIssueText } from './presentation';

// 评价问题码的中文词表对着 Go 源核：引擎加了码、词表没跟上就红，那一码的英文排障句会原样上到试算结果上；
// 词表里留着引擎已经没有的码也红。路径相对 apps/admin-web：scripts/run-tests.mjs 固定以它为 cwd 起 node --test。

function sorted(codes: Iterable<string>): string[] {
  return [...new Set(codes)].sort();
}

test('评价问题码：引擎写下的每个码都有中文或原样上屏，词表里没有引擎已经没有的码', () => {
  const source = readFileSync('../../internal/parcelpricing/domain/evaluation.go', 'utf8');
  const literal = [...source.matchAll(/new(?:Series)?EvaluationIssue\("([A-Z_]+)"/g)].map((match) => match[1]!);
  const constant = [...source.matchAll(/^const [A-Za-z]+Issue = "([A-Z_]+)"$/gm)].map((match) => match[1]!);
  ok(literal.length > 0 && constant.length > 0, '一个问题码都没读出来');
  deepEqual(
    sorted([...Object.keys(evaluationIssueLabels), ...evaluationIssueCodesShownAsWritten]),
    sorted([...literal, ...constant]),
  );
});

test('问题项上屏用中文，排除条款原样用租户写的条款，不认得的码退回原句', () => {
  equal(
    evaluationIssueText({ code: 'ZONE_UNRESOLVED', message: 'parcel pricing: zone unresolved: no entry for destination 99' }),
    evaluationIssueLabels.ZONE_UNRESOLVED,
  );
  equal(evaluationIssueText({ code: 'EXCLUDED_BY_RATE_CARD', message: 'SYN-EXCL-01: 单件超 30 公斤不收（合成）' }), 'SYN-EXCL-01: 单件超 30 公斤不收（合成）');
  equal(evaluationIssueText({ code: 'SOMETHING_NEW', message: 'raw' }), 'raw');
});
