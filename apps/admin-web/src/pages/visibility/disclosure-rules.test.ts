// Covers: 「对客显示与通知」：哪些客户要定、一格怎么改、文案怎么沿用、怎么通知
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CustomerAccountRecord, CustomerContractRecord } from '../party/api';
import { contentsOf, customerRows, customersOf, deadlineMinutes, hoursText, mergeShown, messageless, minutesText, noticeOf, noticePayload, sameNotice, shownEntries, shownText, toldAs, toldCell, toldCustomers, toldEntries, toldKey, toldLike, toldLines, undecided, unset, withCell, wordless, type Shown, type Told } from './disclosure-rules';
import { confidences } from './tracking-rules';

const now = Date.parse('2026-12-20T00:00:00Z');
const account = (accountId: string, customerPartyName: string, over: object = {}) => ({ accountId, customerPartyId: 'P', customerPartyName, status: 'EFFECTIVE', revision: 1, effectiveFrom: '2026-01-01T00:00:00Z', ...over }) as unknown as CustomerAccountRecord;
const contract = (customerAccountId: string, over: object = {}) => ({ objectId: 'C-' + customerAccountId, version: 'v1', scope: 'SC', status: 'EFFECTIVE', effectiveStartsAt: '2026-01-01T00:00:00Z', customerAccountId, ...over }) as unknown as CustomerContractRecord;

test('有合同在用的客户才催；停用的、合同没到日子的、只写在规则上的不催', () => {
  const list = customersOf([account('A1', '甲'), account('A2', '乙'), account('A3', '丙'), account('A3', '丙', { revision: 2, status: 'DEACTIVATED' })], [contract('A1'), contract('A2', { effectiveStartsAt: '2027-01-01T00:00:00Z' }), contract('A3')], ['OLD'], now);
  deepEqual(Object.fromEntries(list.map((c) => [c.account, [c.live, c.gone]])), { A1: [true, ''], A2: [false, ''], A3: [false, '账户停用了'], OLD: [false, '客户账户里没有这一户'] });
  deepEqual(undecided(list, new Set()).map((c) => c.account), ['A1']);
  // 账户册没读到时不说人家停用了。
  deepEqual(customersOf(null, null, ['OLD'], now), [{ account: 'OLD', name: 'OLD', title: 'OLD', live: false, gone: '' }]);
});

test('一家公司开了几个账户：单独说的时候带上账户号，只有一户的不带', () => {
  const list = customersOf([account('A1', '甲'), account('A2', '甲'), account('A3', '乙')], [], [], now);
  deepEqual(list.map((c) => c.title), ['甲（A1）', '甲（A2）', '乙']);
});

test('一家客户的四样各合各的：同一样两边改得不一样才算撞上', () => {
  const base: Shown = { ...unset, note: { state: 'NOT_DISCLOSED' } };
  const mine: Shown = { ...base, milestones: { state: 'NOT_DISCLOSED' } };
  const theirs: Shown = { ...base, note: { state: 'SHOWN', content: 'N1' } };
  deepEqual(mergeShown(base, mine, theirs), { to: { ...base, milestones: { state: 'NOT_DISCLOSED' }, note: { state: 'SHOWN', content: 'N1' } }, clash: false });
  equal(mergeShown(base, mine, { ...base, milestones: { state: 'SHOWN', content: 'M1' } })!.clash, true);
});

const shown = new Map<string, Shown>([
  ['A1', { ...unset, milestones: { state: 'SHOWN', content: 'M1' } }],
  ['A2', { ...unset, milestones: { state: 'SHOWN', content: 'M1' } }],
  ['A3', { ...unset, milestones: { state: 'SHOWN', content: 'M2' } }],
]);

test('选「显示」沿用别家用得最多的文案；没得沿用的留着要人填；别的格不带文案', () => {
  deepEqual(contentsOf(shown, 'milestones'), ['M1', 'M2']);
  deepEqual(withCell(shown, 'NEW', 'milestones', 'SHOWN').milestones, { state: 'SHOWN', content: 'M1' });
  const note = withCell(shown, 'NEW', 'note', 'SHOWN');
  deepEqual(note.note, { state: 'SHOWN' });
  deepEqual(wordless(new Map([['NEW', note]]), 'note'), ['NEW']);
  deepEqual(withCell(shown, 'A1', 'milestones', 'NOT_DISCLOSED').milestones, { state: 'NOT_DISCLOSED' });
  deepEqual(shownEntries(new Map([['A1', shown.get('A1')!]])), [{ customer: 'A1', milestones: { state: 'SHOWN', content: 'M1' }, eta: { state: 'PENDING_CONFIRMATION' }, final: { state: 'PENDING_CONFIRMATION' }, note: { state: 'PENDING_CONFIRMATION' } }]);
});

test('核对时只写改了的那几样', () => {
  equal(shownText(withCell(shown, 'A1', 'eta', 'NOT_DISCLOSED'), shown.get('A1')), '预计送达不显示');
  equal(shownText(undefined), '没定');
});

const all = (customer: string, signal: string, told: Told) => confidences.map((c): [string, Told] => [toldKey(customer, signal, c), told]);
const auto: Told = { disclosable: true, autoRelease: true, content: 'T1' };

test('一格四种把握一样写一样，不一样写「看把握」', () => {
  const told = new Map(all('A1', 'DELIVERY_FAILED', auto));
  equal(toldCell(told, 'A1', 'DELIVERY_FAILED').text, '可以告诉');
  told.set(toldKey('A1', 'DELIVERY_FAILED', confidences[0]), { disclosable: false, autoRelease: false });
  equal(toldCell(told, 'A1', 'DELIVERY_FAILED').text, '看把握');
  equal(toldCell(told, 'A1', 'CUSTOMS_HOLD').text, '没定');
});

test('告诉用的文案只沿用同一种异常的；不告诉的不带文案', () => {
  const told = new Map(all('A1', 'DELIVERY_FAILED', auto));
  deepEqual(toldAs(told, toldKey('A2', 'DELIVERY_FAILED', confidences[0]), 'ASK'), { disclosable: true, autoRelease: false, content: 'T1' });
  const bare = toldKey('A2', 'CUSTOMS_HOLD', confidences[0]);
  deepEqual(toldAs(told, bare, 'AUTO'), { disclosable: true, autoRelease: true });
  deepEqual(messageless(new Map([[bare, toldAs(told, bare, 'AUTO')]]), 'CUSTOMS_HOLD'), [bare]);
  deepEqual(toldEntries(new Map([[bare, toldAs(told, bare, 'NO')]])), [{ customer: 'A2', signalKind: 'CUSTOMS_HOLD', confidence: confidences[0], disclosable: false, autoRelease: false }]);
});

test('四种把握改得一样的核对时并成一行', () => {
  const same = all('A1', 'DELIVERY_FAILED', auto).map(([key, after]) => ({ key, after }));
  deepEqual(toldLines(same).map((l) => [l.keys.length, l.confidence, l.after]), [[4, '', '可以告诉（T1）']]);
  equal(toldLines(same.slice(0, 3)).length, 3);
});

test('照另一家的来：照搬它定过的，自己多出来的去掉', () => {
  const told = new Map([...all('A1', 'DELIVERY_FAILED', auto), ...all('A2', 'CUSTOMS_HOLD', auto)]);
  const like = toldLike(told, 'A1', 'A2');
  equal(like.filter(([, value]) => value === null).length, 4);
  deepEqual([...toldCustomers(new Map(like.flatMap(([key, value]) => (value ? [[key, value] as [string, Told]] : []))))], ['A2']);
});

test('通知期限折成分钟，不同写法算同一个', () => {
  equal(deadlineMinutes('72:00:00'), 4320);
  equal(deadlineMinutes('3 days 04:00:00'), 4560);
  equal(deadlineMinutes('72h'), 4320);
  equal(deadlineMinutes('4320m'), 4320);
  equal(deadlineMinutes('P3D'), null);
  equal(minutesText(4320), '72 小时内');
  equal(minutesText(90), '90 分钟内');
  const row = { policy: 'V1', channel: 'EMAIL', deadlineAfter: '72:00:00', obligation: 'CUSTOMER_NOTIFIED', approvedBy: 'S' };
  equal(sameNotice(noticeOf([row], 'V1'), { channel: 'EMAIL', minutes: 4320 }), true);
  equal(noticeOf([row], 'V2'), null);
  // 不是整小时的填进格子再读回来，分钟数不变。
  for (const minutes of [1, 90, 100, 4320, 4321]) equal(Math.round(Number(hoursText(minutes)) * 60), minutes);
  deepEqual(noticePayload('V2', { channel: 'EMAIL', minutes: 90 }, 'S'), { policy: 'V2', channel: 'EMAIL', deadlineAfter: '90m', obligation: 'CUSTOMER_NOTIFIED', approvedBy: 'S' });
});

test('没定的客户排在前面；停用的收着，搜得到', () => {
  const list = customersOf([account('A1', '甲'), account('A2', '乙'), account('A3', '丙', { status: 'DEACTIVATED' })], [contract('A2')], [], now);
  const rows = (over: object = {}) => customerRows(list, new Set(), new Set(), () => '', { phrase: '', task: false, ended: false, ...over }).map((row) => row.customer.account);
  equal(rows()[0], 'A2');
  equal(rows().includes('A3'), false);
  equal(rows({ ended: true }).includes('A3'), true);
  deepEqual(rows({ phrase: 'a3' }), ['A3']);
  deepEqual(rows({ task: true }), ['A2']);
});
