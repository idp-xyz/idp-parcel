// 对账单页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import type { RegistrationResponseBody } from '../../components/registration';
import { documentNumberTooLongNote, numberingCollisionNote } from '../../vocabulary/document-numbering';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { registerStatementDispute, resolveStatementDispute, type DisputeDecisionResponseBody, type DisputeRegistrationPayload, type DisputeResolutionPayload, type UnbilledAccountRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { settlementDecisionOutcomeLabels, submitSettlementDecision } from '../settlement/decisions';
import { good, read, unread, type Reading, type Said, type ShipmentJob } from '../shipment-request/shipment-draft';
import { loadUnbilledAccount, nextPeriod } from './statements-books';

interface Exclusion {
  charge: string;
  cause: string;
  billedOn?: string;
  missing?: string[];
}
type Answer = RegistrationResponseBody & { outcome: string; statement?: string; total?: string; documentType?: string; exclusions?: Exclusion[]; cause?: string };
const refused = ({ cause }: { cause?: string }) => (cause ? `没有受理：${cause}。` : '没有受理：填的内容不成立。');
type Words = Readonly<Record<string, Said | ((body: Answer) => Said)>>;
const shared: Words = {
  SOURCE_NOT_ACCEPTED: refused,
  SETTLEMENT_MOMENT_UNCONFIGURED: `${settlementDecisionOutcomeLabels.SETTLEMENT_MOMENT_UNCONFIGURED}，去「结算参数」登上再来。`,
  SETTLEMENT_MOMENT_NOT_ACCEPTED: `${settlementDecisionOutcomeLabels.SETTLEMENT_MOMENT_NOT_ACCEPTED}，过了那个时点再来。`,
};

// ── 出单 ──

/** 归属日判不出来，缺的是哪一册。 */
const registers: Readonly<Record<string, string>> = { STATEMENT_ARRANGEMENT: '「结算参数」里没登对账安排', CHARGE_ATTRIBUTION_FORM: '「费用项目」里没定归在哪天' };
/** 勾上了却没进单的几笔，按缘故合起来说。 */
export function leftOut(exclusions: readonly Exclusion[] = []): string {
  const why = ({ cause, billedOn, missing = [] }: Exclusion) => {
    switch (cause) {
      case 'ALREADY_BILLED':
        return `已经在 ${billedOn ?? '另一张单'} 上`;
      case 'ATTRIBUTED_AFTER_PERIOD':
        return '归在截止那天以后';
      case 'CHARGE_ATTRIBUTION_UNCONFIGURED':
        return `定不出归在哪天：${missing.map((each) => registers[each] ?? each).join('，') || '「费用项目」或「结算参数」里有一样没定'}`;
      case 'SOURCE_INSTANT_MISSING':
        return '没有记下事情是几时发生的，定不出归在哪天';
      default:
        return labelFor(cause);
    }
  };
  const counts = new Map<string, number>();
  for (const each of exclusions) counts.set(why(each), (counts.get(why(each)) ?? 0) + 1);
  return [...counts].map(([text, count]) => `${count} 笔${text}`).join('；');
}
export function readPublication(answer: ApiResult<RegistrationResponseBody>): Reading {
  if (answer.kind !== 'outcome') return unread(answer);
  const out = (body: Answer) => leftOut(body.exclusions);
  const opened = (text: string, { statement }: Answer): Reading => ({ ...good(text), ...(statement ? { opens: statement } : {}) });
  return read(answer as ApiResult<Answer>, {
    ...shared,
    STATEMENT_PUBLISHED: (body) => opened(`单号 ${body.statement ?? ''}${out(body) ? `。没有带上的：${out(body)}` : ''}`, body),
    EXISTING_STATEMENT: (body) => opened(`刚才那次已经出好了，单号 ${body.statement ?? ''}`, body),
    PUBLICATION_INTENT_CONFLICT: '刚有别人也给这一户出了一张截到同一天的单。关掉重新打开，照新的来。',
    STATEMENT_IMBALANCE: (body) =>
      body.exclusions?.some(({ cause }) => cause === 'CHARGE_ATTRIBUTION_UNCONFIGURED' || cause === 'SOURCE_INSTANT_MISSING')
        ? `出不了单：${out(body)}。先不勾写着「还没定归哪天」的，其余的就能出。`
        : `${out(body) ? `出不了单：${out(body)}` : '勾着的费用刚有变动，合计对不上了'}。关掉重新打开，照新的来。`,
    CHARGE_NOT_CONFIRMED: '勾着的费用里有还没确认的。关掉重新打开，照新的来。',
    NO_CHARGE_IN_PERIOD: (body) => (out(body) ? `一笔都没进单：${out(body)}。` : '这一户没有能出的钱了，可能刚出过一张。关掉刷新看看。'),
    STATEMENT_CUT_UNCONFIGURED: (body) => `出不了单：${out(body) || '对账安排还没登'}。`,
    NUMBERING_RULE_COLLISION: ({ documentType }) => numberingCollisionNote(documentType),
    DOCUMENT_NUMBER_TOO_LONG: ({ documentType }) => documentNumberTooLongNote(documentType),
  });
}
export interface Issue {
  account: string;
  currency: string;
  /** 截到哪一天，`YYYY-MM-DD`；账期照它取名。 */
  day: string;
  charges: readonly string[];
  /** 勾着的费用合计，最小单位；调整与赔付由服务端加上。 */
  chargesMinor: bigint;
  /** 按下去之前看到的：那一户的调整与赔付各多少、单上一共多少。费用没列全的一户看不到合计，不比。 */
  seen?: { account: Pick<UnbilledAccountRecord, 'adjustmentAmount' | 'adjustmentCount' | 'compensationAmount' | 'compensationCount'>; total: bigint };
}
const extrasOf = ({ adjustmentAmount, adjustmentCount, compensationAmount, compensationCount }: NonNullable<Issue['seen']>['account']) => [adjustmentCount, adjustmentAmount, compensationCount, compensationAmount].join();
/**
 * 账期在送出去那一刻才取名；`periods` 记下这份内容用的是哪一个：没等到答复再按一次，送的是同一份，不会多出一张。
 */
export const issueJob = ({ account, currency, day, charges, chargesMinor, seen }: Issue, periods: Map<string, string>): ShipmentJob => {
  const content = { account, currency, charges, lastAttributionDate: day, declaredTotal: chargesMinor.toString(), carryUnbilledAdjustments: true };
  return {
    key: account,
    content,
    run: async (at) => {
      const slot = JSON.stringify(content);
      if (!periods.has(slot)) {
        const [answer, now] = await Promise.all([nextPeriod(account, day), loadUnbilledAccount(account)]);
        if (answer.kind !== 'outcome') return unread(answer);
        if (now.kind !== 'outcome') return unread(now);
        // 费用以外的钱由服务端按那一刻的带走，它不拦：看过以后又多了少了，先不出，让人照新的再看一眼。
        if (seen && now.body && extrasOf(now.body) !== extrasOf(seen.account)) return { done: false, text: '先没有出：看过以后又登了调整或赔付，合计会和上面写的不一样。关掉重新打开，照新的来。' };
        periods.set(slot, answer.body);
      }
      const issued = await submitSettlementDecision('statement-publication', { ...content, period: periods.get(slot), version: 'v1', cutOffAt: at });
      const reading = readPublication(issued);
      const total = issued.kind === 'outcome' ? (issued.body as Answer).total : undefined;
      if (!reading.done || !seen || total === undefined || BigInt(total) === seen.total) return reading;
      return { ...reading, text: `${reading.text}。单上合计 ${formatMoney(total, currency)}，和刚才看的不一样：出的那一刻又多了调整或赔付，点开的这张上逐笔列着` };
    },
  };
};

// ── 作废 ──

export const readVoid = (answer: ApiResult<RegistrationResponseBody>): Reading =>
  answer.kind !== 'outcome'
    ? unread(answer)
    : read(answer as ApiResult<Answer>, { ...shared, STATEMENT_VOIDED: good('单上的费用回到没出账，可以再出一张'), ALREADY_VOIDED: good('这张单已经作废过了') });
export const voidJob = (statement: string, basis: string): ShipmentJob => {
  const payload = { statement, basis: basis.trim() };
  return { key: statement, content: payload, run: async () => readVoid(await submitSettlementDecision('statement-void', payload)) };
};

// ── 争议 ──

export function readDispute(answer: ApiResult<DisputeDecisionResponseBody>): Reading {
  const named = ({ documentNumber }: DisputeDecisionResponseBody) => (documentNumber ? `争议号 ${documentNumber}` : '登上了');
  return read(answer, {
    DISPUTE_OPENED: (body) => good(`${named(body)}，等核实处理`),
    EXISTING_DISPUTE: (body) => good(`刚才那次已经登上了，${named(body)}`),
    DISPUTE_CONFLICT: '刚才那一次其实已经登上了，和现在填的不一样。关掉，在这张单上看登的是什么。',
    STATEMENT_VOIDED_TAKES_NO_DISPUTE: '这张单已经作废，作废以后提的争议不登在它上面，登到重出的那一张上。',
    SOURCE_NOT_ACCEPTED: refused,
    NUMBERING_RULE_COLLISION: ({ documentType }) => numberingCollisionNote(documentType),
    DOCUMENT_NUMBER_TOO_LONG: ({ documentType }) => documentNumberTooLongNote(documentType),
  });
}
/** 争议的内部标识在表单打开时定下：没等到答复再按一次，落回的是同一项。 */
export const disputeId = (now: Date, random: string): string => `DISPUTE-${now.toISOString().replace(/\.\d+Z$/, '').replace(/[-:]/g, '').replace('T', '-')}-${random.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
export const disputeJobs = (rows: readonly (DisputeRegistrationPayload & { name: string })[]): ShipmentJob[] => rows.map(({ name, ...payload }) => ({ key: payload.charge, name, content: payload, run: async () => readDispute(await registerStatementDispute(payload)) }));

export function readResolution(answer: ApiResult<DisputeDecisionResponseBody>, asked: string): Reading {
  const word = (resolution = '') => labelFor(resolution, 'dispute');
  return read(answer, {
    DISPUTE_RESOLVED: ({ resolution }) => good(resolution === 'PENDING_REVIEW' ? '记下了，争议还留在队里' : `处理好了：${word(resolution)}`),
    DISPUTE_ALREADY_RESOLVED: ({ resolution }) => (resolution === asked ? good(`已经处理过了：${word(resolution)}`) : { done: false, over: true, text: `已经有人处理过了，结果是「${word(resolution)}」，不能再改。` }),
    SOURCE_NOT_ACCEPTED: refused,
  });
}
export const resolutionJobs = (rows: readonly { dispute: string; name: string }[], resolution: DisputeResolutionPayload['resolution'], basis: string): ShipmentJob[] =>
  rows.map(({ dispute, name }) => {
    const payload = { dispute, resolution, basis: basis.trim() };
    return { key: dispute, name, content: payload, run: async (at) => readResolution(await resolveStatementDispute({ ...payload, resolvedAt: at.replace(/\.\d+Z$/, 'Z') }), resolution) };
  });

/** 客户几时提的：不早于单子发出，不晚于现在，也不晚于作废。 */
export function openedAtIssue(value: string, { publishedAt, voidedAt }: { publishedAt: string; voidedAt?: string }, now: number): string | undefined {
  if (!value) return '填客户几时提的';
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '时间没填全';
  if (at > now + 60_000) return '不能晚于现在';
  if (at < Date.parse(publishedAt)) return '早于这张单发出的时间，说的不是这张单';
  return voidedAt && at > Date.parse(voidedAt) ? '这张单那时已经作废；作废以后提的，登到重出的那一张上' : undefined;
}
/** 理由、依据各至多这么多字，和服务端一样。 */
const longest = 1000;
export const wordsIssue = (value: string, ask: string): string | undefined => (!value.trim() ? ask : [...value].length > longest ? `至多 ${longest} 字，写不下的附在证据里` : undefined);
