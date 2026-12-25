import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { CodSubledgerRecord, SubledgerPositionBalances } from './api';
import { collectedOf, collectionPlaceOf, differenceText, ledgerKey, ledgerOf, searchOf, settledHash, standingOf } from './collection-words';

const none: SubledgerPositionBalances = { inTransitAtChannel: '0', awaitingAllocation: '0', payableToCustomer: '0', remitted: '0', shortfall: '0', surplus: '0', offsetApplied: '0' };
const row = (balances: Partial<SubledgerPositionBalances> = {}, over: Partial<CodSubledgerRecord> = {}): CodSubledgerRecord => ({
  customer: 'SYN-ACCOUNT-01',
  legalEntity: 'SYN-LE-01',
  currency: 'CNY',
  channel: 'SYN-CHANNEL-01',
  custodyBasis: 'SYN-CUSTODY-01',
  openedAt: '2026-02-01T00:00:00Z',
  postingCount: 3,
  balances: { ...none, ...balances },
  remittanceBatches: [],
  ...over,
});
const pillOf = (each: CodSubledgerRecord) => standingOf(each).pill.label;

// Covers: 四维齐了才认得回一本账；缺一段、多一段都不认，不拿半截去查。
test('一本账由四样合成，缺一样就不认', () => {
  const key = ledgerKey(row());
  deepEqual(ledgerOf(key), { customer: 'SYN-ACCOUNT-01', legalEntity: 'SYN-LE-01', currency: 'CNY', channel: 'SYN-CHANNEL-01' });
  for (const broken of ['', 'SYN-ACCOUNT-01', key.split('\0').slice(0, 3).join('\0'), `${key}\0x`, key.replace('CNY', '')]) equal(ledgerOf(broken), null);
});

// Covers: 点开的那一本经地址带得进来；落定以后地址上只剩检索词与保存的视图。
test('地址带着点开的那一本，落定以后只留检索词与视图', () => {
  const key = ledgerKey(row());
  const hash = `#/cod-ledger?q=SGD&view=v1&open=${encodeURIComponent(key)}`;
  equal(collectionPlaceOf(hash).open, key);
  const settled = settledHash(hash);
  equal(collectionPlaceOf(settled).open, '');
  equal(settled, '#/cod-ledger?q=SGD&view=v1');
});

// Covers: 几处都压着钱时说离客户最近的那一处；没记过账、都走完了、成了负数各有各的说法。
test('钱压在哪：先说离客户最近的那一处', () => {
  equal(pillOf(row({ inTransitAtChannel: '100' })), '等渠道回款');
  equal(pillOf(row({ inTransitAtChannel: '100', shortfall: '5' })), '渠道少回了');
  equal(pillOf(row({ inTransitAtChannel: '100', awaitingAllocation: '50', surplus: '5' })), '回款待清分');
  equal(pillOf(row({ inTransitAtChannel: '100', awaitingAllocation: '50', payableToCustomer: '1' })), '该汇给客户');
  equal(pillOf(row({ remitted: '900', offsetApplied: '10' })), '没有压着的钱');
  equal(pillOf(row({}, { postingCount: 0 })), '还没有代收');
  equal(pillOf(row({}, { postingCount: 2 })), '没有压着的钱');
  const broken = standingOf(row({ payableToCustomer: '100', remitted: '-100' }));
  equal(broken.pill.label, '账对不上');
  equal(broken.note.startsWith('已汇付'), true);
});

// Covers: 记进「已汇付」先于请付款。批次还停在归集好的那一步，不说成没有压着的钱；还有该汇的，先说该汇的、带上这几批。
test('批次没交出去请付款，钱就还压着', () => {
  const batch = (state: string) => ({ batch: `SYN-RB-${state}`, state, collectedThrough: '2026-12-01T00:00:00Z', formedAt: '2026-12-01T00:00:00Z' });
  const collected = { remittanceBatches: [batch('COLLECTED'), batch('HANDED_FOR_PAYMENT')] };
  deepEqual(standingOf(row({ remitted: '900' }, collected)), { pill: { label: '批次没交出去', tone: 'warn' }, note: '1 批归集好了，还没请付款' });
  equal(pillOf(row({ remitted: '900', inTransitAtChannel: '100' }, collected)), '批次没交出去');
  const due = standingOf(row({ remitted: '900', payableToCustomer: '100' }, collected));
  equal(due.pill.label, '该汇给客户');
  equal(due.note.endsWith('，1 批归集好了，还没请付款'), true);
  // 还没记进「已汇付」的批次，钱仍在「应付客户」里。
  equal(standingOf(row({ payableToCustomer: '100' }, collected)).note.includes('批'), false);
  deepEqual(standingOf(row({ remitted: '900' }, { remittanceBatches: [batch('HANDED_FOR_PAYMENT')] })), { pill: { label: '没有压着的钱', tone: 'good' }, note: '汇给客户的都请过付款了' });
});

// Covers: 一共代收等于各处之和，扣掉的、少回的也算在里面；超过 2^53 的数不走样。
test('一共代收是各处加起来的', () => {
  equal(collectedOf(row({ inTransitAtChannel: '1', awaitingAllocation: '2', payableToCustomer: '140000', shortfall: '4000', offsetApplied: '6000' })), '150003');
  equal(collectedOf(row({ payableToCustomer: '9007199254740993', remitted: '1' })), '9007199254740994');
  equal(collectedOf(row()), '0');
});

test('短款与溢款合成一格，没有就空着', () => {
  equal(differenceText(row()), '');
  equal(differenceText(row({ shortfall: '4000' })).startsWith('短 '), true);
  equal(differenceText(row({ shortfall: '4000', surplus: '20' })).includes('，溢 '), true);
});

// Covers: 屏上写的是名称，搜名称要搜得到：客户、我方公司、渠道里有同一个字的一起点名，不因为先认出客户就漏掉渠道；原词照样去搜编号
// 与币种；外文名称不分大小写。
test('搜名称时几本册一起认，原词照样搜', () => {
  const customers = new Map([['SYN-ACCOUNT-01', '甲客户（海城）'], ['SYN-ACCOUNT-02', '甲客户（海城）'], ['SYN-ACCOUNT-03', '乙客户']]);
  const companies = new Map([['SYN-LE-01', '本公司（海城）']]);
  const parties = new Map([['SYN-CHANNEL-01', '丙承运（海城）'], ['SYN-CHANNEL-02', 'SYN Express'], ['SYN-LE-PARTY', '本公司（海城）']]);
  const search = (term: string) => searchOf(term, customers, companies, parties);
  deepEqual(search(' 甲客 '), { q: '甲客', filters: { named: ['SYN-ACCOUNT-01', 'SYN-ACCOUNT-02'] } });
  deepEqual(search('海城'), { q: '海城', filters: { named: ['SYN-ACCOUNT-01', 'SYN-ACCOUNT-02', 'SYN-LE-01', 'SYN-CHANNEL-01', 'SYN-LE-PARTY'] } });
  deepEqual(search('syn'), { q: 'syn', filters: { named: ['SYN-CHANNEL-02'] } });
  deepEqual(search('SGD'), { q: 'SGD' });
  deepEqual(search('  '), {});
});
