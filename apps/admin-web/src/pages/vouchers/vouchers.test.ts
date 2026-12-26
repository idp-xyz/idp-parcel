import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState } from '../catalogue-view';
import { ledgerBooksHash } from '../ledger-books/ledger-books-address';
import type { VoucherBatchRecord, VoucherRecord } from '../settlement/voucher-api';
import { voucherPlaceHash, voucherPlaceOf, vouchersHash } from './vouchers-address';
import { loadBatches, loadCompanies } from './vouchers-books';
import { readGeneration, readMove } from './vouchers-run';
import {
  batchName,
  batchNote,
  batchPill,
  earlierLeftBehind,
  earlierOf,
  entryTotals,
  firstNumberIssue,
  gapAdvice,
  gapsMatching,
  holdOf,
  kindOptions,
  lastEvent,
  monthName,
  numberRange,
  originalText,
  pickedNumbers,
  sameVouchers,
  sourceText,
  thisMonth,
  vouchersMatching,
  vouchersTotal,
} from './vouchers-words';

// 记账凭证页的说法与取数：每种缺的指到能补它的那一页，各决定的答复说清成没成，挑几张出怎么重新编号。合成数据，证据记 `S`。

const batch: VoucherBatchRecord = {
  batch: 'SYN-LE-01/2026-12/2', legalEntity: 'SYN-LE-01', period: '2026-12', sequence: 2, bookRevision: 1, bookCurrency: 'CNY', firstNumber: 4, lastNumber: 5,
  vouchers: 2, sources: 3, bookMinor: '1710', state: 'GENERATED', events: [],
};
const voucher = (number: number, kind: VoucherRecord['kind'], date: string, partyName: string): VoucherRecord => ({
  number, kind, date, partyName, party: `SYN-${partyName}`, partyCode: `K-${number}`, partySide: 'CUSTOMER', summary: `${date} ${partyName}`, currency: 'CNY', rate: '1', sources: 1, bookMinor: '100',
  entries: [{ debit: true, account: '1122', accountName: '应收账款', originalMinor: '100', bookMinor: '100' }, { debit: false, account: '6001', accountName: '收入', originalMinor: '100', bookMinor: '100' }],
});

// ── 地址 ──

test('地址记着看法、哪一队、哪家公司、哪个月、哪一批；队定了看法，对不上的几格不认；点开的那一张不留在地址上', () => {
  const blank = { show: 'draft', task: '', entity: '', period: '', only: '', batch: '' };
  deepEqual(voucherPlaceOf('#/vouchers'), blank);
  deepEqual(voucherPlaceOf('#/vouchers?entity=SYN-LE-01&period=2026-12&only=POSTED&batch=SYN'), { ...blank, entity: 'SYN-LE-01', period: '2026-12' });
  deepEqual(voucherPlaceOf('#/vouchers?period=2026-13'), blank, '不是一个月份的不带着');
  deepEqual(voucherPlaceOf('#/vouchers?task=post&only=VOIDED&entity=SYN-LE-01'), { ...blank, show: 'batches', task: 'post', entity: 'SYN-LE-01' });
  deepEqual(voucherPlaceOf('#/vouchers?show=batches&only=VOIDED&period=2026-12'), { ...blank, show: 'batches', only: 'VOIDED' });
  deepEqual(voucherPlaceOf('#/vouchers?show=batches&batch=SYN-LE-01%2F2026-12%2F2').batch, 'SYN-LE-01/2026-12/2');
  equal(voucherPlaceHash('#/vouchers?q=SYN&open=4&view=v1', { show: 'draft', task: 'gaps', entity: 'SYN-LE-01', period: '2026-11', only: '', batch: '' }), '#/vouchers?q=SYN&view=v1&task=gaps&entity=SYN-LE-01&period=2026-11');
  equal(vouchersHash({ entity: 'SYN-LE-01' }), '#/vouchers?entity=SYN-LE-01');
});

// ── 缺的东西 ──

// 与 domain.VoucherGapCause 的封闭集逐词相同；服务端添一种，这里不添，页面就只显原词。
const causes = [
  'CHARGE_CODE_WITHOUT_ACCOUNT', 'FEE_ITEM_WITHOUT_ACCOUNT', 'POSTING_WITHOUT_ACCOUNT', 'ACCOUNT_NOT_USABLE', 'COMPOSITION_UNAVAILABLE',
  'NO_ATTRIBUTION_DATE', 'RATE_SERIES_MISSING', 'RATE_UNAVAILABLE', 'PARTY_UNKNOWN', 'PARTY_CODE_MISSING', 'FUNDS_UNMAPPED',
  'FUNDS_SPLIT_ACROSS_PARTIES', 'FUNDS_COLLECTED_PRINCIPAL',
];

test('每种缺的都有中文说法与补法；补不了的说在财务系统里手工记；去账套设置的带上是哪家公司', () => {
  for (const cause of causes) {
    const { title, how, fix } = gapAdvice({ cause, subject: 'SYN' }, 'SYN-LE-01');
    ok(title !== cause && how, cause);
    ok(fix || how.includes('手工记'), cause);
  }
  match(gapAdvice({ cause: 'CHARGE_CODE_WITHOUT_ACCOUNT', subject: 'COST/SYN_CODE' }, '').title, /SYN_CODE 没选成本科目/);
  match(gapAdvice({ cause: 'CHARGE_CODE_WITHOUT_ACCOUNT', subject: 'REVENUE/SYN_CODE' }, '').title, /SYN_CODE 没选收入科目/);
  const bank = gapAdvice({ cause: 'POSTING_WITHOUT_ACCOUNT', subject: 'BANK' }, 'SYN-LE-01');
  match(bank.title, /银行存款/);
  equal(bank.fix?.href, ledgerBooksHash('SYN-LE-01'));
  const code = gapAdvice({ cause: 'PARTY_CODE_MISSING', subject: 'SYN-CUST', subjectName: 'SYN 客户' }, '');
  match(code.title, /^SYN 客户/);
  equal(code.fix?.href, '#/business-parties?q=SYN-CUST', '点过去就是那一家');
  equal(gapAdvice({ cause: 'SOMETHING_NEW' }, '').title, 'SOMETHING_NEW');
});

test('缺的东西照缺什么、怎么补、挡住了哪一条业务都搜得到', () => {
  const gaps = [
    { cause: 'POSTING_WITHOUT_ACCOUNT', subject: 'BANK', sources: 1, samples: ['FUNDS/SYN-F-1'] },
    { cause: 'RATE_SERIES_MISSING', subject: 'SGD', sources: 2, samples: ['CHARGE/SYN-C-1'] },
  ];
  const found = (words: string) => gapsMatching(gaps, 'SYN-LE-01', words).map(({ cause }) => cause);
  equal(found(' ').length, 2);
  deepEqual(found('银行'), ['POSTING_WITHOUT_ACCOUNT']);
  deepEqual(found('sgd'), ['RATE_SERIES_MISSING']);
  deepEqual(found('syn-f-1'), ['POSTING_WITHOUT_ACCOUNT']);
  deepEqual(found('没有这个'), []);
});

test('来源的键写成中文种类加编号，编号里再有斜杠也不断开', () => {
  equal(sourceText('CHARGE/SYN/1'), '客户费用 SYN/1');
  equal(sourceText('SYN'), 'SYN');
});

// ── 期间 ──

test('编不出来时说是哪一种，去账套设置补得上的给去处；更早月份的业务说有几条、该在哪个月出', () => {
  equal(holdOf('VOUCHERS_PREVIEWED', '2026-12'), null);
  ok(holdOf('LEDGER_BOOK_NOT_CONFIGURED', '2026-12')?.book);
  ok(holdOf('PERIOD_NOT_COVERED', '2026-12')?.book);
  match(holdOf('PERIOD_NOT_STARTED', '2027-01')?.title ?? '', /2027 年 1 月还没开始/);
  match(holdOf('SOMETHING_NEW', '2026-12')?.text ?? '', /SOMETHING_NEW/);
  deepEqual(earlierOf({ earlier: 3, earlierSince: '2026-11-28' }), { count: 3, month: '2026-11' });
  equal(earlierOf({ earlier: 0 }), null);
  equal(earlierOf({}), null, '后台还是旧的那一版时不提');
  equal(monthName('2026-03'), '2026 年 3 月');
  match(thisMonth(new Date('2026-12-10T08:30:00Z')), /^2026-12$/);
});

// ── 凭证与批次 ──

test('合计按整数串加，红字照减；凭证号只有一张时不写成区间；外币写出原币与汇率', () => {
  const entry = (debit: boolean, bookMinor: string) => ({ debit, account: 'SYN', accountName: '', originalMinor: bookMinor, bookMinor });
  deepEqual(entryTotals([entry(true, '9007199254740993'), entry(true, '-1'), entry(false, '9007199254740992')]), { debit: '9007199254740992', credit: '9007199254740992' });
  equal(vouchersTotal([{ bookMinor: '10' }, { bookMinor: '-3' }]), '7');
  equal(numberRange(4, 4), '4');
  equal(numberRange(4, 9), '4–9');
  equal(originalText({ currency: 'CNY', rate: '1', entries: [entry(true, '100')] }, 'CNY'), '');
  match(originalText({ currency: 'USD', rate: '7.1', entries: [entry(true, '100'), entry(false, '100')] }, 'CNY'), /USD.*汇率 7\.1$/);
  equal(firstNumberIssue(' '), undefined);
  for (const typed of ['0', '-1', '1.5', '12345678']) ok(firstNumberIssue(typed), typed);
});

test('挑几张出：照种类与往来单位找，勾着的从头连着编号；没勾的比勾着的日期还早要提醒', () => {
  const vouchers = [voucher(4, 'FUNDS', '2026-12-08', '甲'), voucher(5, 'RECEIVABLE', '2026-12-21', '甲'), voucher(6, 'PAYABLE', '2026-12-21', '乙')];
  const found = (kind: string, words: string) => vouchersMatching(vouchers, kind, words).map(({ number }) => number);
  deepEqual(found('', ''), [4, 5, 6]);
  deepEqual(found('PAYABLE', ''), [6]);
  deepEqual(found('', ' syn-甲 '), [4, 5]);
  deepEqual(found('', 'k-6'), [6]);
  deepEqual(found('PAYABLE', '甲'), []);
  deepEqual(kindOptions(vouchers).map(({ value }) => value), ['FUNDS', 'RECEIVABLE', 'PAYABLE']);
  deepEqual([...pickedNumbers(vouchers, new Set([6, 5]), 4)], [[5, 4], [6, 5]]);
  equal(earlierLeftBehind(vouchers, new Set([6])), '2026-12-08');
  equal(earlierLeftBehind(vouchers, new Set([4])), null);
  equal(earlierLeftBehind(vouchers, new Set([4, 6])), null);
});

test('换了起始号再编一遍：只有号变了还是那几张；金额、张数变了就不是', () => {
  const vouchers = [voucher(4, 'FUNDS', '2026-12-08', '甲'), voucher(5, 'RECEIVABLE', '2026-12-21', '乙')];
  ok(sameVouchers(vouchers, vouchers.map((each) => ({ ...each, number: each.number + 96 }))));
  ok(!sameVouchers(vouchers, [vouchers[0], { ...vouchers[1], bookMinor: '101' }]));
  ok(!sameVouchers(vouchers, vouchers.slice(1)));
});

test('一批走到哪、最近一次经过；认不出的状态照原样露出来', () => {
  deepEqual(batchPill(batch), { label: '待入账', tone: 'warn' });
  equal(batchPill({ state: 'SOMETHING_NEW' as never }).label, 'SOMETHING_NEW');
  match(batchNote(batch), /下载/);
  equal(batchName(batch), '2026-12 第 2 批');
  const events = [{ event: 'GENERATED', at: '', operator: '' }, { event: 'POSTED', at: '', operator: '' }];
  equal(lastEvent({ events })?.event, 'POSTED');
  equal(lastEvent({ events: [] }), undefined);
});

// ── 答复 ──

test('生成的答复：成了说第几批、几号到几号，留着几张；账上变过的要重看；编不出的说为什么；没授予的说找谁', () => {
  const answer = (body: { outcome: string; batch?: VoucherBatchRecord; refusal?: string }, left = 0) => readGeneration({ kind: 'outcome', status: 200, body }, '2026-12', left);
  deepEqual(answer({ outcome: 'VOUCHER_BATCH_GENERATED', batch }), { done: true, text: '2026-12 第 2 批，凭证号 4–5，共 2 张', opens: batch.batch });
  match(answer({ outcome: 'VOUCHER_BATCH_GENERATED', batch }, 3).text, /没勾的 3 张还在「出凭证」里$/);
  const stale = answer({ outcome: 'VOUCHER_PREVIEW_STALE' });
  ok(!stale.done && stale.text.includes('出过的批次'), '没等到答复再按一次，也会答成这样：要指人去看是不是已经生成了');
  ok(!answer({ outcome: 'NOTHING_TO_GENERATE' }).done);
  match(answer({ outcome: 'VOUCHER_GENERATION_REFUSED', refusal: 'PERIOD_NOT_STARTED' }).text, /2026 年 12 月还没开始/);
  match(readGeneration({ kind: 'notGranted' } as never, '2026-12', 0).text, /授予/);
  match(readGeneration({ kind: 'callerProblem', status: 403, code: 'OUTSIDE_ADMISSION_SCOPE' }, '2026-12', 0).text, /试点治理/);
  match(readGeneration({ kind: 'callerProblem', status: 403, code: 'EVERY_CUSTOMER_REQUIRED' }, '2026-12', 0).text, /数据可见范围/);
});

test('批次的去向：办好了说是哪一批；别人先动过的没有办成', () => {
  ok(readMove('void', batchName(batch), { kind: 'outcome', status: 200, body: { outcome: 'VOUCHER_BATCH_MOVED' } }).done);
  const changed = readMove('post', batchName(batch), { kind: 'outcome', status: 200, body: { outcome: 'VOUCHER_BATCH_STATE_CHANGED' } });
  ok(!changed.done && changed.text.includes('2026-12 第 2 批'));
});

test('看不全客户的人：说清要授全部客户，不说成调用出了错，也不叫人重试', () => {
  const state = catalogueViewState({ kind: 'callerProblem', status: 403, code: 'EVERY_CUSTOMER_REQUIRED' }, 0, () => undefined, { module: moduleInfoById.vouchers, endpoint: '', emptyTitle: '', emptyDescription: '' });
  ok(state.kind === 'error' && state.description?.includes('全部客户') && !state.onRetry, JSON.stringify(state));
});

// ── 取数 ──

test('公司读到末页，停用了的不列；批次册还是旧的那一版、没有翻页时当作没有读到', async () => {
  const answers: unknown[] = [];
  globalThis.fetch = (async () => new Response(JSON.stringify(answers.shift()), { status: 200 })) as typeof fetch;
  answers.push({ outcome: '', entities: [{ legalEntityId: 'SYN-LE-01', partyName: '合成甲' }, { legalEntityId: 'SYN-LE-02', deactivatedAt: '2026-12-01T00:00:00Z' }], page: { size: 200, next: 'c1', total: 3 } }, { outcome: '', entities: [{ legalEntityId: 'SYN-LE-03' }], page: { size: 200, next: null, total: 3 } });
  const found = await loadCompanies();
  deepEqual(found.kind === 'outcome' && found.body, [{ id: 'SYN-LE-01', name: '合成甲' }, { id: 'SYN-LE-03', name: 'SYN-LE-03' }]);
  answers.push({ outcome: 'VOUCHER_BATCHES_LISTED', batches: [batch] });
  equal((await loadBatches({})).kind, 'noAnswer');
  answers.push({ outcome: 'VOUCHER_BATCHES_LISTED', batches: [batch], standings: [], page: { size: 20, next: null, total: 1 } });
  equal((await loadBatches({})).kind, 'outcome');
});
