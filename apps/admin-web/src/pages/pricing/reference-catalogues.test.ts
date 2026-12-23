import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import {
  catalogueChoices,
  catalogueDraftIssues,
  cataloguePayloadOf,
  catalogueReviewStatus,
  correctionDraftOf,
  emptyCatalogueDraft,
  entryChanges,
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
    '第 2 行的邮编「10」不是 3 位。',
    '第 3 行的邮编「100」重复了。',
    '第 4 行要有邮编和取值两格，现在是 1 格。',
  ]);
});

// Covers: 缺的那一格各说各的；更正要换版本号、写凭据；止点早于起点、贴错的行都在本地拦下。
test('空草稿不预选任何一格，缺什么就在那一格说', () => {
  deepEqual(Object.keys(catalogueDraftIssues(emptyCatalogueDraft)).sort(), ['catalogueId', 'catalogueVersion', 'effectiveFrom', 'entriesText', 'kind', 'originScope', 'sourceIdentifier']);
  deepEqual(catalogueDraftIssues(filled), {});
  deepEqual(Object.keys(catalogueDraftIssues({ ...filled, effectiveTo: '2026-11-30' })), ['effectiveTo']);
  deepEqual(Object.keys(catalogueDraftIssues({ ...filled, priorVersion: 'v1' })).sort(), ['catalogueVersion', 'correctionBasis']);
  match(catalogueDraftIssues({ ...filled, entriesText: '100,8\n10,2' }).entriesText!, /第 2 行/);
});

// Covers: 只看邮编那一格认表头，取值是中文的头一条不能丢。
test('表头跳过，取值写中文的头一条留着', () => {
  equal(parseCatalogueEntries('邮编,分区\n100,8', 3).entries.length, 1);
  deepEqual(parseCatalogueEntries('100\t偏远一区\n101\t偏远二区', 3).entries, [{ prefix: '100', value: '偏远一区' }, { prefix: '101', value: '偏远二区' }]);
});

test('更正动了哪几条邮编', () => {
  const at = (prefix: string, value: string) => ({ prefix, value });
  deepEqual(entryChanges([at('100', '8'), at('200', '3')], [at('100', '7'), at('300', '4')]), [
    { prefix: '100', was: '8', now: '7' },
    { prefix: '200', was: '3', now: undefined },
    { prefix: '300', was: undefined, now: '4' },
  ]);
});

// Covers: 按业务时区的一天落成时刻，最后一天含在内。
test('载荷：不分始发地时不带前缀，截止与更正缺席', () => {
  equal(cataloguePayloadOf({ ...filled, effectiveTo: '2026-12-31' }).effectiveTo, '2027-01-01T00:00:00Z');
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
  equal(draft.effectiveFrom, '2026-12-01');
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

test('粘进来带着表头的，跳过表头；纯字母的邮编不当成表头', () => {
  deepEqual(parseCatalogueEntries('邮编,分区\n005,Z1\n006,Z2', 3), { entries: [{ prefix: '005', value: 'Z1' }, { prefix: '006', value: 'Z2' }], problems: [] });
  deepEqual(parseCatalogueEntries('Zip Prefix\tZone\n005\tZ1', null).entries, [{ prefix: '005', value: 'Z1' }]);
  deepEqual(parseCatalogueEntries('SW,1\nNE,2', 2).entries.length, 2);
});
