import { useSyncExternalStore } from 'react';
import { exchangeMasterData } from '../catalogue-api';
import {
  emptyFeeItemNames,
  feeItemNamesFromAnswer,
  setCurrentFeeItemNames,
  type FeeItemListResponseBody,
  type FeeItemNames,
} from './fee-item-names';

// 费用项目名称的取数与订阅：目录一户几十项，一个标签页里读一次、全站共用（与 use-refdata-names 同一做法）。读不回不缓存，
// 下次挂载再问；在结算参数页登了名称之后由那一页叫 refreshFeeItemNames 重读，别的页随之重绘。

let snapshot: FeeItemNames = emptyFeeItemNames;
let loading = false;
let loaded = false;
const listeners = new Set<() => void>();

function publish(next: FeeItemNames): void {
  snapshot = next;
  setCurrentFeeItemNames(next);
  for (const listener of listeners) listener();
}

function load(): void {
  loading = true;
  void exchangeMasterData<FeeItemListResponseBody>('/settlement-fee-items')
    .then((answer) => {
      const names = feeItemNamesFromAnswer(answer);
      if (names !== null) {
        loaded = true;
        publish(names);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      loading = false;
    });
}

function ensureLoaded(): void {
  if (loaded || loading) return;
  load();
}

/** 目录刚登过一笔：不管读没读过都再读一次。 */
export function refreshFeeItemNames(): void {
  if (loading) return;
  load();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureLoaded();
  return () => {
    listeners.delete(listener);
  };
}

/** 费用项目名表。读回之前与读不到时是空表；配合 feeItemLabel 使用，调用它是为了名表读回时重绘。 */
export function useFeeItemNames(): FeeItemNames {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => emptyFeeItemNames,
  );
}
