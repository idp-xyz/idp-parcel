// 定走哪条、改路两张表单送出去的是什么、答回来怎么说。纯逻辑，不带 React，node:test 直接钉。
//
// 两件事同一种形状：一件包裹、几条能选的线路、选一条、写一句为什么。同一条线路停运，等着定的往往是一批，所以能选的几条完全一样的
// 几件可以一起定；各件各送一次，一件没成不拦后面的。

import type { ApiResult } from '../catalogue-api';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { decideInitialRouteTie, decideReroute, type InitialRouteTieRecord, type ParcelRouteStandingListResponseBody, type RerouteSuggestionRecord } from './api';
import { whyOut, type RouteNames } from './route-standing';

export type RouteChoiceKind = 'choose' | 'reroute';
/** 等着定的一件。 */
export interface RouteChoice {
  parcel: string;
  shipment: string;
  customer: string;
  /** 能选的几条，「线路编码@版本」。 */
  candidates: readonly string[];
  since: string;
  /** 改路时对着哪一次建议。 */
  suggestion?: string;
  /** 一直没有路，头一次定：没有哪条路可改。 */
  first?: boolean;
  /** 几条打平的那个数。 */
  cost?: { amount: string; currency: string };
}

export const choiceOfTie = (tie: InitialRouteTieRecord): RouteChoice => {
  const [first] = tie.tied;
  return {
    parcel: tie.declaredParcelId,
    shipment: tie.shipmentRequestId,
    customer: tie.customerAccountId,
    candidates: tie.tied.map((cost) => cost.candidate),
    since: tie.settledAt,
    ...(first ? { cost: { amount: String(first.amountMinor), currency: first.currency } } : {}),
  };
};
export const choiceOfSuggestion = (row: RerouteSuggestionRecord): RouteChoice => ({
  parcel: row.declaredParcelId,
  shipment: row.shipmentRequestId,
  customer: row.customerAccountId,
  // 一直没有路的是头一次定，只在一样便宜的几条里选；改路的，走得了的都能选。
  candidates: row.candidates.filter(({ id, outcome }) => outcome === 'QUALIFIED' && (row.reviewedPlan || row.blockers.includes('LOWEST_COST_TIED/' + id))).map(({ id }) => id),
  since: row.suggestedAt,
  suggestion: row.correlationId,
  first: !row.reviewedPlan,
});

const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();
/** 能和 `first` 一起定的：能选的几条完全一样；同一票的排在前面。 */
export const togetherWith = (first: RouteChoice, all: readonly RouteChoice[]): RouteChoice[] => {
  const rest = all.filter((each) => each.parcel !== first.parcel && same(each.candidates, first.candidates));
  return [first, ...rest.filter((each) => each.shipment === first.shipment), ...rest.filter((each) => each.shipment !== first.shipment)];
};

type Standing = (parcel: string) => Promise<ApiResult<ParcelRouteStandingListResponseBody>>;
export interface RouteJobContext {
  names: RouteNames;
  /** 这一件现在走哪条：已经有人定过时，看定的是不是自己选的这一条。 */
  standing: Standing;
  label: (parcel: string) => string;
}
const over = (text: string): Reading => ({ done: false, over: true, text });

async function decidedAlready(parcel: string, candidate: string, { names, standing }: RouteJobContext): Promise<Reading> {
  const answer = await standing(parcel);
  const line = answer.kind === 'outcome' ? answer.body.standings.find((row) => row.declaredParcelId === parcel)?.plan?.selectedLine : undefined;
  if (line === candidate) return good(`已经定了走 ${names.line(candidate)}，没有再定一次。`);
  return over(line ? `已经定过了，走的是 ${names.line(line)}，不是你选的这一条。` : '已经定过了。关掉重新打开，看现在走哪条。');
}

export function routeJob(kind: RouteChoiceKind, choice: RouteChoice, candidate: string, basis: string, context: RouteJobContext): ShipmentJob {
  const { parcel, suggestion = '', first = false } = choice;
  const { names } = context;
  const request = { declaredParcelId: parcel, candidate, basis: basis.trim() };
  const line = names.line(candidate);
  const why = (reason?: string, outcome = 'ELIMINATED') => whyOut({ outcome, reason }, names).text;
  const again = '这次没定成，系统暂时查不到要用的资料。再按一次。';
  // 旧版的线路已不在能选的里面。登新版会让系统把等人定的重新比一次；改路的要等货下一次交接。
  const outside = kind === 'choose' ? '停用了的，换一条；登了新版的，系统会照新版重新比，过几分钟关掉重新打开再定。' : '换一条；几条都这样的，等货下一次交接时系统会重新比。';
  const refused = {
    CANDIDATE_RESTRICTED: (body: { candidateReason?: string }) => `这一条现在走不了：${why(body.candidateReason)}。换一条。`,
    CANDIDATE_NOT_QUALIFIED: (body: { candidateReason?: string }) => (body.candidateReason === 'NOT_IN_CANDIDATE_SPACE' ? `这一条现在选不了：${why(body.candidateReason)}。${outside}` : `这一条现在走不了：${why(body.candidateReason)}。换一条。`),
    CANDIDATE_EVIDENCE_UNKNOWN: (body: { candidateReason?: string }) => `这一条现在定不了：${why(body.candidateReason, 'EVIDENCE_UNKNOWN')}。补齐以后再定，或者换一条。`,
    UNDECIDED: again,
  };
  const uncovered = '现在没有适用的网络资料或选线规则，定不了。到「网络与网点」补好再来。';
  const problems = { OUTSIDE_ADMISSION_SCOPE: '公司还没放开这一步，没有登上。请管上线的同事放开。' };
  return {
    key: `${kind}/${parcel}`,
    name: context.label(parcel),
    content: { ...request, suggestion },
    run: async () => {
      if (kind === 'reroute')
        return read(
          await decideReroute({ ...request, suggestion }),
          {
            REROUTE_DECIDED: (body) => good(`${first ? '定好了，走' : '改走'} ${line}${body.decision ? `，从 ${names.place(body.decision.effectiveFromNode)} 接着走` : ''}。`),
            SUGGESTION_ALREADY_DECIDED: (body) =>
              body.decision?.candidate === candidate ? good(`已经改走 ${line} 了，没有再改一次。`) : over(body.decision ? `已经改过路了，走的是 ${names.line(body.decision.candidate)}，不是你选的这一条。` : '已经改过路了。关掉重新打开，看现在走哪条。'),
            SUGGESTION_NOT_FOUND: over('这一件现在没有等着改的路了。刷新看看现在怎样。'),
            SUGGESTION_SUPERSEDED: over('货又往前走了，系统重新比过了。关掉重新打开，照新的来。'),
            CANDIDATE_NOT_SUGGESTED: over('这一条不在能走的里面。关掉重新打开，照新的来。'),
            REROUTE_EVIDENCE_NOT_CONFIGURED: uncovered,
            ...refused,
          },
          problems,
        );
      const answer = await decideInitialRouteTie(request);
      if (answer.kind === 'outcome' && answer.body.outcome === 'INITIAL_ROUTE_ALREADY_FORMED') return decidedAlready(parcel, candidate, context);
      return read(
        answer,
        {
          INITIAL_ROUTE_DECIDED: good(`定好了，走 ${line}。`),
          NO_TIE_REGISTERED: over('这一件现在不用人定了。刷新看看现在怎样。'),
          CANDIDATE_NOT_TIED: over('这一条不在一样便宜的里面了。关掉重新打开，照新的来。'),
          INITIAL_ROUTE_EVIDENCE_NOT_CONFIGURED: uncovered,
          ...refused,
        },
        problems,
      );
    },
  };
}
