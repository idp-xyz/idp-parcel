import { useEffect, useState } from 'react';
import { listCountryEnablements } from '../reference-data/api';
import { enabledCodesFromAnswer } from '../reference-data/enabled-codes';
import { listBusinessParties, listGroupLegalEntities, listRegistrationNumberTypes } from './api';
import { effectivePartyIdOf, type LegalEntityDraft } from './legal-entity-form';
import { collectPages, readThroughPages, matchesNumber, type IntakeFacts } from './legal-entity-intake';

export function readCompanies() {
  return collectPages(
    (after) => listGroupLegalEntities({ pageSize: 200 }, after),
    (body) => body.entities,
  );
}

export async function readCompanyById(id: string) {
  const { answer } = await readThroughPages(
    (after) => listGroupLegalEntities({ q: id, pageSize: 200 }, after),
    (body) => body.entities,
    (row) => row.legalEntityId === id,
  );
  return answer;
}

export async function readCountries() {
  return enabledCodesFromAnswer(await listCountryEnablements());
}

export function readTypes(country: string) {
  return country
    ? collectPages(
        (after) => listRegistrationNumberTypes({ filters: { countryCode: [country] }, pageSize: 200 }, after),
        (body) => body.registrationNumberTypes,
      )
    : Promise.resolve([]);
}

export function readParties(q: string) {
  return q
    ? collectPages(
        (after) => listBusinessParties({ q, pageSize: 200 }, after),
        (body) => body.parties,
      )
    : Promise.resolve([]);
}

// 检索候选只展示一页。选中或手填的编码另走精确核对，不能用这一页判重。
export async function partySuggestions(q: string) {
  const result = await listBusinessParties({ q, pageSize: 50 });
  return result.kind === 'outcome' ? result.body : null;
}

export async function freshFacts(draft: LegalEntityDraft): Promise<IntakeFacts | null> {
  const id = effectivePartyIdOf(draft);
  const [entities, parties, countries, types, ...matches] = await Promise.all([
    readCompanies(),
    readParties(id),
    readCountries(),
    readTypes(draft.registrationCountry),
    ...draft.lifetimeNumbers.map((row) => readParties(row.number.trim())),
  ] as const);
  if (!entities || !parties || !countries || !types || matches.some((rows) => !rows)) return null;
  const holder = matches.flatMap((rows) => rows ?? []).find((row) => matchesNumber(row, draft));
  return { entities, countries, types, party: parties.find((row) => row.partyId === id), numberHolder: holder?.partyId };
}

// 依赖项发生变化时立即撤下旧结果，防止慢响应把上一个国家的类型带回表单。
export function useIntakeRead<T>(read: (key: string) => Promise<T | null>, key: string, refresh: number, delay = 0, enabled = true) {
  const [result, setResult] = useState<{ key: string; refresh: number; value: T | null }>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void read(key)
        .catch(() => null)
        .then((value) => {
          if (current) setResult({ key, refresh, value });
        });
    }, delay);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [key, read, refresh, delay, enabled]);
  return result?.key === key && result.refresh === refresh ? result.value : undefined;
}
