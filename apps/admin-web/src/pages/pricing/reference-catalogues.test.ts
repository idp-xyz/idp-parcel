import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  catalogueChoices,
  catalogueDraftProblems,
  cataloguePayloadOf,
  catalogueReviewStatus,
  correctionDraftOf,
  emptyCatalogueDraft,
  parseCatalogueEntries,
  type CatalogueDraft,
  type ReferenceCatalogueRecord,
} from './reference-catalogues';

// 本文件钉分区与偏远表登记表单的纯逻辑：粘进来的两列表格拆成条目，前缀位数与重复在本地就指出是哪一行；只拦送上去
// 必然被拒的格，区间与更正关系留给服务端；可缺的键缺席而不是空串。

const filled: CatalogueDraft = {
  ...emptyCatalogueDraft,
  catalogueId: 'SYN-ZONE-US-LAX',
  catalogueVersion: 'v1',
  kind: 'ZONE',
  sourceIdentifier: 'SYN-CARRIER zone chart 2026',
  originScope: 'POSTAL_PREFIXES',
  originPrefixes: '900, 901',
  prefixLength: '3',
  entriesText: '100\t8\n902,2\n331 7\n',
  effectiveFrom: '2026-12-01',
};

test('从表格粘进来的两列拆成条目，制表符、逗号与空格都认', () => {
  const { entries, problems } = parseCatalogueEntries(filled.entriesText, 3);
  deepEqual(problems, []);
  deepEqual(entries, [
    { prefix: '100', value: '8' },
    { prefix: '902', value: '2' },
    { prefix: '331', value: '7' },
  ]);
});

test('前缀位数不对、重复、格数不对，都指出是第几行', () => {
  const { entries, problems } = parseCatalogueEntries('100,8\n10,2\n100,3\n331\n', 3);
  equal(entries.length, 1);
  deepEqual(problems, [
    '第 2 行的前缀「10」不是 3 位。',
    '第 3 行的前缀「100」重复了。',
    '第 4 行要是「前缀,取值」两格，现在是 1 格。',
  ]);
});

test('空草稿不预选任何一格，缺什么就说什么', () => {
  const problems = catalogueDraftProblems(emptyCatalogueDraft);
  ok(problems.includes('选种类。'));
  ok(problems.includes('选始发地范围。'));
  ok(problems.includes('粘贴映射，每行一条「前缀,取值」。'));
  deepEqual(catalogueDraftProblems(filled), []);
});

test('载荷：日期按当天零点（UTC），不分始发地时不带前缀，截止与更正缺席', () => {
  const payload = cataloguePayloadOf({ ...filled, originScope: 'INDEPENDENT' });
  equal(payload.effectiveFrom, '2026-12-01T00:00:00Z');
  deepEqual(payload.origin, { scope: 'INDEPENDENT' });
  equal(payload.prefixLength, 3);
  equal('effectiveTo' in payload, false);
  equal('correction' in payload, false);
  deepEqual(cataloguePayloadOf(filled).origin, { scope: 'POSTAL_PREFIXES', prefixes: ['900', '901'] });
});

test('更正此版本：照原版预填映射，版本留空，更正指回原版且理由要人填', () => {
  const record: ReferenceCatalogueRecord = {
    catalogueId: 'SYN-ZONE-US-LAX',
    catalogueVersion: 'v1',
    kind: 'ZONE',
    sourceIdentifier: 'SYN-CARRIER zone chart 2026',
    registrant: 'https://id.syn.example/dex#SYN-OPERATOR-01',
    origin: { scope: 'INDEPENDENT' },
    prefixLength: 3,
    entries: [{ prefix: '100', value: '8' }],
    effectiveFrom: '2026-12-01T00:00:00Z',
    contentDigest: 'sha256:x',
    registeredAt: '2026-12-01T00:00:00Z',
    reviewCount: 0,
    approvedReviewCount: 0,
  };
  const draft = correctionDraftOf(record);
  equal(draft.catalogueVersion, '');
  equal(draft.priorVersion, 'v1');
  equal(draft.entriesText, '100,8');
  ok(catalogueDraftProblems(draft).includes('更正要同时填被更正的版本与更正理由。'));
  equal(catalogueReviewStatus(record).label, '待复核');
  equal(
    catalogueReviewStatus({ lastReview: { reviewedAt: '', decision: 'APPROVED', reviewer: '', basis: '' } }).label,
    '已复核通过',
  );
});

test('价卡参考数据的候选按种类分，每个目录取最近登记的那一版报复核状态', () => {
  const record = (catalogueId: string, catalogueVersion: string, kind: string, registeredAt: string, approved: boolean): ReferenceCatalogueRecord => ({
    catalogueId,
    catalogueVersion,
    kind,
    sourceIdentifier: 'SYN-SOURCE',
    registrant: 'SYN-OPERATOR',
    origin: { scope: 'INDEPENDENT' },
    prefixLength: 2,
    entries: [{ prefix: '01', value: 'SYN-A' }],
    effectiveFrom: '2026-01-01T00:00:00Z',
    contentDigest: 'SYN-DIGEST',
    registeredAt,
    reviewCount: approved ? 1 : 0,
    approvedReviewCount: approved ? 1 : 0,
    lastReview: approved ? { reviewedAt: registeredAt, decision: 'APPROVED', reviewer: 'SYN-OPERATOR', basis: 'SYN-BASIS' } : undefined,
  });
  const choices = catalogueChoices(
    [
      record('SYN-ZONE-B', 'v1', 'ZONE', '2026-01-02T00:00:00Z', true),
      record('SYN-ZONE-A', 'v1', 'ZONE', '2026-01-01T00:00:00Z', true),
      record('SYN-ZONE-A', 'v2', 'ZONE', '2026-01-03T00:00:00Z', false),
      record('SYN-REMOTE-A', 'v1', 'REMOTE_TIER', '2026-01-01T00:00:00Z', true),
    ],
    'ZONE',
  );
  deepEqual(choices, [
    { catalogueId: 'SYN-ZONE-A', note: 'v2 · 待复核 · 1 条' },
    { catalogueId: 'SYN-ZONE-B', note: 'v1 · 已复核通过 · 1 条' },
  ]);
  deepEqual(catalogueChoices([], 'ZONE'), []);
});
