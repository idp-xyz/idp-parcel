import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { exceptionTriageConditions, listExceptionCaseRecords, listExceptionTriageRecords, type ExceptionCaseRecord, type SignalEpisodeRecord } from '../visibility/case-api';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from '../visibility/catalogue-api';
import { signalRecordChoicesOf, triageEntriesInForce, type SignalRecordChoice } from '../visibility/signal-record';
import { conclusionWord, openPhases } from './exception-words';

// 异常页取数：点了名的几条信号、几件案件，与填表时照着写的先例。

const chunk = 100;
const chunks = (ids: readonly string[]) => Array.from({ length: Math.ceil(ids.length / chunk) }, (_, at) => ids.slice(at * chunk, (at + 1) * chunk));
async function eachChunk<Row>(ids: readonly string[], load: (ids: readonly string[]) => Promise<ApiResult<Row[]>>): Promise<ApiResult<Row[]>> {
  const answers = await Promise.all(chunks(ids).map(load));
  const wrong = answers.find((answer) => answer.kind !== 'outcome');
  if (wrong) return wrong;
  return { kind: 'outcome', status: 200, body: answers.flatMap((answer) => (answer.kind === 'outcome' ? answer.body : [])) };
}
const notYet = { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' } as const;
/** 换版那一小段里，还没换过来的那一边答的行不带这几格：当成没读到，留着重试，不照残缺的办。 */
const whole = <Row>(answer: ApiResult<Row[]>, lacks: (row: Row) => boolean): ApiResult<Row[]> => (answer.kind === 'outcome' && answer.body.some(lacks) ? notYet : answer);
export const loadSignals = async (ids: readonly string[]): Promise<ApiResult<SignalEpisodeRecord[]>> =>
  whole(await eachChunk(ids, (episode) => everyPage((after) => listExceptionTriageRecords(exceptionTriageConditions('signal-episode', { filters: { episode }, sort: 'startedAt', pageSize: 200 }), after), (body) => body.episodes)), ({ step }) => !step);
export const loadCases = async (ids: readonly string[]): Promise<ApiResult<ExceptionCaseRecord[]>> =>
  whole(await eachChunk(ids, (id) => everyPage((after) => listExceptionCaseRecords({ filters: { case: id }, sort: 'establishedAt', pageSize: 200 }, after), (body) => body.cases)), ({ holds }) => !holds);
/** 案件上的信号，照发生的先后；和并进来的几件。 */
export const loadCaseSignals = (id: string) => everyPage((after) => listExceptionTriageRecords(exceptionTriageConditions('signal-episode', { filters: { case: [id] }, sort: 'startedAt', pageSize: 200 }), after), (body) => body.episodes);
export const loadMergedCases = (id: string) => everyPage((after) => listExceptionCaseRecords({ filters: { main: [id] }, sort: 'establishedAt', pageSize: 200 }, after), (body) => body.cases);

export interface Precedents {
  /** 照生效的分诊规则，人登得了的几种。 */
  choices: SignalRecordChoice[];
  /** 规则里写过的、案件上用过的责任组。 */
  teams: string[];
  /** 规则里写的这种异常归哪个组。 */
  teamOf: (kind: string) => string;
  /** 以前的案件都是怎么处理完的。 */
  conclusions: string[];
}
const recent = 200;
/** 先例。没读到的当没有：能照着挑的少几个，照样能手填。`ready` 为假是还没读完。 */
export function usePrecedents(): Precedents & { ready: boolean } {
  const rules = useAnswer(['visibility', 'triage-rules'], () => listVisibilityCatalogues(visibilityCatalogueConditions('TRIAGE_RULE')));
  const cases = useAnswer(['visibility', 'recent-cases'], () => listExceptionCaseRecords({ sort: '-establishedAt', pageSize: recent }));
  const found = useMemo((): Precedents => {
    const catalogues = rules.answer?.kind === 'outcome' ? rules.answer.body.catalogues : [];
    const past = cases.answer?.kind === 'outcome' ? cases.answer.body.cases : [];
    const entries = triageEntriesInForce(catalogues, serverNow());
    return {
      choices: signalRecordChoicesOf(catalogues, serverNow()),
      teams: [...new Set([...entries.flatMap(({ team }) => team ?? []), ...past.map(({ responsibleTeam }) => responsibleTeam)])],
      teamOf: (kind) => entries.find(({ signalKind, team }) => signalKind === kind && team)?.team ?? past.find(({ signal }) => signal?.kind === kind)?.responsibleTeam ?? '',
      conclusions: [...new Set(past.flatMap(({ conclusion, mergedInto }) => (conclusion && !mergedInto ? [conclusionWord(conclusion)] : [])))],
    };
  }, [rules.answer, cases.answer]);
  return { ...found, ready: rules.answer !== null && cases.answer !== null };
}

/** 能并进去的案件：没搜时先列同一件货上还开着的，没有就列最近立的；搜了就照搜的列。`except` 是要并走的那一件自己，不算。 */
export async function loadOpenCases({ parcels, term, matched, except }: { parcels: readonly string[]; term: string; matched: readonly string[]; except?: string }): Promise<ApiResult<{ cases: ExceptionCaseRecord[]; own: boolean }>> {
  const ask = async (conditions: { q?: string; parcel: readonly string[] }): Promise<ApiResult<ExceptionCaseRecord[]>> => {
    const answer = await listExceptionCaseRecords({ ...(conditions.q ? { q: conditions.q } : {}), filters: { phase: openPhases, ...(conditions.parcel.length ? { parcel: conditions.parcel } : {}) }, sort: '-establishedAt', pageSize: 20 });
    return answer.kind === 'outcome' ? { ...answer, body: answer.body.cases.filter(({ caseId }) => caseId !== except) } : answer;
  };
  const told = (answer: ApiResult<ExceptionCaseRecord[]>, own: boolean): ApiResult<{ cases: ExceptionCaseRecord[]; own: boolean }> => (answer.kind === 'outcome' ? { ...answer, body: { cases: answer.body, own } } : answer);
  if (term) return told(await ask({ q: term, parcel: matched }), false);
  const own = await ask({ parcel: parcels.slice(0, chunk) });
  return own.kind !== 'outcome' || own.body.length ? told(own, true) : told(await ask({ parcel: [] }), false);
}
