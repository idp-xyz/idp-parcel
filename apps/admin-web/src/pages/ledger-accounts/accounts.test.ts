import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { SettlementParameterRow } from '../settlement/parameters';
import { first, readRegistration } from '../settlement/registration-reading';
import type { LedgerBookRecord } from '../settlement/voucher-api';
import { accountHash, accountPlaceHash, accountPlaceOf } from './accounts-address';
import { accountsOf, newAccountIssues, nextCode, repickChoices, shownAccounts, stopBlocks, toRepick, usesText, usesTitle, usualDirection, type NewAccount } from './accounts-words';

// 会计科目页的说法与取数：谁记在哪个科目上、哪些要改选、停用以前先办什么、筛的时候上级留不留。合成数据，证据记 `S`。

const account = (code: string, name: string, category: string, direction: string, parent = '', active = 'true'): SettlementParameterRow => ({
  register: 'ledger-account',
  fields: { account_code: code, name, category, balance_direction: direction, ...(parent ? { parent_code: parent } : {}), active },
});
const mapped = (code: string, side: string, to: string): SettlementParameterRow => ({ register: 'charge-code-ledger-account', fields: { pricing_charge_code: code, side, ledger_account: to } });
const parameters: SettlementParameterRow[] = [
  account('1122', '应收账款', 'ASSET', 'DEBIT'),
  account('6001', '主营业务收入', 'PROFIT_LOSS', 'CREDIT'),
  account('600101', '运费收入', 'PROFIT_LOSS', 'CREDIT', '6001'),
  account('600102', '附加费收入', 'PROFIT_LOSS', 'CREDIT', '6001', 'false'),
  account('6051', '其他业务收入', 'PROFIT_LOSS', 'CREDIT'),
  account('6401', '主营业务成本', 'PROFIT_LOSS', 'DEBIT'),
  mapped('SYN_FREIGHT', 'INCOME', '600101'),
  mapped('SYN_FUEL', 'INCOME', '6001'),
  mapped('SYN_FREIGHT', 'COST', '6401'),
];
const book = {
  legalEntity: 'SYN-LE-01', bookCurrency: 'CNY', postings: [{ role: 'RECEIVABLE', account: '1122' }, { role: 'BANK', currency: 'USD', fundsSource: 'SYN-BANK', account: '1002' }], feeItemCosts: [{ feeItem: 'SYN-FEE', account: '6401' }],
} as unknown as LedgerBookRecord;
const rows = accountsOf(parameters, [book], () => '运费');
const rowOf = (code: string) => rows.find((row) => row.code === code) ?? rows[0];

test('谁记在一个科目上：费用代码两头各数各的，账套按公司数，悬停逐个列', () => {
  equal(usesText(rowOf('6401')), '1 个费用代码的成本、1 家公司的账套');
  equal(usesTitle(rowOf('6401'), () => '合成公司'), 'SYN_FREIGHT（成本科目）、合成公司：运费的成本');
  deepEqual(rowOf('1122').books.map(({ entity }) => entity), ['SYN-LE-01']);
  equal(usesText(rowOf('6051')), '');
});

test('有人记着、却有了明细或停用了的要改选；没人记的、在用的末级不算', () => {
  deepEqual(rows.filter(toRepick).map(({ code }) => code), ['6001']);
  ok(toRepick({ ...rowOf('600101'), active: false }));
  ok(!toRepick(rowOf('600102')));
});

test('停用以前先办的：停明细、给费用代码改选、账套里改选；都没有才停得了', () => {
  deepEqual(stopBlocks(rowOf('6001')).map(({ fix }) => fix), ['details', 'repick']);
  deepEqual(stopBlocks(rowOf('6401')).map(({ fix }) => fix), ['repick', 'books']);
  deepEqual(stopBlocks(rowOf('6051')), []);
});

test('筛出来的连同上级留着，上级不合条件的写淡；收起来的在找东西时照样露出来', () => {
  const place = { repick: false, kind: '', stopped: false } as const;
  const codes = (shown: ReturnType<typeof shownAccounts>) => shown.map(({ code, beside }) => (beside ? `(${code})` : code));
  deepEqual(codes(shownAccounts(rows, place, '', new Set())), ['1122', '6001', '600101', '6051', '6401']);
  deepEqual(codes(shownAccounts(rows, { ...place, stopped: true }, '', new Set(['6001']))), ['1122', '6001', '6051', '6401']);
  deepEqual(codes(shownAccounts(rows, place, '运费', new Set(['6001']))), ['(6001)', '600101']);
  // 名称连着上级的一起认：搜「主营业务收入」，它的明细也在里面。
  deepEqual(codes(shownAccounts(rows, place, '主营业务收入', new Set())), ['6001', '600101']);
  deepEqual(codes(shownAccounts(rows, { ...place, kind: 'ASSET' }, '', new Set())), ['1122']);
  deepEqual(codes(shownAccounts(rows, { ...place, repick: true }, '', new Set(['6001']))), ['6001']);
});

test('下一个明细的编码照已有的写法往后接：位数、有没有点都跟着；排满了就不猜', () => {
  equal(nextCode('6001', rows), '600103');
  equal(nextCode('6051', rows), '605101');
  equal(nextCode('6001', [{ code: '6001.09', parent: '6001' }]), '6001.10');
  equal(nextCode('6001', [{ code: '60019', parent: '6001' }, { code: '600110', parent: '6001' }]), '600111');
  const kids = (...codes: string[]) => codes.map((code) => ({ code: `6001${code}`, parent: '6001' }));
  // 99 留给「其他」：跳过它往下接，不长出三位数。
  equal(nextCode('6001', kids('01', '02', '99')), '600103');
  equal(nextCode('6001', kids('.99')), '6001.01');
  equal(nextCode('6001', kids('01', '98', '99')), '');
  equal(nextCode('6001', kids('98')), '');
});

test('加科目与服务端同一套规则：一级 4 位，明细是上级编码接 1 到 4 位数字，点可有可无，登过的不能再登', () => {
  const draft: NewAccount = { code: '600103', name: '报关收入', category: 'PROFIT_LOSS', direction: 'CREDIT', parent: '6001' };
  const wrong = (change: Partial<NewAccount>) => Object.entries(newAccountIssues({ ...draft, ...change }, rows)).flatMap(([key, issue]) => (issue ? [key] : []));
  deepEqual(wrong({}), []);
  deepEqual(wrong({ code: '6001.03' }), []);
  deepEqual(wrong({ code: '640103' }), ['code']);
  equal(newAccountIssues({ ...draft, code: '600101' }, rows).code, '600101 已经登过了，是「主营业务收入—运费收入」');
  deepEqual(wrong({ code: '60011', parent: '' }), ['code']);
  deepEqual(wrong({ code: '', name: '字'.repeat(41), category: '', direction: '' }), ['code', 'name', 'category', 'direction']);
  deepEqual([usualDirection('ASSET'), usualDirection('LIABILITY'), usualDirection('PROFIT_LOSS')], ['DEBIT', 'CREDIT', '']);
});

test('改选时它自己的明细排前面，它自己不在里面', () => {
  deepEqual(repickChoices(rows, '6001', 'INCOME').map(({ value }) => value), ['600101', '6051', '1122']);
  deepEqual(repickChoices(rows, '6401', 'COST').map(({ value }) => value), ['1122']);
});

test('地址带着看的是哪一份，打开的那一个不留在地址上', () => {
  const place = { repick: false, kind: 'ASSET', stopped: true } as const;
  deepEqual(accountPlaceOf(accountPlaceHash(accountHash('1122'), place)), place);
  equal(accountPlaceHash(accountHash('1122'), { repick: false, kind: '', stopped: false }), '#/ledger-accounts');
  deepEqual(accountPlaceOf('#/ledger-accounts?task=repick&kind=SYN'), { repick: true, kind: '', stopped: false });
});

test('拒了的说服务端写的缘故，本来就是这样的算办成', () => {
  const said = (body: { outcome: string; cause?: string }) => readRegistration({ kind: 'outcome', status: 200, body }, '登上了');
  deepEqual(said({ outcome: 'REGISTERED' }), { done: true, text: '登上了' });
  equal(said({ outcome: 'ALREADY_REGISTERED' }).done, true);
  deepEqual(said({ outcome: 'NOT_ACCEPTED', cause: '上级科目 6001 已停用，不能再设下级' }), { done: false, text: '没有登上：上级科目 6001 已停用，不能再设下级' });
  equal(readRegistration({ kind: 'callerProblem', status: 403, code: 'OUTSIDE_ADMISSION_SCOPE' }, '登上了').done, false);
});

test('后面几样都靠它的那一样没登上就停下，说得清是没收还是没等到答复', async () => {
  const job = (reading: { done: boolean; text: string; stop?: boolean }) => first({ key: 'SYN', content: '', run: async () => reading }).run('');
  deepEqual(await job({ done: true, text: '登上了' }), { done: true, text: '登上了' });
  deepEqual(await job({ done: false, text: '没有登上' }), { done: false, text: '没有登上', stop: true, refused: true });
  deepEqual(await job({ done: false, text: '没有等到答复', stop: true }), { done: false, text: '没有等到答复', stop: true });
});
