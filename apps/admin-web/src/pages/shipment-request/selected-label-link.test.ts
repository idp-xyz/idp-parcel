import { deepEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { entryLinkOf, entryLinkPrefill } from '../../templates/entry-link';
import type { ProductChannelMappingRecord } from '../party/api';
import { labelTransactionEntryTargets } from './label-transaction-entry';
import {
  mappingNoteOf,
  mappingsInForceFor,
  selectedEstablishmentPrefill,
  selectedLabelHash,
  targetsWithMappingChoices,
} from './selected-label-link';

function mapping(mappingId: string, revision: number, extra: Partial<ProductChannelMappingRecord> = {}): ProductChannelMappingRecord {
  return {
    tenantId: 'SYN-TENANT-01',
    mappingId,
    revision,
    productObjectId: 'SYN-PRODUCT-01',
    productVersionLabel: 'v1',
    channels: ['SYN-CHANNEL-01', 'SYN-CHANNEL-02'],
    basis: 'SYN-BASIS',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    registeredAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

const now = new Date('2026-12-10T00:00:00Z');

test('出面单的链接带包裹、商业范围与服务产品；落成预填时服务产品不进表单，包裹一行一个', () => {
  const link = entryLinkOf(selectedLabelHash({ liveParcelIds: ['DPCL-1', 'DPCL-2'], commercialScope: 'SYN-SCOPE-01', product: 'SYN-PRODUCT-01' }));
  equal(link?.targetId, 'selected-establishment');
  equal(link?.values.product, 'SYN-PRODUCT-01');
  const target = labelTransactionEntryTargets.find((candidate) => candidate.id === 'selected-establishment');
  deepEqual(entryLinkPrefill(target?.form?.fields ?? [], link?.values ?? {}), { parcels: 'DPCL-1\nDPCL-2', scope: 'SYN-SCOPE-01' });
  equal(selectedLabelHash({ liveParcelIds: ['DPCL-1'] }).includes('set.scope'), false, '没有商业范围就不写');
});

test('只挑这个服务产品此刻生效的映射，同一映射只看最新一版', () => {
  const rows = [
    mapping('M-B', 1),
    mapping('M-A', 1, { effectiveEndsAt: '2026-06-01T00:00:00Z' }),
    mapping('M-A', 2),
    mapping('M-C', 1, { productObjectId: 'SYN-PRODUCT-02' }),
    mapping('M-D', 1, { effectiveStartsAt: '2027-01-01T00:00:00Z' }),
    mapping('M-E', 2, { effectiveEndsAt: '2026-12-01T00:00:00Z' }),
    mapping('M-E', 1),
  ];
  deepEqual(
    mappingsInForceFor('SYN-PRODUCT-01', rows, now).map((row) => `${row.mappingId}@${row.revision}`),
    ['M-A@2', 'M-B@1'],
  );
});

test('一份生效映射直接填上；几份把映射格换成下拉、不替人挑；一份都没有说一句', () => {
  const one = [mapping('M-A', 1)];
  const two = [mapping('M-A', 1), mapping('M-B', 1)];
  deepEqual(selectedEstablishmentPrefill({ scope: 'S' }, one), { scope: 'S', mapping: 'M-A' });
  deepEqual(selectedEstablishmentPrefill({ scope: 'S' }, two), { scope: 'S' });
  const field = targetsWithMappingChoices(labelTransactionEntryTargets, two)
    .find((target) => target.id === 'selected-establishment')
    ?.form?.fields.find((candidate) => candidate.path === 'mapping');
  equal(field?.kind, 'select');
  deepEqual(field?.options?.map((option) => option.value), ['M-A', 'M-B']);
  const untouched = targetsWithMappingChoices(labelTransactionEntryTargets, one)
    .find((target) => target.id === 'selected-establishment')
    ?.form?.fields.find((candidate) => candidate.path === 'mapping');
  equal(untouched?.kind, 'text');
  match(mappingNoteOf('SYN-PRODUCT-01', []), /没有生效的产品—渠道映射/);
  match(mappingNoteOf('', null), /没申报服务产品/);
  match(mappingNoteOf('SYN-PRODUCT-01', two), /2 份生效的映射/);
});
