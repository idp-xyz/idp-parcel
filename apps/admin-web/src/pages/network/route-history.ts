// 一件包裹的路线从头到现在怎么来的：首次定、历次复核、没判成的、改路，几册的记录合成一条线。纯逻辑，不带 React。

import type { InitialRouteRecord, InitialRouteTieRecord, ReassessmentNotJudgedRecord, RerouteSuggestionRecord, RouteReassessmentRecord } from './api';
import { reassessmentNotJudgedReasonLabels } from './reassessment-not-judged';
import { leftWhy, type Pill, type RouteNames } from './route-standing';

export interface RouteRecords {
  initial: readonly InitialRouteRecord[];
  ties: readonly InitialRouteTieRecord[];
  reassessments: readonly RouteReassessmentRecord[];
  notJudged: readonly ReassessmentNotJudgedRecord[];
  suggestions: readonly RerouteSuggestionRecord[];
}
/** 历次几册各怎么指一次：同一次交接的复核、没判成与改路共用一个编号，各加一段前缀才分得开。 */
export const recordKeys = {
  recheck: (correlationId: string) => correlationId,
  missed: (correlationId: string) => `not-judged/${correlationId}`,
  reroute: (correlationId: string) => `reroute/${correlationId}`,
  tie: (row: Parameters<typeof tieKey>[0]) => `tie/${tieKey(row)}`,
};
/** 点进来的那一次落在经过的哪一条上。改路建议还没人定、或者过时了的，落在提出它的那次复核上。 */
export function eventOf(events: readonly RouteEvent[], record: string | undefined): number {
  if (!record) return -1;
  const at = events.findIndex((event) => event.records.includes(record));
  return at < 0 && record.startsWith('reroute/') ? events.findIndex((event) => event.records.includes(record.slice('reroute/'.length))) : at;
}
export interface RouteEvent {
  key: string;
  /** 历次几册里点进来的那一次落在这一条上。 */
  records: readonly string[];
  at: string;
  text: string;
  note?: string;
  tone: Pill['tone'];
  /** 谁定的；系统自己办的没有。 */
  by?: string;
}

const conclusionPills: Readonly<Record<string, Pill>> = {
  STILL_APPLICABLE: { label: '照旧走', tone: 'good' },
  PLAN_LAPSED: { label: '原来的路走不了', tone: 'warn' },
  FIRST_PLAN_FORMED: { label: '定出了路线', tone: 'good' },
  REROUTED: { label: '系统改了路', tone: 'info' },
};
export const conclusionPill = (conclusion: string): Pill => conclusionPills[conclusion] ?? { label: conclusion, tone: 'muted' };
type Recheck = Pick<RouteReassessmentRecord, 'conclusion' | 'reviewedPlan' | 'lapseBasis' | 'candidateState' | 'rerouteState'>;
/** 本来就没有路、这次还是没有的，读口记的结论与「原来的路走不了」同一个词，只是没有被复核的那份计划。 */
export const recheckPill = ({ conclusion, reviewedPlan }: Recheck): Pill => (conclusion === 'PLAN_LAPSED' && !reviewedPlan ? { label: '还是没有路', tone: 'bad' } : conclusionPill(conclusion));
const rerouteWords: Readonly<Record<string, string>> = {
  BARRED: '有别的路能走，但有限制没解除，不许改',
  SUGGESTION_ONLY: '有别的路能走，系统没有自己改',
  AUTOMATIC_ALLOWED: '有别的路能走，系统没改成',
};
/** 原来的路走不了以后：有没有别的路，有的话为什么没改过去。一直没有路的，等人定只因为几条一样便宜。 */
function otherWays({ conclusion, reviewedPlan, candidateState, rerouteState = '' }: Recheck): string {
  if (conclusion !== 'PLAN_LAPSED') return '';
  if (candidateState === 'NO_QUALIFIED_CANDIDATES') return '没有别的路能走';
  if (candidateState === 'CANDIDATE_REVIEW_UNDECIDED') return '没比出该走哪条，资料不全';
  if (!reviewedPlan && rerouteState === 'SUGGESTION_ONLY') return '几条一样便宜，等人定走哪条';
  return rerouteWords[rerouteState] ?? '';
}
export const recheckNote = (row: Recheck, names: RouteNames) => [leftWhy(row.lapseBasis, names), otherWays(row)].filter(Boolean).join('；');
export const notJudgedWord = (reason: string) => (reassessmentNotJudgedReasonLabels[reason] ?? reason).split('——')[0];
export const notJudgedWhole = (reason: string) => (reassessmentNotJudgedReasonLabels[reason] ?? reason).replace('——', '：');

/** 连着几次「照旧走」合成一条：一票货一路上要复核十几次，逐条摆出来看不到要紧的那一次。 */
export function routeHistoryOf({ initial, ties, reassessments, notJudged, suggestions }: RouteRecords, names: RouteNames): RouteEvent[] {
  const chosen = ties.flatMap((tie) => (tie.decision ? [{ tie, decision: tie.decision }] : []));
  const events: RouteEvent[] = [
    ...chosen.map(({ tie, decision }): RouteEvent => ({ key: recordKeys.tie(tie), records: [recordKeys.tie(tie)], at: decision.decidedAt, text: `${tie.tied.length} 条一样便宜，定了走 ${names.line(decision.candidate)}`, note: decision.basis, tone: 'good', by: decision.decidedBy })),
    // 由人定的那一次上面已经说了，这里不再说一遍「系统定了」。
    ...initial
      .filter((row) => !chosen.some(({ decision }) => decision.planVersion === row.planVersion))
      .map((row): RouteEvent => {
        const formed = row.conclusion === 'ROUTE_FORMED';
        return { key: `initial/${row.acceptanceBaseline}`, records: [], at: row.recordedAt, text: formed ? `系统定了路线${row.selectedLine ? `：${names.line(row.selectedLine)}` : ''}` : '系统比过，没有一条走得了', tone: formed ? 'good' : 'bad' };
      }),
    ...reassessments.map((row): RouteEvent => {
      const pill = recheckPill(row);
      return { key: recordKeys.recheck(row.correlationId), records: [recordKeys.recheck(row.correlationId)], at: row.reassessedAt, text: row.conclusion === 'STILL_APPLICABLE' ? '复核过，照旧走' : pill.label, note: recheckNote(row, names) || undefined, tone: pill.tone };
    }),
    ...notJudged.map((row): RouteEvent => ({ key: recordKeys.missed(row.correlationId), records: [recordKeys.missed(row.correlationId)], at: row.settledAt, text: '复核没判成', note: notJudgedWhole(row.reason), tone: 'warn' })),
    ...suggestions.flatMap(({ correlationId, reviewedPlan, decision }): RouteEvent[] =>
      decision ? [{ key: recordKeys.reroute(correlationId), records: [recordKeys.reroute(correlationId)], at: decision.decidedAt, text: `${reviewedPlan ? '改走' : '定了走'} ${names.line(decision.candidate)}`, note: decision.basis, tone: 'info', by: decision.decidedBy }] : [],
    ),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return events.reduce<RouteEvent[]>((line, event) => {
    const last = line[line.length - 1] as RouteEvent | undefined;
    if (!last || !quiet(event) || !quiet(last)) return [...line, event];
    const records = [...last.records, ...event.records];
    return [...line.slice(0, -1), { ...last, records, at: event.at, text: `复核过 ${records.length} 次，都照旧走` }];
  }, []);
}
const quiet = (event: RouteEvent) => event.tone === 'good' && event.text.startsWith('复核过');
const tieKey = (row: Pick<InitialRouteTieRecord, 'declaredParcelId' | 'acceptanceBaseline' | 'servicePurpose'>) => `${row.declaredParcelId}/${row.acceptanceBaseline}/${row.servicePurpose}`;
