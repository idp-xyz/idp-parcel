import { useEffect, useMemo, useState } from 'react';
import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { listNetworkCatalog, networkCatalogConditions, type NetworkVersionRecord } from '../network/api';
import { codeChoicesOf } from '../network/registration-forms';
import { listCountryEnablements, listUnits } from '../reference-data/api';
import { useRefdataNames } from '../use-refdata-names';
import { listGateConditions, listPortsPaths, registryConditions, type CandidatePortRecord, type GateConditionCatalogueRecord } from './api';
import { everyPage } from './every-page';
import type { CustomsFormChoices } from './registration-forms';

// 清关各登记表单挑选框的候选：启用着的国家、已登的口岸、网络目录的网点、重量单位、放行检查项目里的监管程序，都读已有的读口。
// 每次挂载读一次；读不回的那一样是空表，格照样能手填——候选只是省得人去别的页抄编码，不是准入。

interface Loaded {
  enabledCountries: string[];
  ports: CandidatePortRecord[];
  nodes: NetworkVersionRecord[];
  weightUnits: GuidedSelectOption[];
  gates: GateConditionCatalogueRecord[];
}

const nothingLoaded: Loaded = { enabledCountries: [], ports: [], nodes: [], weightUnits: [], gates: [] };

async function enabledCountries(): Promise<string[]> {
  const answer = await listCountryEnablements();
  return answer.kind === 'outcome' ? answer.body.enablements.filter((row) => row.standing === 'ENABLED').map((row) => row.code) : [];
}

async function ports(): Promise<CandidatePortRecord[]> {
  const answer = await everyPage((after) => listPortsPaths(registryConditions('candidate-port'), after), (body) => body.ports);
  return answer.kind === 'outcome' ? answer.body : [];
}

async function nodes(): Promise<NetworkVersionRecord[]> {
  const answer = await everyPage((after) => listNetworkCatalog(networkCatalogConditions('node'), after), (body) => body.versions);
  return answer.kind === 'outcome' ? answer.body : [];
}

async function weightUnits(): Promise<GuidedSelectOption[]> {
  const answer = await listUnits();
  return answer.kind === 'outcome'
    ? answer.body.units.filter((unit) => unit.category === 'WEIGHT').map((unit) => ({ value: unit.code, label: unit.nameZh }))
    : [];
}

async function gates(): Promise<GateConditionCatalogueRecord[]> {
  const answer = await everyPage((after) => listGateConditions({}, after), (body) => body.gates);
  return answer.kind === 'outcome' ? answer.body : [];
}

/** 同一编码只留一项：口岸各版取最后一版的显示名称。 */
function distinct(entries: readonly GuidedSelectOption[]): GuidedSelectOption[] {
  const seen = new Map<string, GuidedSelectOption>();
  for (const entry of entries) seen.set(entry.value, entry);
  return [...seen.values()];
}

/** 清关登记表单的挑选候选。 */
export function useCustomsFormChoices(): CustomsFormChoices {
  const [loaded, setLoaded] = useState<Loaded>(nothingLoaded);
  const refdata = useRefdataNames();
  useEffect(() => {
    let cancelled = false;
    void Promise.all([enabledCountries(), ports(), nodes(), weightUnits(), gates()]).then(
      ([enabled, portRecords, nodeRecords, units, gateRecords]) => {
        if (!cancelled) setLoaded({ enabledCountries: enabled, ports: portRecords, nodes: nodeRecords, weightUnits: units, gates: gateRecords });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return useMemo(
    () => ({
      countries: loaded.enabledCountries.map((code) => ({ value: code, label: refdata.countries.get(code) ?? code })),
      ports: distinct(loaded.ports.map((port) => ({ value: port.port, label: port.displayName ?? port.port }))),
      nodes: codeChoicesOf(loaded.nodes, (record) => record.displayName ?? record.code ?? ''),
      weightUnits: loaded.weightUnits,
      boundaries: distinct(loaded.gates.map((gate) => ({ value: gate.boundary, label: gate.boundary }))),
    }),
    [loaded, refdata],
  );
}
