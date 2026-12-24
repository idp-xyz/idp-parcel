// 运单页的地址：哪一队、哪一票，以及并进来的旧页改道到哪。壳层与工作台在入口块里就要用，别的都不引。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const shipmentPage = 'shipment-request-inquiry';

export const shipmentTasks = ['review', 'restricted', 'stalled', 'supplement', 'registration', 'release', 'stop', 'items', 'conflict', 'goods'] as const;
export type ShipmentTask = (typeof shipmentTasks)[number];

const TASK_PARAM = 'task';
export const shipmentTaskHash = (task: ShipmentTask | '' = '', keyword = '') => hashWithQueryValue(hashWithQueryValue(`#/${shipmentPage}`, TASK_PARAM, task), 'q', keyword);
export const shipmentHash = (shipmentRequestId: string) => `#/${shipmentPage}/${encodeURIComponent(shipmentRequestId)}`;

export const intakePage = 'shipment-request';
/** 新建运单：照哪一票再录一张，或者一开就是送平台仓的。 */
export const intakeHash = ({ like = '', toWarehouse = false }: { like?: string; toWarehouse?: boolean } = {}) =>
  hashWithQueryValue(hashWithQueryValue(`#/${intakePage}`, 'like', like), 'to', toWarehouse ? 'warehouse' : '');

/** 并进运单页的六张页各落在哪一队；取消运单没有自己的队，从运单里办。新建平台货件并进了新建运单。 */
export const movedPages: Readonly<Record<string, ShipmentTask | ''>> = {
  'acceptance-review': 'review',
  'authorized-disposition': 'restricted',
  'control-release-refusals': 'release',
  'post-intake-disposition': 'stop',
  'cancel-parcel': '',
  'stalled-work': '',
};
export function migrateShipmentHash(hash: string): string {
  const page = /^#\/([a-z-]+)(?:[/?]|$)/.exec(hash)?.[1] ?? '';
  if (page === 'fba-shipment') return intakeHash({ toWarehouse: true });
  if (!(page in movedPages)) return hash;
  const task = page === 'stalled-work' && hashQueryValue(hash, 'tab') === 'goods' ? 'goods' : movedPages[page];
  return shipmentTaskHash(task, hashQueryValue(hash, 'q'));
}
