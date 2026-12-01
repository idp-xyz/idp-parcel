import { StatusPill } from '../../components/StatusPill';
import { labelFor } from '../../vocabulary/status';
import type { ShipmentRequestSummary } from './api';
import { shipmentStandingOf } from './shipment-request-list';

/**
 * 运单的状态胶囊，列表与详情标题共用。只完成一部分时词后面带几件里的几件，色调换成进行中——整票还没走完，不用成立的绿。
 */
export function ShipmentStandingPill({ row }: { row: Pick<ShipmentRequestSummary, 'state' | 'completion'> }) {
  const standing = shipmentStandingOf(row);
  if (standing.tally === '') return <StatusPill code={standing.code} />;
  return <StatusPill code={standing.code} label={`${labelFor(standing.code)} ${standing.tally}`} tone="info" />;
}
