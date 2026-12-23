import { useMemo } from 'react';
import { planRefs } from '../party/agreement-terms';
import { pinnedVersionOf } from '../party/purchase-plan-pin';
import { useKept } from '../party/use-party-network';
import { everySupplierAgreement } from '../party/whole-register';

/** 采购价卡是哪几家供应商的：照供应商协议上约定的价卡认，到期了的协议也算，旧账还要认得出人。协议没读到、没约定的答空。 */
export function useCardSuppliers(): (planId: string) => string[] {
  const { body } = useKept(everySupplierAgreement);
  const suppliers = useMemo(() => {
    const found = new Map<string, Set<string>>();
    for (const agreement of body ?? []) {
      if (!agreement.supplier) continue;
      for (const reference of planRefs(agreement)) {
        const plan = pinnedVersionOf(reference)?.planId ?? reference;
        found.set(plan, (found.get(plan) ?? new Set()).add(agreement.supplier));
      }
    }
    return found;
  }, [body]);
  return (planId) => [...(suppliers.get(planId) ?? [])];
}
