import { useEffect, useMemo, useState } from 'react';
import { everyPage } from '../customs/every-page';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from './catalogue-api';
import { claimKindOptions } from './claim-terms';
import type { VisibilityFormChoices } from './registration-forms';
import { useClaimTerms } from './use-claim-terms';

// 追踪与索赔各登记表单挑选框的候选：客户读客户账户，通知时限要对应的那几版「对客户显示」规则读那本册（走到末页）。
// 读不回的那一样是空表，格照样能手填。

async function disclosureVersions(): Promise<string[]> {
  const answer = await everyPage(
    (after) => listVisibilityCatalogues(visibilityCatalogueConditions('DISCLOSURE_POLICY'), after),
    (body) => body.catalogues,
  );
  return answer.kind === 'outcome' ? answer.body.map((catalogue) => catalogue.version) : [];
}

/** 追踪与索赔登记表单的挑选候选。 */
export function useVisibilityFormChoices(): VisibilityFormChoices {
  const customers = useCustomerNames();
  const { terms, loading, unread } = useClaimTerms();
  const [versions, setVersions] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    void disclosureVersions().then((loaded) => {
      if (!cancelled) setVersions(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return useMemo(
    () => ({
      customers: [...customers.entries()].map(([value, label]) => ({ value, label })),
      disclosurePolicies: versions.map((version) => ({ value: version, label: version })),
      claimKinds: loading || unread ? [] : claimKindOptions(terms),
    }),
    [customers, versions, terms, loading, unread],
  );
}
