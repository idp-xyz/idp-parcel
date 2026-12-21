import {
  createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type UIEvent,
  type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction,
} from 'react';
import { useCurrentTabId } from './current-tab';
import type { ViewMemory } from './view-memory';

const ViewStateContext = createContext<ViewMemory | null>(null);

export function WorkspaceViewStateProvider({ memory, tabIds, children }: {
  memory: ViewMemory; tabIds: readonly string[]; children: ReactNode;
}) {
  useLayoutEffect(() => { memory.retain(tabIds); }, [memory, tabIds]);
  useLayoutEffect(() => {
    const save = () => memory.flush();
    const onHidden = () => { if (document.hidden) save(); };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHidden);
      save();
    };
  }, [memory]);
  return <ViewStateContext.Provider value={memory}>{children}</ViewStateContext.Provider>;
}

// 只有布局快照及明确接入的视图值可以跨刷新。业务行等任意 ref 仍只在当前内存中保留。
export function useTabViewRef<T>(key: string | null, initial: T | (() => T), persist = false): MutableRefObject<T> {
  const memory = useContext(ViewStateContext);
  const tab = useCurrentTabId();
  const snapshot = useMemo(() => {
    const value = typeof initial === 'function' ? (initial as () => T)() : initial;
    return memory && tab && key ? memory.read(tab, key, value, persist) : { current: value, persist };
  }, [memory, tab, key, persist]);
  useLayoutEffect(() => {
    if (memory && tab && key) memory.track(tab, key, snapshot);
  }, [memory, tab, key, snapshot]);
  return snapshot;
}

/** 只用于筛选、单选、排序等呈现状态。不能接表单、业务答复和批量勾选。 */
export function useTabViewState<T>(key: string | null, initial: T | (() => T), persist = true): [T, Dispatch<SetStateAction<T>>] {
  const snapshot = useTabViewRef(key, initial, persist);
  const [state, setState] = useState(() => ({ snapshot, value: snapshot.current }));
  const value = state.snapshot === snapshot ? state.value : snapshot.current;
  if (state.snapshot !== snapshot) setState({ snapshot, value });
  const setValue = useMemo<Dispatch<SetStateAction<T>>>(() => next => setState(previous => {
    const updated = typeof next === 'function' ? (next as (value: T) => T)(previous.value) : next;
    return Object.is(updated, previous.value) ? previous : { snapshot, value: updated };
  }), [snapshot]);
  useLayoutEffect(() => { snapshot.current = value; }, [snapshot, value]);
  return [value, setValue];
}

// 数据准备好再移动滚动条。异步面板先渲染占位时，等内容撑开再恢复，开始手动滚动后不抢位置。
export function useTabScroll(key: string, ready: boolean) {
  const snapshot = useTabViewRef(`${key}.layout`, () => ({ ratio: 50, scrollTop: 0, scrollLeft: 0 }), true);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!ready || !el) return;
    const { scrollTop, scrollLeft } = snapshot.current;
    const restore = () => {
      el.scrollTop = scrollTop;
      el.scrollLeft = scrollLeft;
      if (el.scrollTop >= scrollTop - 1 && el.scrollLeft >= scrollLeft - 1) observer.disconnect();
    };
    const observer = new ResizeObserver(restore);
    for (const child of el.children) observer.observe(child);
    const stop = () => observer.disconnect();
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('pointerdown', stop);
    restore();
    return () => {
      stop();
      el.removeEventListener('wheel', stop);
      el.removeEventListener('pointerdown', stop);
    };
  }, [snapshot, ready]);
  return {
    ref,
    // 手动恢复的滚动位置已经是目标坐标，后到的异步区块不再由浏览器二次调整。
    style: { overflowAnchor: 'none' as const },
    onScroll: (event: UIEvent<HTMLDivElement>) => {
      if (!ready) return;
      snapshot.current.scrollTop = event.currentTarget.scrollTop;
      snapshot.current.scrollLeft = event.currentTarget.scrollLeft;
    },
  };
}
