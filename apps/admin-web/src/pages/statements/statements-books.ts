import { listClaimCompensations, type CompensationDecisionRecord } from '../settlement/claim-compensation-api';
import type { ApiResult } from '../catalogue-api';
import { getStatementLines, listSettlementCharges, listSettlementStatements, registryConditions, type CustomerChargeRecord, type CustomerStatementRecord, type StatementLinesResponseBody, type UnbilledAccountRecord } from '../settlement/api';

// 对账单页取数：点了名的一张单与它的各行，一户没出账的钱，出单时账期叫什么。

const statementsWhere = (filters: Readonly<Record<string, readonly string[]>>, more: { q?: string; pageSize?: number } = {}) => listSettlementStatements(registryConditions('customer-statement', { pageSize: 20, ...more, filters }));
export async function loadStatement(number: string): Promise<ApiResult<CustomerStatementRecord | null>> {
  const answer = await statementsWhere({ statement: [number] });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.statements.find((each) => each.statementNumber === number) ?? null } : answer;
}

export interface StatementInHand {
  statement: CustomerStatementRecord;
  lines: StatementLinesResponseBody;
}
/** 一张单连同它的各行；两样有一样没读到就整份重读。找不到的交回空。 */
export async function loadStatementWhole(number: string): Promise<ApiResult<StatementInHand | null>> {
  const [found, lines] = await Promise.all([loadStatement(number), getStatementLines(number)]);
  if (found.kind !== 'outcome') return found;
  if (lines.kind !== 'outcome') return lines;
  return { ...found, body: found.body && lines.body.outcome === 'STATEMENT_LINES_LISTED' ? { statement: found.body, lines: lines.body } : null };
}

const pageSize = 200;
/** 一户没出账的费用一次最多列这么多笔：再多的先出一张，再出下一张。 */
export const chargesAtOnce = 1000;
export interface UnbilledInHand {
  account: UnbilledAccountRecord;
  /** 已确认、没出账的费用，先算出来的在前。 */
  charges: CustomerChargeRecord[];
  /** 还有没列出来的。 */
  more: boolean;
}
/** 一户还有多少没上单；都上了单的交回空。 */
export async function loadUnbilledAccount(account: string): Promise<ApiResult<UnbilledAccountRecord | null>> {
  const answer = await listSettlementStatements(registryConditions('unbilled-account', { pageSize: 20, filters: { account: [account] } }));
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.accounts.find((each) => each.account === account) ?? null } : answer;
}
export async function loadUnbilled(account: string): Promise<ApiResult<UnbilledInHand | null>> {
  const found = await loadUnbilledAccount(account);
  if (found.kind !== 'outcome') return found;
  const row = found.body;
  if (!row) return { ...found, body: null };
  const charges: CustomerChargeRecord[] = [];
  let after: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listSettlementCharges<'customer-charge'>>> = await listSettlementCharges(registryConditions('customer-charge', { sort: 'formedAt', pageSize, filters: { account: [account], progress: ['UNBILLED'] } }), after);
    if (page.kind !== 'outcome') return page;
    charges.push(...page.body.charges);
    after = page.body.page.next;
  } while (after && charges.length < chargesAtOnce);
  return { ...found, body: { account: row, charges, more: !!after } };
}
const askedAtOnce = 100;
/** 作废了的单上那几笔费用如今在哪：还有几笔没出账，别的又上了哪几张单。 */
export async function chargesNow(charges: readonly string[]): Promise<ApiResult<{ loose: number; on: string[] }>> {
  const lots = Array.from({ length: Math.ceil(charges.length / askedAtOnce) }, (_, at) => charges.slice(at * askedAtOnce, (at + 1) * askedAtOnce));
  const answers = await Promise.all(lots.map((charge) => listSettlementCharges(registryConditions('customer-charge', { pageSize: askedAtOnce, filters: { charge } }))));
  let loose = 0;
  const on = new Set<string>();
  for (const answer of answers) {
    if (answer.kind !== 'outcome') return answer;
    for (const { billedOn } of answer.body.charges) {
      if (billedOn) on.add(billedOn);
      else loose += 1;
    }
  }
  return { kind: 'outcome', status: 200, body: { loose, on: [...on].sort() } };
}

/** 这一户还没进单的赔付，出单时一起带走。检索按片段命中，账户与币种要一字不差地再认一遍。 */
export async function loadUnbilledCompensations({ account, currency }: Pick<UnbilledAccountRecord, 'account' | 'currency'>): Promise<ApiResult<CompensationDecisionRecord[]>> {
  const answer = await listClaimCompensations({ sort: 'decidedAt', filters: { progress: ['AWAITING_STATEMENT'] }, q: account, pageSize });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.compensations.filter((each) => each.account === account && each.currency === currency) } : answer;
}

/**
 * 截到这一天再出一张，账期叫什么：头一张就叫这一天，后面的接着编号。不能重名——费用出账以后登的调整只能记进另一个账期，
 * 同一天两张叫同一个账期，后一张带不走前一张上的调整，整张都出不来。
 */
export async function nextPeriod(account: string, day: string): Promise<ApiResult<string>> {
  const answer = await statementsWhere({ account: [account] }, { q: day, pageSize });
  if (answer.kind !== 'outcome') return answer;
  const used = new Set(answer.body.statements.map(({ period }) => period));
  let [period, count] = [day, 1];
  while (used.has(period)) period = `${day}/${(count += 1)}`;
  return { ...answer, body: period };
}
