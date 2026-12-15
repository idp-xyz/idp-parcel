import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import {
  numberedVersion,
  versionNumberingCaution,
  versionNumberingNote,
  versionNumberingOf,
  versionNumberingProblems,
  type VersionNumberingAnswer,
} from './version-numbering';

const ready = (objectId: string, nextVersion: string, takenVersions: string[] = [], replacesPendingDraft = false): VersionNumberingAnswer => ({
  objectId,
  result: { kind: 'ready', nextVersion, replacesPendingDraft, takenVersions },
});

// Covers: 答复只对它排的那个编号算数——编号没填是 idle，没答或答的是别的编号是 loading，读失败是 failed。
test('versionNumberingOf：答复跟着编号走', () => {
  deepEqual(versionNumberingOf('  ', ready('SYN-AGR-01', 'v2')), { status: 'idle' });
  deepEqual(versionNumberingOf('SYN-AGR-01', null), { status: 'loading' });
  deepEqual(versionNumberingOf('SYN-AGR-012', ready('SYN-AGR-01', 'v2')), { status: 'loading' });
  deepEqual(versionNumberingOf('SYN-AGR-01', { objectId: 'SYN-AGR-01', result: { kind: 'failed' } }), { status: 'failed' });
  deepEqual(versionNumberingOf(' SYN-AGR-01 ', ready('SYN-AGR-01', 'v2', ['v1'])), {
    status: 'ready',
    version: 'v2',
    replacesPendingDraft: false,
    takenVersions: ['v1'],
  });
});

// Covers: 只有排好了才往载荷里顶号；正在排、没排出来都拦住预览，编号没填不拦。
test('没排好不顶号，也不放预览', () => {
  const loading = versionNumberingOf('SYN-AGR-01', null);
  const failed = versionNumberingOf('SYN-AGR-01', { objectId: 'SYN-AGR-01', result: { kind: 'failed' } });
  const done = versionNumberingOf('SYN-AGR-01', ready('SYN-AGR-01', 'v3', ['v1', 'v2']));
  equal(numberedVersion(loading), '');
  equal(numberedVersion(failed), '');
  equal(numberedVersion(done), 'v3');
  deepEqual(Object.keys(versionNumberingProblems(loading)), ['version']);
  deepEqual(Object.keys(versionNumberingProblems(failed)), ['version']);
  deepEqual(versionNumberingProblems(done), {});
  deepEqual(versionNumberingProblems({ status: 'idle' }), {});
});

// Covers: 格里的话——第一版、接在几版之后；下一版上有待批准的录入时提醒会替换它。
test('格里的话', () => {
  equal(versionNumberingNote(versionNumberingOf('SYN-AGR-02', ready('SYN-AGR-02', 'v1'))), '这个编号的第一版。');
  equal(versionNumberingNote(versionNumberingOf('SYN-AGR-01', ready('SYN-AGR-01', 'v3', ['v1', 'v2']))), '系统排的，接在已有的 2 版之后。');
  equal(versionNumberingCaution(versionNumberingOf('SYN-AGR-01', ready('SYN-AGR-01', 'v3', ['v1', 'v2']))), null);
  equal(
    versionNumberingCaution(versionNumberingOf('SYN-AGR-01', ready('SYN-AGR-01', 'v3', ['v1', 'v2'], true))),
    '这一版已有一份待批准的录入，存为待批准会替换它。',
  );
});
