import { useAnswer } from '../query/answers';
import { useCatalogue } from './reference-data/use-catalogue';
import { listCountries, listSubdivisions, type CountryRecord, type SubdivisionRecord } from './reference-data/api';

const noSubdivisions: readonly SubdivisionRecord[] = [];

export interface AddressRules {
  /** 国家整表读回了没有；没读回时「目录里没有这个码」说不得。 */
  loaded: boolean;
  country: CountryRecord | undefined;
  /** 这个国家 / 地区的省州；目录没收、还没读回或读不到都是空表。 */
  subdivisions: readonly SubdivisionRecord[];
}

/** 表单上那一格国家 / 地区码（大小写与首尾空白不论）对应的作业属性。 */
export function useAddressRules(countryCode: string): AddressRules {
  const code = countryCode.trim().toUpperCase();
  const { answer } = useCatalogue(listCountries);
  const country = answer?.kind === 'outcome' ? answer.body.countries.find(row => row.code === code) : undefined;
  const divisions = useSubdivisions(code, (country?.subdivisionCount ?? 0) > 0);
  return {
    loaded: answer?.kind === 'outcome', country,
    subdivisions: divisions?.kind === 'outcome' ? divisions.body.subdivisions : noSubdivisions,
  };
}

export function useSubdivisions(code: string, enabled: boolean) {
  const { answer } = useAnswer(['reference-data', 'subdivisions', code], () => listSubdivisions(code), { enabled });
  return enabled ? answer : null;
}
