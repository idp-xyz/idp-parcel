import { useEffect, useMemo, useState } from 'react';
import { everyPage } from '../customs/every-page';
import { listCustomerContracts } from '../party/api';
import { versionInUse } from '../party/version-in-use';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from './catalogue-api';
import { claimKindOptions } from './claim-terms';
import type { ContractChoice, VisibilityFormChoices } from './registration-forms';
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

/** 此刻在用的客户合同；读不回答 null，表单的合同一格退回手填。 */
async function contractsInUse(): Promise<ContractChoice[] | null> {
  const now = new Date();
  const answer = await everyPage(
    (after) => listCustomerContracts({ pageSize: 200, filters: { status: ['EFFECTIVE'] } }, after),
    (body) => body.contracts,
  );
  if (answer.kind !== 'outcome') return null;
  return answer.body
    .filter((contract) => versionInUse(contract, now))
    .map((contract) => ({
      value: contract.objectId,
      label: contract.customerAccountId ? `${contract.objectId}（${contract.customerAccountId}）` : contract.objectId,
      ...(contract.customerAccountId ? { customer: contract.customerAccountId } : {}),
    }));
}

/** 追踪与索赔登记表单的挑选候选。 */
export function useVisibilityFormChoices(): VisibilityFormChoices {
  const customers = useCustomerNames();
  const { terms, loading, unread } = useClaimTerms();
  const [versions, setVersions] = useState<string[]>([]);
  const [contracts, setContracts] = useState<ContractChoice[]>([]);
  useEffect(() => {
    let cancelled = false;
    void disclosureVersions().then((loaded) => {
      if (!cancelled) setVersions(loaded);
    });
    void contractsInUse().then((loaded) => {
      if (!cancelled && loaded !== null) setContracts(loaded);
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
      contracts,
    }),
    [customers, versions, terms, loading, unread, contracts],
  );
}
