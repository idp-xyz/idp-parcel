import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { currentOperatorId } from '../../auth/oidc';
import { mayMakeDecision, mayWriteRegistry, type HeldGrants } from '../operator-grants';
import { useHeldGrants } from '../use-operator-grants';
import { forgetSharedAnswers, loadOutgoing, workQueues, type OutgoingItem, type WorkQueueSpec } from './work-queue-registry';
import { queueIsMine, type DutyStanding, type QueueDuty, type QueueReading } from './work-queues';

// 各队列读到了什么，整个外壳一份：工作台摆它，左栏的件数也读它，两处永远是同一轮读回来的数。记在模块级而不是哪个组件里，
// 工作台卸了、换到别的页，左栏照样有数。谁来刷：工作台挂上时与它的「刷新」、它开着时每隔一阵，以及离开某支队列的页时
// 只重读那一页的队列——人刚在那页办完几件，左栏那个数得跟着变。

export interface WorkQueueSnapshot {
  readings: Readonly<Record<string, QueueReading>>;
  outgoing: readonly OutgoingItem[];
  /** 最近一轮全量刷新发出的时刻；还没刷过是 null。「等了多久」按它算，不随渲染走。 */
  loadedAt: number | null;
}

let snapshot: WorkQueueSnapshot = { readings: {}, outgoing: [], loadedAt: null };
const listeners = new Set<() => void>();
// 每发一轮就加一：慢回来的旧一轮答复不盖新一轮的。按队列记，单支重读不作废别的队列在途的答复。
const rounds = new Map<string, number>();
// 「我发起的」那一段在 rounds 里的键；队列的键都是字母与连字符，撞不上。
const OUTGOING = '#outgoing';

function publish(next: WorkQueueSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function read(spec: WorkQueueSpec, me: string | null) {
  const round = (rounds.get(spec.key) ?? 0) + 1;
  rounds.set(spec.key, round);
  // 一支读不到不拖累别的：各支各自落定，动态引入失败也只落这一支。
  void spec
    .load(me)
    .catch((): QueueReading => ({ kind: 'unavailable' }))
    .then((reading) => {
      if (rounds.get(spec.key) === round) publish({ ...snapshot, readings: { ...snapshot.readings, [spec.key]: reading } });
    });
}

/** 全部重读。已有的数先留着，新的到了再换：刷新时不让整页闪回「正在读」。 */
export function refreshWorkQueues(): void {
  publish({ ...snapshot, loadedAt: Date.now() });
  void currentOperatorId()
    .catch(() => null)
    .then((me) => {
      for (const spec of workQueues) read(spec, me);
      // 与各队列同一条纪律：慢回来的旧一轮不盖新一轮的；读不到就留着上一轮的，这一段只是提醒。
      const round = (rounds.get(OUTGOING) ?? 0) + 1;
      rounds.set(OUTGOING, round);
      void loadOutgoing(me)
        .then((outgoing) => {
          if (rounds.get(OUTGOING) === round) publish({ ...snapshot, outgoing });
        })
        .catch(() => undefined);
    });
}

/** 只重读落在这一页上的队列。还没全量读过就不读：左栏没摆过数，无从谈跟着变。 */
export function refreshWorkQueuesOfPage(page: string): void {
  if (snapshot.loadedAt === null) return;
  const specs = workQueues.filter((spec) => spec.page === page);
  if (specs.length === 0) return;
  forgetSharedAnswers();
  void currentOperatorId()
    .catch(() => null)
    .then((me) => {
      for (const spec of specs) read(spec, me);
    });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkQueueSnapshot(): WorkQueueSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** 授予的两个判读收成队列归属要的那一格。 */
export function dutyStandingOf(held: HeldGrants | undefined): DutyStanding {
  return { mayMakeDecision: (decision) => mayMakeDecision(held, decision), mayWriteRegistry: mayWriteRegistry(held) };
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
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    refreshWorkQueues();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshWorkQueues();
    }, REFRESH_EVERY);
    return () => window.clearInterval(timer);
  }, [asked]);
  // 头一轮还有队列没落定：这时页头不下结论。之后的刷新旧数留着，不算在读。
  const firstRound = loadedAt === null || workQueues.some((spec) => readings[spec.key] === undefined);
  return { firstRound, refresh: () => setAsked((count) => count + 1) };
}
