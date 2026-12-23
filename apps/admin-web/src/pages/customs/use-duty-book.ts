// 「税费与扣货」要读的：清关单、海关那几层结果、付款事项与核对、放行规则、两种扣货。清关单这几册读不到整页不出；扣货读不到时照实说
// 扣没扣着说不准。
import { useMemo, useRef } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { useKept } from '../party/use-party-network';
import { listCustomsCases, listDutyCollaborations, listDutyVerifications, listExternalResults, listGateConditions, listGateRules, listRestrictions, registryConditions, type InternalRestrictionRecord, type PayerRequirementRecord, type RegulatoryRestrictionRecord } from './api';
import { dutyBookOf, type DutyBook, type DutyRecords } from './duty-book';
import { everyPage } from './every-page';
import { customsAnswersDomain } from './use-customs-book';

const whole = { pageSize: 200 };
const layers = { ...whole, filters: { layer: ['ASSESSED_DUTY', 'PROCESS_DECISION', 'DISPOSITION_DECISION', 'RELEASE_RESULT'] } };

async function everyDuty(): Promise<ApiResult<DutyRecords>> {
  const answers = await Promise.all([
    everyPage((after) => listCustomsCases(whole, after), (body) => body.cases),
    everyPage((after) => listExternalResults(layers, after), (body) => body.results),
    everyPage((after) => listDutyCollaborations(whole, after), (body) => body.collaborations),
    everyPage((after) => listDutyVerifications(whole, after), (body) => body.verifications),
    everyPage((after) => listGateConditions(whole, after), (body) => body.gates),
    everyPage((after) => listGateRules(registryConditions('duty-payment', whole), after), (body) => body.rules),
  ] as const);
  for (const answer of answers) if (answer.kind !== 'outcome') return answer;
  const rowsOf = <Row>(answer: ApiResult<Row[]>): Row[] => (answer.kind === 'outcome' ? answer.body : []);
  const [cases, results, collaborations, verifications, gates, rules] = answers;
  return { kind: 'outcome', status: 200, body: { cases: rowsOf(cases), results: rowsOf(results), collaborations: rowsOf(collaborations), verifications: rowsOf(verifications), gates: rowsOf(gates), rules: rowsOf(rules) } };
}
async function everyHold(): Promise<ApiResult<{ regulatory: RegulatoryRestrictionRecord[]; internal: InternalRestrictionRecord[] }>> {
  const [regulatory, internal] = await Promise.all([
    everyPage((after) => listRestrictions(registryConditions('regulatory', whole), after), (body) => body.restrictions),
    everyPage((after) => listRestrictions(registryConditions('internal', whole), after), (body) => body.restrictions),
  ]);
  if (regulatory.kind !== 'outcome') return regulatory;
  if (internal.kind !== 'outcome') return internal;
  return { kind: 'outcome', status: 200, body: { regulatory: regulatory.body, internal: internal.body } };
}
const everyPayer = (): Promise<ApiResult<PayerRequirementRecord[]>> => everyPage((after) => listGateRules(registryConditions('payer-requirement', whole), after), (body) => body.rules);

export function useDutyBook() {
  const duty = useKept(everyDuty, { key: loaderKey(customsAnswersDomain, everyDuty) });
  const holds = useKept(everyHold, { key: loaderKey(customsAnswersDomain, everyHold) });
  const payers = useKept(everyPayer, { key: loaderKey(customsAnswersDomain, everyPayer) });
  const own = [duty, holds, payers];
  const settled = own.every((q) => q.answer !== null);
  const reading = own.some((q) => q.query.fetching);
  const last = useRef<DutyBook | null>(null);
  const book = useMemo(() => {
    if (!duty.body || !settled) return null;
    // 几册先后答到，中间拼出来的半新半旧，等都到了再换。
    if (reading && last.current) return last.current;
    return dutyBookOf({ ...duty.body, regulatory: holds.body?.regulatory, internal: holds.body?.internal, payers: payers.body ?? undefined });
  }, [duty.body, holds.body, payers.body, settled, reading]);
  last.current = book;
  const missed = (answer: ApiResult<unknown> | null) => answer !== null && answer.kind !== 'outcome' && answer.kind !== 'notGranted';
  return {
    book,
    blocked: duty.answer && duty.answer.kind !== 'outcome' ? duty.answer : null,
    stale: own.some((q) => q.stale),
    /** 两种扣货没读到：扣没扣着说不准。 */
    blind: holds.answer !== null && !holds.body,
    refreshing: reading,
    failed: [duty, holds].map((q) => q.query.answer).find((a) => missed(a)) ?? null,
    refresh: () => {
      for (const q of own) q.query.retry();
    },
  };
}
export type DutyData = ReturnType<typeof useDutyBook>;
