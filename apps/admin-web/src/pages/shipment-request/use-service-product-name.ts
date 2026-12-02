import { useEffect, useState } from 'react';
import { listServiceProducts, type ServiceProductRecord } from '../party/api';

// 服务产品给人看的名称（商业规则里登记的显示名）。按产品标识问一次、一个标签页里记住；读不到不记，下次再问。
// 名称只帮人认：没登记或读不到就缺席，屏上照旧只有标识，不从标识翻译。

const known = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

/** 检索是包含匹配，只认标识逐字相同的那几版；几版里取登了名称的一版。 */
export function serviceProductNameOf(records: readonly ServiceProductRecord[], productId: string): string | null {
  for (const record of records) {
    if (record.objectId === productId && record.displayName) return record.displayName;
  }
  return null;
}

function nameFor(productId: string): Promise<string | null> {
  const running = pending.get(productId);
  if (running) return running;
  const asked = listServiceProducts({ q: productId, pageSize: 50 })
    .then((answer) => {
      if (answer.kind !== 'outcome') return null;
      const name = serviceProductNameOf(answer.body.products, productId);
      known.set(productId, name);
      return name;
    })
    .finally(() => {
      pending.delete(productId);
    });
  pending.set(productId, asked);
  return asked;
}

/** 这个服务产品登记的显示名；没登记、读不到或还在读，答 undefined。 */
export function useServiceProductName(productId: string | undefined): string | undefined {
  const [name, setName] = useState<string | null>(productId ? (known.get(productId) ?? null) : null);
  useEffect(() => {
    let cancelled = false;
    if (!productId) {
      setName(null);
      return;
    }
    setName(known.get(productId) ?? null);
    if (!known.has(productId)) {
      void nameFor(productId).then((found) => {
        if (!cancelled) setName(found);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [productId]);
  return name ?? undefined;
}
