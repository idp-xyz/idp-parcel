// 逐字段登记表单的纯逻辑（票 pricing-reference-series-operations/08）：草稿形状、从目录行预填更正
// 草稿、本地能判的结构问题、草稿 → 载荷。全部是纯函数，node:test 钉着；组件只负责摆。
//
// **本文件不算摘要、不裁证据等级、不铸引用令牌、不判领域规则**（票 04 红线；MCP-3 裁决四条之四）。
// `draftProblems` 只拦「送上去必然被 400 拒」的结构缺格——空字段、不像十进制的取值、解不出的
// 时刻、汇率没选口径、更正没写依据——判据同复核面板那句：本地拦住不是替服务端判断，是不把一个
// 必然被拒的请求送上去，那个 400 会与治理答案挤在同一格里。期次重叠、无上界不在末期、更正不得
// 换序列身份之类的领域规则**不在这里重写**：那是领域构造门的活，重写一遍就是两处口径。

import { currentDisplayTimeZone, wallTimeOf, wallTimeStoredOf, wallTimeTextOf, wallTimeToRfc3339 } from '../moment';
import type {
  ReferenceSeriesRecord,
  SeriesPeriodPayload,
  SeriesPublicationSchedule,
  SeriesRegistrationPayload,
} from './api';
import { missedStarts, valueCaution } from './series-values';

export type SeriesKindDraft = '' | 'FUEL_RATE' | 'EXCHANGE_RATE' | 'PUBLISHED_AMOUNT';

const seriesKinds: ReadonlyArray<Exclude<SeriesKindDraft, ''>> = ['FUEL_RATE', 'EXCHANGE_RATE', 'PUBLISHED_AMOUNT'];

function seriesKindOf(raw: string): SeriesKindDraft {
  return (seriesKinds as ReadonlyArray<string>).includes(raw) ? (raw as SeriesKindDraft) : '';
}

export interface PeriodDraft {
  startsAt: string;
  endsAt: string;
  value: string;
  evidenceRef: string;
  /** 止点是表单照下一期的起点补上的（原先空着）。只有这样的止点才跟着下一期走；人填的与册上带来的都是真止点，不替人改。 */
  endFollows?: boolean;
}

export interface QuoteBasisDraft {
  policyId: string;
  policyVersion: string;
}

export interface CorrectionDraft {
  priorVersion: string;
  /** 前版的内容摘要（目录行透出的 contentDigest），作回指的指纹带回（ADR-0108 Decision 五）。 */
  priorFingerprint: string;
  basis: string;
}

export interface SeriesDraft {
  seriesId: string;
  seriesVersion: string;
  kind: SeriesKindDraft;
  sourceIdentifier: string;
  quoteBasis: QuoteBasisDraft | null;
  /** 只对 PUBLISHED_AMOUNT 有意义：每期金额的币种（三位大写代码），由领域构造门判与方案一致。 */
  currency: string;
  periods: PeriodDraft[];
  correction: CorrectionDraft | null;
  /** 登下一期时在场：接着哪一版登、前面几期是从那一版原样带过来的。它不是更正，载荷里不回指。 */
  continues?: { version: string; carried: number };
  /** 预览时指名的对照版本；空即不指名（更正版本由服务端默认对它回指的那一版）。 */
  compareWithVersion: string;
}

export function emptyPeriodDraft(): PeriodDraft {
  return { startsAt: '', endsAt: '', value: '', evidenceRef: '' };
}

export function emptySeriesDraft(): SeriesDraft {
  return {
    seriesId: '',
    seriesVersion: '',
    kind: '',
    sourceIdentifier: '',
    quoteBasis: null,
    currency: '',
    periods: [emptyPeriodDraft()],
    correction: null,
    compareWithVersion: '',
  };
}

/** 册上的时刻写成表单里的文字：按呈现时区，零点只写日期。写回去对不上同一刻的（带毫秒）照原文给，不悄悄改数。 */
export function momentDraftOf(stored: string | undefined): string {
  if (stored === undefined) return '';
  const instant = new Date(stored);
  if (Number.isNaN(instant.getTime())) return stored;
  const text = wallTimeTextOf(wallTimeOf(instant, currentDisplayTimeZone())).replace(/ 00:00:00$/, '').replace(/:00$/, '');
  return Date.parse(normalizeMoment(text)) === instant.getTime() ? text : stored;
}

function periodDraftsOf(record: ReferenceSeriesRecord): PeriodDraft[] {
  return record.periods.map((period) => ({
    startsAt: momentDraftOf(period.startsAt),
    endsAt: momentDraftOf(period.endsAt),
    value: period.value,
    evidenceRef: period.evidenceRef ?? '',
  }));
}

function quoteBasisDraftOf(record: ReferenceSeriesRecord): QuoteBasisDraft | null {
  return record.quoteBasisId && record.quoteBasisVersion
    ? { policyId: record.quoteBasisId, policyVersion: record.quoteBasisVersion }
    : null;
}

/** 接着最新一版往下编的版本号：只认「字母 + 数字」这一种写法（v3 → v4），日期式的号猜不准，留空由人起。 */
export function nextVersionOf(latest: string, taken: readonly string[]): string {
  const match = /^([A-Za-z]*)(\d{1,6})$/.exec(latest);
  if (!match) return '';
  for (let number = Number(match[2]) + 1; ; number += 1) {
    const candidate = `${match[1]}${String(number).padStart(match[2].length, '0')}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

/** 接着登的那一版该叫什么：顺着最近登的一版往下数。看不出规律的留空，由人起。 */
function versionAfter(versions: readonly ReferenceSeriesRecord[], base: ReferenceSeriesRecord): string {
  const latest = [...versions].sort((left, right) => Date.parse(right.registeredAt) - Date.parse(left.registeredAt))[0] ?? base;
  return nextVersionOf(latest.seriesVersion, versions.map((row) => row.seriesVersion));
}

/**
 * 「登记下一期」的预填：在用那一版的期次全部带上——一版要自己管得住过去到将来，少带一期，那段时间的计费就取不到数——末期在新一期的
 * 起点收住，新一期的数值留空强制人填。不回指前版：接着往下登不是更正，对照版本取在用的那一版，预览时看得到差在哪。
 */
export function nextPeriodDraftOf(
  base: ReferenceSeriesRecord,
  versions: readonly ReferenceSeriesRecord[],
  schedule: SeriesPublicationSchedule | undefined,
  asOf: string,
): SeriesDraft {
  const carried = periodDraftsOf(base);
  const last = base.periods[base.periods.length - 1];
  // 末期有止点的，新一期就从止点接；没有止点的按公布周期推。
  const starts = last.endsAt !== undefined ? [last.endsAt] : missedStarts(last.startsAt, schedule, asOf);
  let periods = carried;
  for (const start of starts.length > 0 ? starts : ['']) {
    periods = withPeriodStart([...periods, emptyPeriodDraft()], periods.length, momentDraftOf(start || undefined));
  }
  return {
    seriesId: base.seriesId,
    seriesVersion: versionAfter(versions, base),
    kind: seriesKindOf(base.kind),
    sourceIdentifier: base.sourceIdentifier,
    quoteBasis: quoteBasisDraftOf(base),
    currency: base.currency ?? '',
    periods,
    correction: null,
    continues: { version: base.seriesVersion, carried: carried.length },
    compareWithVersion: base.seriesVersion,
  };
}

/**
 * 改一期的起点。前一期没有止点时照它补上，并一直跟着它走：除末期外都要有止点，分两格各填一遍只会填出缝或重叠。前一期自己有止点的
 * 不动——旺季金额到那天就停收，跟着下一段的起点走会把空档期也收进去。
 */
export function withPeriodStart(periods: readonly PeriodDraft[], index: number, startsAt: string): PeriodDraft[] {
  return periods.map((period, at) => {
    if (at === index) return { ...period, startsAt };
    if (at === index - 1 && (period.endFollows || period.endsAt === '')) return { ...period, endsAt: startsAt, endFollows: true };
    return period;
  });
}

/** 人自己改了止点，从此以他填的为准，不再跟着下一期。 */
export function withPeriodEnd(periods: readonly PeriodDraft[], index: number, endsAt: string): PeriodDraft[] {
  return periods.map((period, at) => (at === index ? { ...period, endsAt, endFollows: false } : period));
}

/** 加一期：从末期的止点接着。 */
export function withPeriodAdded(periods: readonly PeriodDraft[]): PeriodDraft[] {
  return [...periods, { ...emptyPeriodDraft(), startsAt: periods[periods.length - 1]?.endsAt ?? '' }];
}

/** 删一期。前一期的止点若是照它补的，改接再下一期，后面没有了就空回去；真止点留着，不把有期限的数值变成一直有效。 */
export function withPeriodRemoved(periods: readonly PeriodDraft[], index: number): PeriodDraft[] {
  const next = periods[index + 1];
  return periods
    .map((period, at) =>
      at === index - 1 && period.endFollows ? { ...period, endsAt: next?.startsAt ?? '', endFollows: next !== undefined } : period,
    )
    .filter((_, at) => at !== index);
}

/** 像是填错的数值与断开的期次，一条一句；只提醒，不挡登记。带过来的几期不再问。 */
export function draftCautions(draft: SeriesDraft): string[] {
  return draft.periods.flatMap((period, index) => {
    if (index < (draft.continues?.carried ?? 0)) return [];
    const cautions: string[] = [];
    const before = draft.periods[index - 1];
    // 按期公布的金额只在旺季有期次，两段之间空着是正常的。
    if (draft.kind !== 'PUBLISHED_AMOUNT' && before !== undefined && Date.parse(normalizeMoment(before.endsAt)) < Date.parse(normalizeMoment(period.startsAt))) {
      cautions.push(`第 ${index} 期到 ${before.endsAt.trim()} 为止，第 ${index + 1} 期从 ${period.startsAt.trim()} 才开始：中间没有数值，那段时间的计费算不出来`);
    }
    const caution = valueCaution(draft.kind, period.value.trim(), before?.value.trim());
    if (caution !== null) cautions.push(`第 ${index + 1} 期 ${period.value.trim()}：${caution}`);
    return cautions;
  });
}

/**
 * 「更正此版本」的预填：同一条序列、同一种类、同一来源与口径，**该版全部期次**照抄进草稿，更正
 * 回指自动带上（版本号 + 前版内容摘要作指纹），更正依据留空强制人填，新版本号
 * 顺着最近一版往下排——更正是新版本，不是改旧版本，页面上因此没有「编辑」。对照版本默认就是被更正的那一版。
 */
export function correctionDraftOf(record: ReferenceSeriesRecord, versions: readonly ReferenceSeriesRecord[]): SeriesDraft {
  return {
    seriesId: record.seriesId,
    seriesVersion: versionAfter(versions, record),
    kind: seriesKindOf(record.kind),
    sourceIdentifier: record.sourceIdentifier,
    quoteBasis: quoteBasisDraftOf(record),
    currency: record.currency ?? '',
    periods: periodDraftsOf(record),
    correction: {
      priorVersion: record.seriesVersion,
      priorFingerprint: record.contentDigest,
      basis: '',
    },
    compareWithVersion: record.seriesVersion,
  };
}

// 取值只认十进制文本，不认指数记法——与服务端 ParseDecimal 的入口一致（那边会拒 1e3）。
const decimalText = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
// 与服务端 NewCurrency 的形状一致：三位大写字母；只拦形状，币种是否与方案一致由领域判。
const currencyCode = /^[A-Z]{3}$/;

/**
 * 没写时区的日期与时刻按呈现时区算，只填到天的取那天零点：页面上所有时刻都按这个时区显示，照着公告填 11-30 的人要的就是
 * 这里的 11-30 零点。自己带了时区的原样交给服务端解。
 */
export function normalizeMoment(raw: string): string {
  const text = raw.trim();
  return wallTimeToRfc3339(dateOnly.test(text) ? `${text}T00:00:00` : wallTimeStoredOf(text), currentDisplayTimeZone()) ?? text;
}

function parsableMoment(raw: string): boolean {
  const text = normalizeMoment(raw);
  return text !== '' && !Number.isNaN(Date.parse(text));
}

/**
 * 本地能判的结构问题，一条一句；空数组即可送。**只拦必然 400 的缺格**，不重写领域规则
 * （见文件头）。
 */
export function draftProblems(draft: SeriesDraft): string[] {
  const problems: string[] = [];
  if (draft.seriesId.trim() === '') problems.push('请填名称');
  if (draft.seriesVersion.trim() === '') problems.push('请填版本号');
  if (draft.kind === '') problems.push('请选种类');
  if (draft.sourceIdentifier.trim() === '') problems.push('请填数据来源');
  if (draft.kind === 'EXCHANGE_RATE' && draft.quoteBasis === null) {
    problems.push('汇率要选一版定了汇率口径的价格政策');
  }
  if (draft.kind === 'PUBLISHED_AMOUNT' && !currencyCode.test(draft.currency.trim())) {
    problems.push('按期公布的金额要选币种，与用到它的价格表一致');
  }
  if (draft.periods.length === 0) problems.push('至少填一期数值');
  draft.periods.forEach((period, index) => {
    const label = `第 ${index + 1} 期`;
    if (period.startsAt.trim() === '') problems.push(`${label}起点要填`);
    else if (!parsableMoment(period.startsAt)) problems.push(`${label}起点格式不对，填成 2026-11-01 或 2026-11-01 08:00`);
    if (period.endsAt.trim() !== '' && !parsableMoment(period.endsAt)) {
      problems.push(`${label}止点格式不对，填成 2026-11-01 或 2026-11-01 08:00（最后一期可留空）`);
    }
    if (period.value.trim() === '') problems.push(`${label}数值要填`);
    else if (!decimalText.test(period.value.trim())) problems.push(`${label}数值只能是数字，如 20.25`);
  });
  if (draft.correction !== null) {
    if (draft.correction.priorVersion.trim() === '') problems.push('更正要指明是更正哪一版');
    if (draft.correction.basis.trim() === '') problems.push('请写更正理由');
    if (
      draft.correction.priorVersion.trim() !== '' &&
      draft.correction.priorVersion.trim() === draft.seriesVersion.trim()
    ) {
      problems.push('新版本号不能与被更正的版本相同');
    }
  }
  return problems;
}

function periodPayloadOf(period: PeriodDraft): SeriesPeriodPayload {
  const payload: SeriesPeriodPayload = {
    startsAt: normalizeMoment(period.startsAt),
    value: period.value.trim(),
  };
  if (period.endsAt.trim() !== '') payload.endsAt = normalizeMoment(period.endsAt);
  if (period.evidenceRef.trim() !== '') payload.evidenceRef = period.evidenceRef.trim();
  return payload;
}

/**
 * 草稿 → 产品定义的载荷。可缺的键缺席而不是空串：服务端按键在场与否分辨「没有」，空串会被当成
 * 一个填了空的值送进构造门。**载荷里没有身份**：租户与登记责任方由接入渠道的操作者信封给。
 */
export function payloadOf(draft: SeriesDraft): SeriesRegistrationPayload {
  const payload: SeriesRegistrationPayload = {
    seriesId: draft.seriesId.trim(),
    seriesVersion: draft.seriesVersion.trim(),
    kind: draft.kind,
    sourceIdentifier: draft.sourceIdentifier.trim(),
    periods: draft.periods.map(periodPayloadOf),
  };
  if (draft.quoteBasis !== null) {
    payload.quoteBasis = {
      policyId: draft.quoteBasis.policyId,
      policyVersion: draft.quoteBasis.policyVersion,
    };
  }
  if (draft.kind === 'PUBLISHED_AMOUNT' && draft.currency.trim() !== '') {
    payload.currency = draft.currency.trim();
  }
  if (draft.correction !== null) {
    payload.correction = {
      priorVersion: draft.correction.priorVersion.trim(),
      basis: draft.correction.basis.trim(),
    };
    if (draft.correction.priorFingerprint !== '') {
      payload.correction.priorFingerprint = draft.correction.priorFingerprint;
    }
  }
  if (draft.compareWithVersion.trim() !== '') {
    payload.compareWithVersion = draft.compareWithVersion.trim();
  }
  return payload;
}

/**
 * 载荷的稳定文本，用来判「预览过的是不是眼前这一份」：预览之后再改一格，预览就作废，登记按钮
 * 收回。它**不是摘要**，只是页面自己比对两份载荷用的键；内容摘要只有服务端算。
 */
export function payloadKey(payload: SeriesRegistrationPayload): string {
  return JSON.stringify(payload, Object.keys(flatten(payload)).sort());
}

function flatten(value: unknown, into: Record<string, true> = {}): Record<string, true> {
  if (Array.isArray(value)) {
    value.forEach((item) => flatten(item, into));
  } else if (value !== null && typeof value === 'object') {
    Object.entries(value as Record<string, unknown>).forEach(([key, nested]) => {
      into[key] = true;
      flatten(nested, into);
    });
  }
  return into;
}
