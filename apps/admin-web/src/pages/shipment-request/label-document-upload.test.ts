import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLabelDocumentUploadPayload,
  labelDocumentFormatOf,
  labelDocumentUploadEndpoint,
  splitParcelNumbers,
  validateLabelDocumentUpload,
  type LabelDocumentUploadDraft,
} from './label-document-upload';

const now = new Date('2026-12-01T10:00:00Z');

function draft(overrides: Partial<LabelDocumentUploadDraft> = {}): LabelDocumentUploadDraft {
  return {
    transaction: 'SYN-LT-1',
    parcels: 'SYN-PARCEL-1',
    role: 'LABEL',
    observedAt: '2026-12-01T09:30:00Z',
    original: 'USPS-PORTAL/ORDER-7',
    fileName: 'label.pdf',
    fileSize: 1234,
    ...overrides,
  };
}

test('上传面单文件:格式按扩展名、粒度按覆盖几件推、包裹号按行或逗号拆并去重', () => {
  equal(labelDocumentUploadEndpoint, '/label-transactions/label-documents');
  equal(labelDocumentFormatOf('label.PDF'), 'PDF');
  equal(labelDocumentFormatOf('label'), '');
  deepEqual(splitParcelNumbers('A,B\nB; C，D'), ['A', 'B', 'C', 'D']);

  const single = buildLabelDocumentUploadPayload(draft(), 'JVBERi0xLjQK');
  equal(single.granularity, 'PER_PARCEL');
  equal(single.format, 'PDF');
  equal(single.body, 'JVBERi0xLjQK');
  equal(single.observedAt, '2026-12-01T09:30:00.000Z');

  const batch = buildLabelDocumentUploadPayload(draft({ parcels: 'A\nB', fileName: 'labels.zpl' }), 'eA==');
  equal(batch.granularity, 'PER_BATCH');
  equal(batch.format, 'ZPL');
  deepEqual(batch.parcels, ['A', 'B']);
});

test('校验:原件、文件、包裹、时间各自说清缺什么;时间不能晚于现在;文件要有扩展名且不超上限', () => {
  deepEqual(validateLabelDocumentUpload(draft(), now), {});
  const problem = validateLabelDocumentUpload(
    draft({ transaction: ' ', parcels: '', role: '', original: '', fileName: '', observedAt: '' }),
    now,
  );
  for (const key of ['transaction', 'parcels', 'role', 'original', 'fileName', 'observedAt'] as const) ok(problem[key], key);
  ok(validateLabelDocumentUpload(draft({ observedAt: '2026-12-01T11:00:00Z' }), now).observedAt?.includes('晚于现在'));
  ok(validateLabelDocumentUpload(draft({ fileName: 'label' }), now).fileName?.includes('扩展名'));
  ok(validateLabelDocumentUpload(draft({ fileSize: 9 * 1024 * 1024 }), now).fileName?.includes('8 MiB'));
  ok(validateLabelDocumentUpload(draft({ fileSize: 0 }), now).fileName?.includes('空'));
});
