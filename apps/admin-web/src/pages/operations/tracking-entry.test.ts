import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { incompleteInstant } from '../../components/guided-form/instant-input';
import { buildGuidedPayload } from '../../components/guided-form/guided-forms';
import { trackingEntriesSnapshotOf, trackingEntryEndpoint, trackingEntryFormWith, trackingEntryHint, trackingEntryLines } from './tracking-entry';

test('录入轨迹的提示说清每条要填什么、原件必填、标识会加前缀', () => {
  equal(trackingEntryEndpoint, '/transport-fulfillment-external-tracking-manual-entries');
  for (const word of ['entries', 'source', 'credential', 'status', 'occurredAt', 'original', 'TRKMANUAL/', '200']) ok(trackingEntryHint.includes(word), word);
});

test('逐格表单：表头的来源与原件落到每一条，没给的发生时间不写', () => {
  const row = { credential: 'SYN-TRK-1', status: 'Departed', occurredAt: '', eventId: '', correctionOf: '' };
  const built = buildGuidedPayload(trackingEntryFormWith([]), {
    source: 'SYN-SOURCE',
    original: 'MAIL-1',
    entries: [row, { ...row, credential: 'SYN-TRK-2', occurredAt: '2026-12-20T08:00:00+08:00' }],
  });
  ok(built.ok);
  deepEqual(trackingEntriesSnapshotOf(built.payload), {
    entries: [
      { source: 'SYN-SOURCE', original: 'MAIL-1', credential: 'SYN-TRK-1', status: 'Departed' },
      { source: 'SYN-SOURCE', original: 'MAIL-1', credential: 'SYN-TRK-2', status: 'Departed', occurredAt: '2026-12-20T08:00:00+08:00' },
    ],
  });
  // 原文框粘进来的那一份已经逐条带着来源与原件，原样送。
  const pasted = { entries: [{ source: 'A', credential: 'B', status: 'C', original: 'D' }] };
  equal(trackingEntriesSnapshotOf(pasted), pasted);
});

test('逐格表单：所凭原件必填，一次最多 200 条', () => {
  const row = { credential: 'SYN-TRK-1', status: 'Departed' };
  const missing = buildGuidedPayload(trackingEntryFormWith([]), { source: 'SYN-SOURCE', original: '', entries: [row] });
  ok(!missing.ok && missing.errors.original);
  const over = buildGuidedPayload(trackingEntryFormWith([]), { source: 'S', original: 'O', entries: Array.from({ length: 201 }, () => row) });
  ok(!over.ok && over.formError?.includes('201'));
});

test('逐格表单：更正不能沿用原事件号，发生时间只填一半要拦住', () => {
  const build = (row: Record<string, string>) =>
    buildGuidedPayload(trackingEntryFormWith([]), { source: 'S', original: 'O', entries: [{ credential: 'T1', status: 'X', ...row }] });
  equal(build({ eventId: '1', correctionOf: '1' }).ok, false);
  equal(build({ eventId: '1', correctionOf: 'TRKMANUAL/T1/1' }).ok, false);
  equal(build({ eventId: '2', correctionOf: '1' }).ok, true);
  equal(build({ correctionOf: '1' }).ok, true);
  for (const occurredAt of [incompleteInstant, '0202-12-20T08:00']) equal(build({ occurredAt }).ok, false, occurredAt);
});

test('逐条答复折成人读的话，带原因、包裹与事件号', () => {
  deepEqual(
    trackingEntryLines({
      outcome: 'ENTRIES_PROCESSED',
      entries: [
        { index: 0, outcome: 'TRACKING_FACT_ADOPTED_PENDING_JUDGMENT', object: 'SYN-PARCEL-1', eventId: 'TRKMANUAL/EVT-1' },
        { index: 1, outcome: 'MATERIAL_LEFT_UNADOPTED', reason: 'CREDENTIAL_UNKNOWN', eventId: 'TRKMANUAL/EVT-2' },
        { index: 2, outcome: 'SOMETHING_NEW' },
      ],
    }),
    [
      '第 1 条：已录入，等待时间确认，包裹 SYN-PARCEL-1，事件号 TRKMANUAL/EVT-1',
      '第 2 条：没有录成事实，原因已记下（这个承运凭证没有登记到任何包裹上），事件号 TRKMANUAL/EVT-2',
      '第 3 条：SOMETHING_NEW',
    ],
  );
  deepEqual(trackingEntryLines({ outcome: 'ENTRIES_PROCESSED' }), []);
});
