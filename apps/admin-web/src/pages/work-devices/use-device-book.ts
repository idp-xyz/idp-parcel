// 设备清单，连同三类地点的名册。清单是主；名册没读到只是写不出名称、说不准地点对不对得上，不挡页面。
import { useMemo } from 'react';
import { loaderKey } from '../../query/answers';
import { WAREHOUSE_NOT_ENABLED_CODE } from '../../shell/warehouse-switch';
import { everyPage } from '../customs/every-page';
import { listNetworkCatalog, networkCatalogConditions } from '../network/api';
import { listWorkScopeNames } from '../operator-access/api';
import { offsiteNamesOf } from '../operator-access/use-work-scope-names';
import { useKept } from '../party/use-party-network';
import { stageDataOf, useClock, useSteady } from '../visibility/use-rule-books';
import { listWarehouseCatalogue } from '../warehouse/api';
import { listWorkDevices } from './api';
import { deviceBook, placeKinds, type DeviceBook, type PlaceKind } from './device-list';

const readDevices = () => everyPage((after) => listWorkDevices({ pageSize: 200 }, after), (body) => body.devices);
const readNodes = () => everyPage((after) => listNetworkCatalog({ ...networkCatalogConditions('node'), pageSize: 200 }, after), (body) => body.versions);
const readWarehouses = () => everyPage((after) => listWarehouseCatalogue({ selectors: { family: 'warehouse' }, pageSize: 200 }, after), (body) => body.warehouses ?? []);

export function useDeviceBook() {
  const devices = useKept(readDevices, { key: loaderKey('work-devices', readDevices) });
  const nodes = useKept(readNodes, { key: loaderKey('network', readNodes) });
  const warehouses = useKept(readWarehouses, { key: loaderKey('warehouse', readWarehouses) });
  const names = useKept(listWorkScopeNames, { key: loaderKey('operator-access', listWorkScopeNames) });
  const [now, tick] = useClock(devices.body);
  const off = warehouses.answer?.kind === 'callerProblem' && warehouses.answer.code === WAREHOUSE_NOT_ENABLED_CODE;
  const data = stageDataOf([devices], [nodes, ...(off ? [] : [warehouses]), names], tick);
  const read = useMemo((): DeviceBook | null => (devices.body && data.ready ? deviceBook(devices.body, { nodes: nodes.body, warehouses: off ? [] : warehouses.body, offsites: offsiteNamesOf(names.body?.names ?? []) }, now) : null), [devices.body, data.ready, nodes.body, off, warehouses.body, names.body, now]);
  const book = useSteady(read, data.refreshing);
  /** 没启用仓配的不给选仓库；没读到的照样给，编号自己填。 */
  const kinds: readonly PlaceKind[] = off || warehouses.body?.length === 0 ? placeKinds.filter((kind) => kind !== 'WAREHOUSE') : placeKinds;
  /** 哪几类地点的名册没读到。读到了、只是一个都没登过的，不算。 */
  const unread: readonly string[] = [...(nodes.body ? [] : ['NODE']), ...(off || warehouses.body ? [] : ['WAREHOUSE'])];
  return { data, book, kinds, unread };
}
