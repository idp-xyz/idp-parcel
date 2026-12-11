import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { MarkSupplementResponseBody } from './mark-supplement-api';
import {
  describeMarkSupplementAnswer,
  markSupplementAvailabilityOf,
  markSupplementCellOf,
  markSupplementDraftProblem,
  markSupplementProblemNote,
} from './mark-supplement';
import { pendingCauseOf } from './delivery-scope-check';
import { unidentifiedRowOf } from './identity-recheck';
import type { UnidentifiedItemRecord } from './records-api';

// 待识别实物的「补录号码」（补录货物上的号码）。最容易错的三处：不是补录对象的行仍摆出表单；「这次没补录」的几格被读成失败或读成
// 补上了；补了仍认不出被读成白补。

function pending(overrides: Partial<UnidentifiedItemRecord> = {}): UnidentifiedItemRecord {
  return {
    sourceId: 'SYN-DELIVERY-SUP',
    unit: 'SYN-UNIT-SUP',
    node: 'SYN-NODE-SUP',
    candidates: [],
    identityConflict: false,
    receivedAt: '2026-12-10T12:05:00Z',
    recordedAt: '2026-12-10T12:05:01Z',
    judgmentVersion: 'SYN-INTAKEV-SUP',
    sourcePreserved: true,
    externalMark: 'SYN-WAYBILL-SUP',
    identityCheck: 'CHECKED',
    ...overrides,
  };
}

test('能不能补录：与重核同一组条件，不能时各说各的为什么', () => {
  deepEqual(markSupplementAvailabilityOf(pending()), { kind: 'available', judgmentVersion: 'SYN-INTAKEV-SUP' });
  const conflicted = markSupplementAvailabilityOf(pending({ identityConflict: true, identityConflictCause: 'MULTIPLE_CANDIDATES' }));
  ok(conflicted.kind === 'unavailable' && conflicted.reason.includes('处置'), JSON.stringify(conflicted));
  // 只因歧义信号的冲突与重核一样可以补录。
  equal(markSupplementAvailabilityOf(pending({ identityConflict: true, identityConflictCause: 'AMBIGUITY_ONLY' })).kind, 'available');
  const sourceless = markSupplementAvailabilityOf(pending({ sourcePreserved: false, externalMark: undefined }));
  ok(sourceless.kind === 'unavailable' && sourceless.reason.includes('来源未保全'));
  const succeeded = markSupplementAvailabilityOf(pending({ succeededBy: 'SYN-INTAKEV-SUP-2' }));
  ok(succeeded.kind === 'unavailable' && succeeded.reason.includes('SYN-INTAKEV-SUP-2'));
});

test('补录的号一格与行转写：号、补录人与依据都写出来，原样扫到的号照留一格；零候选的原因指向补录号码、不露上下文名', () => {
  const record = pending({
    markSupplement: { mark: 'SYN-TRACK-SUP', recordedBy: 'https://id.syn.example#SYN-CLERK', basis: 'SYN-CALL-LOG-1' },
  });
  const cell = markSupplementCellOf(record);
  ok(cell.startsWith('SYN-TRACK-SUP') && cell.includes('SYN-CALL-LOG-1'), cell);
  equal(markSupplementCellOf(pending()), '');
  const row = unidentifiedRowOf(record);
  equal(row.values.externalMark, 'SYN-WAYBILL-SUP');
  equal(row.values.markSupplement, cell);
  equal(row.supplement.kind, 'available');
  const zero = pendingCauseOf(pending());
  ok(zero.label.includes('补录号码') && !zero.label.includes('parcel-shipment'), zero.label);
  ok(!pendingCauseOf(pending({ identityCheck: 'UNCHECKED' })).label.includes('parcel-shipment'));
});

function answer(overrides: Partial<MarkSupplementResponseBody>): MarkSupplementResponseBody {
  return { outcome: 'INTAKE_FORMED', supplementedVersion: 'SYN-INTAKEV-SUP', ...overrides };
}

test('补录答复：追加了一版的三格才重读列表；补了仍认不出说清号已记下、之后会自动再认', () => {
  const formed = describeMarkSupplementAnswer(answer({ judgmentVersion: 'SYN-INTAKEV-SUP-2', association: 'syn-parcel-1' }), 'SYN-TRACK-SUP');
  equal(formed.landed, true);
  ok(formed.details.some((line) => line.includes('syn-parcel-1')));

  const still = describeMarkSupplementAnswer(
    answer({ outcome: 'STILL_PENDING_IDENTIFICATION', judgmentVersion: 'SYN-INTAKEV-SUP-2', candidates: [], identityCheck: 'CHECKED' }),
    'SYN-TRACK-SUP',
  );
  equal(still.landed, true);
  equal(still.tone, 'answered');
  ok(still.details.some((line) => line.includes('SYN-TRACK-SUP') && line.includes('已记在册上')));
  ok(still.details.some((line) => line.includes('自动再认')));

  const scoped = describeMarkSupplementAnswer(
    answer({ outcome: 'STILL_PENDING_IDENTIFICATION', candidates: ['syn-parcel-1'], deliveryScopeCheck: 'UNVERIFIED' }),
    'SYN-TRACK-SUP',
  );
  ok(scoped.details.some((line) => line.includes('交接单')));

  const conflict = describeMarkSupplementAnswer(answer({ outcome: 'IDENTITY_CONFLICT', candidates: ['a', 'b'] }), 'SYN-TRACK-SUP');
  equal(conflict.landed, true);
  ok(conflict.details.some((line) => line.includes('处置')));
});

test('这次没补录的几格：同号补过、指名的已被接续、这一版补过别的号，各说各的，都不重读', () => {
  const replay = describeMarkSupplementAnswer(
    answer({ outcome: 'EXISTING_RESULT', currentVersion: 'SYN-INTAKEV-SUP-2', recordedOutcome: 'INTAKE_FORMED', markSupplement: { mark: 'SYN-TRACK-SUP', recordedBy: 'x#y', basis: 'b' } }),
    ' SYN-TRACK-SUP ',
  );
  equal(replay.landed, false);
  ok(replay.details[0].includes('同一个号已经补录过'));

  const superseded = describeMarkSupplementAnswer(
    answer({ outcome: 'EXISTING_RESULT', currentVersion: 'SYN-INTAKEV-SUP-3', recordedOutcome: 'PENDING_IDENTIFICATION' }),
    'SYN-TRACK-SUP',
  );
  ok(superseded.details[0].includes('已被接续') && superseded.details[0].includes('SYN-INTAKEV-SUP-3'));

  const other = describeMarkSupplementAnswer(
    answer({ outcome: 'SUPPLEMENT_CONFLICT', currentVersion: 'SYN-INTAKEV-SUP-2', markSupplement: { mark: 'SYN-TRACK-FIRST', recordedBy: 'x#y', basis: 'b' } }),
    'SYN-TRACK-SECOND',
  );
  equal(other.landed, false);
  ok(other.details[0].includes('SYN-TRACK-FIRST'));

  for (const outcome of ['IDENTITY_CONFLICT_RECORDED', 'SOURCE_NOT_PRESERVED', 'NOT_PENDING_IDENTIFICATION']) {
    const note = describeMarkSupplementAnswer(answer({ outcome }), 'SYN-TRACK-SUP');
    equal(note.tone, 'answered', outcome);
    equal(note.landed, false, outcome);
    ok(note.details.length > 0, outcome);
  }
  equal(describeMarkSupplementAnswer(answer({ outcome: 'SOMETHING_NEW' }), 'x').tone, 'refused');
});

test('提交前自查与错误码：没填号或依据不让提交；缺件与没形成答案说清什么都没有补录', () => {
  ok(markSupplementDraftProblem('  ', 'SYN-CALL-LOG-1'));
  ok(markSupplementDraftProblem('SYN-TRACK-SUP', ' '));
  equal(markSupplementDraftProblem('SYN-TRACK-SUP', 'SYN-CALL-LOG-1'), null);
  const fallback = (code: string) => `fallback ${code}`;
  ok(markSupplementProblemNote('MALFORMED_REQUEST', fallback).includes('没有补录'));
  ok(markSupplementProblemNote('NO_ANSWER_FORMED', fallback).includes('没有补录'));
  equal(markSupplementProblemNote('JUDGMENT_NOT_VISIBLE', fallback), 'fallback JUDGMENT_NOT_VISIBLE');
});
