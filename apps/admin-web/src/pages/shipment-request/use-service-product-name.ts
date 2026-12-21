import { useAnswer } from '../../query/answers';
import { listServiceProducts, type ServiceProductRecord } from '../party/api';

export function serviceProductNameOf(records: readonly ServiceProductRecord[], productId: string): string | null {
  for (const record of records) {
    if (record.objectId === productId && record.displayName) return record.displayName;
  }
  return null;
}

export function useServiceProductName(productId: string | undefined): string | undefined {
  const { answer } = useAnswer(
    ['party', 'product-name', productId ?? ''],
    () => listServiceProducts({ q: productId, pageSize: 50 }), { enabled: !!productId },
  );
  return productId && answer?.kind === 'outcome' ? serviceProductNameOf(answer.body.products, productId) ?? undefined : undefined;
}
