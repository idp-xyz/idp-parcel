import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { trackDrag } from './use-supply-drag';
import { verdictOf, type Book, type Parties, type Place, type Source, type Verdict } from './party-network';

const edge = 40;
/** 表头吸在顶上，约这么高；不加进去，往上拖时能触发滚动的只剩窄窄一条。 */
const headHeight = 36;
export interface DragView {
  source: Source;
  label: string;
  over: Place | null;
}
const keyOf = (p: Place | null) => (p ? p.companyId + '|' + (p.role ?? '') : '');
/** 落点认 DOM 上的 data-company，层级里角色那一层另带 data-role。 */
function placeUnder(x: number, y: number): Place | null {
  const at = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-company]')?.dataset;
  return at?.company ? { companyId: at.company, role: at.role || undefined } : null;
}

export function usePartyDrag({ book, scrollRef, onDrop, onRefuse }: { book: Book | null; scrollRef: RefObject<HTMLElement | null>; onDrop: (parties: Parties) => void; onRefuse: (text: string) => void }) {
  const [view, setView] = useState<DragView | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const source = view?.source;
  const verdictAt = useMemo(() => (place: Place | null): Verdict | null => (book && source && place ? verdictOf(book, source, place) : null), [book, source]);
  const latest = useRef({ verdictAt, onDrop, onRefuse });
  latest.current = { verdictAt, onDrop, onRefuse };
  const placeGhost = () => {
    const ghost = ghostRef.current;
    if (!ghost) return;
    ghost.style.left = Math.max(8, Math.min(window.innerWidth - ghost.offsetWidth - 8, pointer.current.x + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(window.innerHeight - ghost.offsetHeight - 8, pointer.current.y + 16)) + 'px';
  };
  useLayoutEffect(placeGhost);
  const start = (event: PointerEvent, next: Source, label: string) => {
    if (event.button !== 0 || event.pointerType === 'touch' || (event.target instanceof Element && event.target.closest('button:not(.bp-lift),input,a,select'))) return;
    let over: Place | null = null;
    let frame = 0;
    const find = () => {
      const found = placeUnder(pointer.current.x, pointer.current.y);
      if (keyOf(found) === keyOf(over)) return;
      over = found;
      setView({ source: next, label, over });
    };
    const scroll = () => {
      frame = window.requestAnimationFrame(scroll);
      const box = scrollRef.current?.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const down = y > box.bottom - edge ? 10 : y < box.top + headHeight + edge ? -10 : 0;
      if (!down) return;
      scrollRef.current!.scrollBy(0, down);
      find();
    };
    pointer.current = { x: event.clientX, y: event.clientY };
    stop.current = trackDrag(event, {
      start: () => {
        setView({ source: next, label, over: null });
        frame = window.requestAnimationFrame(scroll);
      },
      move: (x, y) => {
        pointer.current = { x, y };
        placeGhost();
        find();
      },
      drop: () => {
        const verdict = latest.current.verdictAt(over);
        if (verdict?.parties) latest.current.onDrop(verdict.parties);
        else if (verdict) latest.current.onRefuse(verdict.text);
      },
      end: () => {
        window.cancelAnimationFrame(frame);
        stop.current = null;
        setView(null);
      },
    });
  };
  return { view, verdictAt, ghostRef, start };
}
export type PartyDrag = ReturnType<typeof usePartyDrag>;
