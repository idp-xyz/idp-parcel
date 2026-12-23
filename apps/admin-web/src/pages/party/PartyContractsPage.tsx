import { useState } from 'react';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { CustomerContractObjectPage } from './ContractRegister';
import { CustomerWorkspace } from './CustomerWorkspace';
import { versionObjectOf } from './version-object-address';

/** 客户与合同的工作台；`#/party-contracts/<合同编号>/<版本>` 是其中一版合同的整页，在壳层是自己的一张标签。 */
export function PartyContractsPage() {
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  const object = versionObjectOf(hash, 'party-contracts');
  return object ? <CustomerContractObjectPage key={`${object.objectId}@${object.version}`} {...object} /> : <CustomerWorkspace />;
}
