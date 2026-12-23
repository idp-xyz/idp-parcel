import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { draftHomeHash, draftKeyOf, factsAgainst, nextWaiting, productPublishHash, queueRows, queueSections, readPrevious, reviewFacts, shellFacts, stageKey, stageOf, type Standing } from './approval-queue';
import { channelAskOf } from './channel-workspace-address';
import type { PublicationDraftRecord } from './publication-draft-api';
import { emptyNameDirectory } from './ref-links';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const alice = 'http://issuer#alice';
const bob = 'http://issuer#bob';
const standing = (over: Partial<Standing> = {}): Standing => ({ me: alice, mayApprove: true, mayWrite: true, distinct: true, now: Date.parse('2026-12-01T00:00:00Z'), ...over });
function draft(over: Partial<PublicationDraftRecord> = {}): PublicationDraftRecord {
  return {
    kind: 'CREDIT_POLICY',
    objectId: 'SYN-CR-1',
    version: 'v1',
    scope: 'SYN-SCOPE-1',
    effectiveStartsAt: '2026-11-01T00:00:00Z',
    references: [],
    canonicalization: 'PCC-1',
    contentDigest: 'c',
    shellDigest: 's',
    submitter: 'OPERATOR/' + bob,
    submittedAt: '2026-11-20T00:00:00Z',
    status: 'PENDING_APPROVAL',
    readable: true,
    ...over,
  };
}

// Covers: 一份稿轮到谁——规则要换人批时自己交的不算「等你批准」；认不出自己是谁、或一个人能交能批的，都算。
test('等批的分得出轮不轮得到自己', () => {
  const own = draft({ submitter: 'OPERATOR/' + alice });
  equal(stageOf(draft(), standing()), 'approve');
  equal(stageOf(own, standing()), 'others');
  equal(stageOf(own, standing({ distinct: false })), 'approve');
  equal(stageOf(own, standing({ me: null })), 'approve');
  equal(stageOf(draft(), standing({ mayApprove: false })), 'others');
});

// Covers: 退回的要改；读不出内容的哪个状态都没有可批可发的；批过的到了开始那天才发布得了，没有登记权限的只能等人发。
test('退回、读不出、批过的各归各的一段', () => {
  equal(stageOf(draft({ returnReason: '额度写错了' }), standing()), 'revise');
  equal(stageOf(draft({ readable: false, status: 'APPROVED' }), standing()), 'unreadable');
  equal(stageOf(draft({ status: 'APPROVED' }), standing()), 'publish');
  equal(stageOf(draft({ status: 'APPROVED' }), standing({ mayWrite: false })), 'release');
  equal(stageOf(draft({ status: 'APPROVED', effectiveStartsAt: '2027-01-01T00:00:00Z' }), standing()), 'day');
});

const look = { phrase: '', names: emptyNameDirectory, person: (reference: string) => (reference.endsWith('#bob') ? '合成同事' : reference) };

// Covers: 要自己动手的几段在前，段里等得久的在前；检索认类别的中文名、业务范围名称与提交人，几个词要同时满足。
test('按轮到谁分段，检索在各段里找', () => {
  const drafts = [
    draft({ objectId: 'SYN-CR-2', submittedAt: '2026-11-25T00:00:00Z' }),
    draft(),
    draft({ kind: 'CUSTOMER_CONTRACT', objectId: 'SYN-CC-1', scope: 'SYN-SCOPE-2', submitter: 'OPERATOR/' + alice }),
    draft({ kind: 'PRICE_RULE', objectId: 'SYN-PP-1', status: 'APPROVED' }),
  ];
  const sections = queueSections(drafts, standing(), look);
  deepEqual(
    sections.map((s) => [s.stage, s.drafts.map((d) => d.objectId)]),
    [
      ['approve', ['SYN-CR-1', 'SYN-CR-2']],
      ['publish', ['SYN-PP-1']],
      ['others', ['SYN-CC-1']],
    ],
  );
  const find = (phrase: string) => queueSections(drafts, standing(), { ...look, phrase, names: { ...emptyNameDirectory, scopes: new Map([['SYN-SCOPE-2', '合成范围']]) } }).flatMap((s) => s.drafts.map((d) => d.objectId));
  deepEqual(find('合同'), ['SYN-CC-1']);
  deepEqual(find('合成范围'), ['SYN-CC-1']);
  deepEqual(find('合成同事 cr-2'), ['SYN-CR-2']);
  deepEqual(find('没有的'), []);

  const rows = queueRows(sections, new Set([stageKey('approve')]));
  deepEqual(rows.map((r) => [r.kind, r.key]), [
    ['stage', 'stage:approve'],
    ['stage', 'stage:publish'],
    ['draft', 'PRICE_RULE|SYN-PP-1|v1'],
    ['stage', 'stage:others'],
    ['draft', 'CUSTOMER_CONTRACT|SYN-CC-1|v1'],
  ]);
  equal(rows[0].kind === 'stage' && rows[0].count, 2, '收着也说得出几份');
});

// Covers: 批完一份接着批排在它后面的，后面没有了从头来；只剩眼前这份就没有下一份。
test('下一份接在眼前这份后面', () => {
  const [a, b, c] = ['A', 'B', 'C'].map((id) => draft({ objectId: 'SYN-' + id }));
  equal(nextWaiting([a, b, c], draftKeyOf(b), 1), c);
  equal(nextWaiting([a, c], draftKeyOf(b), 1), c, '批过的已经不在里面');
  equal(nextWaiting([a, b, c], draftKeyOf(c), 2), a);
  equal(nextWaiting([a], draftKeyOf(a), 0), undefined);
});

// Covers: 和上一版逐行对——变了的写原来的，几条写在一格的只说动了哪几条，没有了的也列出来，一样的不标。
test('和上一版差在哪逐行说', () => {
  const facts = factsAgainst(
    [
      { label: '额度', value: '2,000.00' },
      { label: '要满足的规则', value: '甲；丙' },
      { label: '公司主体', value: 'SYN-LE' },
      { label: '含不含税', value: '含税' },
    ],
    [
      { label: '额度', value: '1,000.00' },
      { label: '要满足的规则', value: '甲；乙' },
      { label: '公司主体', value: 'SYN-LE' },
      { label: '怎么换算', value: '不换算' },
    ],
  );
  deepEqual(facts, [
    { label: '额度', value: '2,000.00', change: '原来：1,000.00' },
    { label: '要满足的规则', value: '甲；丙', change: '去掉了：乙。加上了：丙' },
    { label: '公司主体', value: 'SYN-LE' },
    { label: '含不含税', value: '含税', change: '上一版没有这一项' },
    { label: '怎么换算', value: '没有了', change: '原来：不换算' },
  ]);
});

// Covers: 指名引用在版本壳上，正文要点没有写到时另列一行；写到了不重复。
test('正文没写到的指名引用另列', () => {
  const shell = { kind: 'CREDIT_POLICY' as const, objectId: 'SYN-CR-1', version: 'v1', scope: 'SYN-SCOPE-1', effectiveStartsAt: '2026-11-01T00:00:00Z' };
  const labels = (references: Record<string, string>) => reviewFacts({ ...shell, references } as Parameters<typeof reviewFacts>[0], 'UTC', emptyNameDirectory).map((f) => f.label);
  equal(labels({ CUSTOMER_CONTRACT: 'SYN-CC-1' }).includes('引用的客户合同'), true);
  equal(labels({}).some((l) => l.startsWith('引用的')), false);
});

const answers = (bodies: Record<string, unknown>) => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = decodeURIComponent(String(input)).replace(/^.*\/api/, '');
    asked.push(path);
    const body = bodies[path];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 500, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return asked;
};
const numbering = (takenVersions: string[]) => ({ outcome: 'COMMERCIAL_VERSION_NUMBERING_READ', nextVersion: 'v9', replacesPendingDraft: false, takenVersions });
const stored = (version: string, status: string, publishedAt?: string) => ({ outcome: 'DRAFT_READ', draft: draft({ version, status, publishedAt, content: { creditPolicy: {} } }) });

// Covers: 上一版是最近发布的那一版，不看版本号叫什么、排在前还是后；批过没发布的不算。没有别的版本才是第一版，没读到不说成第一版。
test('上一版是最近发布的那一版', async () => {
  const number = '/commercial-version-numbering/CREDIT_POLICY/SYN-CR-1';
  const at = '/commercial-publication-draft-readbacks/CREDIT_POLICY/SYN-CR-1/';
  const of = draft({ version: 'v2' });
  const previous = async (bodies: Record<string, unknown>, own = of) => {
    answers(bodies);
    const found = await readPrevious(own);
    return found.on === 'version' ? found.version : found;
  };
  const [v1, v3] = [stored('v1', 'PUBLISHED', '2026-10-01T00:00:00Z'), stored('v3', 'PUBLISHED', '2026-11-01T00:00:00Z')];
  equal(await previous({ [number]: numbering(['v1', 'v2', 'v3']), [at + 'v1']: v1, [at + 'v3']: v3 }), 'v3');
  equal(await previous({ [number]: numbering(['初版', '修订版']), [at + '初版']: stored('初版', 'PUBLISHED', '2026-10-01T00:00:00Z'), [at + '修订版']: stored('修订版', 'APPROVED') }, draft({ version: 'v3' })), '初版');
  equal(await previous({ [number]: numbering(['v1', 'v3']), [at + 'v1']: v1, [at + 'v3']: v3 }, draft({ version: 'v2', status: 'PUBLISHED', publishedAt: '2026-10-15T00:00:00Z' })), 'v1');
  deepEqual(await previous({ [number]: numbering(['v2']) }), { on: 'first' });
  deepEqual(await previous({ [number]: numbering(['v1', 'v2']), [at + 'v1']: stored('v1', 'APPROVED') }), { on: 'unpublished' });
  // 哪一版没读到，就不知道最近发布的是谁。
  deepEqual(await previous({ [number]: numbering(['v1', 'v3']), [at + 'v1']: v1 }), { on: 'unread' });
  // 不是经审批稿发布的那一版没有稿可读。
  deepEqual(await previous({ [number]: numbering(['v1', 'v3']), [at + 'v1']: v1, [at + 'v3']: { outcome: 'DRAFT_NOT_FOUND' } }), { on: 'unread', version: 'v3' });
  deepEqual(await previous({}), { on: 'unread' });
});

// Covers: 正文读不出来的只列版本壳，不把没读出来的列成没填。
test('读不出内容的稿只列版本壳', () => {
  const shell = { kind: 'CUSTOMER_CONTRACT' as const, objectId: 'SYN-CC-1', version: 'v1', scope: 'SYN-SCOPE-1', effectiveStartsAt: '2026-11-01T00:00:00Z', references: { SERVICE_PRODUCT: 'SYN-PRD-1' } };
  deepEqual(shellFacts(shell, emptyNameDirectory).map((f) => f.label), ['业务范围', '有效期', '引用的服务产品']);
});

// Covers: 要改内容去原来填它的那一页，带着编号过去；产品的发布在「产品与渠道」里办。
test('每一类稿都有回去改的地方', () => {
  equal(draftHomeHash(draft()), '#/commercial-policies?register=CREDIT_POLICY&q=SYN-CR-1');
  equal(draftHomeHash(draft({ kind: 'PRICE_RULE', objectId: 'SYN-PP-1' })), '#/commercial-policies?register=PRICE_POLICY&q=SYN-PP-1');
  equal(draftHomeHash(draft({ kind: 'CUSTOMER_CONTRACT', objectId: 'SYN-CC-1' })), '#/party-contracts?q=SYN-CC-1');
  equal(draftHomeHash(draft({ kind: 'SERVICE_PRODUCT', objectId: 'SYN-PRD-1' })).startsWith('#/service-products?'), true);
  equal(draftHomeHash(draft({ kind: 'SUPPLIER_AGREEMENT', objectId: 'SYN-SA-1' })).includes('mode=revise'), true);
  deepEqual(channelAskOf(productPublishHash({ objectId: 'SYN-PRD-1', version: 'v2' })), { open: 'publish', key: 'SYN-PRD-1@v2' });
});
