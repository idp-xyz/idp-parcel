import { useMemo } from 'react';
import { useLookup } from '../../query/answers';
import { placeLabel } from '../network/place-names';
import { usePlaceNames } from '../network/use-place-names';
import { listBusinessParties } from '../party/api';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { listHandlingUnits, type HandlingUnit } from './handling-units';

export interface NodeOpsNames {
  place: (code: string | undefined) => string;
  customer: (account: string) => string;
}
export function useNodeOpsNames(): NodeOpsNames {
  const places = usePlaceNames();
  const customers = useCustomerNames();
  return useMemo(() => ({ place: (code) => placeLabel(places, code), customer: (account) => customers.get(account) ?? account }), [places, customers]);
}

async function loadPartyNames(): Promise<ReadonlyMap<string, string> | null> {
  const answer = await listBusinessParties();
  return answer.kind === 'outcome' ? new Map(answer.body.parties.map((party) => [party.partyId, party.partyName])) : null;
}
const noNames: ReadonlyMap<string, string> = new Map();
/** 往来单位的名称；读不回显编码。 */
export const usePartyNames = (): ReadonlyMap<string, string> => useLookup(['party', 'node-ops-party-names'], loadPartyNames) ?? noNames;

/** 别的册只记内部标签的，照标签认回那件货：一次最多认这么多件，够一页用。 */
const mostTags = 200;
export function useUnitsByTag(tags: readonly string[]): ReadonlyMap<string, HandlingUnit> {
  const wanted = [...new Set(tags)].sort().slice(0, mostTags);
  const found = useLookup(['operations', 'units-by-tag', wanted.join('\n')], async () => {
    if (!wanted.length) return new Map<string, HandlingUnit>();
    const answer = await listHandlingUnits({ filters: { unit: wanted }, pageSize: mostTags });
    return answer.kind === 'outcome' ? new Map(answer.body.units.map((unit) => [unit.unit, unit])) : null;
  });
  return found ?? noUnits;
}
const noUnits: ReadonlyMap<string, HandlingUnit> = new Map();
