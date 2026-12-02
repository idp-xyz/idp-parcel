import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLabelManifestResultPayload,
  validateLabelManifestResult,
  type LabelManifestResultDraft,
} from './label-manifest-result';

const now = new Date('2026-12-03T12:00:00Z');
const base: LabelManifestResultDraft = {
  manifest: ' SYN-MF-1 ',
  accepted: true,
  channelReference: 'SYN-SCAN-1',
  reason: '',
  observedAt: '2026-12-03T09:00',
  original: 'SYN-PORTAL-1',
  fileName: '',
  fileSize: 0,
};

test('录入清单结果:受理的要清单号,未受理的要原因,原件与时间必填,时间不能晚于现在', () => {
  deepEqual(validateLabelManifestResult(base, now), {});
  ok(validateLabelManifestResult({ ...base, channelReference: ' ' }, now).channelReference);
  ok(validateLabelManifestResult({ ...base, accepted: false }, now).reason);
  deepEqual(validateLabelManifestResult({ ...base, accepted: false, channelReference: '', reason: 'SYN-LABEL-VOIDED' }, now), {});
  ok(validateLabelManifestResult({ ...base, original: '' }, now).original);
  ok(validateLabelManifestResult({ ...base, manifest: '' }, now).manifest);
  ok(validateLabelManifestResult({ ...base, observedAt: '' }, now).observedAt);
  ok(validateLabelManifestResult({ ...base, observedAt: '2027-01-01T00:00' }, now).observedAt);
});

test('清单文件可以不带;带了要有扩展名、不空、不超过上限,未受理的不带文件', () => {
  deepEqual(validateLabelManifestResult({ ...base, fileName: 'scan-form.pdf', fileSize: 1024 }, now), {});
  ok(validateLabelManifestResult({ ...base, fileName: 'scan-form', fileSize: 1024 }, now).fileName);
  ok(validateLabelManifestResult({ ...base, fileName: 'scan-form.pdf', fileSize: 0 }, now).fileName);
  ok(validateLabelManifestResult({ ...base, fileName: 'scan-form.pdf', fileSize: 9 * 1024 * 1024 }, now).fileName);
  ok(validateLabelManifestResult({ ...base, accepted: false, reason: 'SYN-REFUSED', fileName: 'scan-form.pdf', fileSize: 1024 }, now).fileName);
});

test('线格式:受理的带清单号与(有的话)文件,未受理的只带原因;时刻写成 UTC', () => {
  const withFile = buildLabelManifestResultPayload({ ...base, fileName: 'scan-form.pdf', fileSize: 1024 }, 'U1lO');
  deepEqual(withFile, {
    manifest: 'SYN-MF-1',
    accepted: true,
    channelReference: 'SYN-SCAN-1',
    observedAt: new Date('2026-12-03T09:00').toISOString(),
    original: 'SYN-PORTAL-1',
    document: { format: 'PDF', body: 'U1lO' },
  });
  equal(buildLabelManifestResultPayload(base, null).document, undefined);
  const refused = buildLabelManifestResultPayload({ ...base, accepted: false, reason: ' SYN-REFUSED ' }, null);
  equal(refused.reason, 'SYN-REFUSED');
  equal(refused.channelReference, undefined);
  equal(refused.document, undefined);
});
