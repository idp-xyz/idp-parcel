// 路线规划页摆的是什么：一件包裹现在走哪条路、轮到谁、为什么。读口的原词在这里说成白话，不带 React，node:test 直接钉。
//
// 原词的出处在 internal/networkrouting：现状六格在 ports 的 ParcelRouteStanding，候选的缘故、路线走不下去的依据、不能自动改路的阻塞
// 由 domain 的各层拼出来。认不得的原样摆出来，不猜。

import type { StatusTone } from '../../vocabulary/status';
import type { CatalogueConditions } from '../catalogue-query';
import { parcelSearchLimit, type ParcelSearch } from '../shipment-request/parcel-numbers';
import type { ParcelRouteStanding, RerouteSuggestionCandidate } from './api';
import { initialRouteNotFormedReasonLabels } from './initial-route-not-formed';
import { networkHash } from './network-address';
import { notJudgedNeedsAction } from './reassessment-not-judged';
import type { RouteTask } from './route-address';

export const routeDecision = 'AUTHORIZED_REROUTE';

export interface Pill {
  label: string;
  tone: StatusTone;
}
/** 网点、线路在屏上怎么叫。 */
export interface RouteNames {
  place: (code: string) => string;
  /** 「线路编码@版本」经过哪几站；查不到这一版就答编码。 */
  line: (reference: string) => string;
}

const pills: Readonly<Record<string, Pill>> = {
  CHOICE_PENDING: { label: '等人定走哪条', tone: 'warn' },
  NOT_FORMED: { label: '没定出路线', tone: 'bad' },
  REROUTE_PENDING: { label: '等人改路', tone: 'warn' },
  NO_CURRENT_ROUTE: { label: '没有路可走', tone: 'bad' },
  PLAN_IN_FORCE: { label: '路线已定', tone: 'good' },
  CONCLUDED: { label: '已走完', tone: 'muted' },
};
/** 一直没有路、复核比出几条一样便宜的，也在等人改路那一队里，但没有哪条路可改，是头一次定。 */
const firstChoice = ({ standing, plan }: Pick<ParcelRouteStanding, 'standing' | 'plan'>) => standing === 'REROUTE_PENDING' && !plan;
export const standingPill = (row: Pick<ParcelRouteStanding, 'standing' | 'plan'>): Pill => pills[firstChoice(row) ? 'CHOICE_PENDING' : row.standing] ?? { label: row.standing, tone: 'muted' };

/** 各队是哪一格。 */
export const taskStanding: Readonly<Record<RouteTask, string>> = { choice: 'CHOICE_PENDING', reroute: 'REROUTE_PENDING', unrouted: 'NOT_FORMED', blocked: 'NO_CURRENT_ROUTE' };
export const taskText: Readonly<Record<RouteTask, { text: (count: number | null) => string; why: string }>> = {
  choice: { text: (count) => `${count ?? ''} 件几条一样便宜，等人定`.trim(), why: '系统比不出一条，等人定走哪条' },
  reroute: { text: (count) => `${count ?? ''} 件有路能换，等人改`.trim(), why: '原来的路走不了，或者一直没有路；现在有路能走，系统不能自己定' },
  unrouted: { text: (count) => `${count ?? ''} 件没定出路线`.trim(), why: '网络或价格表缺了东西，补好以后系统会自动再定；地址缺的要重新下单' },
  blocked: { text: (count) => `${count ?? ''} 件没有路可走`.trim(), why: '线路都走不了，或者资料不全比不出来；货下一次交接时会再比一次' },
};

const beforeDash = (words: string) => words.split('——')[0];
/** 「没定出路线」的缘故：小标用短的，右栏里再说全。 */
export const notFormedWord = (reason: string) => beforeDash(initialRouteNotFormedReasonLabels[reason] ?? reason);
export const notFormedWhole = (reason: string) => (initialRouteNotFormedReasonLabels[reason] ?? reason).replace('——', '：');

const codeOf = (reference: string) => reference.split('@')[0];
const many = (references: string, name: (reference: string) => string) => references.split('+').map(name).join('、');

const customsWords = '清关走不通：没有一条申报路径经过这一头的口岸';
const restrictionText = (rest: string) => (rest.startsWith('CUSTOMS_APPLICABILITY/') ? customsWords : `有限制没解除（${rest}）`);

/** 一条线路没选上的缘故；`to` 是补它去的那一页。 */
export interface WhyOut {
  text: string;
  to?: { label: string; hash: string };
}
const inNetwork = (show: 'lines' | 'nodes' | 'areas', keyword: string) => ({ label: '去网络与网点看', hash: networkHash(show, keyword) });
export function whyOut({ outcome, reason = '' }: Pick<RerouteSuggestionCandidate, 'outcome' | 'reason'>, names: RouteNames): WhyOut {
  if (outcome === 'QUALIFIED') return { text: '走得了' };
  const cut = reason.indexOf('/');
  const [kind, rest] = cut < 0 ? [reason, ''] : [reason.slice(0, cut), reason.slice(cut + 1)];
  switch (kind) {
    case 'SERVICE_AREA_EXCLUDES_ORIGIN':
      return { text: `服务区域 ${many(rest, codeOf)} 不收寄件地的货`, to: inNetwork('areas', codeOf(rest.split('+')[0])) };
    case 'SERVICE_AREA_EXCLUDES_DESTINATION':
      return { text: `服务区域 ${many(rest, codeOf)} 送不到收件地`, to: inNetwork('areas', codeOf(rest.split('+')[0])) };
    case 'PATH_NOT_EXECUTABLE': {
      const [what, of = ''] = [rest.split('/')[0], rest.slice(rest.indexOf('/') + 1)];
      if (what === 'CALENDAR_NOT_REGISTERED') return { text: `${names.place(of)} 没登班期、截单时间或路上多久`, to: inNetwork('nodes', codeOf(of)) };
      if (what === 'ADJUSTMENT') return { text: `停运或关闭了（${many(of, codeOf)}）`, to: inNetwork('nodes', '') };
      return { text: `现在走不通（${rest}）` };
    }
    case 'HARD_CONSTRAINT_RESTRICTION':
      return rest.startsWith('CUSTOMS_APPLICABILITY/') ? { text: customsWords, to: { label: '去清关设置看', hash: '#/compliance-rules' } } : { text: restrictionText(rest) };
    case 'HARD_CONSTRAINT_STATUS_UNKNOWN':
      return { text: '清关资料没登齐，说不准走不走得通', to: { label: '去清关设置看', hash: '#/compliance-rules' } };
    case 'TIME_COMMITMENT_NOT_MET':
      return { text: '赶不上答应客户的时间' };
    case 'ROUTE_COMMITMENT_NOT_SATISFIED':
      return { text: '不合合同里约定的走法' };
    case 'ADDRESS_INFORMATION_INSUFFICIENT':
      return { text: '地址缺国家或邮编，判不了能不能走' };
    case 'NOT_IN_CANDIDATE_SPACE':
      return { text: '线路登了新版，或者停用了' };
    case '':
      return { text: outcome === 'EVIDENCE_UNKNOWN' ? '资料不全，说不准能不能走' : '走不了' };
    default:
      return { text: `${outcome === 'EVIDENCE_UNKNOWN' ? '说不准能不能走' : '走不了'}（${reason}）` };
  }
}

/** 原来那条路为什么不走了。 */
export function leftWhy(basis: string | undefined, names: RouteNames): string {
  if (!basis) return '';
  if (basis.startsWith('PLAN_ORIGIN_MISMATCH/')) return `货到了 ${names.place(basis.slice('PLAN_ORIGIN_MISMATCH/'.length))}，不在原来那条路上`;
  if (basis.startsWith('HARD_CONSTRAINT_RESTRICTION/')) return restrictionText(basis.slice('HARD_CONSTRAINT_RESTRICTION/'.length));
  if (basis === 'COST_IMPROVEMENT') return '有更便宜的一条';
  return basis;
}

const blockerWords: Readonly<Record<string, string>> = {
  AUTO_REROUTE_UNCONFIGURED: '选线规则没定什么时候可以自动改路',
  POLICY_DOES_NOT_ALLOW_AUTOMATIC: '选线规则不许自动改路',
  NOT_AT_CONTROLLED_NODE: '货不在自己人看着的网点上',
  EXECUTED_PREFIX_AFFECTED: '会动到已经走过的那几段',
  IMPROVEMENT_BELOW_THRESHOLD: '省下的钱不到自动改路的门槛',
  LOWEST_COST_TIED: '几条一样便宜，系统选不出一条',
};
/** 为什么系统没有自己改。并列的几条各报一次，合成一句。 */
export const blockersText = (blockers: readonly string[]): string =>
  [
    ...new Set(
      blockers.map((blocker) => {
        const [kind, rest = ''] = [blocker.split('/')[0], blocker.slice(blocker.indexOf('/') + 1)];
        if (kind === 'UNRESOLVED_RESTRICTION') return restrictionText(rest);
        if (kind === 'OUTSTANDING_RESPONSIBILITY') return `上一手的交接还没了结（${rest}）`;
        return blockerWords[kind] ?? blocker;
      }),
    ),
  ].join('；');

/** 上次复核没判成、而且要人补东西的：原来的路照走，只提一句。 */
export const recheckNeedsWork = (row: Pick<ParcelRouteStanding, 'recheck'>) => !!row.recheck && notJudgedNeedsAction({ reason: row.recheck.reason });

const undecidedReview = 'CANDIDATE_REVIEW_UNDECIDED';
/** 没有路可走的，最近一次复核比出来怎样。 */
export function reviewText(candidateState: string): string {
  if (candidateState === undecidedReview) return '没比出该走哪条：缺成本价、选线规则或清关资料，或者几条的成本币种不一样';
  return candidateState === 'NO_QUALIFIED_CANDIDATES' ? '没有一条走得了' : '有别的路走得了，但有限制没解除，不许改过去';
}

/** 胶囊下面那一行小字。 */
export function standingNote(row: ParcelRouteStanding, names: RouteNames): string {
  const { plan, notFormed, candidates = [], review } = row;
  switch (row.standing) {
    case 'CHOICE_PENDING':
      return `${notFormed?.tiedCandidates?.length ?? 0} 条一样便宜`;
    case 'NOT_FORMED':
      return notFormedWord(notFormed?.reason ?? '');
    case 'REROUTE_PENDING':
      return plan ? leftWhy(plan.leftBasis, names) : '后来又比过，几条一样便宜';
    case 'NO_CURRENT_ROUTE':
      if (plan) return [leftWhy(plan.leftBasis, names), review?.candidateState === undecidedReview ? '没比出该换哪条' : ''].filter(Boolean).join(' · ');
      if (review) return review.candidateState === undecidedReview ? '后来又比过，没比出该走哪条' : '后来又比过，还是都走不了';
      return candidates.length ? `比了 ${candidates.length} 条，都走不了` : '没有一条线路可比';
    case 'PLAN_IN_FORCE':
      return [plan?.rerouted ? '中途改过路' : '', recheckNeedsWork(row) ? '上次复核没判成' : ''].filter(Boolean).join(' · ');
    default:
      return endedText(row.ended);
  }
}
const endedText = (ended: ParcelRouteStanding['ended']) => (ended ? (ended.by === 'CANCELLED' ? '这一件取消了' : '这一件办完了') : '');

/** 路线图上那条路还走不走：原来的走不了、又没有新的，走完了也照样是走不了的那一条。 */
export const planGone = ({ standing, plan }: Pick<ParcelRouteStanding, 'standing' | 'plan'>): boolean => !!plan && standing !== 'PLAN_IN_FORCE' && (standing !== 'CONCLUDED' || plan.applicability === 'LAPSED');

/** 现在该做的那一步：定、改，或者先看缺什么。没有它的授予时说等谁。 */
export interface RouteStep {
  label: string;
  title: string;
  act?: 'choose' | 'reroute' | 'see';
}
export function routeStep(row: Pick<ParcelRouteStanding, 'standing' | 'plan'>, may: (decision: string) => boolean): RouteStep | null {
  switch (row.standing) {
    case 'CHOICE_PENDING':
    case 'REROUTE_PENDING': {
      if (!may(routeDecision)) return { label: '等同事办', title: '要有「授权改路」授予的人来定' };
      const act = row.standing === 'CHOICE_PENDING' ? 'choose' : 'reroute';
      return act === 'choose' || firstChoice(row) ? { label: '定走哪条', title: '几条一样便宜，定走哪条', act } : { label: '改路', title: '原来的路走不了，换一条', act };
    }
    case 'NOT_FORMED':
    case 'NO_CURRENT_ROUTE':
      return { label: '看缺什么', title: '缺的是什么，到哪一页补', act: 'see' };
    default:
      return null;
  }
}

/**
 * 一次查询的条件。人手里拿的多半是运单号：先认成包裹，再按那几件点名要；认不到包裹、词里是客户名的按客户要；都不是才按字面对编号。
 */
export function standingConditions(found: ParcelSearch, customers: readonly string[], look: { task: RouteTask | ''; reason?: string; sort?: string }): CatalogueConditions {
  const named = found.parcels !== null && found.parcels.length <= parcelSearchLimit;
  const byCustomer = !named && customers.length > 0;
  return {
    ...(found.term !== '' && !named && !byCustomer ? { q: found.term } : {}),
    ...(look.sort ? { sort: look.sort } : {}),
    filters: {
      parcel: named ? found.parcels! : [],
      customer: byCustomer ? customers : [],
      standing: look.task ? [taskStanding[look.task]] : [],
      notFormedReason: look.task === 'unrouted' && look.reason ? [look.reason] : [],
    },
  };
}
/** 名称里有这个词的几家客户。 */
export const customersNamed = (names: ReadonlyMap<string, string>, term: string): string[] => (term.trim() ? [...names].filter(([, name]) => name.toLowerCase().includes(term.trim().toLowerCase())).map(([id]) => id) : []);

/** 历次几册只按编号对：认到一件的用包裹号，认到整票的用运单，认不到的照原词。 */
export const registerKeyword = ({ term, parcels, shipments = [] }: ParcelSearch): string => (parcels?.length === 1 ? parcels[0] : parcels && shipments.length === 1 ? shipments[0] : term);
