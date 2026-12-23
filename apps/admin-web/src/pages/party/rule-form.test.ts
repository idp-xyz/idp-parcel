import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { KnownVersion } from './known-versions';
import { emptyAuthorizationRuleDraft } from './authorization-rule-form';
import { emptyCreditPolicyDraft, type CreditPolicyDraft } from './credit-policy-form';
import type { PublicationDraftRecord } from './publication-draft-api';
import { emptyAcceptanceRulePackageDraft } from './acceptance-rule-package-form';
import { emptyServiceRuleDraft } from './customer-service-rule-form';
import { authorizationBook, controlBook, creditBook, packageBook, serviceBook } from './rule-books';
import { emptyControlPolicyDraft } from './pre-acceptance-financial-control-policy-form';
import { contractBook, contractDraftOfPayload, newContract } from './contract-book';
import { payloadOf as contractPayload } from './customer-contract-form';
import { payloadOfDraft, placed, REFERENCE, rivalsOf, ruleProblems, shownPaths, twinsOf, yieldIssues } from './rule-form';

const zone = 'Asia/Shanghai';
const version = (over: Partial<KnownVersion>): KnownVersion => ({ objectId: 'SYN-CR-1', version: 'v1', scope: 'SYN-SC', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', ...over });
const credit = (over: Partial<CreditPolicyDraft> = {}): CreditPolicyDraft => ({
  ...emptyCreditPolicyDraft(),
  objectId: 'SYN-CR-1',
  scope: 'SYN-SC',
  effectiveStartsAt: '2026-03-01T00:00',
  legalEntity: 'SYN-LE',
  authorityLevel: 'L1',
  chargeType: '运费',
  limitMinor: '100',
  ...over,
});
const of = { zone, needsCode: false, rivals: [] as KnownVersion[], lands: true, reference: '' };

test('要让位的只有同一条、同一范围、还在用、日子碰得上的几版；读面不带状态时一版也不认', () => {
  const versions = [
    version({}),
    version({ version: 'v2', scope: 'SYN-OTHER' }),
    version({ version: 'v3', status: 'RETIRED' }),
    version({ version: 'v4', effectiveEndsAt: '2026-02-01T00:00:00Z' }),
    version({ version: 'v5', status: undefined }),
    version({ objectId: 'SYN-CR-2', version: 'v6' }),
  ];
  deepEqual(rivalsOf(versions, credit(), zone).map((v) => v.version), ['v1']);
  deepEqual(rivalsOf(versions, credit({ effectiveStartsAt: '' }), zone), [], '还没选哪天起，不判');
});

test('别的编号管着同一格、日子又碰上才提醒；同一编号的旧版走让位，不算撞', () => {
  const others = [
    { version: version({ objectId: 'SYN-CR-2' }), draft: credit({ objectId: 'SYN-CR-2' }) },
    { version: version({ objectId: 'SYN-CR-3' }), draft: credit({ objectId: 'SYN-CR-3', chargeType: '关税' }) },
    { version: version({ objectId: 'SYN-CR-4', status: 'EXPIRED' }), draft: credit({ objectId: 'SYN-CR-4' }) },
    { version: version({ objectId: 'SYN-CR-5', effectiveEndsAt: '2026-02-01T00:00:00Z' }), draft: credit({ objectId: 'SYN-CR-5' }) },
    { version: version({}), draft: credit() },
  ];
  deepEqual(twinsOf(creditBook, others, credit(), zone).map((v) => v.objectId), ['SYN-CR-2']);
  deepEqual(twinsOf(creditBook, others, credit({ chargeType: '' }), zone), [], '还没填全不算格子');
  // 授予的范围空着就是跟业务范围走，比的时候要先补上。
  const grant = (objectId: string, scope: string) => ({ ...emptyAuthorizationRuleDraft(), objectId, body: 'grant' as const, scope: 'SYN-SC', effectiveStartsAt: '2026-03-01T00:00', grant: { ...emptyAuthorizationRuleDraft().grant, action: 'MANUAL_REVIEW', legalEntity: 'SYN-LE', level: 'OPERATION_DECISION_HOLDER', scope } });
  equal(twinsOf(authorizationBook, [{ version: version({ objectId: 'SYN-AU-1' }), draft: grant('SYN-AU-1', 'SYN-SC') }], grant('', ''), zone).length, 1);
});

test('撞不撞照接单时选的那几样比：范围不同的不撞，接单不看的那一样不同照样撞', () => {
  const clash = <D extends { objectId: string }>(book: Parameters<typeof twinsOf<D & CreditPolicyDraft>>[0], mine: D, theirs: D) =>
    twinsOf(book, [{ version: version({ objectId: 'SYN-OTHER' }), draft: { ...theirs, objectId: 'SYN-OTHER' } as D & CreditPolicyDraft }], mine as D & CreditPolicyDraft, zone).length > 0;
  equal(clash(creditBook, credit(), credit({ scope: 'SYN-SC-2' })), false, '信用政策只在同一业务范围里比');
  const shell = { objectId: '', scope: 'SYN-SC', effectiveStartsAt: '2026-03-01T00:00' };
  const cancels = (scope: string, party: string) => ({ ...emptyAuthorizationRuleDraft(), ...shell, scope, rows: [{ party, rule: 'R' }] });
  equal(clash(authorizationBook as never, cancels('SYN-SC', 'CUSTOMER'), cancels('SYN-SC', 'OPERATIONS')), true, '一个范围里只认一份「谁能取消」');
  equal(clash(authorizationBook as never, cancels('SYN-SC', 'CUSTOMER'), cancels('SYN-SC-2', 'CUSTOMER')), false);
  equal(clash(authorizationBook as never, cancels('SYN-SC', ''), cancels('SYN-SC', '')), false, '只指名价格政策的不算');
  const pack = (legalEntity: string, contract = '') => {
    const draft = emptyAcceptanceRulePackageDraft();
    return { ...draft, ...shell, body: { ...draft.body, serviceProduct: 'SYN-PRD', legalEntity, contract } };
  };
  equal(clash(packageBook as never, pack('SYN-LE'), pack('SYN-LE-2')), true, '接单时不看规则包上的公司');
  equal(clash(packageBook as never, pack('SYN-LE'), pack('SYN-LE', 'SYN-CC')), false, '绑了合同的先用，和通用的不撞');
  const service = (ruleScope: string) => ({ ...emptyServiceRuleDraft(), ...shell, appliesTo: 'serviceProduct' as const, appliesToId: 'SYN-PRD', ruleScope });
  equal(clash(serviceBook as never, service(''), service('SYN-OWN')), true, '接单时按业务范围找，正文里另记的范围不算');
});

test('外面几格各说各的；旧版开始得更晚时不能插到它前面；要当场让位就得写凭据', () => {
  const empty = ruleProblems(creditBook, credit({ objectId: '', scope: '', effectiveStartsAt: '' }), { ...of, needsCode: true });
  deepEqual([empty.objectId, empty.scope, empty.effectiveStartsAt], [['给它起一个编号'], ['选一个业务范围'], ['选从哪天起']]);
  equal(ruleProblems(creditBook, credit({ effectiveEndsAt: '2026-03-01T00:00' }), of).effectiveEndsAt?.[0], '最后一天不能早于开始那天');
  deepEqual(ruleProblems(creditBook, credit(), of), {});
  const old = version({});
  deepEqual(ruleProblems(creditBook, credit(), { ...of, rivals: [old] }), { [REFERENCE]: ['写明凭什么改'] });
  deepEqual(ruleProblems(creditBook, credit(), { ...of, rivals: [old], lands: false }), {}, '只提交审批时不用写');
  const ahead = version({ version: 'v9', effectiveStartsAt: '2026-06-01T00:00:00Z' });
  ok(ruleProblems(creditBook, credit(), { ...of, rivals: [ahead], reference: 'R' }).effectiveStartsAt?.[0].startsWith('v9 开始得更晚'));
  const written = { ...of, rivals: [old], reference: 'R' };
  equal(ruleProblems(creditBook, credit({ effectiveEndsAt: '2027-01-01T00:00' }), written).effectiveEndsAt?.[0], 'v1 不定到期日，新的不能比它早到期', '旧版剩下的日子没人接，服务端不让它让位');
  const till = version({ effectiveEndsAt: '2026-12-31T16:00:00Z' });
  deepEqual(ruleProblems(creditBook, credit({ effectiveEndsAt: '2027-01-01T00:00' }), { ...written, rivals: [till] }), {}, '到同一天，接得住');
  ok(ruleProblems(creditBook, credit({ effectiveEndsAt: '2026-12-31T00:00' }), { ...written, rivals: [till] }).effectiveEndsAt);
  deepEqual(Object.keys(yieldIssues([ahead, old], Date.parse('2026-03-01T00:00:00Z'), Infinity)), ['start']);
});

test('服务端点名的问题：正文起止归到外面那格，正文范围没单独摆就归到业务范围；没有格子的落到表单底部', () => {
  const { found, loose } = placed(creditBook, credit(), { 'creditPolicy.effectiveStartsAt': ['甲'], effectiveStartsAt: ['甲', '乙'], 'creditPolicy.limitMinor': ['丙'], kind: ['丁'], version: ['戊'] });
  deepEqual(found, { effectiveStartsAt: ['甲', '乙'], 'creditPolicy.limit': ['丙'] });
  deepEqual(loose, ['丁', '戊']);
  const path = 'authorizationRule.authorityGrant.scope';
  const granting = { ...emptyAuthorizationRuleDraft(), body: 'grant' as const };
  deepEqual(placed(authorizationBook, granting, { [path]: ['己'] }).found, { scope: ['己'] });
  deepEqual(placed(authorizationBook, { ...granting, grant: { ...granting.grant, scope: 'SYN-OWN' } }, { [path]: ['己'] }).found, { [path]: ['己'] });
});

test('出新版、改稿时编号没有格子，点到它要落到底部；控制项的先后没有格子，同样', () => {
  equal(shownPaths(creditBook, credit(), true).includes('objectId'), true);
  deepEqual(placed(creditBook, credit(), { objectId: ['甲'] }, false).loose, ['甲']);
  const order = 'preAcceptanceFinancialControlPolicy.controls[0].order';
  deepEqual(placed(controlBook, emptyControlPolicyDraft(), { [order]: ['乙'] }).loose, ['乙']);
});

test('审批稿还原成载荷：正文键照提交时的来，引用收成一张表，读不出正文的只剩外面几格', () => {
  const record = {
    kind: 'AUTHORIZATION_RULE',
    objectId: 'SYN-AU-1',
    version: 'v1',
    scope: 'SYN-SC',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    references: [{ kind: 'PRICE_RULE', objectId: 'SYN-PP-1' }],
    readable: true,
    content: { canonicalization: 'PCC-1', kind: 'AUTHORIZATION_RULE', authorizationRule: { cancellationAuthority: [] } },
  } as unknown as PublicationDraftRecord;
  const shell = { kind: 'AUTHORIZATION_RULE', objectId: 'SYN-AU-1', version: 'v1', scope: 'SYN-SC', effectiveStartsAt: '2026-01-01T00:00:00Z', references: { PRICE_RULE: 'SYN-PP-1' } };
  deepEqual(payloadOfDraft(record), { ...shell, authorizationRule: { cancellationAuthority: [] } });
  deepEqual(payloadOfDraft({ ...record, readable: false }), shell);
  // 结算政策存的合同是一串，提交时分两格：不分开，核对的人看到的合同是空的。
  const settled = payloadOfDraft({ ...record, kind: 'SETTLEMENT_POLICY', content: { settlementPolicy: { method: 'TERMS', contract: 'SYN/CC-1/v2' } } } as unknown as PublicationDraftRecord);
  deepEqual(settled.settlementPolicy, { method: 'TERMS', contract: { objectId: 'SYN/CC-1', version: 'v2' } });
});

test('同一客户的两份合同：都写明了可用产品又没有相同的才不撞；有一份不限就照样撞', () => {
  const signed = (objectId: string, ...products: string[]) =>
    newContract({ objectId, scope: 'SYN-SC', customerAccount: 'SYN-AC', effectiveStartsAt: '2026-03-01T00:00', productsLimited: products.length > 0, serviceProducts: products });
  const clash = (mine: string[], theirs: string[]) => twinsOf(contractBook, [{ version: version({ objectId: 'SYN-CC-2' }), draft: signed('SYN-CC-2', ...theirs) }], signed('SYN-CC-1', ...mine), zone).length > 0;
  equal(clash(['SYN-A'], ['SYN-B']), false);
  equal(clash(['SYN-A', 'SYN-C'], ['SYN-B', 'SYN-C']), true);
  equal(clash(['SYN-A'], []), true);
  equal(clash([], []), true);
});

test('待批的合同按送出去的载荷还原，可用产品不丢', () => {
  const draft = newContract({ objectId: 'SYN-CC-1', version: 'v1', scope: 'SYN-SC', customerAccount: 'SYN-AC', effectiveStartsAt: '2026-03-01T00:00', controlRequirement: 'REQUIRED', productsLimited: true, serviceProducts: ['SYN-A', 'SYN-B'] });
  const back = contractDraftOfPayload(contractPayload(draft), zone);
  deepEqual([back?.productsLimited, back?.serviceProducts], [true, ['SYN-A', 'SYN-B']]);
});
