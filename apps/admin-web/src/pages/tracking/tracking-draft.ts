// 物流动态页各张表单送什么、答回来怎么说。纯逻辑，不带 React。
//
// 从何时起算由人定：照承运商说的、另定一个，两样并列，一样都不替人先选（ADR-0102 决定三）。单子上的时间认不准是几月几号的留空点名，不猜。

import { spanMinutes, spanOf, type Span } from '../network/network-draft';
import { goodsLinesOf, resolveGoods, type GoodsNumberReaders } from '../operations/handover-goods';
import { parcelNoOf } from '../shipment-request/ref-no';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { postMasterData } from '../catalogue-api';
import { enterTraces, registerSourceEndpoint, registerTimeRule, ruleTraceTime, type CarrierTraceRecord, type SourceEndpointRecord, type SourceEndpointRequest, type TimeRulingBody, type TimeRuleRecord, type TraceAnswer, type TraceEntry } from './tracking-registers';

const again = '这次没记上，系统暂时查不到要用的资料。再按一次。';
const problems = {
  OUTSIDE_ADMISSION_SCOPE: '公司还没放开这一步，没有登上。请管上线的同事放开。',
  MALFORMED_REQUEST: '有格子没填对，没有登上。核对一遍再登。',
  NO_ANSWER_FORMED: again,
};
type Issues<Field extends string> = Partial<Record<Field, string>>;
/** 空着的几格，各说要填什么。 */
const missing = <Words extends Readonly<Record<string, string>>>(values: Readonly<Record<keyof Words, string>>, words: Words): Issues<keyof Words & string> =>
  Object.fromEntries(Object.entries(words).filter(([field]) => !values[field].trim())) as Issues<keyof Words & string>;

// ── 定从何时起算 ──

export const startWays = [
  { value: 'reported', label: '照承运商说的时间' },
  { value: 'other', label: '另定一个时间' },
] as const;
/** `way` 空着就是这一条先不定。 */
export interface StartDraft {
  way: '' | (typeof startWays)[number]['value'];
  at: string;
}
export const undecided: StartDraft = { way: '', at: '' };
export function startJob({ fact, status, occurredAt }: Pick<CarrierTraceRecord, 'fact' | 'status' | 'occurredAt'>, { way, at }: StartDraft): ShipmentJob {
  const effectiveAt = way === 'reported' ? occurredAt : at;
  // 定上了却没传过去的，再按一次送的还是同一个时间，系统只补传那一步。
  const ruled = (text: string) => (body: TimeRulingBody) => (body.handoffReference ? { done: false, stop: true, text: '时间定上了，还没传到物流动态。什么都不用改，再按一次接着传。' } : good(text));
  return {
    key: fact,
    name: status,
    content: effectiveAt,
    run: async () =>
      read(
        await ruleTraceTime(fact, effectiveAt),
        {
          EFFECTIVE_TIME_JUDGED: ruled('定好了。'),
          ALREADY_JUDGED_AS_GIVEN: ruled('原来就是照这个时间定的，没有再记一次。'),
          INPUT_NOT_ACCEPTED: '没有定上：这条轨迹找不到了。刷新再看。',
          JUDGMENT_UNDECIDED: { done: false, stop: true, text: again },
        },
        problems,
      ),
  };
}

// ── 录承运商轨迹 ──

export interface EntryLine {
  key: string;
  credential: string;
  at: string;
  status: string;
  /** 贴进来的时间没认出来，照写给人看。 */
  raw?: string;
  /** 贴进来的单号没认出来，照写给人看。 */
  odd?: string;
  /** 上一次没录上的缘故。 */
  why?: string;
}
export interface EntryDraft {
  source: string;
  original: string;
  lines: readonly EntryLine[];
  /** 更正哪一条：当初那一条的事件号。 */
  correctionOf?: string;
}
export const entryLimit = 200;

/** 贴进来的接在写着的后面，空着没填的那几行让出来。 */
export const linesWith = (lines: readonly EntryLine[], added: readonly EntryLine[]): EntryLine[] => [...lines.filter((line) => line.at || line.raw || line.odd || line.status.trim()), ...added];

export interface EntryIssues {
  fields: Issues<'source' | 'original'>;
  lines: ReadonlyMap<string, Issues<'credential' | 'at' | 'status'>>;
  count?: string;
}
/** 贴进来没认出的那一格怎么说；人填上了就不说了。 */
export const unsureTime = (line: EntryLine) => (line.raw && !line.at ? `「${line.raw}」认不准是哪一刻，照单子填` : undefined);
export const unsureNumber = (line: EntryLine) => (line.odd && !line.credential.trim() ? `「${line.odd}」认不出是哪个单号，照单子填` : undefined);
/** `momentIssue` 答那一格时间自己对不对：没填全、晚于现在。 */
export function entryIssues({ source, original, lines, correctionOf }: EntryDraft, momentIssue: (at: string) => string | undefined): EntryIssues {
  const seen = new Set<string>();
  const wrong = new Map<string, Issues<'credential' | 'at' | 'status'>>();
  for (const line of lines) {
    const found: Issues<'credential' | 'at' | 'status'> = missing({ credential: line.credential, status: line.status }, { credential: unsureNumber(line) ?? '填承运商单号', status: '照抄承运商写的那句' });
    // 更正而不写时间，系统只留个底，原来那一条照旧算数。
    const at = unsureTime(line) ?? (correctionOf && !line.at ? '更正要写明时间，不写换不掉原来那一条' : momentIssue(line.at));
    if (at) found.at = at;
    const same = JSON.stringify([line.credential.trim(), line.at, line.status.trim()]);
    if (!found.status && !found.credential && seen.has(same)) found.status = '和上面一条一模一样，去掉一条';
    seen.add(same);
    if (Object.keys(found).length) wrong.set(line.key, found);
  }
  return {
    fields: missing({ source, original }, { source: '填是从哪儿来的', original: '填凭的是哪份单子' }),
    lines: wrong,
    ...(lines.length > entryLimit ? { count: `一次最多录 ${entryLimit} 条，这里有 ${lines.length} 条，分几次录` } : lines.length ? {} : { count: '一条都没有' }),
  };
}
export const entryWrong = ({ fields, lines, count }: EntryIssues) => Object.keys(fields).length > 0 || lines.size > 0 || !!count;

const recorded = ['TRACKING_FACT_ADOPTED', 'TRACKING_FACT_ADOPTED_PENDING_JUDGMENT', 'DUPLICATE_DELIVERY'];
const untimed = 'OCCURRED_AT_NOT_GIVEN_BY_SOURCE';
/** 这一条为什么没录上；录上了的、照没有时间留了底的答空。 */
function whyLeft(answer: TraceAnswer | undefined): string {
  if (!answer) return '没有等到这一条的答复，再录一次。';
  if (recorded.includes(answer.outcome) || answer.reason === untimed) return '';
  if (answer.reason === 'CREDENTIAL_UNKNOWN') return '这个单号没有对到包裹。号写对了的，等面单出了再录一次。';
  if (answer.reason === 'CREDENTIAL_REGISTRY_UNCONFIGURED') return '系统里还没有任何承运商单号，等面单出了再录。';
  if (answer.outcome === 'CORRECTION_TARGET_UNKNOWN') return '要更正的那一条找不到了，刷新再看。';
  if (answer.outcome === 'INPUT_NOT_ACCEPTED') return '内容不对，没有收。核对这一条再录。';
  return '这一条暂时没录上，再录一次。';
}
/** 没录上的几条，各写着缘故。 */
export const leftOf = (lines: readonly EntryLine[], answers: readonly TraceAnswer[]): EntryLine[] =>
  lines.flatMap((line, index) => {
    const why = whyLeft(answers.find((answer) => answer.index === index));
    return why ? [{ ...line, why }] : [];
  });
export function entriesReading(lines: readonly EntryLine[], answers: readonly TraceAnswer[]): Reading {
  const count = (test: (answer: TraceAnswer) => boolean) => answers.filter(test).length;
  const left = leftOf(lines, answers);
  const waiting = count(({ outcome }) => outcome === 'TRACKING_FACT_ADOPTED_PENDING_JUDGMENT');
  const ruled = count(({ outcome }) => outcome === 'TRACKING_FACT_ADOPTED');
  const said = [
    waiting ? `${waiting} 条录好了，等定从何时起算` : '',
    ruled ? `${ruled} 条录好了，时间照规则定好了` : '',
    count(({ outcome }) => outcome === 'DUPLICATE_DELIVERY') ? `${count(({ outcome }) => outcome === 'DUPLICATE_DELIVERY')} 条以前录过，没有再录` : '',
    count(({ reason }) => reason === untimed) ? `${count(({ reason }) => reason === untimed)} 条没有时间，只留了底，不进物流动态` : '',
  ].filter(Boolean);
  if (!left.length) return good(`${said.join('；')}。`);
  return { done: false, text: [...said, `${left.length} 条没录上，留在上面，缘故写在各条下面`].join('；') + '。' };
}
export function entriesJob({ source, original, lines, correctionOf }: EntryDraft, onLeft: (left: EntryLine[]) => void): ShipmentJob {
  // 送之前才换算时间：表单每按一次都先备好这一笔，没填全的时间在这里换算会当场报错，点名就出不来了。
  const entriesOf = () => lines.map(
    (line): TraceEntry => ({ source: source.trim(), credential: line.credential.trim(), status: line.status.trim(), ...(line.at ? { occurredAt: new Date(line.at).toISOString() } : {}), original: original.trim(), ...(correctionOf ? { correctionOf } : {}) }),
  );
  return {
    key: 'entries',
    content: [source, original, lines, correctionOf],
    run: async () => {
      const answer = await enterTraces(entriesOf());
      const answers = answer.kind === 'outcome' ? (answer.body.entries ?? []) : [];
      if (answer.kind === 'outcome') onLeft(leftOf(lines, answers));
      return read(answer, { ENTRIES_PROCESSED: entriesReading(lines, answers) }, problems);
    },
  };
}

// ── 登预计到达 ──

export interface EtaDraft {
  /** 从一件货上点进来的，就是它；照单子抄号的空着。 */
  parcel: string;
  numbers: string;
  milestone: string;
  source: string;
  from: string;
  to: string;
  confidence: string;
  original: string;
}
export function etaIssues(draft: EtaDraft): Issues<'numbers' | 'milestone' | 'source' | 'from' | 'to' | 'confidence' | 'original'> {
  const [from, to] = [Date.parse(draft.from), Date.parse(draft.to)];
  return {
    ...(draft.parcel || goodsLinesOf(draft.numbers).length ? {} : { numbers: '填是哪几件货' }),
    ...missing(draft, { milestone: '选预计到哪一步', source: '选是谁说的', confidence: '选有多大把握', original: '填凭的是什么' }),
    ...(draft.from && !Number.isNaN(from) ? {} : { from: draft.from ? '时间没填全' : '填最早几时到' }),
    ...(!draft.to || Number.isNaN(to) ? { to: draft.to ? '时间没填全' : '填最晚几时到' } : to <= from ? { to: '要晚于最早的时间' } : {}),
  };
}
const etaWords: Readonly<Record<string, string>> = {
  NOT_ACCEPTED: '没有登上，内容不对。核对各格再登',
  ETA_EXISTING_SUPERSEDED: '这份内容早先登过，后来又换过，现在照后来的算。要改回去，凭据那一格写新的一份再登',
};
const etaLanded = ['ETA_FORMED', 'ETA_REFRESHED', 'ETA_EXISTING_RESULT'];
const listed = (names: readonly string[]) => `${names.slice(0, 5).join('、')}${names.length > 5 ? ` 等 ${names.length} 件` : ''}`;
export function etaReading(answers: readonly { name: string; outcome: string }[]): Reading {
  const failed = Object.entries(etaWords).flatMap(([outcome, words]) => {
    const names = answers.filter((answer) => answer.outcome === outcome).map(({ name }) => name);
    return names.length ? [`${listed(names)}：${words}。`] : [];
  });
  const landed = answers.filter(({ outcome }) => etaLanded.includes(outcome));
  if (failed.length) return { done: false, text: [landed.length ? `登好了 ${landed.length} 件。` : '', ...failed].join('') };
  const changed = landed.filter(({ outcome }) => outcome === 'ETA_REFRESHED').length;
  if (landed.every(({ outcome }) => outcome === 'ETA_EXISTING_RESULT')) return good('和现在登着的一样，没有再登一次。');
  return good(`登好了 ${landed.length} 件${changed ? `，${changed === landed.length ? '' : `其中 ${changed} 件`}换掉了原来登的` : ''}。`);
}
/** 写着的号先认成货，认不全就一件都不登；断在半路的再按一次从头送，登过的不会重登。 */
export function etaJob(draft: EtaDraft, readers: GoodsNumberReaders): ShipmentJob {
  const { parcel, numbers, milestone, source, confidence } = draft;
  return {
    key: 'eta',
    content: draft,
    run: async () => {
      const body = { milestone, source, rangeFrom: new Date(draft.from).toISOString(), rangeTo: new Date(draft.to).toISOString(), confidence, original: draft.original.trim() };
      let goods: { parcel: string; name: string }[] = [{ parcel, name: parcelNoOf(parcel) }];
      if (!parcel) {
        const found = await resolveGoods(goodsLinesOf(numbers), readers);
        if (found.kind === 'unavailable') return { done: false, stop: true, text: '这次没有读到货号，再按一次。' };
        if (found.goods.problems.length) return { done: false, text: found.goods.problems.join('') };
        goods = found.goods.objects.map((object) => ({ parcel: object, name: found.goods.written.get(object) ?? parcelNoOf(object) }));
      }
      const answers: { name: string; outcome: string }[] = [];
      for (const each of goods) {
        const answer = await postMasterData<{ outcome: string }>('/eta-prediction-manual-entries', { parcel: each.parcel, ...body });
        if (answer.kind !== 'outcome' || !(etaLanded.includes(answer.body.outcome) || answer.body.outcome in etaWords)) {
          const said = read(answer, {}, problems);
          return answers.length ? { ...said, stop: true, text: `登好了 ${answers.length} 件，还有 ${goods.length - answers.length} 件没登。${said.text}` } : said;
        }
        answers.push({ name: each.name, outcome: answer.body.outcome });
      }
      return etaReading(answers);
    },
  };
}
/** 预计到达是一件件包裹的，不收袋号。 */
export const parcelsOnly = (readers: GoodsNumberReaders): GoodsNumberReaders => ({ ...readers, units: async () => [] });

// ── 时间怎么定的规则 ──

export const shifts = [
  { value: 'none', label: '不挪' },
  { value: 'later', label: '往后挪' },
  { value: 'earlier', label: '往前挪' },
] as const;
export interface RuleDraft {
  source: string;
  version: string;
  meaning: string;
  anchor: string;
  shift: '' | (typeof shifts)[number]['value'];
  span: Span;
}
/** 版本号接着原来的往下排；末尾没有数字的补一个。 */
export function nextVersion(current: string | undefined): string {
  if (!current) return 'V1';
  const [, head, count] = /^(.*?)(\d+)$/.exec(current) ?? [];
  return count ? `${head}${String(Number(count) + 1).padStart(count.length, '0')}` : `${current}-2`;
}
export const ruleDraftOf = (source: string, rule?: TimeRuleRecord): RuleDraft => ({
  source,
  version: nextVersion(rule?.version),
  meaning: rule?.sourceTimeMeaning ?? '',
  anchor: rule?.anchor ?? '',
  shift: !rule ? '' : rule.offsetSeconds > 0 ? 'later' : rule.offsetSeconds < 0 ? 'earlier' : 'none',
  span: spanOf(rule?.offsetSeconds ? Math.abs(rule.offsetSeconds) / 60 : undefined, 'HOUR'),
});
export function offsetOf({ shift, span }: Pick<RuleDraft, 'shift' | 'span'>): number | null {
  if (shift === 'none') return 0;
  const minutes = shift ? spanMinutes(span) : null;
  return minutes ? minutes * (shift === 'earlier' ? -60 : 60) : null;
}
export function ruleIssues(draft: RuleDraft, current?: TimeRuleRecord): Issues<'source' | 'version' | 'meaning' | 'anchor' | 'shift' | 'span'> {
  const same = current && current.sourceTimeMeaning === draft.meaning && current.anchor === draft.anchor && current.offsetSeconds === offsetOf(draft);
  return {
    ...missing(draft, { source: '填是哪个来源', version: '填版本号', meaning: '选它给的是什么时间', anchor: '选从哪一刻起算', shift: '选要不要挪' }),
    ...(draft.shift && offsetOf(draft) === null ? { span: '填挪多久，要大于 0' } : {}),
    ...(same ? { meaning: '和现在的规则一样，没有改' } : {}),
  };
}
export function ruleJob(draft: RuleDraft): ShipmentJob {
  const request = { source: draft.source.trim(), version: draft.version.trim(), sourceTimeMeaning: draft.meaning, anchor: draft.anchor, offsetSeconds: offsetOf(draft) ?? 0 };
  const from = '以后收到的照它定；现在等着的那几条还是一条条定。';
  return {
    key: 'rule',
    content: request,
    run: async () =>
      read(
        await registerTimeRule(request),
        {
          RULE_REGISTERED: good(`登好了。${from}`),
          RULE_REVISED: good(`换成新的了。${from}`),
          EXISTING_VERSION: good('这一版刚才已经登过了，没有再登一次。'),
          CONTENT_CONFLICT: `版本号 ${request.version} 已经用过，内容和这次的不一样。换一个版本号再登。`,
          INPUT_NOT_ACCEPTED: '有格子没填对，没有登上。核对一遍再登。',
          REGISTRATION_UNDECIDED: { done: false, stop: true, text: again },
        },
        problems,
      ),
  };
}

// ── 连接器 ──

export interface EndpointDraft {
  source: string;
  kind: string;
  endpoint: string;
  credentialVar: string;
  assigner: string;
  /** 一次最多等几秒。 */
  timeout: string;
  every: Span;
  window: Span;
  batch: string;
}
/** 随产品发布的连接器。 */
export const connectors = [{ value: 'USPS', label: 'USPS（美国邮政）' }] as const;
/** 本公司的凭据变量名开头那一截：别家的配在同一台服务器上，名字要分得开。 */
export const credentialPrefix = (tenant: string | undefined) => (tenant ? `IDP_PARCEL_TRACKING_${tenant.toUpperCase().replace(/[^A-Z0-9]/g, '_')}__` : 'IDP_PARCEL_TRACKING_');
export const endpointDraftOf = (source: string, tenant: string | undefined, now?: SourceEndpointRecord): EndpointDraft => ({
  source,
  kind: now?.kind ?? '',
  endpoint: now?.endpoint ?? '',
  credentialVar: now?.credentialVar ?? credentialPrefix(tenant),
  assigner: now?.assigner ?? '',
  timeout: now ? String(now.timeoutMs / 1000) : '',
  every: spanOf(now && now.pullIntervalSeconds / 60, 'MINUTE'),
  window: spanOf(now && now.pullWindowSeconds / 60, 'DAY'),
  batch: now ? String(now.maxSubjectsPerBeat) : '',
});
export function endpointIssues(draft: EndpointDraft, tenant: string | undefined): Issues<keyof EndpointDraft> {
  const [every, window] = [spanMinutes(draft.every), spanMinutes(draft.window)];
  const seconds = /^\d{1,2}(\.\d{1,3})?$/.test(draft.timeout.trim()) ? Number(draft.timeout) : 0;
  const prefix = credentialPrefix(tenant);
  return {
    ...missing(draft, { source: '填是哪个来源', kind: '选接的是哪一家', assigner: '选替哪家承运商的单号去问' }),
    ...(/^https:\/\/[^\s/@]+(\/\S*)?$/i.test(draft.endpoint.trim()) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/i.test(draft.endpoint.trim()) ? {} : { endpoint: '填 https 开头的接口地址' }),
    ...(draft.credentialVar.trim().startsWith(prefix) && /^[A-Z0-9][A-Z0-9_]*$/.test(draft.credentialVar.trim().slice(prefix.length)) ? {} : { credentialVar: `在 ${prefix} 后面接上名字，用大写字母、数字和下划线` }),
    ...(seconds > 0 && seconds <= 60 ? {} : { timeout: '填 60 秒以内的数' }),
    ...(every ? {} : { every: '填隔多久问一次' }),
    ...(!window ? { window: '填问到什么时候为止' } : every && window < every ? { window: '比隔的时间还短，一个单号只会问一次' } : {}),
    ...(/^[1-9]\d{0,5}$/.test(draft.batch.trim()) ? {} : { batch: '填大于 0 的整数' }),
  };
}
const refusalWords: readonly (readonly [string, string])[] = [
  ['credential variable', '凭据变量名不合规矩，照提示的开头写。'],
  ['timeout', '等多久、隔多久、问多久、一次问几个，都要大于 0，一次最多等 60 秒。'],
  ['endpoint', '接口地址不对，要 https 开头，里面不能带用户名和密码。'],
  ['http', '接口地址不对，要 https 开头。'],
];
export function endpointJob(draft: EndpointDraft): ShipmentJob {
  const request: SourceEndpointRequest = {
    source: draft.source.trim(),
    kind: draft.kind,
    endpoint: draft.endpoint.trim(),
    credentialVar: draft.credentialVar.trim(),
    timeoutMs: Math.round(Number(draft.timeout) * 1000),
    assigner: draft.assigner,
    pullIntervalSeconds: (spanMinutes(draft.every) ?? 0) * 60,
    pullWindowSeconds: (spanMinutes(draft.window) ?? 0) * 60,
    maxSubjectsPerBeat: Number(draft.batch),
  };
  return {
    key: 'endpoint',
    content: request,
    run: async () =>
      read(
        await registerSourceEndpoint(request),
        {
          ENDPOINT_REGISTERED: good('登好了，系统到点就照它去问。'),
          INPUT_NOT_ACCEPTED: ({ refusal = '' }: { outcome: string; refusal?: string }) => `没有登上：${refusalWords.find(([mark]) => refusal.includes(mark))?.[1] ?? '有格子没填对，核对一遍再登。'}`,
        },
        problems,
      ),
  };
}
