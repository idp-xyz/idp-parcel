// 登一项新的、接着登下一期、更正一版：三样填的都是同一张表，差在带出来的是什么、版本号怎么排。
import type { ReferenceSeriesRecord, SeriesPublicationSchedule, SeriesRegistrationPayload } from './api';
import { blankLine, evened, lineIssues, linesOf, periodsOf, todayIn, wallText, type RateIssues, type RateLine } from './rate-lines';
import { nextVersionOf } from './series-form';
import { missedStarts } from './series-values';

export type RateKind = '' | 'EXCHANGE_RATE' | 'FUEL_RATE' | 'PUBLISHED_AMOUNT';
export interface RateDraft {
  kind: RateKind;
  id: string;
  /** 汇率是哪两种货币：只用来替人起编号，不送出去。 */
  pair: readonly [string, string];
  version: string;
  source: string;
  basis: { policyId: string; policyVersion: string } | null;
  currency: string;
  lines: RateLine[];
  /** 更正的理由。 */
  reason: string;
  /** 新的一项顺手定下多久公布一次；空着就先不定。 */
  cadence: string;
}
export type RateTurn =
  | { kind: 'new' }
  /** 接着 `base` 登：它的各期照旧带上，不摆出来改。 */
  | { kind: 'next'; base: ReferenceSeriesRecord }
  | { kind: 'correct'; base: ReferenceSeriesRecord };

const kindOf = (kind: string): RateKind => (kind === 'EXCHANGE_RATE' || kind === 'FUEL_RATE' || kind === 'PUBLISHED_AMOUNT' ? kind : '');

/** 顺着最近登的一版往下排；认不出规律的（如日期式）空着，由人起。 */
function versionAfter(versions: readonly ReferenceSeriesRecord[], base: ReferenceSeriesRecord): string {
  const latest = [...versions].sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt))[0] ?? base;
  return nextVersionOf(latest.seriesVersion, versions.map((v) => v.seriesVersion));
}

export const newDraft = (kind: RateKind = '', lines: RateLine[] = []): RateDraft => ({
  kind,
  id: '',
  pair: ['', ''],
  version: 'v1',
  source: '',
  basis: null,
  currency: '',
  lines: lines.length ? lines : [blankLine(todayIn())],
  reason: '',
  cadence: '',
});

const carried = (base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]): RateDraft => ({
  ...newDraft(kindOf(base.kind)),
  id: base.seriesId,
  version: versionAfter(versions, base),
  source: base.sourceIdentifier,
  basis: base.quoteBasisId && base.quoteBasisVersion ? { policyId: base.quoteBasisId, policyVersion: base.quoteBasisVersion } : null,
  currency: base.currency ?? '',
});

/** 登下一期：该从哪天起按公布周期排好，漏了几期就排几行；末期写了到哪天的从那天接上。拖进来、粘进来的几行优先。 */
export function nextDraft(base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[], schedule: SeriesPublicationSchedule | undefined, asOf: string, given: RateLine[] = []): RateDraft {
  const last = base.periods[base.periods.length - 1];
  const starts = last?.endsAt ? [last.endsAt] : last ? missedStarts(last.startsAt, schedule, asOf) : [];
  const lines = given.length ? given : evened(starts.map((start) => blankLine(wallText(start))));
  return { ...carried(base, versions), lines: lines.length ? lines : [blankLine()] };
}

export const correctionDraft = (base: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]): RateDraft => ({ ...carried(base, versions), lines: linesOf(base.periods) });

export type RateDraftIssues = Partial<Record<'kind' | 'id' | 'version' | 'source' | 'basis' | 'currency' | 'reason', string>> & { lines: RateIssues };

/** 还差哪几格。`taken` 是已经登过的编号：同一个编号再登是接着登下一期，不是新的一项。 */
export function rateDraftIssues(draft: RateDraft, turn: RateTurn, taken: ReadonlySet<string>, versions: readonly string[] = []): RateDraftIssues {
  const id = draft.id.trim();
  return {
    ...(draft.kind ? {} : { kind: '选一种' }),
    ...(draft.kind === 'EXCHANGE_RATE' && draft.pair[0] && draft.pair[0] === draft.pair[1] ? { id: '两种货币选成一样的了' } : !id ? { id: '要填' } : turn.kind === 'new' && taken.has(id) ? { id: '已经登过这一项，点开它「登下一期」' } : {}),
    ...(!draft.version.trim() ? { version: '要填，和以前的不一样' } : versions.includes(draft.version.trim()) ? { version: '这个版本号用过了' } : {}),
    ...(draft.source.trim() ? {} : { source: '写谁公布的' }),
    ...(draft.kind === 'EXCHANGE_RATE' && !(draft.basis?.policyId && draft.basis.policyVersion) ? { basis: '选一条' } : {}),
    ...(draft.kind === 'PUBLISHED_AMOUNT' && !/^[A-Z]{3}$/.test(draft.currency) ? { currency: '选币种' } : {}),
    ...(turn.kind === 'correct' && !draft.reason.trim() ? { reason: '写为什么更正，复核的同事会看' } : {}),
    lines: lineIssues(draft.lines, turn.kind === 'next' ? turn.base.periods : []),
  };
}
export const settled = ({ lines, ...rest }: RateDraftIssues) => !Object.keys(rest).length && !Object.keys(lines).length;

export function ratePayload(draft: RateDraft, turn: RateTurn): SeriesRegistrationPayload {
  return {
    seriesId: draft.id.trim(),
    seriesVersion: draft.version.trim(),
    kind: draft.kind,
    sourceIdentifier: draft.source.trim(),
    ...(draft.kind === 'EXCHANGE_RATE' && draft.basis ? { quoteBasis: { ...draft.basis } } : {}),
    ...(draft.kind === 'PUBLISHED_AMOUNT' ? { currency: draft.currency } : {}),
    periods: periodsOf(draft.lines, turn.kind === 'next' ? turn.base.periods : []),
    // 更正回指前一版的内容摘要，服务端据此认得更正的是哪一份。
    ...(turn.kind === 'correct' ? { correction: { priorVersion: turn.base.seriesVersion, priorFingerprint: turn.base.contentDigest, basis: draft.reason.trim() } } : {}),
  };
}

/** 填过的几行里第一行接着的是哪个数：登下一期时是在用的末期。 */
export const valueBefore = (turn: RateTurn) => (turn.kind === 'next' ? turn.base.periods[turn.base.periods.length - 1]?.value : undefined);
