// 记账凭证页的说法：一批走到哪、缺的东西去哪里补、几张合计多少、挑几张怎么重新编号（纯逻辑，node:test 直接跑）。封闭词以
// settlementaccounting/domain 的 voucher_composition.go、voucher_source.go 与 application/voucher.go 为准。

import { chargeCodeWithCode, type StatusTone } from '../../vocabulary/status';
import { codeHash } from '../charge-codes/charge-codes-address';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { accountHash } from '../ledger-accounts/accounts-address';
import { refHash } from '../party/ref-links';
import { feeItemWithCode } from '../settlement/fee-item-names';
import { ledgerBooksHash } from '../settlement/ledger-books-address';
import { postingRoleLabel, voucherKindLabel } from '../settlement/ledger-books';
import { formatMoney } from '../settlement/money';
import type { VoucherBatchRecord, VoucherBatchState, VoucherEntryRecord, VoucherGapRecord, VoucherPreviewResponseBody, VoucherRecord } from '../settlement/voucher-api';
import type { VoucherTask } from './vouchers-address';

export interface Pill {
  label: string;
  tone: StatusTone;
}

export const taskWords: Readonly<Record<VoucherTask, { text: string; unit: string; why: string; none: string }>> = {
  gaps: { text: '缺东西', unit: '条', why: '缺科目、编码或汇率，编不成凭证的业务；照缺的合成几样，补上就能出', none: '没有缺的' },
  post: { text: '待入账', unit: '批', why: '出过的凭证，还没登记财务系统里已经入账', none: '没有等着入账的' },
};

// ── 期间 ──

/** 此刻是哪个月，照页面显示时间的时区；到底截到哪一天由服务端按账套时区答。 */
export const thisMonth = (now: Date): string => wallTimeOf(now, currentDisplayTimeZone()).slice(0, 7);
export const monthName = (period: string): string => `${period.slice(0, 4)} 年 ${Number(period.slice(5, 7))} 月`;

/** 编不出来时说的那几句；编得出来答 null。 */
export function holdOf(outcome: string, period: string): { title: string; text: string; /** 去账套设置补得上。 */ book?: true } | null {
  switch (outcome) {
    case 'VOUCHERS_PREVIEWED':
      return null;
    case 'LEDGER_BOOK_NOT_CONFIGURED':
      return { title: '这家公司还没有账套设置', text: '设好本位币、科目和导入文件的版式，才编得出凭证。', book: true };
    case 'PERIOD_NOT_STARTED':
      return { title: `${monthName(period)}还没开始`, text: '换一个月份看。' };
    case 'PERIOD_NOT_COVERED':
      return { title: `${monthName(period)}的凭证不由这里出`, text: '账套设置里，各种凭证都是从更晚的月份开始由这里出的。要出这个月的，先改账套设置里的起始月。', book: true };
    default:
      return { title: '没有编出来', text: `系统答了一个这一页不认得的结果（${outcome}）。` };
  }
}
/** 比眼前这个月还早的业务有几条、该在哪个月出。旧后端没有这一格，就不提。 */
export function earlierOf({ earlier = 0, earlierSince }: Pick<VoucherPreviewResponseBody, 'earlier' | 'earlierSince'>): { count: number; month: string } | null {
  return earlier > 0 && earlierSince ? { count: earlier, month: earlierSince.slice(0, 7) } : null;
}

// ── 批次 ──

const stateWords: Readonly<Record<VoucherBatchState, Pill>> = {
  GENERATED: { label: '待入账', tone: 'warn' },
  POSTED: { label: '已入账', tone: 'good' },
  VOIDED: { label: '已作废', tone: 'muted' },
};
export const stateWord = (state: string): string => (stateWords as Record<string, Pill | undefined>)[state]?.label ?? state;
export const batchPill = ({ state }: Pick<VoucherBatchRecord, 'state'>): Pill => (stateWords as Record<string, Pill | undefined>)[state] ?? { label: state, tone: 'muted' };
export const batchNote = ({ state }: Pick<VoucherBatchRecord, 'state'>): string =>
  state === 'GENERATED' ? '下载导入文件，在财务系统里导入并审核；入了账再回来登记' : state === 'POSTED' ? '财务系统里已经入账' : state === 'VOIDED' ? '里面的业务放回去了，可以重新出' : '';
export const batchName = ({ period, sequence }: Pick<VoucherBatchRecord, 'period' | 'sequence'>): string => `${period} 第 ${sequence} 批`;

const eventWords: Readonly<Record<string, string>> = { GENERATED: '生成', POSTED: '登记已入账', POSTING_WITHDRAWN: '撤回已入账', VOIDED: '作废' };
export const eventWord = (event: string): string => eventWords[event] ?? event;
export const lastEvent = ({ events }: Pick<VoucherBatchRecord, 'events'>) => events[events.length - 1];

export const numberRange = (first: number, last: number): string => (first === last ? String(first) : `${first}–${last}`);

// ── 凭证 ──

const total = (values: readonly string[]): string => values.reduce((sum, value) => sum + BigInt(value), 0n).toString();
export const vouchersTotal = (vouchers: readonly Pick<VoucherRecord, 'bookMinor'>[]): string => total(vouchers.map(({ bookMinor }) => bookMinor));
/** 借贷两边各加一遍，摆出来给人看平不平。 */
export const entryTotals = (entries: readonly VoucherEntryRecord[]): { debit: string; credit: string } => ({
  debit: total(entries.flatMap(({ debit, bookMinor }) => (debit ? [bookMinor] : []))),
  credit: total(entries.flatMap(({ debit, bookMinor }) => (debit ? [] : [bookMinor]))),
});
/** 外币凭证的原币金额；用本位币记的答空。 */
export const originalText = ({ currency, rate, entries }: Pick<VoucherRecord, 'currency' | 'rate' | 'entries'>, book: string): string =>
  currency === book ? '' : `${formatMoney(total(entries.flatMap(({ debit, originalMinor }) => (debit ? [originalMinor] : []))), currency)}，汇率 ${rate}`;

/** 起始凭证号空着就接着往后排，写了要是正整数。 */
export const firstNumberIssue = (typed: string): string | undefined => {
  const text = typed.trim();
  return !text || (/^\d{1,7}$/.test(text) && Number(text) >= 1) ? undefined : '写 1 到 9999999 的整数';
};

type Named = Pick<VoucherRecord, 'kind' | 'summary' | 'party' | 'partyName' | 'partyCode'>;
/** 照种类，照往来单位、编码或摘要找；空着的条件不管。 */
export function vouchersMatching<Row extends Named>(vouchers: readonly Row[], kind: string, words: string): Row[] {
  const wanted = words.trim().toLowerCase();
  return vouchers.filter((row) => (!kind || row.kind === kind) && (!wanted || [row.party, row.partyName, row.partyCode, row.summary].some((text) => text.toLowerCase().includes(wanted))));
}
/** 有几种凭证就列几种，各几张。 */
export function kindOptions(vouchers: readonly Pick<VoucherRecord, 'kind'>[]): { value: string; label: string }[] {
  const counts = new Map<string, number>();
  for (const { kind } of vouchers) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, label: `${voucherKindLabel(value)}（${count}）` }));
}

/** 勾着的几张生成后的号：照编出来的次序从头连着编，与服务端同一个编法。 */
export function pickedNumbers(vouchers: readonly Pick<VoucherRecord, 'number'>[], picked: ReadonlySet<number>, first: number): Map<number, number> {
  const numbers = new Map<number, number>();
  for (const { number } of vouchers) if (picked.has(number)) numbers.set(number, first + numbers.size);
  return numbers;
}
/** 没勾的里有日期比勾着的还早的，答最早的那一天。它以后再出，号在后、日期在前，财务系统按时序查号的会不收。 */
export function earlierLeftBehind(vouchers: readonly Pick<VoucherRecord, 'number' | 'date'>[], picked: ReadonlySet<number>): string | null {
  const last = vouchers.reduce((latest, { number, date }) => (picked.has(number) && date > latest ? date : latest), '');
  return vouchers.flatMap(({ number, date }) => (!picked.has(number) && date < last ? [date] : [])).sort()[0] ?? null;
}
/** 换了起始号再编一遍，除了号，编出来的还是不是原来那几张。 */
export const sameVouchers = (left: readonly VoucherRecord[], right: readonly VoucherRecord[]): boolean => {
  const mark = ({ number: _, ...rest }: VoucherRecord) => JSON.stringify(rest);
  return left.length === right.length && left.every((each, at) => mark(each) === mark(right[at]));
};

// ── 来源 ──

const sourceWords: Readonly<Record<string, string>> = {
  CHARGE: '客户费用',
  ADJUSTMENT: '费用调整',
  COMPENSATION: '赔付',
  COMPENSATION_SUPERSEDED: '赔付改定冲回',
  PAYABLE: '审核应付',
  CREDIT_NOTE: '供应商贷项',
  RECOVERY: '追偿认可',
  FUNDS: '收付款',
  APPLICATION: '核销',
  APPLICATION_REVERSAL: '核销撤销',
};
export const sourceWord = (kind: string): string => sourceWords[kind] ?? kind;
/** 来源的键是「种类/编号」，编号里可以再有斜杠。 */
export const sourceNumber = (key: string): string => key.slice(key.indexOf('/') + 1);
export const sourceText = (key: string): string => (key.includes('/') ? `${sourceWord(key.slice(0, key.indexOf('/')))} ${sourceNumber(key)}` : key);

// ── 缺的东西 ──

export const gapKey = ({ cause, subject = '' }: Pick<VoucherGapRecord, 'cause' | 'subject'>): string => `${cause}/${subject}`;
export interface GapAdvice {
  /** 缺什么。 */
  title: string;
  /** 怎么补，或补不了时怎么办。 */
  how: string;
  /** 去哪一页补。 */
  fix?: { label: string; href: string };
}
/** 一种缺口缺什么、去哪里补。补不了的照实说在财务系统里手工记，不让人白找。 */
export function gapAdvice({ cause, subject = '', subjectName }: Pick<VoucherGapRecord, 'cause' | 'subject' | 'subjectName'>, entity: string): GapAdvice {
  const books = { label: '去账套设置', href: ledgerBooksHash(entity) };
  const funds = { label: '去收付款核销', href: '#/settlement-application' };
  switch (cause) {
    case 'CHARGE_CODE_WITHOUT_ACCOUNT': {
      const side = subject.startsWith('COST/') ? '成本科目' : '收入科目';
      const code = subject.slice(subject.indexOf('/') + 1);
      return { title: `费用代码 ${chargeCodeWithCode(code)} 没选${side}`, how: `给它选一个${side}`, fix: { label: '去费用代码', href: codeHash(code) } };
    }
    case 'FEE_ITEM_WITHOUT_ACCOUNT':
      return { title: `费用项目 ${feeItemWithCode(subject)} 没选成本科目`, how: '人工登记的供应商成本没有费用代码，按费用项目记，在账套设置里给它选', fix: books };
    case 'POSTING_WITHOUT_ACCOUNT':
      return { title: `账套没选「${postingRoleLabel(subject)}」的科目`, how: '在账套设置里选上', fix: books };
    case 'ACCOUNT_NOT_USABLE':
      return { title: `科目 ${subject} 停用了，或下面有了明细`, how: '凭证只能记在用的末级科目：启用它，或改选别的科目', fix: { label: '去会计科目', href: accountHash(subject) } };
    case 'COMPOSITION_UNAVAILABLE':
      return { title: '算费时没留下各费用代码的金额，拆不到科目上', how: '早先算的费用才会这样，这几条在财务系统里手工记' };
    case 'NO_ATTRIBUTION_DATE':
      return { title: '费用没有归属日，不知道记在哪个月', how: '给它的费用项目登归属日', fix: { label: '去费用项目', href: '#/fee-items' } };
    case 'RATE_SERIES_MISSING':
      return { title: `${subject} 没选汇率`, how: '在账套设置里给这种外币选一条汇率', fix: books };
    case 'RATE_UNAVAILABLE':
      return { title: `${subject} 没有管到这个月 1 日的汇率`, how: '登记一期从 1 日或更早起的汇率，并复核通过', fix: { label: '去汇率', href: '#/reference-series' } };
    case 'PARTY_UNKNOWN':
      return { title: `往来单位 ${subject} 不在册上`, how: '先登记这家单位', fix: { label: '去往来单位', href: '#/business-parties' } };
    case 'PARTY_CODE_MISSING':
      return { title: `${subjectName || subject} 没登财务系统里的编码`, how: '在它的资料里加一个外部编码，系统标识照账套设置写', fix: { label: '去往来单位', href: refHash('party', subject) } };
    case 'FUNDS_UNMAPPED':
      return { title: '收付款还没指到对账单、账户或应付', how: '先核到单上，或者记到客户账上，才知道是谁的、哪家公司的', fix: funds };
    case 'FUNDS_SPLIT_ACROSS_PARTIES':
      return { title: '一笔收付款指到了几家往来单位，没核销的部分说不出记谁名下', how: '核销完再出', fix: funds };
    case 'FUNDS_COLLECTED_PRINCIPAL':
      return { title: '代收货款', how: '代收的货款是受托资金，这里不出它的凭证，在财务系统里手工记' };
    default:
      return { title: cause, how: '记下这个词，联系系统管理员' };
  }
}
/** 搜的词对得上缺什么、怎么补，或者哪一条业务。 */
export function gapsMatching(gaps: readonly VoucherGapRecord[], entity: string, words: string): VoucherGapRecord[] {
  const wanted = words.trim().toLowerCase();
  return gaps.filter((gap) => {
    const { title, how } = gapAdvice(gap, entity);
    return !wanted || [title, how, ...gap.samples.map(sourceText)].some((text) => text.toLowerCase().includes(wanted));
  });
}
