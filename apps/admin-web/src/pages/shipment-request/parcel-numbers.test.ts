import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { parcelIdBatches, parcelNumberIndexOf, parcelNumberReader, parcelsMatchedBy, shipmentsMatchedBy } from './parcel-numbers';
import type { ApiResult, ParcelNumberMatch } from './api';

const answer = (matches: ParcelNumberMatch[]): ApiResult<{ matches: ParcelNumberMatch[] }> =>
  ({ kind: 'outcome', status: 200, body: { matches } }) as ApiResult<{ matches: ParcelNumberMatch[] }>;

test('包裹标识去重分批，空的不问', () => {
  deepEqual(parcelIdBatches(['SYN-P-1', 'SYN-P-2', 'SYN-P-1', ' ', 'SYN-P-3'], 2), [['SYN-P-1', 'SYN-P-2'], ['SYN-P-3']]);
});

test('只收包裹号认到的那一条：带回运单与运单号，取消了的注明；认不到的只显包裹号', () => {
  const index = parcelNumberIndexOf([
    answer([
      { number: 'SYN-P-1', kind: 'PARCEL_ID', parcel: 'SYN-P-1', shipmentRequestId: 'SYN-SR-1', documentNumber: 'SYN-YD-0001', customerAccountId: 'SYN-CUST-1' },
      { number: 'SYN-P-2', kind: 'PARCEL_ID', parcel: 'SYN-P-2', shipmentRequestId: 'SYN-SR-2', cancelled: true },
      { number: 'SYN-P-1', kind: 'CUSTOMER_PARCEL_NUMBER', parcel: 'SYN-P-9', shipmentRequestId: 'SYN-SR-9' },
    ]),
  ]);
  const read = parcelNumberReader(index);
  deepEqual(read('SYN-P-1'), { documentNumber: 'SYN-YD-0001', shipmentRequestId: 'SYN-SR-1', customerAccountId: 'SYN-CUST-1', cancelled: false, note: '' });
  deepEqual(read('SYN-P-2'), { documentNumber: undefined, shipmentRequestId: 'SYN-SR-2', cancelled: true, note: '这张运单没有运单号' });
  deepEqual(read('SYN-CU-1'), { cancelled: false, note: '' });
});

test('任一批没答就整份当读不到，号这一格注明；还在读时不注明', () => {
  const failed = { kind: 'network', message: 'down' } as unknown as ApiResult<{ matches: ParcelNumberMatch[] }>;
  equal(parcelNumberIndexOf([answer([]), failed]), null);
  equal(parcelNumberReader(null)('SYN-P-1').note, '运单号读不到(照号认包裹这次没有答复),暂显包裹号');
  deepEqual(parcelNumberReader(undefined)('SYN-P-1'), { cancelled: false, note: '', unread: true });
});

test('检索词认到的包裹按首次出现去重：运单号对上整票货的每一件；认不到或读口没答都退回字面检索', () => {
  deepEqual(
    parcelsMatchedBy(
      answer([
        { number: 'SYN-YD-0001', kind: 'DOCUMENT_NUMBER', parcel: 'SYN-P-2', shipmentRequestId: 'SYN-SR-1' },
        { number: 'SYN-YD-0001', kind: 'DOCUMENT_NUMBER', parcel: 'SYN-P-1', shipmentRequestId: 'SYN-SR-1' },
        { number: 'SYN-YD-0001', kind: 'CUSTOMER_PARCEL_NUMBER', parcel: 'SYN-P-2', shipmentRequestId: 'SYN-SR-1' },
      ]),
    ),
    ['SYN-P-2', 'SYN-P-1'],
  );
  equal(parcelsMatchedBy(answer([])), null);
  equal(parcelsMatchedBy({ kind: 'network', message: 'down' } as unknown as ApiResult<{ matches: ParcelNumberMatch[] }>), null);
});

test('运单标识也认得出运单号：几件里取消了一件不等于整票取消', () => {
  const matches = [
    { number: 'SYN-SR-1', kind: 'SHIPMENT_REQUEST_ID', parcel: 'SYN-P-1', shipmentRequestId: 'SYN-SR-1', documentNumber: 'SYN-YD-0001', cancelled: true },
    { number: 'SYN-SR-1', kind: 'SHIPMENT_REQUEST_ID', parcel: 'SYN-P-2', shipmentRequestId: 'SYN-SR-1', documentNumber: 'SYN-YD-0001' },
  ];
  deepEqual(parcelNumberReader(parcelNumberIndexOf([answer(matches)]))('SYN-SR-1'), { documentNumber: 'SYN-YD-0001', shipmentRequestId: 'SYN-SR-1', cancelled: false, note: '' });
  deepEqual(shipmentsMatchedBy(answer(matches)), ['SYN-SR-1']);
});
