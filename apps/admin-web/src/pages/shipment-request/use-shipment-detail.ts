import { useEffect, useRef, useState } from 'react';
import { useAnswer } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { findShipmentRequestView, findShipmentRequestViewsByDocumentNumber, type ShipmentRequestDetail } from './api';
import { shipmentRequestIdsOfDisplay } from './ref-no';
import { shipmentDetailSourceOf, type ShipmentRef } from './shipment-ref';

/** 打开一票读到的：运单，或者这个号对上了不止一张。 */
export interface DetailBody {
  request?: ShipmentRequestDetail;
  ambiguous?: ShipmentRef[];
}

async function loadShipmentDetail(shipmentRef: string): Promise<ApiResult<DetailBody>> {
  const [byNumber, byIds] = await Promise.all([
    findShipmentRequestViewsByDocumentNumber(shipmentRef),
    Promise.all(shipmentRequestIdsOfDisplay(shipmentRef).map((id) => findShipmentRequestView(id))),
  ]);
  const source = shipmentDetailSourceOf(shipmentRef, byNumber, byIds);
  if (source.kind === 'ambiguous') return { kind: 'outcome', status: 200, body: { ambiguous: source.candidates } };
  return source.kind === 'byId' ? findShipmentRequestView(source.shipmentRequestId) : source.answer;
}

/**
 * 一票运单。登了什么以后整个域作废，这里自己重读；重读途中先前那一份还摆着，正填的表单不会被卸掉。`round` 每重读完一次加一，
 * 在途的那些事实（它们不归这个域）照它跟着重读。
 */
export function useShipmentDetail(shipmentRef: string) {
  const { answer, fetching, retry } = useAnswer(['shipment-request', 'detail', shipmentRef], () => loadShipmentDetail(shipmentRef));
  const [round, setRound] = useState(0);
  const settled = useRef(false);
  useEffect(() => {
    if (fetching || answer === null) return;
    if (settled.current) setRound((n) => n + 1);
    settled.current = true;
  }, [fetching]);
  return { answer, fetching, retry, round, view: answer?.kind === 'outcome' ? answer.body.request : undefined };
}
