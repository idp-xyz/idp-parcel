import { useMemo } from 'react';
import { usePlaceNames } from '../network/use-place-names';
import { offsiteNamesOf, useWorkScopeNames } from '../operator-access/use-work-scope-names';
import type { PickerOption } from '../party/PublicationFormFields';
import { useNameDirectory } from '../party/RefLink';
import { handoverPartyLabel } from '../shipment-request/shipment-journey';
import { nodeSide, partySide } from './transport-draft';
import { useNodeOpsNames, type NodeOpsNames } from './use-node-ops-names';

export interface TransportNames extends NodeOpsNames {
  /** 交接的一方：网点、场外揽收的班组、往来单位，或者本公司的一个主体。 */
  who: (id: string) => string;
  places: ReadonlyMap<string, string>;
  /** 往来单位编号 → 名称。 */
  parties: ReadonlyMap<string, string>;
  /** 能去运、去派的：往来单位，和本公司自己的主体。 */
  carriers: readonly PickerOption[];
  /** 交接单上的一方：网点、往来单位、本公司的主体、场外揽收的班组。 */
  sides: readonly PickerOption[];
}
/** 名称当选项；同名的几个带上编号才分得开。 */
function optionsOf(names: ReadonlyMap<string, string>, group = ''): PickerOption[] {
  const seen = new Map<string, number>();
  for (const name of names.values()) seen.set(name, (seen.get(name) ?? 0) + 1);
  return [...names].map(([value, name]) => ({ value, label: `${group}${name}${name !== value && (seen.get(name) ?? 0) > 1 ? `（${value}）` : ''}` })).sort((a, b) => a.label.localeCompare(b.label, 'zh'));
}
export function useTransportNames(): TransportNames {
  const names = useNodeOpsNames();
  const places = usePlaceNames();
  const scopes = useWorkScopeNames();
  const { parties, legalEntities } = useNameDirectory();
  return useMemo(() => {
    const offsites = offsiteNamesOf(scopes);
    const carriers = [...optionsOf(parties), ...optionsOf(legalEntities, '本公司 ')];
    return {
      ...names,
      places,
      parties,
      carriers,
      sides: [
        ...optionsOf(places, '网点 ').map(({ value, label }) => ({ value: nodeSide(value), label })),
        ...[...carriers, ...optionsOf(offsites, '揽收 ')].map(({ value, label }) => ({ value: partySide(value), label })),
      ],
      who: (id) => legalEntities.get(id) ?? handoverPartyLabel(id, places, offsites, parties),
    };
  }, [names, places, parties, legalEntities, scopes]);
}
