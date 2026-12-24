// 「渠道怎么选」：一个业务范围里能走哪几家、各凭哪个账号、哪份协议、哪张采购价卡。左边那棵树怎么排、改的时候每一格有哪些可选、
// 哪一格填得不对。纯逻辑，不带 React。

import type { ChannelCandidateSourcingRecord, ChannelSelectionSourcingRecord } from '../channel-selection/api';
import { planRefs } from '../party/agreement-terms';
import type { ResolutionKeyRecord } from '../party/api';
import type { TreePlace } from '../party/WorkspaceTree';
import { priceCardStatus } from '../pricing/price-card-content';
import type { SourcingDraft } from './label-draft';
import { agreementsInForce, allowed, latestOf, routeOf, type ChannelRoute, type RouteBooks } from './label-routes';

// ── 左边那棵树 ──

export type ScopeRow = TreePlace & ({ kind: 'scope'; scope: string; sourcing: ChannelSelectionSourcingRecord | null; routes: readonly SourcedRoute[] } | { kind: 'route'; scope: string; route: SourcedRoute });
export interface SourcedRoute extends ChannelRoute {
  /** 册上怎么定的这一家。 */
  source: ChannelCandidateSourcingRecord;
  /** 客户点名只许走哪几家时，没点到的比价不收。 */
  allowed: boolean;
}
export const routeKey = (scope: string, candidate: string) => `route|${scope}|${candidate}`;
export const scopeKey = (scope: string) => `scope|${scope}`;

export const sourcedRoutes = (sourcing: ChannelSelectionSourcingRecord, books: RouteBooks, now: Date): SourcedRoute[] => sourcing.candidates.map((candidate) => ({ ...routeOf(candidate, sourcing, books, now), source: candidate, allowed: allowed(sourcing, candidate.candidate) }));

/** 已经在接单、却还没定从哪几家里选的业务范围排最前：那里的货一票都比不了价。 */
export function scopeRows(sourcings: readonly ChannelSelectionSourcingRecord[], keys: readonly ResolutionKeyRecord[], books: RouteBooks, now: Date, { shut, matches }: { shut: ReadonlySet<string>; matches: (words: readonly string[]) => boolean }): ScopeRow[] {
  const served = new Set(keys.flatMap((key) => key.versions.filter((version) => version.version === key.currentVersion).map((version) => version.scope)));
  const without = [...served].filter((scope) => scope && !sourcings.some((row) => row.scope === scope)).sort();
  const scopes = [...without.map((scope) => ({ scope, sourcing: null })), ...[...sourcings].sort((one, other) => one.scope.localeCompare(other.scope)).map((sourcing) => ({ scope: sourcing.scope, sourcing }))].flatMap(({ scope, sourcing }) => {
    const routes = sourcing ? sourcedRoutes(sourcing, books, now) : [];
    const own = matches([scope]);
    const shown = own ? routes : routes.filter((route) => matches([route.candidate, route.name, route.account, route.provider]));
    return own || shown.length ? [{ scope, sourcing, routes: shown }] : [];
  });
  return scopes.flatMap(({ scope, sourcing, routes }, index): ScopeRow[] => {
    const open = routes.length ? !shut.has(scope) : undefined;
    const last = index === scopes.length - 1;
    return [
      { kind: 'scope', key: scopeKey(scope), level: 0, position: index + 1, siblings: scopes.length, last, guides: [], open, scope, sourcing, routes },
      ...(open ? routes.map((route, at): ScopeRow => ({ kind: 'route', key: routeKey(scope, route.candidate), level: 1, position: at + 1, siblings: routes.length, last: at === routes.length - 1, guides: [!last], scope, route })) : []),
    ];
  });
}

// ── 改的时候 ──

/** 一家的草稿。协议、价卡两格的值是「编号」或「编号@版本」：前一种随它换版走，后一种锁定那一版。 */
export interface CandidateDraft {
  candidate: string;
  authorization: string;
  agreement: string;
  plan: string;
}
export interface ScopeDraft {
  scope: string;
  pricingScope: string;
  /** 只许走点名的几家；null 是不限。 */
  only: readonly string[] | null;
  candidates: readonly CandidateDraft[];
}
const pin = (id: string, version?: string) => (version ? `${id}@${version}` : id);
/** 编号里自己就可能带 @，版本取最后一段。 */
const unpin = (value: string): [string, string] => {
  const at = value.lastIndexOf('@');
  return at > 0 ? [value.slice(0, at), value.slice(at + 1)] : [value, ''];
};
export const emptyCandidate: CandidateDraft = { candidate: '', authorization: '', agreement: '', plan: '' };
export const draftOfSourcing = (scope: string, sourcing: ChannelSelectionSourcingRecord | undefined): ScopeDraft => ({
  scope,
  pricingScope: sourcing?.pricingScope ?? '',
  only: sourcing?.constraint === 'CONSTRAINED' ? (sourcing.allowedChannels ?? []) : null,
  candidates: (sourcing?.candidates ?? []).map((row) => ({ candidate: row.candidate, authorization: row.authorization, agreement: pin(row.agreement, row.agreementVersion), plan: pin(row.buyPlan, row.buyPlanVersion) })),
});
export function sourcingOf({ scope, pricingScope, only, candidates }: ScopeDraft): SourcingDraft {
  const listed = candidates.map((row) => row.candidate);
  return {
    scope,
    pricingScope,
    constraint: only ? 'CONSTRAINED' : 'UNCONSTRAINED',
    allowedChannels: (only ?? []).filter((channel) => listed.includes(channel)),
    candidates: candidates.map((row) => {
      const [agreement, agreementVersion] = unpin(row.agreement);
      const [buyPlan, buyPlanVersion] = unpin(row.plan);
      return { candidate: row.candidate, authorization: row.authorization, agreement, ...(agreementVersion ? { agreementVersion } : {}), buyPlan, ...(buyPlanVersion ? { buyPlanVersion } : {}) };
    }),
  };
}

export interface Choosable {
  value: string;
  label: string;
}
export interface CandidateChoices {
  authorizations: Choosable[];
  agreements: Choosable[];
  plans: Choosable[];
}
/** 填着的那一格现在选不到了，也照样摆出来并点明，不悄悄换掉。 */
const kept = (options: Choosable[], value: string): Choosable[] => (!value || options.some((option) => option.value === value) ? options : [...options, { value, label: `${value.replace('@', ' ')}（现在用不了）` }]);

/** 这一家每一格有哪些可选：只列选了以后真走得通的。 */
export function choicesFor(row: CandidateDraft, scope: string, books: RouteBooks, now: Date, nameOf: (party: string) => string): CandidateChoices {
  const at = now.getTime();
  const channel = latestOf(books.channels.filter((each) => each.channelProductId === row.candidate));
  const authorizations = [...new Set(books.uses.filter((use) => use.channel === row.candidate && use.scope === scope).map((use) => use.authorizationId))].flatMap((id): Choosable[] => {
    const use = latestOf(books.uses.filter((each) => each.authorizationId === id));
    const live = use && use.status === 'PUBLISHED' && use.scope === scope && Date.parse(use.effectiveStartsAt) <= at && (!use.effectiveEndsAt || at < Date.parse(use.effectiveEndsAt));
    return live ? [{ value: id, label: `${use.account} · ${nameOf(use.grantor)}授给${nameOf(use.grantee)}` }] : [];
  });
  const agreements = channel
    ? [...new Set(books.agreements.filter((each) => each.supplier === channel.providerPartyId).map((each) => each.objectId))].sort().flatMap((id): Choosable[] => {
        const live = agreementsInForce(books.agreements, id, now);
        return live.length ? [{ value: id, label: `${id}（随协议换版）` }, ...live.map((each) => ({ value: pin(id, each.version), label: `${id} 锁定 ${each.version}` }))] : [];
      })
    : [];
  const [agreementId, agreementVersion] = unpin(row.agreement);
  const agreement = agreementsInForce(books.agreements, agreementId, now).find((each) => !agreementVersion || each.version === agreementVersion);
  const plans = (agreement ? planRefs(agreement) : []).flatMap((ref): Choosable[] => {
    const [plan, version] = unpin(ref);
    const live = books.cards.filter((card) => card.direction === 'BUY' && (card.planId === ref || (card.planId === plan && (!version || card.planVersion === version))) && priceCardStatus(card, now) === 'IN_FORCE');
    // 协议自己锁着价卡版本的，跟着换版会换出协议，只给锁定的那一版；已经登成随价卡调价的，锁定那一版还在用就照样走得通。
    return [...(live.length && (!version || row.plan === plan) ? [{ value: plan, label: `${plan}（随价卡调价）` }] : []), ...live.map((card) => ({ value: pin(card.planId, card.planVersion), label: `${card.planId} 锁定 ${card.planVersion}` }))];
  });
  return { authorizations: kept(authorizations, row.authorization), agreements: kept(agreements, row.agreement), plans: kept(plans, row.plan) };
}
/** 换了渠道或协议，跟着它的几格重挑：能选的只有一样就直接带上。 */
export function refill(row: CandidateDraft, scope: string, books: RouteBooks, now: Date): CandidateDraft {
  const first = (options: readonly Choosable[], follows: boolean) => (options.length === 1 || (follows && new Set(options.map((option) => unpin(option.value)[0])).size === 1) ? (options[0]?.value ?? '') : '');
  let next = row;
  if (!next.authorization) next = { ...next, authorization: first(choicesFor(next, scope, books, now, String).authorizations, false) };
  if (!next.agreement) next = { ...next, agreement: first(choicesFor(next, scope, books, now, String).agreements, true) };
  if (!next.plan) next = { ...next, plan: first(choicesFor(next, scope, books, now, String).plans, true) };
  return next;
}
/** 几家的采购价卡登在哪几个计价范围下：多数在哪个就默认哪个。 */
export function pricingScopeOf(candidates: readonly CandidateDraft[], books: RouteBooks): string {
  const counts = new Map<string, number>();
  for (const { plan } of candidates) {
    const [id] = unpin(plan);
    const scope = books.cards.find((card) => card.direction === 'BUY' && card.planId === id)?.scope;
    if (scope) counts.set(scope, (counts.get(scope) ?? 0) + 1);
  }
  return [...counts].sort((one, other) => other[1] - one[1])[0]?.[0] ?? '';
}

export interface ScopeIssues {
  scope?: string;
  pricingScope?: string;
  only?: string;
  candidates?: string;
  /** 与 `candidates` 逐个对应。 */
  rows: { candidate?: string; authorization?: string; agreement?: string; plan?: string }[];
}
export function scopeIssues({ scope, pricingScope, only, candidates }: ScopeDraft): ScopeIssues {
  const rows = candidates.map((row, at) => ({
    candidate: !row.candidate ? '选一个渠道' : candidates.findIndex((each) => each.candidate === row.candidate) !== at ? '这个渠道上面已经有了' : undefined,
    authorization: row.authorization ? undefined : '选用哪个账号',
    agreement: row.agreement ? undefined : '选按哪份协议',
    plan: row.plan ? undefined : '选采购价卡',
  }));
  const listed = candidates.map((row) => row.candidate);
  return {
    scope: scope ? undefined : '选业务范围',
    pricingScope: pricingScope ? undefined : '选按哪个计价范围比价',
    only: only && !only.some((channel) => listed.includes(channel)) ? '至少勾一家' : undefined,
    candidates: candidates.length ? undefined : '至少加一家渠道',
    rows,
  };
}
export const hasIssue = ({ rows, ...rest }: ScopeIssues) => Object.values(rest).some(Boolean) || rows.some((row) => Object.values(row).some(Boolean));
