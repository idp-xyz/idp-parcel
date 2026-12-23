import { useCallback, useMemo, type RefObject } from 'react';
import { liftVerdict, type CustomerCover, type Lifted, type LiftVerdict } from './customer-cover';
import { useDropDrag } from './use-drop-drag';

/** 落点认 DOM 上的 data-account：压着账户那一行、它下面的合同或接单依据，都算放到这个账户上。 */
const placeOf = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-account]')?.dataset.account ?? null;
const keyOf = (key: string | null) => key ?? '';

/** 把一份合同、一个账户登好的接单依据，拖到另一个账户上照着办。 */
export function useCustomerDrag({ cover, scrollRef, onDrop, onRefuse }: { cover: CustomerCover | null; scrollRef: RefObject<HTMLElement | null>; onDrop: (lifted: Lifted, accountId: string) => void; onRefuse: (text: string) => void }) {
  const drag = useDropDrag({
    scrollRef,
    sticky: { top: 36 },
    skip: 'button,a',
    placeOf,
    keyOf,
    judge: useCallback(
      (source: Lifted, accountId: string): (LiftVerdict & { source: Lifted }) | null => {
        const verdict = cover && liftVerdict(cover, source, accountId);
        return verdict && { ...verdict, source };
      },
      [cover],
    ),
    onDrop: (verdict) => (verdict.tone === 'go' ? onDrop(verdict.source, verdict.accountId) : onRefuse(verdict.text)),
  });
  // 只有一个在用的账户时没处可放，不给拿。
  const able = useMemo(() => !!cover && [...cover.accounts.values()].filter((a) => a.state !== 'stopped').length > 1, [cover]);
  return { ...drag, able };
}
export type CustomerDrag = ReturnType<typeof useCustomerDrag>;
