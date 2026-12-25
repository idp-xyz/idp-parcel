import { equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { admissionRejudgementNote } from './admission-rejudgement';

const say = (body: Parameters<typeof admissionRejudgementNote>[1]) => admissionRejudgementNote('SYN-PCL-01', body);

test('过了说能走了；没过说卡在什么上，不露代码；和上次一样的照实说', () => {
  equal(say({ outcome: 'REJUDGED', answer: 'NOT_GUARDED', admits: true }).tone, 'success');
  const blocked = say({ outcome: 'REJUDGED', answer: 'BLOCKED', admits: false });
  ok(blocked.tone === 'info' && blocked.title.includes('还走不了') && !blocked.title.includes('BLOCKED'), blocked.title);
  const same = say({ outcome: 'UNCHANGED', answer: 'NOT_CONFIGURED', admits: false });
  ok(same.title.includes('和上次查的一样') && !same.title.includes('NOT_CONFIGURED'), same.title);
});

test('过了却同早先一份：还列着，不说成能走了，指去「不用管了」', () => {
  const note = say({ outcome: 'UNCHANGED', answer: 'ADMITTED', admits: true });
  ok(note.tone === 'info' && note.title.includes('不用管了') && !note.title.includes('能走了'), note.title);
});

test('不在册、读不动、没受理都算没查成', () => {
  for (const outcome of ['JUDGEMENT_NOT_FOUND', 'UNREADABLE', 'NOT_ACCEPTED'] as const) equal(say({ outcome }).tone, 'error', outcome);
});
