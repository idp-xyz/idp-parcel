import { useEffect, useSyncExternalStore } from 'react';
import { listCountries, listSubdivisions, type CountryRecord, type SubdivisionRecord } from './reference-data/api';

// 录地址的表单要用的国家 / 地区作业属性：邮编格式、省州目录、电话区号。国家整表一个标签页读一次，省州按国家各读一次，
// 全站共用（与 use-refdata-names 同一做法：模块级缓存）。读不到不缓存，下次再问；读不到时表单照常能填——这些只是提醒。

let countries: ReadonlyMap<string, CountryRecord> | null = null;
let countriesLoading = false;
const subdivisionsByCountry = new Map<string, readonly SubdivisionRecord[]>();
const subdivisionsLoading = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function publish(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function ensureCountries(): void {
  if (countries !== null || countriesLoading) return;
  countriesLoading = true;
  void listCountries()
    .then((answer) => {
      if (answer.kind !== 'outcome') return;
      countries = new Map(answer.body.countries.map((row) => [row.code, row]));
      publish();
    })
    .catch(() => undefined)
    .finally(() => {
      countriesLoading = false;
    });
}

function ensureSubdivisions(code: string): void {
  if (subdivisionsByCountry.has(code) || subdivisionsLoading.has(code)) return;
  subdivisionsLoading.add(code);
  void listSubdivisions(code)
    .then((answer) => {
      if (answer.kind !== 'outcome') return;
      subdivisionsByCountry.set(code, answer.body.subdivisions);
      publish();
    })
    .catch(() => undefined)
    .finally(() => {
      subdivisionsLoading.delete(code);
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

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
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  const code = countryCode.trim().toUpperCase();
  const country = countries?.get(code);
  const wantsSubdivisions = country !== undefined && country.subdivisionCount > 0;
  useEffect(() => {
    ensureCountries();
    if (wantsSubdivisions) ensureSubdivisions(code);
  }, [code, wantsSubdivisions]);
  return { loaded: countries !== null, country, subdivisions: subdivisionsByCountry.get(code) ?? noSubdivisions };
}
