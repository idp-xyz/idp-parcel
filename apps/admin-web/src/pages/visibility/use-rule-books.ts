// 三页要读的规则册：整本读到末页，断线时留着上一回的。一页里有一册没读到，整页不出：少了一册，「没定」就说不准。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { customsAnswersDomain } from '../customs/use-customs-book';
import { listComplianceRules, registryConditions } from '../customs/api';
import { everyPage } from '../customs/every-page';
import { everyAccount, everyContract, useKept } from '../party/use-party-network';
import { visibilityAnswersDomain } from './claim-api';
import type {
  ClaimAuthorizationRecord,
  ClaimEligibilityRecord,
  ConflictSignalRuleRecord,
  DisclosurePolicyCatalogueRecord,
  ExceptionDisclosureRuleCatalogueRecord,
  MilestoneMappingCatalogueRecord,
  NotificationPolicyRecord,
  TriageRuleCatalogueRecord,
} from './catalogue-api';
import { readRules } from './read-rules';
import type { StageData } from './RuleStage';

/** 几册并成一份：有一册没答出就交回那一册的答复。 */
async function together<Books extends Record<string, unknown>>(loads: { [Name in keyof Books]: () => Promise<ApiResult<Books[Name]>> }): Promise<ApiResult<Books>> {
  const names = Object.keys(loads) as (keyof Books)[];
  const answers = await Promise.all(names.map((name) => loads[name]()));
  const books: Partial<Books> = {};
  for (const [i, answer] of answers.entries()) {
    if (answer.kind !== 'outcome') return answer;
    books[names[i]] = answer.body;
  }
  return { kind: 'outcome', status: 200, body: books as Books };
}

export interface TrackingBooks extends Record<string, unknown> {
  mappings: MilestoneMappingCatalogueRecord[];
  triage: TriageRuleCatalogueRecord[];
  conflict: ConflictSignalRuleRecord[];
  departure: ConflictSignalRuleRecord[];
}
const readTracking = () =>
  together<TrackingBooks>({ mappings: () => readRules('MILESTONE_MAPPING'), triage: () => readRules('TRIAGE_RULE'), conflict: () => readRules('CONFLICT_SIGNAL_RULE'), departure: () => readRules('DEPARTURE_GATE_SIGNAL_RULE') });

export interface DisclosureBooks extends Record<string, unknown> {
  shown: DisclosurePolicyCatalogueRecord[];
  told: ExceptionDisclosureRuleCatalogueRecord[];
  notices: NotificationPolicyRecord[];
}
const readDisclosure = () => together<DisclosureBooks>({ shown: () => readRules('DISCLOSURE_POLICY'), told: () => readRules('EXCEPTION_DISCLOSURE_RULE'), notices: () => readRules('NOTIFICATION_POLICY') });

const readCustomsNeed = () => everyPage((after) => listComplianceRules(registryConditions('case-requirement', { pageSize: 200 }), after), (body) => body.rules);

/** 钟一分钟走一格：登好了还没到日子的，到点自己变成在用。册子一重读也走一格，刚登的那一版才不会写成还没到日子。 */
export function useClock(read?: unknown) {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => setNow(Date.now()), [read]);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  return [now, () => setNow(Date.now())] as const;
}

/** 几册读到哪儿了，合成整页的一句。`optional` 里的没读到不挡页面。 */
export function stageDataOf(required: readonly ReturnType<typeof useKept>[], optional: readonly ReturnType<typeof useKept>[], tick: () => void): StageData {
  const all = [...required, ...optional];
  return {
    ready: required.every((q) => q.body !== null) && optional.every((q) => q.answer !== null),
    blocked: required.map((q) => q.answer).find((a) => a !== null && a.kind !== 'outcome') ?? null,
    failed: all.map((q) => q.query.answer).find((a) => a !== null && a.kind !== 'outcome' && a.kind !== 'notGranted') ?? null,
    stale: all.some((q) => q.stale),
    refreshing: all.some((q) => q.query.fetching),
    refresh: () => {
      for (const q of all) q.query.retry();
      tick();
    },
  };
}
/** 重读途中先用上一份：几册先后到，各算一遍页面会跳几下。 */
export function useSteady<T>(value: T | null, reading: boolean): T | null {
  const last = useRef<T | null>(null);
  const steady = reading && last.current ? last.current : value;
  last.current = steady;
  return steady;
}

export function useTrackingBooks() {
  const books = useKept(readTracking, { key: loaderKey(visibilityAnswersDomain, readTracking) });
  const [now, tick] = useClock(books.body);
  const customs = useKept(readCustomsNeed, { key: loaderKey(customsAnswersDomain, readCustomsNeed) });
  const data = stageDataOf([books], [customs], tick);
  return {
    data,
    now,
    books: useSteady(books.body, data.refreshing),
    /** 有要立清关单的：海关放行也得归类。没读到当没有。 */
    customs: useMemo(() => (customs.body ?? []).some((rule) => rule.required), [customs.body]),
  };
}

/** 客户账户、客户合同没读到时页面照样能改，只是名称写不全、说不准哪家正在走货。 */
export function useDisclosureBooks() {
  const books = useKept(readDisclosure, { key: loaderKey(visibilityAnswersDomain, readDisclosure) });
  const [now, tick] = useClock(books.body);
  const accounts = useKept(everyAccount);
  const contracts = useKept(everyContract);
  const data = stageDataOf([books], [accounts, contracts], tick);
  return { data, now, books: useSteady(books.body, data.refreshing), accounts: useSteady(accounts.body, data.refreshing), contracts: useSteady(contracts.body, data.refreshing) };
}

export interface ClaimBooks extends Record<string, unknown> {
  scopes: ClaimEligibilityRecord[];
  people: ClaimAuthorizationRecord[];
}
const readClaims = () => together<ClaimBooks>({ scopes: () => readRules('CLAIM_ELIGIBILITY'), people: () => readRules('CLAIM_AUTHORIZATION') });
export function useClaimBooks() {
  const books = useKept(readClaims, { key: loaderKey(visibilityAnswersDomain, readClaims) });
  const [now, tick] = useClock(books.body);
  const accounts = useKept(everyAccount);
  const contracts = useKept(everyContract);
  const data = stageDataOf([books], [accounts, contracts], tick);
  return { data, now, books: useSteady(books.body, data.refreshing), accounts: useSteady(accounts.body, data.refreshing), contracts: useSteady(contracts.body, data.refreshing) };
}
