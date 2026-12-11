import { useEffect, useMemo, useState } from 'react';
import type { GuidedSelectOption } from '../../components/guided-form/guided-forms';
import { labelFor } from '../../vocabulary/status';
import { everyPage } from '../customs/every-page';
import { listPriceCards, type PriceCardRecord } from '../pricing/api';
import { listServiceProducts, type ServiceProductRecord } from '../party/api';
import { serviceProductFormCodes } from '../party/service-product-form-registration';
import { useRefdataNames } from '../use-refdata-names';
import { listNetworkCatalog, networkCatalogConditions, type NetworkCatalogFamily, type NetworkVersionRecord } from './api';
import { timeZoneLabel } from './network-rows';
import { placeLabel } from './place-names';
import { codeChoicesOf, planChoicesOf, type NetworkFormChoices } from './registration-forms';
import { usePlaceNames } from './use-place-names';

// 登记表单挑选框的候选：网点、运输连接、线路读网络目录各册（走到末页），服务产品读商业目录（走到末页），价卡方案读价卡目录
// 第一页，国家与币种读基础数据目录。
// 每次挂载读一次；读不回的那一样是空表，格照样能手填——候选只是省得人去别的页抄编码，不是准入。

async function familyVersions(family: NetworkCatalogFamily): Promise<NetworkVersionRecord[]> {
  const answer = await everyPage((after) => listNetworkCatalog(networkCatalogConditions(family), after), (body) => body.versions);
  return answer.kind === 'outcome' ? answer.body : [];
}

async function serviceProducts(): Promise<ServiceProductRecord[]> {
  const answer = await everyPage((after) => listServiceProducts({}, after), (body) => body.products ?? []);
  return answer.kind === 'outcome' ? answer.body : [];
}

/** 适用服务可指名的产品：只列网络服务形态的——面单渠道的产品不排路线，指名它的线路不会被任何委托用到。同一产品多版只列一次。 */
function productChoicesOf(products: readonly ServiceProductRecord[]): GuidedSelectOption[] {
  const seen = new Set<string>();
  const out: GuidedSelectOption[] = [];
  for (const product of products) {
    if (product.form !== 'NETWORK_SERVICE' || seen.has(product.objectId)) continue;
    seen.add(product.objectId);
    out.push({ value: product.objectId, label: product.displayName ? `${product.displayName}（${product.objectId}）` : product.objectId });
  }
  return out;
}

async function priceCards(): Promise<PriceCardRecord[]> {
  const answer = await listPriceCards({ pageSize: 200 });
  return answer.kind === 'outcome' ? answer.body.cards : [];
}

interface Loaded {
  nodes: NetworkVersionRecord[];
  connections: NetworkVersionRecord[];
  lines: NetworkVersionRecord[];
  cards: PriceCardRecord[];
  products: ServiceProductRecord[];
}

const nothingLoaded: Loaded = { nodes: [], connections: [], lines: [], cards: [], products: [] };

function timeZoneChoices(): GuidedSelectOption[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  let zones: string[] = [];
  try {
    zones = intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    zones = [];
  }
  return zones.map((zone) => ({ value: zone, label: timeZoneLabel(zone) }));
}

function mapChoices(names: ReadonlyMap<string, string>): GuidedSelectOption[] {
  return [...names.entries()].map(([value, label]) => ({ value, label }));
}

/** 网络目录登记表单的挑选候选。 */
export function useNetworkFormChoices(): NetworkFormChoices {
  const [loaded, setLoaded] = useState<Loaded>(nothingLoaded);
  const places = usePlaceNames();
  const refdata = useRefdataNames();
  useEffect(() => {
    let cancelled = false;
    void Promise.all([familyVersions('node'), familyVersions('connection'), familyVersions('line'), priceCards(), serviceProducts()]).then(
      ([nodes, connections, lines, cards, products]) => {
        if (!cancelled) setLoaded({ nodes, connections, lines, cards, products });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const timeZones = useMemo(timeZoneChoices, []);
  return useMemo(
    () => ({
      nodes: codeChoicesOf(loaded.nodes, (record) => record.displayName ?? placeLabel(places, record.code)),
      connections: codeChoicesOf(
        loaded.connections,
        (record) => `${placeLabel(places, record.fromNode)} → ${placeLabel(places, record.toNode)}`,
      ),
      lines: codeChoicesOf(loaded.lines, (record) => (record.segments ?? []).join(' → ') || placeLabel(places, record.soleNode)),
      buyPlans: planChoicesOf(loaded.cards, 'BUY'),
      internalPlans: planChoicesOf(loaded.cards, 'INTERNAL'),
      timeZones,
      countries: mapChoices(refdata.countries),
      currencies: mapChoices(refdata.currencies),
      servicePurposes: serviceProductFormCodes.map((value) => ({ value, label: labelFor(value) })),
      serviceProducts: productChoicesOf(loaded.products),
    }),
    [loaded, places, refdata, timeZones],
  );
}
