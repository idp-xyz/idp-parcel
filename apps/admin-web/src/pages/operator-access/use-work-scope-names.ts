import { useSyncExternalStore } from 'react';
import { listWorkScopeNames, type WorkScopeNameRecord } from './api';

// 作业范围显示名：一个标签页读一次。读不到不缓存，下次再问；没登名称的范围不在名单里。

let names: readonly WorkScopeNameRecord[] = [];
let loading = false;
let loaded = false;
const listeners = new Set<() => void>();

function publish(next: readonly WorkScopeNameRecord[]): void {
  names = next;
  for (const listener of listeners) listener();
}

function ensureLoaded(): void {
  if (loaded || loading) return;
  loading = true;
  void listWorkScopeNames()
    .then((answer) => {
      if (answer.kind !== 'outcome') return;
      loaded = true;
      publish(answer.body.names);
    })
    .finally(() => {
      loading = false;
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureLoaded();
  return () => {
    listeners.delete(listener);
  };
}

/** 登了显示名的作业范围。读回之前是空名单。 */
export function useWorkScopeNames(): readonly WorkScopeNameRecord[] {
  return useSyncExternalStore(subscribe, () => names, () => []);
}

/** 场外作业范围的引用 → 显示名。别的种类不进这张表，免得和网点名称抢同一个编码。 */
export function offsiteNamesOf(rows: readonly WorkScopeNameRecord[]): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === 'OFFSITE') index.set(row.reference, row.name);
  }
  return index;
}
