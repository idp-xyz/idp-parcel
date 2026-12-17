import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { registrationLanded } from '../../components/registration/registration-landed';
import type { ApiResult } from '../catalogue-api';
import type { GoodsNumberReaders } from './handover-goods';
import { handoverSheetWords, submitHandoverSheet, type HandoverEntryAnswer, type HandoverSheetResponseBody } from './handover-sheet';

/** 以 SYN- 开头的号都是在册的包裹，别的没有。 */
const readers: GoodsNumberReaders = {
  parcels: (numbers) =>
    Promise.resolve(
      numbers.filter((number) => number.startsWith('SYN-')).map((number) => ({ number, kind: 'PARCEL_ID', parcel: number, shipmentRequestId: 'SHR-SYN-1' })),
    ),
  units: () => Promise.resolve([]),
};

type Sheet = { objects: string[] } & Record<string, unknown>;

function posting(answerOf: (sheet: Sheet, index: number) => ApiResult<HandoverSheetResponseBody>) {
  const sheets: Sheet[] = [];
  return { sheets, post: (sheet: unknown) => Promise.resolve(answerOf(sheet as Sheet, sheets.push(sheet as Sheet) - 1)) };
}

const registeredAll = (sheet: Sheet): ApiResult<HandoverSheetResponseBody> => ({
  kind: 'outcome',
  status: 201,
  body: { outcome: 'ENTRIES_PROCESSED', entries: sheet.objects.map((object) => ({ outcome: 'HANDOVER_REGISTERED', object })) },
});

const header = { scope: 'HOS-1', version: 'HOV-1', segment: 'SEG-1' };

// Covers: 一张交接单一次登完——超过一次上限的分批送，各批共用同一个表头，答复合成一句。
test('整张单分批送，共用一个表头', async () => {
  const objects = Array.from({ length: 450 }, (_, index) => `SYN-${index}`);
  const { sheets, post } = posting(registeredAll);
  const answer = await submitHandoverSheet({ ...header, objects }, readers, post);
  deepEqual(sheets.map((sheet) => sheet.objects.length), [200, 200, 50]);
  deepEqual(sheets.map(({ objects: _, ...rest }) => rest), [header, header, header]);
  deepEqual(answer, { kind: 'outcome', status: 201, body: { outcome: 'ENTRIES_PROCESSED', pageLines: ['新登记 450 件'], pageWarnings: [] } });
  equal(registrationLanded(answer), true);
});

// Covers: 有一个号认不出，整张单一件都不送；货号读不到同样不送。两种都不算登成了。
test('号没认全就一件都不送', async () => {
  const { sheets, post } = posting(registeredAll);
  const typo = await submitHandoverSheet({ ...header, objects: ['SYN-1', 'TYPO'] }, readers, post);
  const unread = await submitHandoverSheet({ ...header, objects: ['SYN-1'] }, { ...readers, parcels: () => Promise.resolve(null) }, post);
  equal(sheets.length, 0);
  equal(typo.kind === 'outcome' && typo.body.outcome, 'GOODS_NOT_RECOGNISED');
  equal(unread.kind === 'outcome' && unread.body.outcome, 'GOODS_LOOKUP_UNAVAILABLE');
  equal(registrationLanded(typo) || registrationLanded(unread), false);
});

// Covers: 第一批就被挡下（没授予、没放行）照原样交给面板说；断在后面的批上，前面登成的与没送出去的都说出来。
test('断在哪一批，各有各的说法', async () => {
  const refused = { kind: 'callerProblem', status: 403, code: 'OUTSIDE_ADMISSION_SCOPE' } as const;
  const first = posting(() => refused);
  deepEqual(await submitHandoverSheet({ ...header, objects: ['SYN-1'] }, readers, first.post), refused);
  const objects = Array.from({ length: 250 }, (_, index) => `SYN-${index}`);
  const second = posting((sheet, index) => (index === 0 ? registeredAll(sheet) : { kind: 'transport', message: '断了' }));
  const answer = await submitHandoverSheet({ ...header, objects }, readers, second.post);
  deepEqual(answer.kind === 'outcome' && [answer.status, answer.body.pageLines, answer.body.pageWarnings], [
    201,
    ['新登记 200 件'],
    ['还有 50 件没有送出去', '什么都不用改，原样再提交一次：登过的不会重登，只补没办完的'],
  ]);
});

// Covers: 逐件的答复归成几句，每句说得出是哪几件：没登的、登了没进段的、海关没放行的、没办完的。
test('逐件的答复归成几句话', () => {
  const entries: HandoverEntryAnswer[] = [
    { outcome: 'HANDOVER_REGISTERED', object: 'DPCL-1' },
    { outcome: 'HANDOVER_REGISTERED', object: 'DPCL-2', segmentEntryRefusal: 'SEGMENT_CLOSED' },
    { outcome: 'HANDOVER_REGISTERED', object: 'DPCL-3', segmentContinuationReference: 'SYN-CONT', gateReading: { answer: 'BLOCKED' } },
    { outcome: 'HANDOVER_REGISTERED', object: 'DPCL-4', gateReading: { answer: 'ADMITTED' } },
    { outcome: 'EXISTING_VERSION', object: 'DPCL-5' },
    { outcome: 'SOURCE_CONFLICT', object: 'DPCL-6' },
    { outcome: 'ANSWER_NOT_FORMED', object: 'DPCL-7', answerNotFormed: true },
  ];
  deepEqual(handoverSheetWords(entries, 0), {
    lines: ['新登记 4 件', '1 件先前已经登过，没有重复登记'],
    warnings: [
      '没登：这个交接版本先前登过不同的内容，换一个交接版本再录（1 件）：6',
      '交接登了，但这一段已经关了，货没有进段（1 件）：2',
      '交出时海关还没有放行（1 件）：3',
      '2 件还没办完：3、7',
      '什么都不用改，原样再提交一次：登过的不会重登，只补没办完的',
    ],
  });
});
