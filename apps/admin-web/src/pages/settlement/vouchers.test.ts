import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import {
  earlierLeftBehind,
  entryTotals,
  firstNumberProblem,
  monthOf,
  pickedNumbers,
  voucherBatchMoveAnswer,
  voucherGapAdvice,
  voucherGenerationAnswer,
  voucherUnreadText,
  voucherNumberRange,
  voucherPreviewHold,
  voucherSourceText,
  vouchersMatching,
  vouchersTotal,
} from './vouchers';
import type { VoucherBatchRecord } from './voucher-api';

// 本文件钉「账务 → 记账凭证」的说法：每种缺口指到能补它的那一页、各决定的答复说清成没成。合成数据，证据记 `S`。

const batch: VoucherBatchRecord = {
  batch: 'SYN-BATCH', legalEntity: 'SYN-LE-01', period: '2026-12', sequence: 2, bookRevision: 1, bookCurrency: 'CNY', firstNumber: 4, lastNumber: 5,
  vouchers: 2, sources: 3, bookMinor: '1710', state: 'GENERATED', events: [],
};

// 与 domain.VoucherGapCause 的封闭集逐词相同；服务端添一种，这里不添，页面就只显原词。
const causes = [
  'CHARGE_CODE_WITHOUT_ACCOUNT', 'FEE_ITEM_WITHOUT_ACCOUNT', 'POSTING_WITHOUT_ACCOUNT', 'ACCOUNT_NOT_USABLE', 'COMPOSITION_UNAVAILABLE',
  'NO_ATTRIBUTION_DATE', 'RATE_SERIES_MISSING', 'RATE_UNAVAILABLE', 'PARTY_UNKNOWN', 'PARTY_CODE_MISSING', 'FUNDS_UNMAPPED',
  'FUNDS_SPLIT_ACROSS_PARTIES', 'FUNDS_COLLECTED_PRINCIPAL',
];

test('每种缺口都有中文说法与补法；补不了的说在财务系统里手工记', () => {
  for (const cause of causes) {
    const advice = voucherGapAdvice({ cause, subject: 'SYN', sources: 1, samples: [] });
    ok(advice.title !== cause && advice.how !== '', cause);
    ok(advice.link !== undefined || advice.how.includes('手工记'), cause);
  }
  const code = voucherGapAdvice({ cause: 'CHARGE_CODE_WITHOUT_ACCOUNT', subject: 'COST/SYN_CODE', sources: 1, samples: [] });
  match(code.title, /SYN_CODE 没选成本科目/);
  match(voucherGapAdvice({ cause: 'POSTING_WITHOUT_ACCOUNT', subject: 'BANK', sources: 1, samples: [] }).title, /银行存款/);
  match(voucherGapAdvice({ cause: 'PARTY_CODE_MISSING', subject: 'SYN-CUST', subjectName: 'SYN 客户', sources: 1, samples: [] }).title, /^SYN 客户/);
});

test('来源的键写成中文种类加编号，编号里再有斜杠也不断开', () => {
  equal(voucherSourceText('CHARGE/SYN/1'), '客户费用 SYN/1');
  equal(voucherSourceText('SYN'), 'SYN');
});

test('生成的答复：成了说第几批、几张；预览过期要重编；期间编不出说为什么；没授予说找谁', () => {
  const answer = (body: { outcome: string; batch?: VoucherBatchRecord; refusal?: string }) => voucherGenerationAnswer({ kind: 'outcome', status: 200, body }, '2026-12');
  deepEqual(answer({ outcome: 'VOUCHER_BATCH_GENERATED', batch }), { done: true, text: '已生成 2026-12 第 2 批，2 张凭证。' });
  ok(answer({ outcome: 'VOUCHER_PREVIEW_STALE' }).stale);
  match(answer({ outcome: 'VOUCHER_GENERATION_REFUSED', refusal: 'PERIOD_NOT_STARTED' }).text, /2026-12 还没开始/);
  ok(!answer({ outcome: 'NOTHING_TO_GENERATE' }).done);
  match(voucherGenerationAnswer({ kind: 'notGranted' } as never, '2026-12').text, /没有这项授予/);
  match(voucherGenerationAnswer({ kind: 'callerProblem', status: 403, code: 'OUTSIDE_ADMISSION_SCOPE' } as never, '2026-12').text, /试点治理/);
  equal(voucherPreviewHold('VOUCHERS_PREVIEWED', '2026-12'), null);
});

test('批次的去向：办好了说是哪一批；别人先动过的要重读', () => {
  ok(voucherBatchMoveAnswer('void', batch, { kind: 'outcome', status: 200, body: { outcome: 'VOUCHER_BATCH_MOVED' } }).done);
  const changed = voucherBatchMoveAnswer('post', batch, { kind: 'outcome', status: 200, body: { outcome: 'VOUCHER_BATCH_STATE_CHANGED' } });
  ok(!changed.done && changed.stale);
});

test('合计按整数串加，红字照减；凭证号只有一张时不写成区间', () => {
  const entry = (debit: boolean, bookMinor: string) => ({ debit, account: 'SYN', accountName: '', originalMinor: bookMinor, bookMinor });
  deepEqual(entryTotals([entry(true, '9007199254740993'), entry(true, '-1'), entry(false, '9007199254740992')]), { debit: '9007199254740992', credit: '9007199254740992' });
  equal(vouchersTotal([{ bookMinor: '10' }, { bookMinor: '-3' }]), '7');
  equal(voucherNumberRange(4, 4), '4');
  equal(voucherNumberRange(4, 9), '4–9');
  equal(monthOf(new Date(2026, 0, 31)), '2026-01');
  equal(firstNumberProblem(' '), null);
  for (const raw of ['0', '-1', '1.5', '12345678']) ok(firstNumberProblem(raw), raw);
});

test('挑几张出：按种类与往来单位找，选中的从头连着编号；没选的比选中的日期还早要提醒', () => {
  const voucher = (number: number, kind: 'FUNDS' | 'RECEIVABLE' | 'PAYABLE', date: string, partyName: string) => ({
    number, kind, date, partyName, party: `SYN-${partyName}`, partyCode: `K-${number}`, summary: `${date} ${partyName}`,
  });
  const vouchers = [voucher(4, 'FUNDS', '2026-12-08', '甲'), voucher(5, 'RECEIVABLE', '2026-12-21', '甲'), voucher(6, 'PAYABLE', '2026-12-21', '乙')];
  deepEqual(vouchersMatching(vouchers, '', '').length, 3);
  deepEqual(vouchersMatching(vouchers, 'PAYABLE', '').map((row) => row.number), [6]);
  deepEqual(vouchersMatching(vouchers, '', ' syn-甲 ').map((row) => row.number), [4, 5]);
  deepEqual(vouchersMatching(vouchers, 'PAYABLE', '甲'), []);
  deepEqual([...pickedNumbers(vouchers, new Set([6, 5]), 4)], [[5, 4], [6, 5]]);
  equal(earlierLeftBehind(vouchers, new Set([6])), '2026-12-08');
  equal(earlierLeftBehind(vouchers, new Set([4])), null);
  equal(earlierLeftBehind(vouchers, new Set([4, 6])), null);
  const generated = { kind: 'outcome', status: 201, body: { outcome: 'VOUCHER_BATCH_GENERATED' } } as const;
  equal(voucherGenerationAnswer(generated, '2026-12', 2).text, '已生成。没选的 2 张还在「出凭证」里。');
  equal(voucherGenerationAnswer(generated, '2026-12').text, '已生成。');
});

test('看不全客户的人看或办凭证：说清要授全部客户，不说稍后再试', () => {
  const refused = { kind: 'callerProblem', status: 403, code: 'EVERY_CUSTOMER_REQUIRED' } as const;
  ok(voucherUnreadText(refused, '稍后再试。').includes('全部客户'));
  equal(voucherUnreadText({ kind: 'noAnswer', status: 500, code: 'NO_ANSWER_FORMED' }, '稍后再试。'), '稍后再试。');
  const answer = voucherGenerationAnswer(refused, '2026-12');
  ok(!answer.done && answer.text.includes('数据可见范围'), answer.text);
});
