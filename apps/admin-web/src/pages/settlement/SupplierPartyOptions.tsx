import { useEffect, useState } from 'react';
import { everyPage } from '../customs/every-page';
import { listPartyRelationships, type BusinessPartyRecord } from '../party/api';
import { supplierIdsOf, supplierPartyGroups } from './supplier-parties';

/** 登记供应商账单与登记一笔成本共用的「供应商」候选，放在 select 里。 */
export function SupplierPartyOptions({ parties }: { parties: readonly BusinessPartyRecord[] }) {
  const [suppliers, setSuppliers] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void everyPage((after) => listPartyRelationships({ pageSize: 200 }, after), (body) => body.relationships).then((answer) => {
      if (!cancelled && answer.kind === 'outcome') setSuppliers(supplierIdsOf(answer.body));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return supplierPartyGroups(parties, suppliers).map((group) => (
    <optgroup key={group.label} label={group.label}>
      {group.parties.map((party) => (
        <option key={party.partyId} value={party.partyId}>
          {party.partyName}（{party.partyId}）
        </option>
      ))}
    </optgroup>
  ));
}
