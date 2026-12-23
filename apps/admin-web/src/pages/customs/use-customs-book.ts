// 「清关设置」要读的：清关九册整本，和网络那几册（哪几国有线路跨境、有哪些网点）。清关九册读不到整页不出；网络读不到时说不准哪几侧
// 用得着，照登过的摆。
import { useEffect, useMemo, useRef, useState } from 'react';
import { loaderKey } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { everyNetworkVersion, networkAnswersDomain } from '../network/use-network-book';
import { useKept } from '../party/use-party-network';
import { enabledCodesFromAnswer } from '../reference-data/enabled-codes';
import { listCountryEnablements } from '../reference-data/api';
import { useRefdataNames } from '../use-refdata-names';
import { listComplianceRules, listGateConditions, listGateRules, listJurisdictionCoverages, listPortsPaths, registryConditions } from './api';
import { customsBookOf, type CustomsBook, type CustomsRecords } from './customs-book';
import { everyPage } from './every-page';

export const customsAnswersDomain = 'customs';
const whole = { pageSize: 200 };

async function everyCustomsSetup(): Promise<ApiResult<CustomsRecords>> {
  const answers = await Promise.all([
    everyPage((after) => listPortsPaths(registryConditions('candidate-port', whole), after), (body) => body.ports),
    everyPage((after) => listPortsPaths(registryConditions('declaration-path', whole), after), (body) => body.paths),
    everyPage((after) => listPortsPaths(registryConditions('node-zone', whole), after), (body) => body.zones),
    everyPage((after) => listComplianceRules(registryConditions('case-requirement', whole), after), (body) => body.rules),
    everyPage((after) => listComplianceRules(registryConditions('interpretation', whole), after), (body) => body.rules),
    everyPage((after) => listGateConditions(whole, after), (body) => body.gates),
    everyPage((after) => listGateRules(registryConditions('duty-payment', whole), after), (body) => body.rules),
    everyPage((after) => listGateRules(registryConditions('weight-discrepancy', whole), after), (body) => body.rules),
    listJurisdictionCoverages(),
  ] as const);
  const [ports, paths, zones, rules, readings, gates, duty, weight, coverages] = answers;
  // 只在补规则时用得着，读不到不挡整页。
  const payers = await everyPage((after) => listGateRules(registryConditions('payer-requirement', whole), after), (body) => body.rules);
  for (const answer of answers) if (answer.kind !== 'outcome') return answer;
  const rowsOf = <Row>(answer: ApiResult<Row[]>): Row[] => (answer.kind === 'outcome' ? answer.body : []);
  return {
    kind: 'outcome',
    status: 200,
    body: { ports: rowsOf(ports), paths: rowsOf(paths), zones: rowsOf(zones), rules: rowsOf(rules), readings: rowsOf(readings), gates: rowsOf(gates), duty: rowsOf(duty), weight: rowsOf(weight), coverages: coverages.kind === 'outcome' ? coverages.body.coverages : [], payers: payers.kind === 'outcome' ? payers.body : undefined },
  };
}

export function useCustomsBook() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const customs = useKept(everyCustomsSetup, { key: loaderKey(customsAnswersDomain, everyCustomsSetup) });
  const network = useKept(everyNetworkVersion, { key: loaderKey(networkAnswersDomain, everyNetworkVersion) });
  const enabled = useKept(listCountryEnablements);
  const names = useRefdataNames();
  const own = [customs, network, enabled];
  const settled = own.every((q) => q.answer !== null) && names.countries.size > 0;
  const reading = own.some((q) => q.query.fetching);
  const last = useRef<CustomsBook | null>(null);
  const book = useMemo(() => {
    if (!customs.body || !settled) return null;
    if (reading && last.current) return last.current;
    const sources = network.body && { lines: network.body.line, connections: network.body.connection, nodes: network.body.node, areas: network.body['service-area'] };
    return customsBookOf(customs.body, sources, new Set(names.countries.keys()), Date.now());
  }, [customs.body, network.body, names.countries, settled, reading, now]);
  last.current = book;
  const missed = (answer: ApiResult<unknown> | null) => answer !== null && answer.kind !== 'outcome' && answer.kind !== 'notGranted';
  return {
    book,
    now,
    /** 启用着的国家；没读到是 null。 */
    enabled: useMemo(() => (enabled.answer?.kind === 'outcome' ? enabledCodesFromAnswer(enabled.answer) : null), [enabled.answer]),
    blocked: customs.answer && customs.answer.kind !== 'outcome' ? customs.answer : null,
    stale: own.some((q) => q.stale),
    /** 网络没读到：哪几侧有线路过、有哪些网点说不准。 */
    blind: network.answer !== null && !network.body,
    refreshing: reading,
    failed: own.map((q) => q.query.answer).find((a) => missed(a)) ?? null,
    refresh: () => {
      for (const q of own) q.query.retry();
      setNow(Date.now());
    },
  };
}
export type CustomsData = ReturnType<typeof useCustomsBook>;
