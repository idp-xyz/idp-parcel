import { placeLabel } from '../network/place-names';
import { useNodeNames } from '../network/use-place-names';
import { useNameDirectory } from '../party/RefLink';
import type { DutyNames } from './shipment-tasks';

/** 要办的事里出现的公司与网点叫什么；认不出的照写编码。 */
export function useDutyNames(): DutyNames {
  const nodes = useNodeNames();
  const { parties, legalEntities } = useNameDirectory();
  return { party: (code) => legalEntities.get(code) ?? parties.get(code) ?? code, place: (code) => placeLabel(nodes, code) };
}
