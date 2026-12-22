import { useCallback, useMemo, type RefObject } from 'react';
import { copyVerdict, sourceTerms, type CopySource, type CopyVerdict, type Cover, type CoverRow } from './settlement-cover';
import { useDropDrag } from './use-drop-drag';

/** 落点认 DOM 上的 data-contract：压着合同那一行、它下面的任一项费用，都算放到这份合同上。 */
const placeOf = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-contract]')?.dataset.contract ?? null;
const keyOf = (key: string | null) => key ?? '';

/** 把定好的一项、或一份合同定好的几项，拖到另一份合同上照着定。 */
export function useSettlementDrag({ cover, scrollRef, onCopy, onRefuse }: { cover: Cover | null; scrollRef: RefObject<HTMLElement | null>; onCopy: (contractKey: string, verdict: CopyVerdict) => void; onRefuse: (text: string) => void }) {
  const drag = useDropDrag({
    scrollRef,
    sticky: { top: 36 },
    skip: 'button,a',
    placeOf,
    keyOf,
    judge: useCallback((source: CopySource, key: string) => {
      const verdict = cover && copyVerdict(cover, source, key);
      return verdict && { ...verdict, contractKey: key };
    }, [cover]),
    onDrop: ({ contractKey, ...verdict }) => (verdict.terms ? onCopy(contractKey, verdict) : onRefuse(verdict.text)),
  });
  // 没有第二份合同可放的不给拿；一项都没定过的也拿不起来。
  const others = useMemo(() => (cover ? [...cover.contracts.values()].filter((c) => c.stage === 'now' || c.stage === 'later').length : 0), [cover]);
  const lifts = (row: CoverRow) =>
    !!cover && row.kind !== 'customer' && others > (row.contract.stage === 'now' || row.contract.stage === 'later' ? 1 : 0) && sourceTerms(cover, { contractKey: row.contract.key, feeKey: row.kind === 'fee' ? row.fee.key : undefined }).length > 0;
  return { ...drag, lifts };
}
export type SettlementDrag = ReturnType<typeof useSettlementDrag>;
