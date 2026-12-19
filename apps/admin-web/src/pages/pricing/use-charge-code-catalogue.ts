import { useSyncExternalStore } from 'react';
import { exchangeMasterData } from '../catalogue-api';
import {
  chargeCodeCatalogueFromBody,
  emptyChargeCodeCatalogue,
  setCurrentChargeCodeCatalogue,
  type ChargeCodeCatalogue,
  type ChargeCodeListResponseBody,
} from '../../vocabulary/charge-code-catalogue';

// 计价费用代码目录的取数与订阅：一户几十个码，一个标签页里读一次、全站共用（与 use-fee-item-names 同一做法）。读不回不缓存，
// 下次挂载再问；「账务 → 费用代码」页登了一笔之后由那一页叫 refreshChargeCodeCatalogue 重读，别的页随之重绘。

export const chargeCodeListPath = '/pricing-charge-codes';

let snapshot: ChargeCodeCatalogue = emptyChargeCodeCatalogue;
let loading = false;
const listeners = new Set<() => void>();

function publish(next: ChargeCodeCatalogue): void {
  snapshot = next;
  setCurrentChargeCodeCatalogue(next);
  for (const listener of listeners) listener();
}

function load(): void {
  loading = true;
  void exchangeMasterData<ChargeCodeListResponseBody>(chargeCodeListPath)
    .then((answer) => {
      if (answer.kind === 'outcome') publish(chargeCodeCatalogueFromBody(answer.body));
    })
    .catch(() => undefined)
    .finally(() => {
      loading = false;
    });
}

/** 目录刚登过一笔：不管读没读过都再读一次。 */
export function refreshChargeCodeCatalogue(): void {
  if (loading) return;
  load();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!snapshot.loaded && !loading) load();
  return () => {
    listeners.delete(listener);
  };
}

/** 计价费用代码目录。读回之前与读不到时 loaded 为 false；配合 chargeCodeLabel 使用，调用它也是为了目录读回时重绘。 */
export function useChargeCodeCatalogue(): ChargeCodeCatalogue {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => emptyChargeCodeCatalogue,
  );
}
