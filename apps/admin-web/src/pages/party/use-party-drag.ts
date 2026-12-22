import { useCallback, type RefObject } from 'react';
import { useDropDrag } from './use-drop-drag';
import { verdictOf, type Book, type Parties, type Place, type Source } from './party-network';

const keyOf = (p: Place | null) => (p ? p.companyId + '|' + (p.role ?? '') : '');
/** 落点认 DOM 上的 data-company，层级里角色那一层另带 data-role。 */
function placeOf(x: number, y: number): Place | null {
  const at = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-company]')?.dataset;
  return at?.company ? { companyId: at.company, role: at.role || undefined } : null;
}

export function usePartyDrag({ book, scrollRef, onDrop, onRefuse }: { book: Book | null; scrollRef: RefObject<HTMLElement | null>; onDrop: (parties: Parties) => void; onRefuse: (text: string) => void }) {
  return useDropDrag({
    scrollRef,
    sticky: { top: 36 },
    skip: 'button:not(.bp-lift),input,a,select',
    placeOf,
    keyOf,
    judge: useCallback((source: Source, place: Place) => (book ? verdictOf(book, source, place) : null), [book]),
    onDrop: (verdict) => (verdict.parties ? onDrop(verdict.parties) : onRefuse(verdict.text)),
  });
}
export type PartyDrag = ReturnType<typeof usePartyDrag>;
