// 收付款和它核得到的几种单，连同名称。收付款是主；单没读全只是列不全，页头说一声，不挡页面。
import { useMemo } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { listDutyVerifications } from '../customs/api';
import { everyPage } from '../customs/every-page';
import { customsAnswersDomain } from '../customs/use-customs-book';
import { listBusinessParties } from '../party/api';
import { everyLegalEntity } from '../party/use-agreement-data';
import { useKept } from '../party/use-party-network';
import { useRefdataNames } from '../use-refdata-names';
import { claimsRecoveryConditions, listClaimsRecoveryRecords } from '../visibility/case-api';
import { visibilityAnswersDomain } from '../visibility/claim-api';
import { progressAwaitingPayment } from '../visibility/claims-address';
import { stageDataOf, useClock, useSteady } from '../visibility/use-rule-books';
import { listAuditedPayables, listSettlementFundsApplications, listSettlementParameters, listSettlementStatements, registryConditions, type AuditedPayableRecord, type ExternalFundsFactRecord } from './api';
import { listClaimCompensations } from './claim-compensation-api';
import { fundsBook, type AccountEntry, type FundsBook } from './funds-book';
import { rowsOfRegister } from './parameters';

const open = { settled: ['false'] };
const readOpenFacts = () => everyPage((after) => listSettlementFundsApplications({ filters: open, sort: '-occurredAt', pageSize: 200 }, after), (body) => body.facts);
const readStatements = () => everyPage((after) => listSettlementStatements(registryConditions('customer-statement', { filters: { ...open, voided: ['false'] }, pageSize: 200 }), after), (body) => body.statements);
const readPayables = () => everyPage((after) => listAuditedPayables({ filters: open, pageSize: 200 }, after), (body) => body.payables);
const readCompensations = () => everyPage((after) => listClaimCompensations({ filters: { progress: progressAwaitingPayment }, pageSize: 200 }, after), (body) => body.compensations);
const readRecoveries = () => everyPage((after) => listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', { filters: { stage: ['AWAITING_PAYMENT'] }, pageSize: 200 }), after), (body) => body.matters);
const readParties = () => everyPage((after) => listBusinessParties({ pageSize: 200 }, after), (body) => body.parties);
const readDuties = () => everyPage((after) => listDutyVerifications({ pageSize: 200 }, after), (body) => body.verifications);
/** 核完的只读最近的一页，更早的到「列表」找。 */
export const recentCount = 200;
const readSettled = () => listSettlementFundsApplications({ filters: { settled: ['true'] }, sort: '-occurredAt', pageSize: recentCount });
const settlement = <T,>(load: () => Promise<ApiResult<T>>) => ({ key: loaderKey('settlement', load) });

/** `need` 是正要看、正要办的那一笔：不在读回来的里头时单独找一次。 */
export function useFundsBook(need: string | null) {
  const facts = useKept(readOpenFacts, settlement(readOpenFacts));
  const settled = useKept(readSettled, settlement(readSettled));
  const statements = useKept(readStatements, settlement(readStatements));
  const payables = useKept(readPayables, settlement(readPayables));
  const compensations = useKept(readCompensations, settlement(readCompensations));
  const recoveries = useKept(readRecoveries, { key: loaderKey(visibilityAnswersDomain, readRecoveries) });
  const parameters = useKept(listSettlementParameters, settlement(listSettlementParameters));
  const parties = useKept(readParties);
  const entities = useKept(everyLegalEntity);
  const duties = useKept(readDuties, { key: loaderKey(customsAnswersDomain, readDuties) });
  useRefdataNames();
  const docReads = [
    { what: '对账单', read: statements },
    { what: '应付', read: payables },
    { what: '赔付', read: compensations },
    { what: '追偿', read: recoveries },
  ];
  const [, tick] = useClock();
  const data = stageDataOf([facts], [settled, ...docReads.map((each) => each.read), parameters, parties, entities, duties], tick);
  const held = !!need && [...(facts.body ?? []), ...(settled.body?.facts ?? [])].some((fact) => fact.fact === need);
  const lone = useKept(async (): Promise<ApiResult<ExternalFundsFactRecord | null>> => {
    const answer = await everyPage((after) => listSettlementFundsApplications({ q: need!, pageSize: 200 }, after), (body) => body.facts);
    return answer.kind === 'outcome' ? { ...answer, body: answer.body.find((fact) => fact.fact === need) ?? null } : answer;
  }, { key: ['settlement', 'funds-fact', need ?? ''], enabled: !!need && !held && data.ready });
  const accounts = useMemo(
    (): AccountEntry[] =>
      rowsOfRegister(parameters.body?.rows ?? [], 'settlement-account')
        .filter((row) => row.fields.direction === 'RECEIVABLE' && row.fields.account_id)
        .map(({ fields }) => ({ account: fields.account_id, party: fields.counterparty_id ?? '', entity: fields.legal_entity_id ?? '', currency: fields.currency ?? '' })),
    [parameters.body],
  );
  const found = lone.body?.fact === need ? lone.body : null;
  const read = useMemo((): FundsBook | null => {
    if (!facts.body || !data.ready) return null;
    const names = new Map([...(parties.body ?? []).map((party) => [party.partyId, party.partyName] as const), ...(entities.body ?? []).map((entity) => [entity.legalEntityId, entity.partyName ?? entity.legalEntityId] as const)]);
    return fundsBook({
      facts: [...facts.body, ...(settled.body?.facts ?? []), ...(found ? [found] : [])],
      statements: statements.body ?? [],
      payables: payables.body ?? [],
      compensations: compensations.body ?? [],
      recoveries: recoveries.body ?? [],
      accounts,
      names,
      own: new Set((entities.body ?? []).map((entity) => entity.partyId)),
      duties: new Set((duties.body ?? []).filter((check) => check.validity !== 'INVALIDATED').map((check) => check.funds)),
    });
  }, [facts.body, settled.body, statements.body, payables.body, compensations.body, recoveries.body, accounts, parties.body, entities.body, duties.body, found, data.ready]);
  return {
    data,
    book: useSteady(read, data.refreshing),
    /** 往来单位里不是我方公司的，付款人从这里挑。 */
    payers: useMemo(() => {
      const own = new Set((entities.body ?? []).map((entity) => entity.partyId));
      const named = (rows: readonly { id: string; name: string }[]) => [...rows].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      return {
        others: named((parties.body ?? []).filter((party) => !own.has(party.partyId)).map((party) => ({ id: party.partyId, name: party.partyName }))),
        ours: named((entities.body ?? []).map((entity) => ({ id: entity.partyId, name: entity.partyName ?? entity.partyId }))),
      };
    }, [parties.body, entities.body]),
    settledTotal: settled.body?.page.total ?? 0,
    unread: docReads.filter(({ read }) => read.answer !== null && !read.body).map(({ what }) => what),
    /** 单独找的那一笔还在读。 */
    finding: !!need && !held && lone.answer === null,
  };
}

const readPaid = async (): Promise<ApiResult<AuditedPayableRecord[]>> => {
  const answer = await listAuditedPayables({ filters: { settled: ['true'] }, sort: '-auditedAt', pageSize: 200 });
  return answer.kind === 'outcome' ? { ...answer, body: answer.body.payables } : answer;
};
/** 付清过的应付，最近的一页：供应商退钱回来，核的是付过的那一笔。 */
export const usePaidPayables = (enabled: boolean) => useKept(readPaid, { ...settlement(readPaid), enabled }).body;
