import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { numbersInWords, resolveGoods, type GoodsNumberReaders } from './handover-goods';

// 一张交接单的提交：先把写着的号认成货，认不全就一件都不送；认全了照读口一次的上限分批送同一张单，各批共用表头上的交接范围与版本，
// 落到册上是一张单。分批之间断了也不要紧——原样再提交一次，登过的答先前登过，不会重登。

/** 读口一次最多收几件（tfhttp ManualHandoverObjectLimit）。 */
export const handoverObjectsPerRequest = 200;

/** 单上一件货的答复（tfhttp manualHandoverEntryAnswer）里页面要说的几格。 */
export interface HandoverEntryAnswer {
  outcome: string;
  object: string;
  answerNotFormed?: boolean;
  segmentContinuationReference?: string;
  segmentEntryRefusal?: string;
  gateReading?: { answer: string };
}

export interface HandoverSheetResponseBody {
  outcome: string;
  entries: HandoverEntryAnswer[];
}

/** 页面自己停下的两种，不是服务端的答复：货没认全、货号读不到。都没有送出任何一件。 */
export const goodsNotRecognised = 'GOODS_NOT_RECOGNISED';
export const goodsLookupUnavailable = 'GOODS_LOOKUP_UNAVAILABLE';

const segmentRefusalWords: Record<string, string> = {
  SEGMENT_CLOSED: '这一段已经关了，货没有进段',
  SEGMENT_SERVICE_ACTION_CONFLICT: '「这一段做什么」和这一段成立时写的不一样，货没有进段',
  SEGMENT_SERVICE_ACTION_UNKNOWN: '「这一段做什么」不认识，货没有进段',
  LATER_CONTROL_FACTS: '这件货后来已经交给了别人或已经交付，没有再放进这一段',
};

const gateWords: Record<string, string> = {
  BLOCKED: '交出时海关还没有放行',
  UNDECIDED: '海关放不放行还没有定论',
  UNREADABLE: '没读到海关放行的情况',
};

const notRegisteredWords: Record<string, string> = {
  SOURCE_CONFLICT: '没登：这个交接版本先前登过不同的内容，换一个交接版本再录',
  SOURCE_NOT_ACCEPTED: '没登：内容不完整或不成立，例如交接时间晚于现在',
};

/** 按同一句话归到一起：一句话一行，后面跟着是哪几件。 */
function grouped(entries: readonly HandoverEntryAnswer[], wordsOf: (entry: HandoverEntryAnswer) => string | undefined): string[] {
  const byWords = new Map<string, string[]>();
  for (const entry of entries) {
    const words = wordsOf(entry);
    if (words !== undefined) byWords.set(words, [...(byWords.get(words) ?? []), entry.object]);
  }
  return [...byWords].map(([words, objects]) => `${words}（${objects.length} 件）：${numbersInWords(objects)}`);
}

const unfinished = (entry: HandoverEntryAnswer) =>
  entry.answerNotFormed === true || entry.outcome === 'HANDOVER_UNDECIDED' || (entry.segmentContinuationReference ?? '') !== '';

/**
 * 各件的答复说成几句话：登了几件、先前登过几件；没登成的、登了却没进段的、交出时海关没放行的各说是哪几件；没办完的说原样再提交。
 * unsent 是断在半路、没送出去的件数。
 */
export function handoverSheetWords(entries: readonly HandoverEntryAnswer[], unsent: number): { lines: string[]; warnings: string[] } {
  const count = (outcome: string) => entries.filter((entry) => entry.outcome === outcome).length;
  const registered = count('HANDOVER_REGISTERED');
  const existing = count('EXISTING_VERSION');
  const lines = [
    ...(registered > 0 ? [`新登记 ${registered} 件`] : []),
    ...(existing > 0 ? [`${existing} 件先前已经登过，没有重复登记`] : []),
  ];
  const toFinish = entries.filter(unfinished);
  const known = new Set(['HANDOVER_REGISTERED', 'EXISTING_VERSION', 'HANDOVER_UNDECIDED']);
  const warnings = [
    ...grouped(entries, (entry) => (known.has(entry.outcome) || unfinished(entry) ? undefined : (notRegisteredWords[entry.outcome] ?? `没登：${entry.outcome}`))),
    ...grouped(entries, (entry) =>
      entry.segmentEntryRefusal ? `交接登了，但${segmentRefusalWords[entry.segmentEntryRefusal] ?? `没有进段（${entry.segmentEntryRefusal}）`}` : undefined,
    ),
    ...grouped(entries, (entry) => (entry.gateReading ? gateWords[entry.gateReading.answer] : undefined)),
    ...(toFinish.length > 0 ? [`${toFinish.length} 件还没办完：${numbersInWords(toFinish.map((entry) => entry.object))}`] : []),
    ...(unsent > 0 ? [`还有 ${unsent} 件没有送出去`] : []),
    ...(toFinish.length > 0 || unsent > 0 ? ['什么都不用改，原样再提交一次：登过的不会重登，只补没办完的'] : []),
  ];
  return { lines, warnings };
}

export type HandoverSheetPost = (sheet: unknown) => Promise<ApiResult<HandoverSheetResponseBody>>;

const pageAnswer = (status: number, body: RegistrationResponseBody): ApiResult<RegistrationResponseBody> => ({ kind: 'outcome', status, body });

export async function submitHandoverSheet(
  snapshot: unknown,
  readers: GoodsNumberReaders,
  post: HandoverSheetPost,
): Promise<ApiResult<RegistrationResponseBody>> {
  const { objects: written, ...header } = snapshot as { objects: string[] } & Record<string, unknown>;
  const resolution = await resolveGoods(written, readers);
  if (resolution.kind === 'unavailable') return pageAnswer(200, { outcome: goodsLookupUnavailable });
  const { objects, problems, warnings } = resolution.goods;
  if (problems.length > 0 || objects.length === 0) return pageAnswer(200, { outcome: goodsNotRecognised, pageWarnings: problems });

  const entries: HandoverEntryAnswer[] = [];
  let status = 200;
  for (let start = 0; start < objects.length; start += handoverObjectsPerRequest) {
    const answer = await post({ ...header, objects: objects.slice(start, start + handoverObjectsPerRequest) });
    if (answer.kind !== 'outcome') {
      // 第一批就没答成，照原样交给面板说（没授予、没放行、断网各有各的话）；后面的批断了，前面登成的要说出来。
      if (start === 0) return answer;
      const words = handoverSheetWords(entries, objects.length - start);
      return pageAnswer(status, { outcome: 'ENTRIES_PROCESSED', pageLines: words.lines, pageWarnings: [...words.warnings, ...warnings] });
    }
    if (answer.status === 201) status = 201;
    entries.push(...answer.body.entries);
  }
  const words = handoverSheetWords(entries, 0);
  return pageAnswer(status, { outcome: 'ENTRIES_PROCESSED', pageLines: words.lines, pageWarnings: [...words.warnings, ...warnings] });
}
