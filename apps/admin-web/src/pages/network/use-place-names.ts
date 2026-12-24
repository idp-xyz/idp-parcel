import { useMemo } from 'react';
import { useLookup } from '../../query/answers';
import { listPortsPaths, registryConditions } from '../customs/api';
import { everyPage } from '../customs/every-page';
import { listNetworkCatalog, networkCatalogConditions } from './api';
import { connectionEndsIndexOf, lineVersionLabel, placeLabel, placeNameIndexOf, type ConnectionEndsIndex, type LineVersion, type NamedVersion, type PlaceNameIndex } from './place-names';
import type { RouteNames } from './route-standing';

const emptyIndex: PlaceNameIndex = new Map();
const emptyEnds: ConnectionEndsIndex = new Map();

type ConnectionVersion = { code: string; from?: string; to?: string; fromNode?: string; toNode?: string };

async function loadConnectionVersions(): Promise<ConnectionVersion[] | null> {
  const versions: ConnectionVersion[] = [];
  let after: string | null = null;
  do {
    const answer = await listNetworkCatalog(networkCatalogConditions('connection'), after);
    if (answer.kind !== 'outcome') return null;
    for (const record of answer.body.versions) {
      if (record.code) versions.push({ code: record.code, from: record.effectiveFrom, to: record.effectiveTo, fromNode: record.fromNode, toNode: record.toNode });
    }
    after = answer.body.page.next;
  } while (after !== null);
  return versions;
}

/** 运输连接两端的索引（此刻生效那一版）；读不回是空索引，页面照旧显编码。 */
export function useConnectionEnds(): ConnectionEndsIndex {
  const versions = useLookup(['network', 'connection-versions'], loadConnectionVersions);
  return useMemo(() => (versions ? connectionEndsIndexOf(versions, new Date()) : emptyEnds), [versions]);
}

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

/** 只要网点的名称，给别的页面填网点编码时作提示。 */
export function useNodeNames(): PlaceNameIndex {
  const nodes = useLookup(['network', 'node-versions'], loadNodeVersions);
  return useMemo(() => (nodes ? placeNameIndexOf(nodes, new Date()) : emptyIndex), [nodes]);
}

export function usePlaceNames(): PlaceNameIndex {
  const nodes = useLookup(['network', 'node-versions'], loadNodeVersions);
  const ports = useLookup(['customs', 'port-versions'], loadPortVersions);
  return useMemo(() => !nodes && !ports ? emptyIndex
    : placeNameIndexOf([...(nodes ?? []), ...(ports ?? [])], new Date()), [nodes, ports]);
}

const noLines: readonly LineVersion[] = [];
async function loadLineVersions(): Promise<LineVersion[] | null> {
  const answer = await everyPage((after) => listNetworkCatalog(networkCatalogConditions('line', { pageSize: 200 }), after), (body) => body.versions);
  if (answer.kind !== 'outcome') return null;
  return answer.body.flatMap(({ code, version, segments = [], soleNode }) => (code ? [{ code, version, segments, soleNode }] : []));
}

/** 路线上的网点与线路怎么叫；没读回来的显编码。 */
export function useRouteNames(): RouteNames {
  const places = usePlaceNames();
  const ends = useConnectionEnds();
  const lines = useLookup(['network', 'line-versions'], loadLineVersions) ?? noLines;
  return useMemo(() => ({ place: (code) => placeLabel(places, code), line: (reference) => lineVersionLabel(places, ends, lines, reference) }), [places, ends, lines]);
}
