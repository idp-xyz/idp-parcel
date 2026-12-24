import { test } from 'node:test';
import { deepEqual } from 'node:assert/strict';
import { shipmentDetailSourceOf } from './shipment-ref';
import { shipmentRequestIdsOfDisplay } from './ref-no';
import type { ApiResult, ShipmentRequestDetail, ShipmentRequestSummary, ViewDetailResponseBody, ViewsListResponseBody } from './api';

const summary = (overrides: Partial<ShipmentRequestSummary>): ShipmentRequestSummary => ({
  shipmentRequestId: 'SHR-1',
  customerAccountId: 'SYN-ACCOUNT-01',
  source: 'src',
  sourceRequestKey: 'K-1',
  state: 'SUBMITTED',
  submissionVersionId: 'SV-1',
  declaredParcelCount: 1,
  submittedAt: '2026-11-02T03:00:00Z',
  ...overrides,
});

const detail = (overrides: Partial<ShipmentRequestSummary>): ShipmentRequestDetail => ({
  ...summary(overrides),
  batchId: 'B-1',
  occurredAt: '2026-11-02T03:00:00Z',
  receivedAt: '2026-11-02T03:00:00Z',
  declaredParcels: [],
  priorVersionCount: 0,
  acceptanceTask: { state: 'RUNNING' },
});

const listed = (...requests: ShipmentRequestSummary[]): ApiResult<ViewsListResponseBody> => ({
  kind: 'outcome',
  status: 200,
  body: { outcome: 'LISTED', requests },
});
const found = (request: ShipmentRequestDetail): ApiResult<ViewDetailResponseBody> => ({
  kind: 'outcome',
  status: 200,
  body: { outcome: 'REQUEST_VIEW', request },
});
const notVisible: ApiResult<ViewDetailResponseBody> = { kind: 'callerProblem', status: 404, code: 'SHIPMENT_REQUEST_NOT_VISIBLE' };

// 运单详情的地址第二段是屏上那个号(有号是运单号,老运单是去前缀的委托标识),打开时按运单号与这个号可能对应的委托标识
// 一起认出是哪一份,再定详情从哪来。byIds 与 shipmentRequestIdsOfDisplay 同序:短写法问原样与补回前缀两处。

test('这个号可能对应的委托标识:整串只问它自己,短写法问原样与补回前缀两处', () => {
  deepEqual(shipmentRequestIdsOfDisplay('SHR-OLD'), ['SHR-OLD']);
  deepEqual(shipmentRequestIdsOfDisplay('OLD'), ['OLD', 'SHR-OLD']);
});

test('详情地址是运单号:按号对上一份,再按它的委托标识读详情', () => {
  const source = shipmentDetailSourceOf(
    'P20261102000001',
    listed(summary({ shipmentRequestId: 'SHR-9', documentNumber: 'P20261102000001' })),
    [notVisible, notVisible],
  );
  deepEqual(source, { kind: 'byId', shipmentRequestId: 'SHR-9' });
});

test('详情地址是老运单的短写法:补回前缀那一处读到的就是详情,不再读', () => {
  const byId = found(detail({ shipmentRequestId: 'SHR-OLD', documentNumberAbsence: 'ISSUED_BEFORE_NUMBERING' }));
  deepEqual(shipmentDetailSourceOf('OLD', listed(), [notVisible, byId]), { kind: 'detail', answer: byId });
});

test('详情地址是委托标识整串(从前收藏的地址):读到的那一份就是详情', () => {
  const numbered = found(detail({ shipmentRequestId: 'SHR-1', documentNumber: 'P20261102000001' }));
  deepEqual(shipmentDetailSourceOf('SHR-1', listed(), [numbered]), { kind: 'detail', answer: numbered });
});

test('一口唯一命中就用它,另一口读不动不让整页报错', () => {
  const down: ApiResult<ViewDetailResponseBody> = { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' };
  deepEqual(
    shipmentDetailSourceOf('P20261102000001', listed(summary({ shipmentRequestId: 'SHR-9', documentNumber: 'P20261102000001' })), [down, down]),
    { kind: 'byId', shipmentRequestId: 'SHR-9' },
  );
  const numbered = found(detail({ shipmentRequestId: 'SHR-1', documentNumber: 'P20261102000001' }));
  deepEqual(shipmentDetailSourceOf('SHR-1', { kind: 'transport', message: 'fetch failed' }, [numbered]), { kind: 'detail', answer: numbered });
});

test('都没命中:有一口读不动就交回读不动的那一份,不说找不到;各口都答了才说看不见', () => {
  const down: ApiResult<ViewDetailResponseBody> = { kind: 'noAnswer', status: 503, code: 'NO_ANSWER_FORMED' };
  deepEqual(shipmentDetailSourceOf('P1', listed(), [notVisible, down]), { kind: 'detail', answer: down });
  deepEqual(shipmentDetailSourceOf('P1', { kind: 'transport', message: 'fetch failed' }, [notVisible, notVisible]), {
    kind: 'detail',
    answer: { kind: 'transport', message: 'fetch failed' },
  });
  deepEqual(shipmentDetailSourceOf('P404', listed(), [notVisible, notVisible]), { kind: 'detail', answer: notVisible });
});

test('详情地址对上不止一份:不替人选,交回各自的委托标识与运单号', () => {
  const source = shipmentDetailSourceOf(
    'X-1',
    listed(summary({ shipmentRequestId: 'SHR-A', documentNumber: 'X-1' })),
    [notVisible, found(detail({ shipmentRequestId: 'SHR-X-1' }))],
  );
  deepEqual(source, {
    kind: 'ambiguous',
    candidates: [{ shipmentRequestId: 'SHR-A', documentNumber: 'X-1' }, { shipmentRequestId: 'SHR-X-1' }],
  });
});
