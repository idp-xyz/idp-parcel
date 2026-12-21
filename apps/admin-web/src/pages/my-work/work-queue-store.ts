import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { queryClient } from '../../query/client';
import { currentTenantKey, useTenantKey } from '../use-operator-binding';
import { useEffect, useMemo, useState } from 'react';
import { currentOperatorId } from '../../auth/oidc';
import { mayCallEntry, mayMakeDecision, mayWriteRegistry, type HeldGrants } from '../operator-grants';
import { useHeldGrants } from '../use-operator-grants';
import { forgetSharedAnswers, loadOutgoing, workQueues, type OutgoingItem, type WorkQueueSpec } from './work-queue-registry';
import { queueIsMine, type DutyStanding, type QueueDuty, type QueueReading } from './work-queues';

// 各队列读到了什么，整个外壳一份：工作台摆它，左栏的件数也读它，两处永远是同一轮读回来的数。按租户记在 QueryClient 里，
// 工作台卸了、换到别的页，左栏照样有数。谁来刷：工作台挂上时与它的「刷新」、它开着时每隔一阵，以及离开某支队列的页时
// 只重读那一页的队列——人刚在那页办完几件，左栏那个数得跟着变。

export interface WorkQueueSnapshot {
  readings: Readonly<Record<string, QueueReading>>;
  outgoing: readonly OutgoingItem[];
  /** 最近一轮全量刷新发出的时刻；还没刷过是 null。「等了多久」按它算，不随渲染走。 */
  loadedAt: number | null;
}

const stamp = (tenant: string | null) => [tenant, 'work-queue', 'loaded-at'] as const;
const outgoingKey = (tenant: string | null) => [tenant, 'work-queue', 'outgoing'] as const;
const readingKey = (tenant: string | null, spec: WorkQueueSpec) => [tenant, 'work-queue', 'reading', spec.key] as const;

function refresh(specs: readonly WorkQueueSpec[], all: boolean) {
  const tenant = currentTenantKey();
  if (tenant === null) return;
  if (all) queryClient.setQueryData(stamp(tenant), Date.now());
  else if (!queryClient.getQueryData(stamp(tenant))) return;
  forgetSharedAnswers(all ? undefined : specs[0].page);
  void currentOperatorId().catch(() => null).then(me => {
    if (tenant !== currentTenantKey()) return;
    for (const spec of specs) {
      const queryKey = readingKey(tenant, spec);
      void queryClient.cancelQueries({ queryKey, exact: true });
      void queryClient.prefetchQuery({
        queryKey,
        queryFn: () => spec.load(me).catch((): QueueReading => ({ kind: 'unavailable' })),
        staleTime: 0,
      });
    }
    if (all) {
      void queryClient.cancelQueries({ queryKey: outgoingKey(tenant) });
      void queryClient.prefetchQuery({
        queryKey: outgoingKey(tenant), queryFn: () => loadOutgoing(me), staleTime: 0,
      });
    }
  });
}

export function refreshWorkQueues(): void {
  refresh(workQueues, true);
}

export function refreshWorkQueuesOfPage(page: string): void {
  const specs = workQueues.filter(spec => spec.page === page);
  if (specs.length) refresh(specs, false);
}

// 左栏只观察各队列的最新读数。发起时点仍由工作台挂载、手动刷新或离开业务页决定。
export function useWorkQueueSnapshot(): WorkQueueSnapshot {
  const tenant = useTenantKey();
  const { data: loadedAt } = useQuery<number>({ queryKey: stamp(tenant), queryFn: skipToken }, queryClient);
  const { data: outgoing } = useQuery<readonly OutgoingItem[]>({ queryKey: outgoingKey(tenant), queryFn: skipToken }, queryClient);
  const readings = useQueries({
    queries: workQueues.map(spec => ({ queryKey: readingKey(tenant, spec), queryFn: skipToken } as const)),
    combine: results => {
      const data: Record<string, QueueReading> = {};
      results.forEach((result, i) => {
        if (result.data) data[workQueues[i].key] = result.data as QueueReading;
      });
      return data;
    },
  }, queryClient);
  return { readings, outgoing: outgoing ?? [], loadedAt: loadedAt ?? null };
}

export function dutyStandingOf(held: HeldGrants | undefined): DutyStanding {
  return {
    mayMakeDecision: (decision) => mayMakeDecision(held, decision),
    mayWriteRegistry: mayWriteRegistry(held),
    mayCallEntry: (endpoint) => mayCallEntry(held, endpoint),
  };
}

export function useDutyStanding(): { held: HeldGrants | undefined; standing: DutyStanding; isMine: (duty: QueueDuty) => boolean } {
  const held = useHeldGrants();
  return useMemo(() => {
    const standing = dutyStandingOf(held);
    return { held, standing, isMine: (duty: QueueDuty) => queueIsMine(duty, standing) };
  }, [held]);
}

/** 左栏各页旁的件数：只数归这个人办的业务队列，配置缺口不算——它不是「去那页办几件」。 */
export function useWorkQueueBadges(): Readonly<Record<string, number>> {
  const { readings } = useWorkQueueSnapshot();
  const { isMine } = useDutyStanding();
  return useMemo(() => {
    const badges: Record<string, number> = {};
    for (const spec of workQueues) {
      const reading = readings[spec.key];
      if (spec.configuration || reading?.kind !== 'count' || reading.total === 0 || !isMine(spec)) continue;
      badges[spec.page] = (badges[spec.page] ?? 0) + reading.total;
    }
    return badges;
  }, [readings, isMine]);
}

const REFRESH_EVERY = 2 * 60_000;

/** 工作台挂着时：挂上就读一轮，之后窗口看得见的时候每隔一阵再读。 */
export function useWorkQueueRefresh(): { firstRound: boolean; refresh: () => void } {
  const { readings, loadedAt } = useWorkQueueSnapshot();
  const tenant = useTenantKey();
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (tenant === null) return;
    refreshWorkQueues();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshWorkQueues();
    }, REFRESH_EVERY);
    return () => window.clearInterval(timer);
  }, [asked, tenant]);
  // 头一轮还有队列没落定：这时页头不下结论。之后的刷新旧数留着，不算在读。
  const firstRound = loadedAt === null || workQueues.some((spec) => readings[spec.key] === undefined);
  return { firstRound, refresh: () => setAsked((count) => count + 1) };
}
