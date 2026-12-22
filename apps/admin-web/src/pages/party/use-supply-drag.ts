import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { dropVerdict, type DropVerdict, type SupplyAction, type SupplyDragSource, type SupplyNetwork } from './supplier-network';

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
  over: string | null;
}

/**
 * 把供应商、协议或主体拖到一家签约主体上。落点认 DOM 上的 `data-company`：层级里每一行、页头的主体签都带着它。触屏上拖动要留给
 * 滚动，同样的几件事在每行的「更多」里都有。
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
  const verdicts = useMemo(() => {
    const map = new Map<string, DropVerdict>();
    if (network && source)
      for (const { entityId } of network.companies) {
        const verdict = dropVerdict(network, source, entityId);
        if (verdict) map.set(entityId, verdict);
      }
    return map;
  }, [network, source]);
  const latest = useRef({ verdicts, onAction, onRefuse });
  latest.current = { verdicts, onAction, onRefuse };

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
    let over: string | null = null;
    let frame = 0;
    const find = () => {
      const { x, y } = pointer.current;
      const found = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-company]')?.dataset.company || null;
      if (found === over) return;
      over = found;
      setView({ source: next, label, over });
    };
    // 停在上下边缘不动也要接着滚，所以跟着帧走，不跟着指针事件走。
    const scroll = () => {
      frame = window.requestAnimationFrame(scroll);
      const box = scrollRef.current?.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return;
      const by = y > box.bottom - edge ? 10 : y < box.top + edge ? -10 : 0;
      if (!by) return;
      scrollRef.current!.scrollTop += by;
      find();
    };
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
        const verdict = over ? latest.current.verdicts.get(over) : undefined;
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
  return { view, verdicts, ghostRef, start };
}
export type SupplyDrag = ReturnType<typeof useSupplyDrag>;
