import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { listGroupLegalEntities } from '../party/api';
import { useRegisterList } from '../party/register-list';
import { findCustomsCasesById, listCaseRegisters, listComplianceRules, listCredentials, listCustomsCases, listGateConditions, registryConditions, type CustomsCaseBody, type GateConditionCatalogueRecord } from './api';
import type { EstablishSources } from './case-establish';
import { spent, unitNames, type Prepared, type PreparedOf } from './case-plan';
import type { BrokerAgreementChoice } from './declaration-handling';
import { everyPage } from './every-page';

// 清关单页取数：一张单接下来要用的几本册，与同一条线上照着写的先例。

/** 还没提交的那几张，各有哪几个批次号可用。 */
const namesToAsk = (records: readonly CustomsCaseBody[]): string[][] => records.map(unitNames).filter((names) => names.length > 0);
const perAsk = 100;
const perRound = 3;
/** 批次还没成形时登过的就绪与授权，按批次号问。多半头几个就有能用的；都撤销过的那几张再往后问。 */
async function loadPrepared(groups: readonly string[][]): Promise<ApiResult<ReadonlyMap<string, Prepared>>> {
  const found = new Map<string, Prepared>();
  let open = groups;
  for (let round = 0; open.length; round += perRound) {
    const wrong = await askPrepared([...new Set(open.flatMap((names) => names.slice(round, round + perRound)))], found);
    if (wrong) return wrong;
    open = open.filter((names) => names.length > round + perRound && names.slice(round, round + perRound).every((name) => spent(found.get(name) ?? {})));
  }
  return { kind: 'outcome', status: 200, body: found };
}
async function askPrepared(names: readonly string[], found: Map<string, Prepared>): Promise<Exclude<ApiResult<never>, { kind: 'outcome' }> | null> {
  for (let start = 0; start < names.length; start += perAsk) {
    const filters = { unit: names.slice(start, start + perAsk) };
    const [readiness, authorities] = await Promise.all([
      everyPage((after) => listCaseRegisters(registryConditions('readiness', { filters, pageSize: 200 }), after), (body) => body.judgments),
      everyPage((after) => listCaseRegisters(registryConditions('submission-authority', { filters, pageSize: 200 }), after), (body) => body.authorities),
    ]);
    if (readiness.kind !== 'outcome') return readiness;
    if (authorities.kind !== 'outcome') return authorities;
    for (const { unit, basis, judgedAt, revokedBy, revokedAt } of readiness.body) found.set(unit, { ...found.get(unit), readiness: { reference: basis, statedAt: judgedAt, revokedBy, revokedAt } });
    for (const { unit, authority, grantedAt, revokedBy, revokedAt } of authorities.body) found.set(unit, { ...found.get(unit), authority: { reference: authority, statedAt: grantedAt, revokedBy, revokedAt } });
  }
  return null;
}
const preparedFrom =
  (found: ReadonlyMap<string, Prepared>): PreparedOf =>
  (unit) =>
    found.get(unit) ?? {};
/** `of` 为空是还没读到。 */
export function usePrepared(records: readonly CustomsCaseBody[]): { of: PreparedOf | null; failed: boolean; retry: () => void } {
  const names = namesToAsk(records);
  const { answer, retry } = useAnswer(['customs', 'prepared', JSON.stringify(names)], () => loadPrepared(names));
  const of = useMemo(() => (answer?.kind === 'outcome' ? preparedFrom(answer.body) : null), [answer]);
  return { of, failed: !!answer && answer.kind !== 'outcome', retry };
}

/** 一条线上照着写的先例，最近有动静的头一页就够：再往前的写法多半已经换过。 */
async function loadPast(records: readonly CustomsCaseBody[]): Promise<ApiResult<CustomsCaseBody[]>> {
  const lines = new Map(records.map(({ jurisdiction, direction, procedure }) => [JSON.stringify([jurisdiction, direction, procedure]), { jurisdiction: [jurisdiction], direction: [direction], procedure: [procedure] }]));
  const answers = await Promise.all([...lines.values()].map((filters) => listCustomsCases({ filters, sort: '-lastMovedAt', pageSize: 100 })));
  const wrong = answers.find((answer) => answer.kind !== 'outcome');
  if (wrong) return wrong;
  return { kind: 'outcome', status: 200, body: answers.flatMap((answer) => (answer.kind === 'outcome' ? answer.body.cases : [])) };
}
export interface CaseBooks {
  records: CustomsCaseBody[];
  past: CustomsCaseBody[];
  preparedOf: PreparedOf;
  gates: GateConditionCatalogueRecord[];
  /** 点了名却没读回来的有几张：不在能看到的范围里。 */
  unseen: number;
}
/** 几张单办一步要对着看的：单子重新读一遍，不照列表上可能已经旧了的那几行办。任一样没读到就交回那一样的答复。 */
export async function loadCaseBooks(ids: readonly string[], { prepared = false, gates = false }: { prepared?: boolean; gates?: boolean } = {}): Promise<ApiResult<CaseBooks>> {
  const records = await findCustomsCasesById(ids);
  if (records.kind !== 'outcome') return records;
  const [past, ready, steps] = await Promise.all([
    loadPast(records.body),
    prepared ? loadPrepared(namesToAsk(records.body)) : null,
    gates ? everyPage((after) => listGateConditions({ pageSize: 200 }, after), (body) => body.gates) : null,
  ]);
  if (past.kind !== 'outcome') return past;
  if (ready && ready.kind !== 'outcome') return ready;
  if (steps && steps.kind !== 'outcome') return steps;
  // 照勾的先后办。
  const byId = new Map(records.body.map((record) => [record.case, record]));
  return { kind: 'outcome', status: 200, body: { records: ids.flatMap((id) => byId.get(id) ?? []), past: past.body, preparedOf: preparedFrom(ready?.body ?? new Map()), gates: steps?.body ?? [], unseen: new Set(ids).size - byId.size } };
}

const recentCases = { sort: '-establishedAt', pageSize: 200 } as const;
/**
 * 建单时照带的几样。哪一样读不到（没有查看商业资料的授予、还没答回来）就是空的，表单照样能手填。`ready` 为真是几样都问过了：
 * 不等先例读回就带，会当成没有先例。
 */
export function useEstablishSources(wanted: boolean, brokers: readonly BrokerAgreementChoice[] | null): { sources: EstablishSources; ready: boolean } {
  const options = { enabled: wanted };
  const recent = useAnswer(['customs', 'recent-cases'], () => listCustomsCases(recentCases), options).answer;
  const rules = useAnswer(['customs', 'case-requirement-rules'], () => everyPage((after) => listComplianceRules(registryConditions('case-requirement', { pageSize: 200 }), after), (body) => body.rules), options).answer;
  const credentials = useAnswer(['customs', 'credentials'], () => everyPage((after) => listCredentials({ pageSize: 200 }, after), (body) => body.credentials), options).answer;
  const entities = useRegisterList(listGroupLegalEntities, options).answer;
  const sources = useMemo(
    () => ({
      recentCases: recent?.kind === 'outcome' ? recent.body.cases : [],
      allCasesRead: recent?.kind === 'outcome' && recent.body.page.next === null,
      requirementRules: rules?.kind === 'outcome' ? rules.body : [],
      credentials: credentials?.kind === 'outcome' ? credentials.body : [],
      legalEntities: entities?.kind === 'outcome' ? entities.body.entities : [],
      brokers: brokers ?? [],
    }),
    [recent, rules, credentials, entities, brokers],
  );
  return { sources, ready: [recent, rules, credentials, entities].every((answer) => answer !== null) };
}
