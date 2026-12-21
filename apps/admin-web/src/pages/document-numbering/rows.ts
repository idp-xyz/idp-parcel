// 「设置 → 编号规则 → 单据编号」的行模型、格式读法、版本次序与答复话术（ADR-0355 决定五至八）。纯逻辑，node:test 钉着；页面只负责摆。
//
// 格式（模板）的合法与否只由服务端判（预览口与登记口，文法只在平台库一处，ADR-0355 决定四）。这里把模板拆成「字面 + 部件」
// 只为了**读给人听**：`P{yyyy}{mm}{dd}{seq:6}` 读成「P · 年 月 日 · 6 位流水」。拆不认识的部件原样露出，不判它错——
// 判错是预览口的事，前端另判一份就会在平台加部件那天与服务端说两样话。

import { formatPartsOf } from './format-builder';
import { compareEnablementTimes as compareTimes } from '../reference-data/enablement';
import { operatorRefusalMessage, isOperatorRefusal } from '../../auth/access-refusal';
import { shortPrincipalRef } from '../../components/principal-ref';
import type { TechnicalRow } from '../../components/TechnicalDetails';
import {
  checkAlgorithmShortWords,
  contextTokenWord,
  documentTypeAreaWords,
  documentTypeWords,
  genericIssuerWord,
  issuerWordsByType,
  registrationRejectionWords,
  resetPeriodWords,
  resetSentenceFrom,
  templateTokenWords,
} from '../../vocabulary/document-numbering';
import { matchesSearch } from '../party/list-order';
import { formatInstant } from '../moment';
import { noOperatorNames, type OperatorNames } from '../operator-access/operator-names';
import type {
  ApiResult,
  CheckAlgorithm,
  ContextTokenRecord,
  DocumentNumberingReadBody,
  DocumentTypeRecord,
  PreviewBody,
  PreviewOverlapRecord,
  RuleRegistrationBody,
  RuleSource,
  RuleVersionRecord,
  ScrambleSecretGenerationBody,
  TimeZoneRegistrationBody,
  TimeZoneVersionRecord,
} from './api';

// —— 单据类型的叫法 ——

export interface DocumentTypeName {
  name: string;
  numberName: string;
  /** 词典里有没有这一类。没有时 name 是类型代码原样，页面另说一句，不冒充中文叫法。 */
  known: boolean;
}

export function documentTypeNameOf(code: string): DocumentTypeName {
  const words = documentTypeWords[code];
  return words ? { ...words, known: true } : { name: code, numberName: '单据号', known: false };
}

/** 这一类单据用在哪一块业务上；词典里没有的答空串。 */
export function documentTypeAreaOf(code: string): string {
  return documentTypeAreaWords[code] ?? '';
}

// —— 格式的读法 ——

export type TemplateSegment =
  { kind: 'literal'; text: string } | { kind: 'token'; raw: string; label: string; date: boolean; known: boolean };

// 与平台库的部件写法同形（`{名}` 或 `{名:位数}`）；只用来切分，不用来判合法。
const tokenPattern = /\{([a-z0-9]+)(?::(\d+))?\}/g;

const dateTokens = new Set(['yyyy', 'yy', 'mm', 'dd', 'q', 'hh', 'mi', 'ss', 'ms', 'fy', 'fyyy']);

// 平台库在没写位数时的取法：加扰流水 6 位、随机数 4 位；普通流水不补零。
const defaultWidths: Record<string, number> = { seqx: 6, seqx36: 6, rand: 4 };

const contextTokenNames = new Set(['le', 'site', 'owner']);

function tokenLabel(name: string, width: number | undefined, documentType?: string): { label: string; known: boolean } {
  const word = templateTokenWords[name];
  if (word === undefined) return { label: `{${name}}`, known: false };
  // 知道是哪类单据时说准是谁的代码：同是 {site}，交接单上是网点、入库预报上是仓。
  if (documentType !== undefined && contextTokenNames.has(name))
    return { label: `${contextTokenWord(documentType, name)}代码`, known: true };
  if (name === 'yy') return { label: '年（两位）', known: true };
  if (name === 'seq' || name === 'seq36') {
    return { label: width ? `${width} 位${word}` : word, known: true };
  }
  const effective = width ?? defaultWidths[name];
  if (effective !== undefined) return { label: `${effective} 位${word}`, known: true };
  return { label: word, known: true };
}

/** 把一份模板拆成字面与部件。空模板答空数组。给了单据类型，随开立方取值的部件按那一类的叫法读。 */
export function templateSegmentsOf(template: string, documentType?: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let cursor = 0;
  for (const match of template.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > cursor) segments.push({ kind: 'literal', text: template.slice(cursor, index) });
    const name = match[1];
    const width = match[2] !== undefined ? Number(match[2]) : undefined;
    const { label, known } = tokenLabel(name, width, documentType);
    segments.push({ kind: 'token', raw: match[0], label, date: dateTokens.has(name), known });
    cursor = index + match[0].length;
  }
  if (cursor < template.length) segments.push({ kind: 'literal', text: template.slice(cursor) });
  return segments;
}

/** 一句话读出格式：「P · 年 月 日 · 6 位流水」。字面原样，相邻的日期部件并成一组，组间用间隔点。 */
export function templateReading(template: string, documentType?: string): string {
  const groups: string[] = [];
  let lastWasDate = false;
  for (const segment of templateSegmentsOf(template, documentType)) {
    if (segment.kind === 'literal') {
      groups.push(segment.text);
      lastWasDate = false;
    } else if (segment.date && lastWasDate) {
      groups[groups.length - 1] += ` ${segment.label}`;
    } else {
      groups.push(segment.label);
      lastWasDate = segment.date;
    }
  }
  return groups.join(' · ');
}

// —— 时区与登记人 ——

/**
 * 「中国标准时间」；拿不到中文名时原样交回 IANA 名（时区是租户取值，产品不另建城市表）。名字按 at 那一刻取：同一个区
 * 冬夏叫法不同，几十年前的叫法也可能对不上今天的偏移，所以不拿一个固定的老时刻去问。ICU 给不出中文名时答的是
 * 「GMT-11:00」一类偏移串，那不是名字，同样交回 IANA 名。
 */
export function zoneWords(zone: string | undefined, at: Date = new Date()): string {
  if (!zone) return '—';
  try {
    const name = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, timeZoneName: 'long' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    if (!name || name === zone || /^(GMT|UTC)([+-]|$)/.test(name)) return zone;
    return name;
  } catch {
    return zone;
  }
}

/**
 * 登记人：受控登记命令说「受控登记命令」；操作者登了姓名的示姓名，没登的取短名（全文由调用处放进 title）。
 * `names` 按「发行方#sub」找——登记人一格去掉 `OPERATOR/` 前缀正是这个串。
 */
export function registrantWords(ref: string, names: OperatorNames = noOperatorNames): string {
  if (ref.startsWith('CONTROLLED-CLI/')) return '受控登记命令';
  const operator = ref.startsWith('OPERATOR/') ? ref.slice('OPERATOR/'.length) : ref;
  return names.get(operator) ?? shortPrincipalRef(operator);
}

// —— 行模型 ——

export interface DateZoneCell {
  /** 列上的一句。 */
  short: string;
  /** 详情里的完整一句。 */
  sentence: string;
  /** 这一类此刻开立会不会不带号（单据编号时区未配置、又没有开立方业务时区可用）。 */
  withoutNumber: boolean;
}

export function dateZoneOf(record: DocumentTypeRecord): DateZoneCell {
  const zone = record.dateTimeZone;
  const configured = zone.numberingTimeZoneStatus === 'CONFIGURED';
  const tenantZone = configured ? zoneWords(zone.numberingTimeZone) : '';
  if (zone.source === 'ISSUER_BUSINESS_TIME_ZONE') {
    const issuer = issuerWordsByType[record.documentType] ?? genericIssuerWord;
    return configured
      ? {
          short: `${issuer}的业务时区`,
          sentence: `按开立这张单的${issuer}登记的业务时区出日期；${issuer}没登业务时区时，按单据编号时区（${tenantZone}）。`,
          withoutNumber: false,
        }
      : {
          short: `${issuer}的业务时区`,
          sentence: `按开立这张单的${issuer}登记的业务时区出日期；${issuer}没登业务时区、单据编号时区又未配置时，开立照常但不带单据号。`,
          withoutNumber: false,
        };
  }
  return configured
    ? { short: tenantZone, sentence: `按本公司的单据编号时区（${tenantZone}）出日期。`, withoutNumber: false }
    : {
        short: '单据编号时区未配置',
        sentence: '这一类单据没有开立方业务时区，日期按本公司的单据编号时区出；单据编号时区未配置，此刻开立照常但不带单据号，事后也不补。',
        withoutNumber: true,
      };
}

export interface ResetWords {
  short: string;
  sentence: string;
}

export function resetWordsOf(code: string | undefined, startSequence: number = 1): ResetWords {
  if (code === undefined || code === '') return { short: '—', sentence: '' };
  const words = resetPeriodWords[code] ?? { short: code, sentence: '' };
  return startSequence > 1 ? { short: words.short, sentence: resetSentenceFrom(code, startSequence) } : words;
}

// —— 起始流水、校验位与用量 ——

export const MIN_START_SEQUENCE = 1;
export const MAX_START_SEQUENCE = 999_999_999_999;

const checkAlgorithms: ReadonlySet<string> = new Set<CheckAlgorithm>(['NONE', 'MOD10', 'LUHN', 'MOD11']);

/** 读口没带这一格（旧后端）或带了认不出的值时按不带校验位读。 */
export function checkAlgorithmOf(value: string | undefined): CheckAlgorithm {
  return value !== undefined && checkAlgorithms.has(value) ? (value as CheckAlgorithm) : 'NONE';
}

/** 读口没带这一格（旧后端）时按从 1 数起读。 */
export function startSequenceOf(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= MIN_START_SEQUENCE ? Math.trunc(value) : MIN_START_SEQUENCE;
}

/** 一版规则在格式之外的两格，凑成一句短话；都是默认值时答空串。 */
export function ruleExtrasWords(startSequence: number, checkAlgorithm: CheckAlgorithm): string {
  const words: string[] = [];
  if (startSequence > MIN_START_SEQUENCE) words.push(`流水从 ${startSequence} 数起`);
  if (checkAlgorithm !== 'NONE') words.push(`校验位 ${checkAlgorithmShortWords[checkAlgorithm] ?? checkAlgorithm}`);
  return words.join('，');
}

/** 周期键读成人话：20261102 → 2026-11-02，202611 → 2026-11，2026Q4 → 2026 年第 4 季，2026 → 2026 年，空串 → 不分周期。 */
export function periodWords(period: string): string {
  if (period === '') return '不分周期';
  let match = /^(\d{4})(\d{2})(\d{2})$/.exec(period);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = /^(\d{4})(\d{2})$/.exec(period);
  if (match) return `${match[1]}-${match[2]}`;
  match = /^(\d{4})Q(\d)$/.exec(period);
  if (match) return `${match[1]} 年第 ${match[2]} 季`;
  match = /^(\d{4})$/.exec(period);
  if (match) return `${match[1]} 年`;
  return period;
}

export interface UsageRow {
  key: string;
  period: string;
  periodWords: string;
  /** 这一行是不是本期（读口答的本期周期键）。 */
  current: boolean;
  /** 号段叫什么：「网点 SYN-NODE-A」；不分号段的那一条是空串。 */
  seriesWords: string;
  lastSequence: number;
  /** 本期的行才有：这条号段下一个流水。不到起始流水就从起始流水起。 */
  nextSequence?: number;
  lastNumber?: string;
  lastIssuedAt: string;
}

export interface UsageView {
  rows: UsageRow[];
  /** 读口答不出本期（单据编号时区未配置）时为假，行里就都不标本期。 */
  periodKnown: boolean;
  /** 列表那一格的短话。 */
  short: string;
  /** 本期一个号也没出时的一句话：本期是哪一期、第一个号用哪个流水。本期出过号或认不出本期时为空串。 */
  idleNote: string;
}

export function usageViewOf(record: DocumentTypeRecord): UsageView {
  const startSequence = startSequenceOf(record.startSequence);
  const periodKnown = record.currentPeriod !== undefined;
  const needed = new Set<string>(formatPartsOf(record.template).flatMap((p) => (p.kind === 'context' ? [p.token] : [])));
  const rows: UsageRow[] = (record.usage ?? []).map((usage) => {
    // 同一个周期内也可能从共享号段切换为按客户、网点等分段。
    const sameSeries = needed.size === usage.series.length && usage.series.every((v) => needed.has(v.token));
    const current = periodKnown && usage.period === record.currentPeriod && sameSeries;
    return {
      key: `${usage.period}|${usage.series.map((value) => `${value.token}=${value.value}`).join('|')}`,
      period: usage.period,
      periodWords: periodWords(usage.period),
      current,
      seriesWords: usage.series.map((value) => `${contextTokenWord(record.documentType, value.token)} ${value.value}`).join('，'),
      lastSequence: usage.lastSequence,
      ...(current ? { nextSequence: Math.max(usage.lastSequence + 1, startSequence) } : {}),
      ...(usage.lastNumber ? { lastNumber: usage.lastNumber } : {}),
      lastIssuedAt: usage.lastIssuedAt,
    };
  });
  const inPeriod = rows.filter((row) => row.current);
  let short: string;
  if (rows.length >= 20) short = '查看完整号段';
  else if (!periodKnown) short = rows.length === 0 ? '—' : `最近到 ${rows[0].lastSequence}`;
  else if (inPeriod.length === 0) short = '本期未出号';
  else if (inPeriod.length === 1 && inPeriod[0].seriesWords === '') short = `本期到 ${inPeriod[0].lastSequence}`;
  else short = `本期 ${inPeriod.length} 条号段`;
  let idleNote = '';
  if (rows.length < 20 && periodKnown && inPeriod.length === 0) {
    idleNote =
      record.currentPeriod === ''
        ? `还没出过号，第一个号用流水 ${startSequence}。`
        : `本期（${periodWords(record.currentPeriod ?? '')}）还没出号，第一个号用流水 ${startSequence}。`;
  }
  return { rows, periodKnown, short, idleNote };
}

export interface RuleRow {
  code: string;
  type: DocumentTypeName;
  area: string;
  source: RuleSource;
  template: string;
  defaultTemplate: string;
  startSequence: number;
  checkAlgorithm: CheckAlgorithm;
  /** 这类单据的格式里可以用的随开立方取值的部件。 */
  contextTokens: ContextTokenRecord[];
  effectiveFrom?: string;
  reset: ResetWords;
  dateZone: DateZoneCell;
  sample?: string;
  usage: UsageView;
  record: DocumentTypeRecord;
}

export function ruleRowsOf(body: DocumentNumberingReadBody): RuleRow[] {
  return body.documentTypes.map((record) => ({
    code: record.documentType,
    type: documentTypeNameOf(record.documentType),
    area: documentTypeAreaOf(record.documentType),
    source: record.source,
    template: record.template,
    defaultTemplate: record.defaultTemplate,
    startSequence: startSequenceOf(record.startSequence),
    checkAlgorithm: checkAlgorithmOf(record.checkAlgorithm),
    contextTokens: record.context ?? [],
    effectiveFrom: record.effectiveFrom,
    reset: resetWordsOf(record.resetPeriod, startSequenceOf(record.startSequence)),
    dateZone: dateZoneOf(record),
    sample: record.sample,
    usage: usageViewOf(record),
    record,
  }));
}

export type SourceFilter = 'ALL' | RuleSource;

export function filterRuleRows(rows: readonly RuleRow[], filter: { search: string; source: SourceFilter }): RuleRow[] {
  return rows.filter(
    (row) =>
      (filter.source === 'ALL' || row.source === filter.source) &&
      matchesSearch(filter.search, [
        row.type.name,
        row.type.numberName,
        row.area,
        row.sample ?? '',
        row.template,
        templateReading(row.template, row.code),
        row.code,
      ]),
  );
}

export interface RuleCounts {
  total: number;
  tenantRule: number;
  productDefault: number;
  withoutNumber: number;
}

export function countRuleRows(rows: readonly RuleRow[]): RuleCounts {
  return {
    total: rows.length,
    tenantRule: rows.filter((row) => row.source === 'TENANT_RULE').length,
    productDefault: rows.filter((row) => row.source === 'PRODUCT_DEFAULT').length,
    withoutNumber: rows.filter((row) => row.dateZone.withoutNumber).length,
  };
}

export function ruleCountSummary(total: number, shown: number): string {
  return shown === total ? `共 ${total} 类单据` : `显示 ${shown} / 共 ${total} 类单据`;
}

// —— 历次版本 ——

/** 一版此刻的处境：词取用语词典总表（生效中 / 未生效 / 已替代）。 */
export type VersionStanding = 'WITHDRAWN' | 'IN_FORCE' | 'NOT_YET_EFFECTIVE' | 'SUPERSEDED';

export interface RuleHistoryEntry {
  key: string;
  /** 产品默认那一行没有生效时刻与登记人。 */
  productDefault: boolean;
  template: string;
  /** 格式之外的两格凑成的短话（ruleExtrasWords）；都是默认值时为空串。 */
  extras: string;
  effectiveFrom?: string;
  registeredBy?: string;
  registeredAt?: string;
  standing: VersionStanding;
}

/** 与服务端同一判法：生效时刻不晚于 at 的版本里取最后一版（版本按生效时刻升序，生效时刻两两不同）。 */
function inForceIndex(effectiveFroms: readonly { effectiveFrom: string; withdrawal?: unknown }[], at: string): number {
  let found = -1;
  effectiveFroms.forEach((value, index) => {
    if (!value.withdrawal && compareTimes(value.effectiveFrom, at) <= 0) found = index;
  });
  return found;
}

function standingOf(index: number, inForce: number, effectiveFrom: string, at: string): VersionStanding {
  if (compareTimes(effectiveFrom, at) > 0) return 'NOT_YET_EFFECTIVE';
  return index === inForce ? 'IN_FORCE' : 'SUPERSEDED';
}

/**
 * 历次规则版本，新的在上，最底下垫一行产品默认：产品默认是本公司没登任何版本、或登的版本都还没到生效时刻时用的那一份。
 * 产品默认的处境按读口答的来源定，不自己再算一遍。
 */
export function ruleHistoryOf(record: DocumentTypeRecord, at: string): RuleHistoryEntry[] {
  const versions = [...record.versions].sort((left, right) => compareTimes(left.effectiveFrom, right.effectiveFrom));
  const inForce = inForceIndex(versions, at);
  const entries: RuleHistoryEntry[] = versions.map((version: RuleVersionRecord, index) => ({
    key: `${version.effectiveFrom}|${version.template}`,
    productDefault: false,
    template: version.template,
    extras: ruleExtrasWords(startSequenceOf(version.startSequence), checkAlgorithmOf(version.checkAlgorithm)),
    effectiveFrom: version.effectiveFrom,
    registeredBy: version.registeredBy,
    registeredAt: version.registeredAt,
    standing: version.withdrawal ? 'WITHDRAWN' : standingOf(index, inForce, version.effectiveFrom, at),
  }));
  entries.reverse();
  entries.push({
    key: 'PRODUCT_DEFAULT',
    productDefault: true,
    template: record.defaultTemplate,
    extras: '',
    standing: record.source === 'PRODUCT_DEFAULT' ? 'IN_FORCE' : 'SUPERSEDED',
  });
  return entries;
}

export interface TimeZoneHistoryEntry {
  key: string;
  timeZone: string;
  effectiveFrom: string;
  registeredBy: string;
  registeredAt: string;
  standing: VersionStanding;
}

export function timeZoneHistoryOf(versions: readonly TimeZoneVersionRecord[], at: string): TimeZoneHistoryEntry[] {
  const sorted = [...versions].sort((left, right) => compareTimes(left.effectiveFrom, right.effectiveFrom));
  const inForce = inForceIndex(sorted, at);
  return sorted
    .map((version, index) => ({
      key: `${version.effectiveFrom}|${version.timeZone}`,
      timeZone: version.timeZone,
      effectiveFrom: version.effectiveFrom,
      registeredBy: version.registeredBy,
      registeredAt: version.registeredAt,
      standing: version.withdrawal ? 'WITHDRAWN' : standingOf(index, inForce, version.effectiveFrom, at),
    }))
    .reverse();
}

/** 单据编号时区此刻的一句（页头与对话框共用）。未配置时若已有将来才生效的一版，如实说出来。 */
export interface NumberingZoneState {
  configured: boolean;
  /** 已配置时是「中国标准时间」。 */
  current?: string;
  currentZone?: string;
  /** 未配置但已登了将来才生效的一版：那一版的时区与生效时刻。 */
  upcoming?: { zone: string; effectiveFrom: string };
}

export function numberingZoneStateOf(body: DocumentNumberingReadBody): NumberingZoneState {
  const zone = body.numberingTimeZone;
  if (zone.status === 'CONFIGURED' && zone.timeZone) {
    return { configured: true, current: zoneWords(zone.timeZone), currentZone: zone.timeZone };
  }
  const upcoming = timeZoneHistoryOf(body.numberingTimeZoneVersions, body.at)
    .filter((entry) => entry.standing === 'NOT_YET_EFFECTIVE')
    .pop();
  return upcoming
    ? { configured: false, upcoming: { zone: upcoming.timeZone, effectiveFrom: upcoming.effectiveFrom } }
    : { configured: false };
}

export const numberingZoneMissingSentence = '单据编号时区未配置——开立方没有业务时区的单据（如运单、异常案件）暂不带单据号。';

// —— 新格式表单 ——

/** 一版规则的三格：格式、起始流水、校验位算法。 */
export interface RuleDraft {
  template: string;
  startSequence: number;
  checkAlgorithm: CheckAlgorithm;
}

export function templateProblem(draft: RuleDraft, current: RuleDraft): string | null {
  if (draft.template.trim() === '') return '格式还是空的：至少要有一段流水号';
  if (
    draft.template === current.template &&
    draft.startSequence === current.startSequence &&
    draft.checkAlgorithm === current.checkAlgorithm
  ) {
    return '格式、起始流水与校验位都和此刻用的一样，不用再登记';
  }
  return null;
}

/** 起始流水框里的字落成数：空着或不是 1 到上限之间的整数答 null。 */
export function startSequenceFrom(input: string): number | null {
  const text = input.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= MIN_START_SEQUENCE && value <= MAX_START_SEQUENCE ? value : null;
}

export function startSequenceProblem(input: string): string | null {
  return startSequenceFrom(input) === null ? `填 ${MIN_START_SEQUENCE} 到 ${MAX_START_SEQUENCE} 之间的整数` : null;
}

export function effectiveFromProblem(wallTime: string, instant: string | null): string | null {
  if (wallTime.trim() === '') return '填从什么时候起用';
  if (instant === null) return '时刻写法不对';
  return null;
}

/** 某一时刻在给定时区里的墙钟（`YYYY-MM-DDTHH:mm`），给 datetime-local 用。 */
export function wallTimeIn(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '00';
  const hour = read('hour') === '24' ? '00' : read('hour');
  return `${read('year')}-${read('month')}-${read('day')}T${hour}:${read('minute')}`;
}

/** 给定时区里下个月 1 日零点的墙钟：按月重排的格式最常从这一刻换。 */
export function nextMonthStartWallTime(instant: Date, timeZone: string): string {
  const [date] = wallTimeIn(instant, timeZone).split('T');
  const [year, month] = date.split('-').map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00`;
}

// —— 答复的话 ——

/** 一次读、预览或登记没形成业务答案时的那句话；码与 HTTP 状态另进技术详情，不上句子。 */
export function failureWords(answer: Exclude<ApiResult<unknown>, { kind: 'outcome' }>, what: string): string {
  if (answer.kind === 'unconfigured') return `${what}：这一口的接入渠道尚未配置，要部署方配置后才能用。`;
  if (isOperatorRefusal(answer)) return operatorRefusalMessage(answer.kind, what);
  if (answer.kind === 'callerProblem') {
    if (answer.code === 'REVIEW_CHANGED') return '规则、时区或预览已变化。请刷新并重新核对后再提交。';
    if (answer.code === 'SCHEDULE_CLOSED') return '生效时间已过或计划已撤回，请刷新后查看最新状态。';
    if (answer.code === 'CHANGE_INVALID') return '变更信息不完整，请核对生效时间和原因。';
    const words = registrationRejectionWords[answer.code];
    if (words) return words;
    return answer.detail ?? `${what}：服务端认为这次请求的写法不对，请刷新页面后重试。`;
  }
  if (answer.kind === 'noAnswer') return `${what}：服务端没有形成答案，什么也没有落，可稍后重试。`;
  return `${what}：请求没有到达服务端（${answer.message}）。`;
}

export function failureTechnicalRows(answer: ApiResult<unknown>): TechnicalRow[] {
  if (answer.kind === 'callerProblem' || answer.kind === 'noAnswer') {
    return [
      { label: 'HTTP 状态', value: String(answer.status) },
      { label: '问题码', value: answer.code },
    ];
  }
  return [];
}

export type PreviewView =
  | { kind: 'sample'; sample: string; zone: string; at: string; reset: ResetWords; overlaps: PreviewOverlapRecord[]; contextRoom?: number }
  | { kind: 'rejected'; reason: string; words: string }
  | { kind: 'noZone'; reset: ResetWords }
  | { kind: 'failed'; words: string; technical: TechnicalRow[] };

/** startSequence 是这一次预览带去的起始流水：「流水重排」那一句照它说。 */
export function previewViewOf(answer: ApiResult<PreviewBody>, startSequence: number = 1): PreviewView {
  if (answer.kind !== 'outcome') {
    return { kind: 'failed', words: failureWords(answer, '预览'), technical: failureTechnicalRows(answer) };
  }
  const body = answer.body;
  switch (body.outcome) {
    case 'PREVIEW_RENDERED':
      return {
        kind: 'sample',
        sample: body.sample,
        zone: zoneWords(body.timeZone),
        at: body.at,
        reset: resetWordsOf(body.resetPeriod, startSequence),
        overlaps: body.overlaps ?? [],
        ...(body.contextRoom !== undefined ? { contextRoom: body.contextRoom } : {}),
      };
    case 'PREVIEW_REJECTED':
      return {
        kind: 'rejected',
        reason: body.reason,
        words: registrationRejectionWords[body.reason] ?? '这个格式登记不上，服务端给的理由界面还不认识；请把技术详情里的码报给产品支持。',
      };
    case 'NUMBERING_TIME_ZONE_NOT_CONFIGURED':
      return { kind: 'noZone', reset: resetWordsOf(body.resetPeriod, startSequence) };
    default:
      return { kind: 'failed', words: '预览答了一个界面不认识的结果；请刷新页面后重试。', technical: [] };
  }
}

/** 重叠提示里那一份早先格式的叫法：「产品默认格式」或「2026-11-01 … 起的本公司格式」。 */
export function overlapSourceWords(overlap: PreviewOverlapRecord): string {
  if (overlap.source === 'PRODUCT_DEFAULT' || !overlap.effectiveFrom) return '产品默认格式';
  return `${formatInstant(overlap.effectiveFrom)} 起的本公司格式`;
}

export interface RegistrationAnswerView {
  /** 册上已有这一版（新登或原本就有）：页面重读规则册。 */
  landed: boolean;
  /** 业务上成了（新登）还是没成；决定话的语气。 */
  tone: 'success' | 'info' | 'warning';
  words: string;
  technical: TechnicalRow[];
}

export function ruleRegistrationAnswerOf(answer: ApiResult<RuleRegistrationBody>, type: DocumentTypeName): RegistrationAnswerView {
  if (answer.kind !== 'outcome') {
    return { landed: false, tone: 'warning', words: failureWords(answer, '登记新格式'), technical: failureTechnicalRows(answer) };
  }
  const version = answer.body.version;
  const from = version ? formatInstant(version.effectiveFrom) : '';
  switch (answer.body.outcome) {
    case 'VERSION_REGISTERED':
      return {
        landed: true,
        tone: 'success',
        words: `已登记：自 ${from} 起，新开立的${type.name}按新格式出${type.numberName}；已开立的${type.numberName}不变。`,
        technical: [],
      };
    case 'VERSION_EXISTING':
      return { landed: true, tone: 'info', words: `册上已有完全相同的一版（同一格式、${from} 起），没有重复登记。`, technical: [] };
    case 'EFFECTIVE_FROM_TAKEN':
      return {
        landed: false,
        tone: 'warning',
        words: `${from} 这个生效时刻已经登过另一份格式（${templateReading(version?.template ?? '')}）；规则只增不改，请换一个生效时刻。`,
        technical: [],
      };
    default:
      return { landed: false, tone: 'warning', words: '登记口答了一个界面不认识的结果；请刷新页面看册上现状。', technical: [] };
  }
}

export function timeZoneRegistrationAnswerOf(answer: ApiResult<TimeZoneRegistrationBody>): RegistrationAnswerView {
  if (answer.kind !== 'outcome') {
    return { landed: false, tone: 'warning', words: failureWords(answer, '登记单据编号时区'), technical: failureTechnicalRows(answer) };
  }
  const version = answer.body.version;
  const from = version ? formatInstant(version.effectiveFrom) : '';
  const zone = version ? zoneWords(version.timeZone) : '';
  switch (answer.body.outcome) {
    case 'VERSION_REGISTERED':
      return {
        landed: true,
        tone: 'success',
        words: `已登记：自 ${from} 起，单据编号时区为${zone}。此前开立、没带单据号的单据不补号。`,
        technical: [],
      };
    case 'VERSION_EXISTING':
      return { landed: true, tone: 'info', words: `册上已有完全相同的一版（${zone}，${from} 起），没有重复登记。`, technical: [] };
    case 'EFFECTIVE_FROM_TAKEN':
      return {
        landed: false,
        tone: 'warning',
        words: `${from} 这个生效时刻已经登过另一个时区（${zone}）；只增不改，请换一个生效时刻。`,
        technical: [],
      };
    default:
      return { landed: false, tone: 'warning', words: '登记口答了一个界面不认识的结果；请刷新页面看册上现状。', technical: [] };
  }
}

// —— 加扰密钥 ——

/**
 * 加扰密钥此刻的状态（页头与对话框共用）。`known` 为假是读口没带这一格（后端还没有这项能力）：页面如实说读不到，不当成没生成
 * ——当成没生成会摆出「生成」按钮，而那一口在这样的后端上并不存在。
 */
export interface ScrambleSecretState {
  known: boolean;
  configured: boolean;
  /** 已生成时：登记人的原串（「OPERATOR/…」或受控登记口）与生成时刻。 */
  registeredBy?: string;
  registeredAt?: string;
}

export function scrambleSecretStateOf(body: Pick<DocumentNumberingReadBody, 'scrambleSecret'>): ScrambleSecretState {
  const secret = body.scrambleSecret;
  if (!secret) return { known: false, configured: false };
  if (secret.status !== 'CONFIGURED') return { known: true, configured: false };
  return { known: true, configured: true, registeredBy: secret.registeredBy, registeredAt: secret.registeredAt };
}

/** 页头那一格与对话框「此刻」的短词。 */
export function scrambleSecretShortWords(state: ScrambleSecretState): string {
  if (!state.known) return '读不到';
  return state.configured ? '已生成' : '未生成';
}

/** 加扰是什么、密钥管什么：对话框开头与「格式怎么写」都指到这一句，不各写一份。 */
export const scrambleSecretPurposeSentence =
  '格式里用「加扰流水」时，号里的流水被打乱，外人从号上看不出开单的先后与单量。打乱靠本公司自己的一把密钥；没有它，用加扰流水的格式登记不上。';

/** 生成之前必须让人看到的三件事：谁出、能不能换、看不看得到。 */
export const scrambleSecretRules: readonly string[] = [
  '密钥由系统随机生成，不用也不能自己填。',
  '一家公司只有一把，生成之后不能更换、不能删除：换了密钥，新号会和已经开出去的号撞上。',
  '密钥只存在系统里，任何页面都不显示它。',
];

export function scrambleSecretGenerationAnswerOf(answer: ApiResult<ScrambleSecretGenerationBody>): RegistrationAnswerView {
  if (answer.kind !== 'outcome') {
    return { landed: false, tone: 'warning', words: failureWords(answer, '生成加扰密钥'), technical: failureTechnicalRows(answer) };
  }
  switch (answer.body.outcome) {
    case 'SCRAMBLE_SECRET_GENERATED':
      return { landed: true, tone: 'success', words: '已生成。现在可以登记用加扰流水的格式了。', technical: [] };
    case 'SCRAMBLE_SECRET_EXISTING':
      // 别人刚生成过（两个人同时点），或页面上的状态是旧的：那一把仍在用，这一次什么也没换。
      return { landed: true, tone: 'info', words: '本公司已经有一把加扰密钥，这一次没有重新生成，原来那一把照常用。', technical: [] };
    default:
      return { landed: false, tone: 'warning', words: '生成口答了一个界面不认识的结果；请刷新页面看现状。', technical: [] };
  }
}

// —— 时区候选 ——

export interface TimeZoneOption {
  zone: string;
  label: string;
}

/** 运行环境认得的 IANA 时区名；老环境没有这项能力时只剩给进来的那一个，仍选得出来。 */
export function supportedTimeZones(present: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    const zones = intl.supportedValuesOf?.('timeZone');
    if (zones && zones.length > 0) return zones.includes(present) ? zones : [...zones, present];
  } catch {
    // 落到下面的最小集合。
  }
  return [present];
}

/**
 * 时区候选：运行环境认得的全部 IANA 名，按此刻偏移再按名字排，每项写成「UTC+8 · 中国标准时间 · Asia/Shanghai」——
 * 同一个中文名常对着好几个 IANA 名，名字本身得留着才分得开。不预选任何一项：单据编号时区是租户取值，产品不给默认。
 */
export function timeZoneOptionsOf(
  zones: readonly string[],
  offsetLabel: (zone: string) => string,
  offsetMinutes: (zone: string) => number,
): TimeZoneOption[] {
  // 有的运行环境的候选表里没有裸 `UTC`；租户明说要 UTC 时得选得到（服务端收它，只是不替租户默认它）。
  const unique = [...new Set(zones.includes('UTC') ? zones : [...zones, 'UTC'])];
  return unique
    .map((zone) => ({ zone, offset: offsetMinutes(zone) }))
    .sort((left, right) => left.offset - right.offset || (left.zone < right.zone ? -1 : left.zone > right.zone ? 1 : 0))
    .map(({ zone }) => {
      const name = zoneWords(zone);
      return { zone, label: name === zone ? `${offsetLabel(zone)} · ${zone}` : `${offsetLabel(zone)} · ${name} · ${zone}` };
    });
}

/** 一段用到的开立方代码：它在这类单据上叫什么、样例里顶替它的占位。 */
export interface UsedContextWord {
  word: string;
  sample: string;
}

/**
 * 预览里关于开立方代码的那几句：样例里哪几个是占位，真代码最长能有几个字符。格式没带开立方代码时答空串。
 * 余量由预览口算（长度上限只在服务端一处），没带回来就只说占位。
 */
export function contextNoteOf(used: readonly UsedContextWord[], contextRoom: number | undefined): string {
  if (used.length === 0) return '';
  const placeholders = used.map((entry) => `样例里的 ${entry.sample} 是占位，开立时换成这张单据的${entry.word}的代码。`).join('');
  if (contextRoom === undefined) return placeholders;
  const names = used.map((entry) => `${entry.word}代码`).join('与');
  return `${placeholders}号有长度上限：按这个格式，${names}${used.length > 1 ? '合计' : ''}最长能有 ${contextRoom} 个字符；代码更长的那张单据开不出来，届时会提示回这里把格式改短。`;
}
