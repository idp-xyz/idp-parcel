// 「账务 → 记账凭证」的纯函数：缺口各怎么补、预览与各决定的答复怎么说。封闭词以 settlementaccounting/domain/voucher_composition.go、
// voucher_source.go 与 application/voucher.go 为准。

import { customerVisibilityNotes } from '../../components/action-feedback';
import type { ApiResult } from '../catalogue-api';
import { chargeCodeWithCode, type StatusTone } from '../../vocabulary/status';
import { feeItemWithCode } from './fee-item-names';
import { postingRoleLabel } from './ledger-books';
import type { VoucherBatchMove, VoucherBatchRecord, VoucherBatchState, VoucherEntryRecord, VoucherGapRecord, VoucherGenerationResponseBody, VoucherRecord } from './voucher-api';

export const voucherSourceKindLabels: Record<string, string> = {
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

/** 来源的键是「种类/编号」，给人看的是中文种类加编号。 */
export function voucherSourceText(key: string): string {
  const mark = key.indexOf('/');
  if (mark < 0) return key;
  return `${voucherSourceKindLabels[key.slice(0, mark)] ?? key.slice(0, mark)} ${key.slice(mark + 1)}`;
}

export interface VoucherGapAdvice {
  /** 缺什么。 */
  title: string;
  /** 怎么补，或补不了时怎么办。 */
  how: string;
  link?: { href: string; label: string };
}

/** 一种缺口缺什么、去哪里补。补不了的照实说在财务系统里手工记，不让人白找。 */
export function voucherGapAdvice(gap: VoucherGapRecord): VoucherGapAdvice {
  const subject = gap.subject ?? '';
  const books = { href: '#/ledger-books', label: '账套设置' };
  const funds = { href: '#/settlement-application', label: '收付款核销' };
  switch (gap.cause) {
    case 'CHARGE_CODE_WITHOUT_ACCOUNT': {
      const mark = subject.indexOf('/');
      const side = subject.slice(0, mark) === 'COST' ? '成本科目' : '收入科目';
      return { title: `费用代码 ${chargeCodeWithCode(subject.slice(mark + 1))} 没选${side}`, how: `给它选一个${side}`, link: { href: '#/charge-codes', label: '费用代码' } };
    }
    case 'FEE_ITEM_WITHOUT_ACCOUNT':
      return { title: `费用项目 ${feeItemWithCode(subject)} 没选成本科目`, how: '人工登记的供应商成本没有费用代码，按费用项目记，在账套设置里给它选', link: books };
    case 'POSTING_WITHOUT_ACCOUNT':
      return { title: `账套没选「${postingRoleLabel(subject)}」的科目`, how: '在账套设置里选上', link: books };
    case 'ACCOUNT_NOT_USABLE':
      return { title: `科目 ${subject} 停用了，或下面有了明细`, how: '凭证只能记在用的末级科目：启用它，或改选别的科目', link: { href: '#/ledger-accounts', label: '会计科目' } };
    case 'COMPOSITION_UNAVAILABLE':
      return { title: '算费时没留下各费用代码的金额，拆不到科目上', how: '早先算的费用才会这样，这几条请在财务系统里手工记' };
    case 'NO_ATTRIBUTION_DATE':
      return { title: '费用没有归属日，不知道记在哪个月', how: '给它的费用项目登归属日', link: { href: '#/fee-items', label: '费用项目' } };
    case 'RATE_SERIES_MISSING':
      return { title: `${subject} 没选汇率`, how: '在账套设置里给这种外币选一条汇率', link: books };
    case 'RATE_UNAVAILABLE':
      return { title: `${subject} 没有管到这个月 1 日的汇率`, how: '登记一期从 1 日或更早起的汇率，并复核通过', link: { href: '#/reference-series', label: '汇率与燃油费率' } };
    case 'PARTY_UNKNOWN':
      return { title: `往来单位 ${subject} 不在册上`, how: '先登记这家单位', link: { href: '#/business-parties', label: '往来单位' } };
    case 'PARTY_CODE_MISSING':
      return {
        title: `${gap.subjectName || subject} 没登财务系统里的编码`,
        how: '在它的资料里加一个外部编码，系统标识照账套设置写',
        link: { href: '#/business-parties', label: '往来单位' },
      };
    case 'FUNDS_UNMAPPED':
      return { title: '收付款还没指到对账单、账户或应付', how: '先核到单上，或者记到客户账上，才知道是谁的、哪家公司的', link: funds };
    case 'FUNDS_SPLIT_ACROSS_PARTIES':
      return { title: '一笔收付款指到了几家往来单位，没核销的部分说不出记谁名下', how: '核销完再出', link: funds };
    case 'FUNDS_COLLECTED_PRINCIPAL':
      return { title: '代收货款', how: '代收的货款是受托资金，本系统暂不出它的凭证，请在财务系统里手工记' };
    default:
      return { title: gap.cause, how: '记下这个词联系系统管理员' };
  }
}

/** 预览编不出来时的那一句；编得出来答 null。 */
export function voucherPreviewHold(outcome: string, period: string): string | null {
  switch (outcome) {
    case 'VOUCHERS_PREVIEWED':
      return null;
    case 'LEDGER_BOOK_NOT_CONFIGURED':
      return '这家公司还没有账套设置。先到「账务 › 账套设置」设好本位币、科目和导出版式。';
    case 'PERIOD_NOT_STARTED':
      return `${period} 还没开始。`;
    case 'PERIOD_NOT_COVERED':
      return `账套设置里没有哪种凭证从 ${period} 或更早开始由本系统出。`;
    default:
      return `没有编出预览（${outcome}）。`;
  }
}

function refusedText(answer: Exclude<ApiResult<unknown>, { kind: 'outcome' }>, what: string): string {
  switch (answer.kind) {
    case 'loginRequired':
      return `${what}没有执行：登录已失效，请重新登录。`;
    case 'notGranted':
      return `${what}没有执行：您没有这项授予，请找系统管理员。`;
    case 'unconfigured':
      return `${what}没有执行：访问通道尚未配置。`;
    case 'callerProblem':
      if (answer.code === 'VOUCHER_BATCH_NOT_FOUND') return '这一批不在册上，刷新后再看。';
      // 准入范围那一格没放行：授予有了也办不成，去处是试点治理，不是操作者与授予。
      if (answer.code === 'OUTSIDE_ADMISSION_SCOPE') return `${what}没有执行：公司还没有放行这件事。请管理员在「试点治理」的「生产写入放行」里放行后再办。`;
      return `${what}没有执行：${customerVisibilityNotes[answer.code] ?? answer.detail ?? answer.code}`;
    case 'noAnswer':
      return `${what}这次没有处理完，成没成还不确定；刷新后看一眼再决定要不要重试。`;
    default:
      return `连不上系统，${what}没有执行。`;
  }
}

/** 凭证这几处读不到时说的话：看不全客户的说清去处，其余用各处自己的那一句。 */
export function voucherUnreadText(answer: Exclude<ApiResult<unknown>, { kind: 'outcome' }>, otherwise: string): string {
  return ('code' in answer ? customerVisibilityNotes[answer.code] : undefined) ?? otherwise;
}

export interface VoucherAnswer {
  done: boolean;
  text: string;
  /** 预览已经过期，页面该重新编一遍。 */
  stale?: true;
}

/** left 是预览里没点、留着的张数。 */
export function voucherGenerationAnswer(answer: ApiResult<VoucherGenerationResponseBody>, period: string, left = 0): VoucherAnswer {
  if (answer.kind !== 'outcome') return { done: false, text: refusedText(answer, '生成凭证') };
  const { outcome, batch, refusal } = answer.body;
  switch (outcome) {
    case 'VOUCHER_BATCH_GENERATED':
      return { done: true, text: `${batch ? `已生成 ${batchName(batch)}，${batch.vouchers} 张凭证。` : '已生成。'}${left > 0 ? `没选的 ${left} 张还在「出凭证」里。` : ''}` };
    case 'VOUCHER_PREVIEW_STALE':
      return { done: false, stale: true, text: '预览之后账上有了变化，没有生成。已重新编了一遍，请再看一次。' };
    case 'NOTHING_TO_GENERATE':
      return { done: false, text: '没有可以出的凭证，没有生成。' };
    case 'VOUCHER_GENERATION_REFUSED':
      return { done: false, text: `没有生成：${voucherPreviewHold(refusal ?? '', period) ?? ''}` };
    default:
      return { done: false, text: `没有生成（${outcome}）。` };
  }
}

const moveNames: Record<VoucherBatchMove, string> = { void: '作废', post: '登记已入账', withdraw: '撤回已入账' };

export function voucherBatchMoveAnswer(move: VoucherBatchMove, batch: VoucherBatchRecord, answer: ApiResult<{ outcome: string }>): VoucherAnswer {
  if (answer.kind !== 'outcome') return { done: false, text: refusedText(answer, moveNames[move]) };
  if (answer.body.outcome === 'VOUCHER_BATCH_MOVED') return { done: true, text: `${batchName(batch)}：${moveNames[move]}，已办好。` };
  return { done: false, stale: true, text: `${batchName(batch)} 的状态刚被别人改过，没有${moveNames[move]}。已重新读了一遍。` };
}

export function batchName(batch: Pick<VoucherBatchRecord, 'period' | 'sequence'>): string {
  return `${batch.period} 第 ${batch.sequence} 批`;
}

export const voucherBatchStates: Record<VoucherBatchState, { label: string; tone: StatusTone }> = {
  GENERATED: { label: '待入账', tone: 'warn' },
  POSTED: { label: '已入账', tone: 'good' },
  VOIDED: { label: '已作废', tone: 'muted' },
};

export const voucherBatchEventLabels: Record<string, string> = {
  GENERATED: '生成',
  POSTED: '登记已入账',
  POSTING_WITHDRAWN: '撤回已入账',
  VOIDED: '作废',
};

export function voucherNumberRange(first: number, last: number): string {
  return first === last ? String(first) : `${first}–${last}`;
}

/** 起始凭证号：空着用服务端给的那个，写了要是正整数。 */
export function firstNumberProblem(raw: string): string | null {
  const text = raw.trim();
  if (text === '') return null;
  return /^\d{1,7}$/.test(text) && Number(text) >= 1 ? null : '起始凭证号写 1 到 9999999 的整数';
}

/** 按本位币的借方合计，与凭证的金额相等；分录摆出来时两边各加一遍给人看平不平。 */
export function entryTotals(entries: readonly VoucherEntryRecord[]): { debit: string; credit: string } {
  let debit = 0n;
  let credit = 0n;
  for (const entry of entries) {
    if (entry.debit) debit += BigInt(entry.bookMinor);
    else credit += BigInt(entry.bookMinor);
  }
  return { debit: debit.toString(), credit: credit.toString() };
}

export function vouchersTotal(vouchers: readonly Pick<VoucherRecord, 'bookMinor'>[]): string {
  return vouchers.reduce((total, voucher) => total + BigInt(voucher.bookMinor), 0n).toString();
}

/** 浏览器此刻的年月，期间一格的初值；到底截到哪一天由服务端按账套时区答。 */
export function monthOf(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`;
}

type PickableVoucher = Pick<VoucherRecord, 'number' | 'kind' | 'date' | 'summary' | 'party' | 'partyName' | 'partyCode'>;

/** 预览里按种类、按往来单位或摘要找；空着的条件不管。 */
export function vouchersMatching<T extends PickableVoucher>(vouchers: readonly T[], kind: string, words: string): T[] {
  const wanted = words.trim().toLowerCase();
  return vouchers.filter(
    (voucher) =>
      (kind === '' || voucher.kind === kind) &&
      (wanted === '' || [voucher.party, voucher.partyName, voucher.partyCode, voucher.summary].some((text) => text.toLowerCase().includes(wanted))),
  );
}

/** 选中的几张生成后的号：照预览的次序从 first 起连着编，与服务端同一个编法。 */
export function pickedNumbers(vouchers: readonly Pick<VoucherRecord, 'number'>[], picked: ReadonlySet<number>, first: number): Map<number, number> {
  const numbers = new Map<number, number>();
  for (const voucher of vouchers) if (picked.has(voucher.number)) numbers.set(voucher.number, first + numbers.size);
  return numbers;
}

/** 没选的里日期比选中的还早的那一天，没有答 null。它以后再出，号在后、日期在前，财务系统按时序查号的会不收。 */
export function earlierLeftBehind(vouchers: readonly Pick<VoucherRecord, 'number' | 'date'>[], picked: ReadonlySet<number>): string | null {
  const last = vouchers.reduce((latest, voucher) => (picked.has(voucher.number) && voucher.date > latest ? voucher.date : latest), '');
  const left = vouchers.filter((voucher) => !picked.has(voucher.number) && voucher.date < last).map((voucher) => voucher.date);
  return left.sort()[0] ?? null;
}
