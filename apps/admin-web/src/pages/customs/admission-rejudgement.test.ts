import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { admissionRejudgementNote } from './admission-rejudgement';

test('通过了说不再列为卡关；没过说现在的结论；同册上已有的一份就照实说相同', () => {
  deepEqual(admissionRejudgementNote('SYN-PCL-01', { outcome: 'REJUDGED', answer: 'NOT_GUARDED', admits: true }), {
    tone: 'success',
    title: 'SYN-PCL-01 这次检查通过了，这一项不再列为卡关',
  });
  const blocked = admissionRejudgementNote('SYN-PCL-01', { outcome: 'REJUDGED', answer: 'BLOCKED', admits: false });
  equal(blocked.tone, 'info');
  ok(blocked.title.includes('还没过') && !blocked.title.includes('BLOCKED'), blocked.title);
  const same = admissionRejudgementNote('SYN-PCL-01', { outcome: 'UNCHANGED', answer: 'NOT_CONFIGURED', admits: false });
  ok(same.title.includes('还没过') && same.title.includes('相同') && !same.title.includes('NOT_CONFIGURED'), same.title);
});

test('过了却同早先一份：不说已不再列为卡关，指去了结', () => {
  const note = admissionRejudgementNote('SYN-PCL-01', { outcome: 'UNCHANGED', answer: 'ADMITTED', admits: true });
  ok(!note.title.includes('不再列为卡关') && note.title.includes('了结'), note.title);
});

test('不在册、读不动、未受理都算没检查成', () => {
  equal(admissionRejudgementNote('SYN-PCL-01', { outcome: 'JUDGEMENT_NOT_FOUND' }).tone, 'error');
  const unreadable = admissionRejudgementNote('SYN-PCL-01', { outcome: 'UNREADABLE', unreadableReason: 'NODE_ZONE_VIEW_UNAVAILABLE' });
  equal(unreadable.tone, 'error');
  ok(unreadable.title.includes('NODE_ZONE_VIEW_UNAVAILABLE'));
  equal(admissionRejudgementNote('SYN-PCL-01', { outcome: 'NOT_ACCEPTED' }).tone, 'error');
});
