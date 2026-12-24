import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { AuditedPayableRecord, CustomerStatementRecord, ExternalFundsFactRecord } from './api';
import { docKey, docState, fundsBook, fundsRows, moneyKey, moneyState, refunds, sums, targetTitle, taskCount, undoFirst, type FundsSources } from './funds-book';

setCurrentRefdataNames({ ...emptyRefdataNames, currencyScales: new Map([['CNY', 2], ['USD', 2]]) });
const fact = (id: string, amount: number, more: Partial<ExternalFundsFactRecord> = {}): ExternalFundsFactRecord => ({
  fact: id, version: 'v1', kind: 'RECEIPT_CONFIRMED', source: 'SYN-BANK', currency: 'CNY', amount: String(amount), occurredAt: '2026-05-01T00:00:00Z', appliedAmount: '0', reversedAmount: '0', unappliedAmount: String(amount), unscopedUnappliedAmount: '0', customerScopes: 0, applicationCount: 0, mappings: [], applications: [], ...more,
});
const map = (mapping: string, targetKind: string, target: string, more = {}) => ({ mapping, targetKind, target, basis: 'x', mappedAt: '2026-05-02T00:00:00Z', ...more });
const statement = (statementNumber: string, total: number, received = 0, more: Partial<CustomerStatementRecord> = {}) => ({ statementNumber, account: 'SYN-AC-1', legalEntity: 'SYN-LE', counterparty: 'SYN-CUS-1', period: 'CYCLE/2026-05-31', version: 'v1', currency: 'CNY', totalAmount: String(total), receivedAmount: String(received), publishedAt: '2026-06-01T00:00:00Z', ...more }) as CustomerStatementRecord;
const payable = (id: string, amount: number, paid = 0) => ({ payable: id, documentNumber: `AP-${id}`, supplier: 'SYN-SUP-1', legalEntity: 'SYN-LE', account: 'SYN-AP-1', currency: 'CNY', amount: String(amount), paidAmount: String(paid), auditedAt: '2026-05-20T00:00:00Z', period: '2026-05' }) as AuditedPayableRecord;
const sources = (change: Partial<FundsSources>): FundsSources => ({
  facts: [], statements: [], payables: [], compensations: [], recoveries: [],
  accounts: [{ account: 'SYN-AC-1', party: 'SYN-CUS-1', entity: 'SYN-LE', currency: 'CNY' }, { account: 'SYN-AC-2', party: 'SYN-CUS-2', entity: 'SYN-LE', currency: 'CNY' }],
  names: new Map([['SYN-CUS-1', '甲客户'], ['SYN-CUS-2', '乙客户'], ['SYN-SUP-1', '丙供应商'], ['SYN-OWN', '我方公司']]),
  own: new Set(['SYN-OWN']), duties: new Set(), ...change,
});
const all = { phrase: '', task: '' as const, ended: false };
const keys = (book: ReturnType<typeof fundsBook>, by: Partial<Parameters<typeof fundsRows>[1]> = {}, turned: string[] = []) => fundsRows(book, { ...all, ...by }, new Set(turned)).map((row) => row.key);

// Covers: 映射说了是谁的照映射；没映射的照付款人的编号或唯一对得上的名称；付出去的付款人是自己，不当成对方。
test('一笔钱是谁的', () => {
  const book = fundsBook(sources({ facts: [fact('A', 100, { payer: 'SYN-CUS-2', mappings: [map('m', 'STATEMENT', 'S1', { party: 'SYN-CUS-1' })] }), fact('B', 100, { payer: '乙客户' }), fact('C', 100, { payer: '不认识' }), fact('D', 100, { kind: 'PAYMENT_CONFIRMED', payer: 'SYN-OWN' }), fact('E', 100, { payer: 'SYN-OWN' })] }));
  deepEqual(['A', 'B', 'C', 'D', 'E'].map((id) => book.money.get(moneyKey(id))!.party), ['SYN-CUS-1', 'SYN-CUS-2', '', '', '']);
  equal(book.parties[0].name, '还不知道是谁的');
});

// Covers: 对账单、应付只列还没收付足的；作废的不列；还差多少照总额减已收付；负数是要退给客户的。
test('没结清的单', () => {
  const book = fundsBook(sources({ statements: [statement('S1', 100), statement('S2', 100, 40), statement('S3', 100, 100), statement('S4', -30), statement('S5', 100, 0, { voidedAt: '2026-06-02T00:00:00Z' })], payables: [payable('P1', 50), payable('P2', 50, 50)] }));
  deepEqual([...book.docs.values()].map((doc) => [doc.title, doc.left]), [['S1', 100n], ['S2', 60n], ['S4', -30n], ['AP-P1', 50n]]);
  equal(docState(book.docs.get(docKey('STATEMENT', 'S2'))!).text, '收过 0.40 CNY');
  equal(book.docs.get(docKey('STATEMENT', 'S1'))!.note, '截到 2026-05-31');
});

// Covers: 预存有没结的对账单可抵时提醒，没有的不催；核多了的单独一类；失败的、税费付款不催；核了一截的付款还要接着核。
test('要办的几类', () => {
  const prepaid = { customerScopes: 1, settled: true, mappings: [map('m', 'ACCOUNT', 'SYN-AC-1', { party: 'SYN-CUS-1' })] };
  const facts = [
    fact('预存能抵', 500, { ...prepaid, settled: false }),
    fact('没说是什么', 100),
    fact('核多了', 100, { unappliedAmount: '-20', appliedAmount: '120' }),
    fact('没成', 100, { kind: 'PAYMENT_FAILED', settled: true }),
    fact('税费', 100, { kind: 'PAYMENT_CONFIRMED' }),
    fact('付了一截', 100, { kind: 'PAYMENT_CONFIRMED', unappliedAmount: '40' }),
  ];
  const book = fundsBook(sources({ facts, statements: [statement('S1', 100)], duties: new Set(['税费']) }));
  deepEqual(facts.map((each) => [each.fact, book.money.get(moneyKey(each.fact))!.task]), [['预存能抵', 'fit'], ['没说是什么', 'new'], ['核多了', 'over'], ['没成', undefined], ['税费', undefined], ['付了一截', 'new']]);
  equal(taskCount(book, 'new'), 2);
  equal(moneyState(book.money.get(moneyKey('核多了'))!).text, '核多了 0.20 CNY，要撤掉核多的');
  const other = fundsBook(sources({ facts: [facts[0]], statements: [statement('S1', 100, 0, { account: 'SYN-AC-2', counterparty: 'SYN-CUS-2' })] }));
  equal(other.money.get(moneyKey('预存能抵'))!.task, undefined);
});

// Covers: 核到的对账单作废了要撤掉重核，撤的是核在它上面的那一次；退款认到一个账户的办完了，认到几个的、记到的账户没扣到的都说清。
test('作废的单上的钱与退款', () => {
  const applied = (application: string, target: string) => ({ application, appliedAmount: '50', basis: 'x', appliedAt: '2026-05-03T00:00:00Z', allocationCount: 1, allocations: [{ mapping: 'm', targetKind: 'STATEMENT', target, direction: 'DEBIT', amount: '50' }] });
  const orphan = fact('挂着', 100, { unappliedAmount: '0', customerScopes: 1, voidedStatements: ['S9'], applications: [applied('A1', 'S1'), applied('A2', 'S9')] });
  const refund = { kind: 'FUNDS_RETURNED', mappings: [map('m', 'ACCOUNT', 'SYN-AC-1', { party: 'SYN-CUS-1' })], customerScopes: 1 };
  const facts = [orphan, fact('一户', 100, { ...refund, settled: true }), fact('两户', 100, { ...refund, customerScopes: 2 }), fact('没扣到', 100, refund)];
  const book = fundsBook(sources({ facts }));
  const of = (id: string) => book.money.get(moneyKey(id))!;
  deepEqual(facts.map((each) => of(each.fact).task), ['over', undefined, 'new', 'new']);
  equal(moneyState(of('挂着')).text, '核到的单作废了，撤掉再核到新单上：对账单 S9');
  equal(undoFirst(orphan)?.application, 'A2');
  deepEqual(['一户', '两户', '没扣到'].map((id) => moneyState(of(id)).text), ['退给客户，已从 SYN-AC-1 扣掉', '几个账户都扣着，到「其他登法」分清', '记到的账户不是这个币种，没有扣到']);
});

// Covers: 树的次序、收着的、检索（金额不带千分位也搜得到）、挑出一类时核得到的单跟着留下。
test('摆成一行行', () => {
  const facts = [
    fact('F1', 123456, { mappings: [map('m1', 'STATEMENT', 'S1', { party: 'SYN-CUS-1' }), map('m2', 'ACCOUNT', 'SYN-AC-1', { party: 'SYN-CUS-1' })], applications: [{ application: 'A1', appliedAmount: '100', basis: 'x', appliedAt: '2026-05-03T00:00:00Z', allocationCount: 1, allocations: [{ mapping: 'm1', targetKind: 'STATEMENT', target: 'S1', direction: 'DEBIT', amount: '100' }] }], unappliedAmount: '123356' }),
    fact('F2', 100, { settled: true, unappliedAmount: '0', payer: 'SYN-CUS-2' }),
  ];
  const book = fundsBook(sources({ facts, statements: [statement('S2', 100)], payables: [payable('P1', 50)] }));
  deepEqual(keys(book), ['party|SYN-CUS-1', 'money|F1', 'doc|STATEMENT|S2', 'party|SYN-SUP-1', 'doc|PAYABLE|P1']);
  deepEqual(keys(book, {}, ['money|F1']).slice(1, 4), ['money|F1', 'line|F1|A1', 'line|F1|m2']);
  deepEqual(keys(book, { ended: true }).slice(-2), ['party|SYN-CUS-2', 'money|F2']);
  deepEqual(keys(book, { phrase: '1234.56' }), ['party|SYN-CUS-1', 'money|F1']);
  deepEqual(keys(book, { phrase: '乙客户' }), ['party|SYN-CUS-2', 'money|F2']);
  deepEqual(keys(book, { task: 'new' }), ['party|SYN-CUS-1', 'money|F1', 'doc|STATEMENT|S2']);
  deepEqual(keys(book, {}, ['party|SYN-CUS-1']).slice(0, 2), ['party|SYN-CUS-1', 'party|SYN-SUP-1']);
});

// Covers: 核到哪一处用给人看的单号；代收本金不带编号；不同币种的合计各写各的。
test('说法', () => {
  const row = fact('F', 1, { mappings: [map('m', 'PAYABLE', 'P1', { number: 'AP-1' })] });
  equal(targetTitle(row, 'PAYABLE', 'P1'), '应付 AP-1');
  equal(targetTitle(row, 'STATEMENT', 'S9'), '对账单 S9');
  equal(targetTitle(row, 'COLLECTED_PRINCIPAL', 'F').includes('F'), false);
  equal(sums([{ left: 100n, currency: 'CNY' }, { left: 50n, currency: 'USD' }, { left: 100n, currency: 'CNY' }, { left: 0n, currency: 'JPY' }]), '2.00 CNY、0.50 USD');
});

// Covers: 要退给客户的单另算，不和要收的加减成一个负数。
test('要退的另算', () => {
  const book = fundsBook(sources({ statements: [statement('S1', 100), statement('S2', -300), statement('S3', -56)] }));
  equal(refunds([...book.docs.values()]), '3.56 CNY');
});
