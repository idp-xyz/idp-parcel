import { useCallback, type RefObject } from 'react';
import { verdictOf, type Lift, type Place, type Subject, type Verdict } from './company-compare';
import { useDropDrag } from './use-drop-drag';

const keyOf = (p: Place | null) => (p ? p.companyId + '|' + (p.line ?? '') : '');
/** 落点认 DOM 上的 data-company：对照里每一格、列头、组头都带着它，格子另带 data-line。 */
function placeOf(x: number, y: number): Place | null {
  const at = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-company]')?.dataset;
  return at?.company ? { companyId: at.company, line: at.line } : null;
}

/** 拖一家公司换列的先后，拖联系人或地址带到另一家。同样的事在右键菜单里都有：触屏上拖动要留给滚动。 */
export function useCompanyDrag({ subjects, scrollRef, onDrop }: { subjects: readonly Subject[]; scrollRef: RefObject<HTMLElement | null>; onDrop: (lift: Lift, place: Place, verdict: Verdict) => void }) {
  return useDropDrag({
    scrollRef,
    sticky: { top: 90, left: 148 },
    skip: 'a,.co-still',
    placeOf,
    keyOf,
    judge: useCallback(
      (lift: Lift, place: Place) => {
        const verdict = verdictOf(subjects, lift, place);
        return verdict && { ...verdict, lift, place };
      },
      [subjects],
    ),
    onDrop: ({ lift, place, ...verdict }) => onDrop(lift, place, verdict),
  });
}
export type CompanyDrag = ReturnType<typeof useCompanyDrag>;
