import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { placeVerdict, type DropVerdict, type SupplyAction, type SupplyDragSource, type SupplyNetwork, type SupplyPlace } from './supplier-network';

const threshold = 6;
const edge = 40;
const interactive = 'button,input,a,select,[role="menu"]';

/** 按住移过几个像素才算拖，不到的仍是一次点击。松开时吞掉随后的那一下 click，不然放下的同时又把落点那行选中。 */
export function trackDrag(event: ReactPointerEvent, handlers: { start(): void; move(x: number, y: number): void; drop(): void; end(): void }): () => void {
  const from = { x: event.clientX, y: event.clientY, id: event.pointerId };
  let on = false;
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', stop);
    window.removeEventListener('blur', stop);
    window.removeEventListener('keydown', key, true);
    if (!on) return;
    on = false;
    document.body.classList.remove('sw-dragging');
    handlers.end();
  };
  const swallow = () => {
    const eat = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('click', eat, true);
    window.setTimeout(() => window.removeEventListener('click', eat, true), 50);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== from.id) return;
    if (!on) {
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < threshold) return;
      on = true;
      document.body.classList.add('sw-dragging');
      handlers.start();
    }
    e.preventDefault();
    handlers.move(e.clientX, e.clientY);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== from.id) return;
    if (on) {
      swallow();
      handlers.drop();
    }
    stop();
  };
  const key = (e: KeyboardEvent) => {
    if (!on || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    swallow();
    stop();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', stop);
  window.addEventListener('blur', stop);
  window.addEventListener('keydown', key, true);
  return stop;
}

export interface SupplyDragView {
  source: SupplyDragSource;
  label: string;
  over: SupplyPlace | null;
}
const placeKey = (place: SupplyPlace | null) => (place ? JSON.stringify(place) : '');

function placeUnder(x: number, y: number): SupplyPlace | null {
  const at = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-company],[data-partner],[data-drafting]')?.dataset;
  if (at?.partner) return { companyId: '', supplierId: at.partner };
  if (at?.drafting !== undefined) return { companyId: at.drafting, drafting: true };
  return at?.company ? { companyId: at.company, service: at.service } : null;
}

/**
 * 把供应商、协议或主体拖到一家签约主体上。落点认 DOM 上的 `data-company`：层级里每一行、页头的主体签都带着它，服务覆盖的格子另带
 * `data-service`；关系图里另有供应商（`data-partner`）与协议那一列（`data-drafting`）。触屏上拖动要留给滚动，同样的几件事在每行的
 * 「更多」和右栏里都有。
 */
export function useSupplyDrag({
  network,
  scrollRef,
  onAction,
  onRefuse,
}: {
  network: SupplyNetwork | null;
  scrollRef: RefObject<HTMLElement | null>;
  onAction: (action: SupplyAction) => void;
  onRefuse: (text: string) => void;
}) {
  const [view, setView] = useState<SupplyDragView | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const source = view?.source;
  /** 放到那里会怎样；没在拖、放回原处都是 null。同一次拖动里各处只判一遍。 */
  const verdictAt = useMemo(() => {
    const known = new Map<string, DropVerdict | null>();
    return (place: SupplyPlace | null): DropVerdict | null => {
      if (!network || !source || !place) return null;
      const key = placeKey(place);
      let verdict = known.get(key);
      if (verdict === undefined) known.set(key, (verdict = placeVerdict(network, source, place)));
      return verdict;
    };
  }, [network, source]);
  const latest = useRef({ verdictAt, onAction, onRefuse });
  latest.current = { verdictAt, onAction, onRefuse };

  const placeGhost = () => {
    const ghost = ghostRef.current;
    if (!ghost) return;
    const { x, y } = pointer.current;
    ghost.style.left = Math.max(8, Math.min(window.innerWidth - ghost.offsetWidth - 8, x + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(window.innerHeight - ghost.offsetHeight - 8, y + 16)) + 'px';
  };
  useLayoutEffect(placeGhost);

  const start = (event: ReactPointerEvent, next: SupplyDragSource, label: string) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    if (event.target instanceof Element && event.target.closest(interactive)) return;
    let over: SupplyPlace | null = null;
    let frame = 0;
    const find = () => {
      const found = placeUnder(pointer.current.x, pointer.current.y);
      if (placeKey(found) === placeKey(over)) return;
      over = found;
      setView({ source: next, label, over });
    };
    // 停在边缘不动也要接着滚，所以跟着帧走，不跟着指针事件走。
    const scroll = () => {
      frame = window.requestAnimationFrame(scroll);
      const box = scrollRef.current?.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const down = y > box.bottom - edge ? 10 : y < box.top + edge ? -10 : 0;
      const right = x > box.right - edge ? 10 : x < box.left + edge ? -10 : 0;
      if (!down && !right) return;
      scrollRef.current!.scrollBy(right, down);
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
        if (verdict?.action) latest.current.onAction(verdict.action);
        else if (verdict) latest.current.onRefuse(verdict.text);
      },
      end: () => {
        window.cancelAnimationFrame(frame);
        stop.current = null;
        setView(null);
      },
    });
  };
  return { view, verdictAt, ghostRef, pointer, start };
}
export type SupplyDrag = ReturnType<typeof useSupplyDrag>;
