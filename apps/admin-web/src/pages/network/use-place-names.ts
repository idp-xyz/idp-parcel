import { useMemo } from 'react';
import { useLookup } from '../../query/answers';
import { listPortsPaths, registryConditions } from '../customs/api';
import { everyPage } from '../customs/every-page';
import { listNetworkCatalog, networkCatalogConditions } from './api';
import { placeNameIndexOf, type NamedVersion, type PlaceNameIndex } from './place-names';

const emptyIndex: PlaceNameIndex = new Map();

async function loadNodeVersions(): Promise<NamedVersion[] | null> {
  const versions: NamedVersion[] = [];
  let after: string | null = null;
  do {
    const answer = await listNetworkCatalog(networkCatalogConditions('node'), after);
    if (answer.kind !== 'outcome') return null;
    for (const record of answer.body.versions) {
      if (record.code) versions.push({ code: record.code, displayName: record.displayName, from: record.effectiveFrom, to: record.effectiveTo });
    }
    after = answer.body.page.next;
  } while (after !== null);
  return versions;
}

async function loadPortVersions(): Promise<NamedVersion[] | null> {
  const answer = await everyPage((after) => listPortsPaths(registryConditions('candidate-port'), after), (body) => body.ports);
  if (answer.kind !== 'outcome') return null;
  return answer.body.map((record) => ({ code: record.port, displayName: record.displayName, from: record.appliesFrom, to: record.appliesUntil }));
}

export function usePlaceNames(): PlaceNameIndex {
  const nodes = useLookup(['network', 'node-versions'], loadNodeVersions);
  const ports = useLookup(['customs', 'port-versions'], loadPortVersions);
  return useMemo(() => !nodes && !ports ? emptyIndex
    : placeNameIndexOf([...(nodes ?? []), ...(ports ?? [])], new Date()), [nodes, ports]);
}
