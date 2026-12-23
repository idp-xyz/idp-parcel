import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { trackDrag } from './use-supply-drag';

const edge = 40;
export interface DragView<Source, Place> {
  source: Source;
  label: string;
  over: Place | null;
}

/**
 * 把一样东西拖到页上另一处：提示卡跟着指针走，压到哪儿就判哪儿放不放得下，靠近边缘自己滚。落点怎么认（`placeOf`）、放下会
 * 怎样（`judge`）由各页给。触屏上拖动要留给滚动，不接。
 */
export function useDropDrag<Source, Place, Verdict>({
  scrollRef,
  sticky,
  skip,
  placeOf,
  keyOf,
  judge,
  onDrop,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  /** 吸在顶上的表头、吸在左边的行名占多宽：不加进去，往那边拖时能触发滚动的只剩窄窄一条。给了 `left` 才左右也滚。 */
  sticky: { top: number; left?: number };
  /** 从这些元素上按下的不算拖。 */
  skip: string;
  placeOf: (x: number, y: number) => Place | null;
  keyOf: (place: Place | null) => string;
  judge: (source: Source, place: Place) => Verdict | null;
  onDrop: (verdict: Verdict) => void;
}) {
  const [view, setView] = useState<DragView<Source, Place> | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const source = view?.source;
  /** 放到那里会怎样；没在拖、放回原处都是 null。拿序号当东西和落点的，第 0 个也算数。 */
  const verdictAt = useMemo(() => (place: Place | null): Verdict | null => (source === undefined || place === null ? null : judge(source, place)), [judge, source]);
  const latest = useRef({ verdictAt, onDrop });
  latest.current = { verdictAt, onDrop };
  const placeGhost = () => {
    const ghost = ghostRef.current;
    if (!ghost) return;
    ghost.style.left = Math.max(8, Math.min(window.innerWidth - ghost.offsetWidth - 8, pointer.current.x + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(window.innerHeight - ghost.offsetHeight - 8, pointer.current.y + 16)) + 'px';
  };
  useLayoutEffect(placeGhost);
  const start = (event: PointerEvent, next: Source, label: string) => {
    if (event.button !== 0 || event.pointerType === 'touch' || (event.target instanceof Element && event.target.closest(skip))) return;
    let over: Place | null = null;
    let frame = 0;
    const find = () => {
      const found = placeOf(pointer.current.x, pointer.current.y);
      if (keyOf(found) === keyOf(over)) return;
      over = found;
      setView({ source: next, label, over });
    };
    // 停在边缘不动也要接着滚，所以跟着帧走，不跟着指针事件走。
    const scroll = () => {
      frame = window.requestAnimationFrame(scroll);
      const box = scrollRef.current?.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const down = y > box.bottom - edge ? 10 : y < box.top + sticky.top + edge ? -10 : 0;
      const along = sticky.left === undefined ? 0 : x > box.right - edge ? 10 : x < box.left + sticky.left + edge ? -10 : 0;
      if (!down && !along) return;
      scrollRef.current!.scrollBy(along, down);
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
        if (verdict) latest.current.onDrop(verdict);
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
