import { commercialPolicyLoaders, listBusinessParties, listCustomerContracts, listGroupLegalEntities, listResolutionKeys } from './api';
import { chargeScopeHint, chargeScopesInUse } from './charge-scopes';
import { businessPartyPickerOptions, legalEntityPickerOptions } from './party-registration-fields';
import { mergedOptions } from './picker-options';
import { useLoaded } from './PublicationFormFields';
import { SuggestedInput } from './reference-inputs';

// 候选来自好几本册的两种格。哪一本没读到就少列几项，格子照样能写。

interface SuggestionFieldProps {
  label: string;
  path: string;
  problems: Record<string, string[]>;
  value: string;
  locked: boolean;
  onChange: (value: string) => void;
}

/** 各处用着的费用范围。 */
export function useChargeScopes() {
  const contracts = useLoaded(listCustomerContracts);
  const controlPolicies = useLoaded(commercialPolicyLoaders.PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY);
  const settlementPolicies = useLoaded(commercialPolicyLoaders.SETTLEMENT_POLICY);
  const resolutionKeys = useLoaded(listResolutionKeys);
  return chargeScopesInUse({
    contracts: contracts?.kind === 'outcome' ? contracts.body : undefined,
    controlPolicies: controlPolicies?.kind === 'outcome' ? controlPolicies.body : undefined,
    settlementPolicies: settlementPolicies?.kind === 'outcome' ? settlementPolicies.body : undefined,
    resolutionKeys: resolutionKeys?.kind === 'outcome' ? resolutionKeys.body : undefined,
  });
}
export function ChargeScopeInput(props: SuggestionFieldProps) {
  const options = useChargeScopes();
  return <SuggestedInput {...props} options={options} hint={chargeScopeHint(props.value, options)} />;
}

/** 责任方：本公司的某个主体，或某个往来单位。`hint` 写这一格还能填什么。 */
export function ResponsiblePartyInput({ hint, ...props }: SuggestionFieldProps & { hint: string }) {
  const entities = useLoaded(listGroupLegalEntities);
  const parties = useLoaded(listBusinessParties);
  const options = mergedOptions(
    entities?.kind === 'outcome' ? legalEntityPickerOptions(entities.body) : [],
    parties?.kind === 'outcome' ? businessPartyPickerOptions(parties.body) : [],
  );
  return <SuggestedInput {...props} options={options} hint={hint} />;
}
