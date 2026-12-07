// 「基础数据 › 注册号类型」的纯逻辑：两层的叫法、一类号是采用的还是自己登的、参考表里哪些可采用、采用与自己登记各出什么
// 载荷、答复的话。node:test 钉着；页面只负责摆。
//
// 注册号类型目录按国家 / 地区登记「这里的公司有哪几类号、各长什么样」（ADR-0145 决定一）。产品不带任何目录条目：随产品发布的
// 只是参考配置，本公司点名采用才进自己的目录（ADR-0147）。目录空着时，公司主体和往来单位的登记表单没有类型可选。

import { isOperatorRefusal, operatorRefusalMessage } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import type {
  RegistrationNumberTypeDeactivationPayload,
  RegistrationNumberTypeRecord,
  RegistrationNumberTypeReferenceRecord,
  RegistrationNumberTypeRegistrationPayload,
  RegistrationNumberTypeWriteResponseBody,
} from '../party/api';

/** 目录的两层。页面上不说「身份层」「资料层」，说这一类号用在哪。 */
export const layerWords: Readonly<Record<string, { short: string; sentence: string }>> = {
  IDENTITY: { short: '公司注册号', sentence: '登记公司主体、往来单位时填的注册号。一家公司的注册号换了就是另一家公司。' },
  PROFILE: { short: '税号等登记号', sentence: '填在公司资料里的税号、海关编码这一类。会随资料更新而变。' },
};

export function layerShortWords(layer: string): string {
  return layerWords[layer]?.short ?? layer;
}

/** 依据格以这个前缀开头的，是采用的产品参考配置（后端 referenceconfig 的引用串形状）。 */
const referenceCitationPrefix = 'REFCFG-1:';

/** 这一类是怎么来的。采用的带出是哪一份参考配置的哪一版；自己登的带出登记时写的来源单据。 */
export function typeSourceOf(basis: string): { adopted: boolean; words: string; detail: string } {
  if (!basis.startsWith(referenceCitationPrefix)) return { adopted: false, words: '本公司自己登记', detail: basis };
  const reference = basis.slice(referenceCitationPrefix.length);
  const version = reference.split('@')[1];
  return { adopted: true, words: version ? `产品参考表（第 ${version} 版）` : '产品参考表', detail: reference };
}

/** 参考表里的一类，连同它出自哪一份。 */
export interface AdoptionCandidate {
  countryCode: string;
  typeCode: string;
  name: string;
  layer: string;
  format: string;
  sample: string | undefined;
  /** 采用时填进 adopt 的串。 */
  reference: string;
  version: number;
}

/**
 * 某国家 / 地区在参考表里可采用的各类。同一类在几版里都有时取版本最高的那一版：新版是在旧版之上增列或更正，旧版照旧可引，
 * 但页面没有理由让人挑一个旧的。身份层排前面，同层按类型代码排。
 */
export function adoptionCandidatesOf(references: readonly RegistrationNumberTypeReferenceRecord[], country: string): AdoptionCandidate[] {
  const latest = new Map<string, AdoptionCandidate>();
  for (const reference of references) {
    if (reference.countryCode !== country) continue;
    for (const item of reference.types) {
      const known = latest.get(item.typeCode);
      if (known && known.version >= reference.version) continue;
      latest.set(item.typeCode, {
        countryCode: country,
        typeCode: item.typeCode,
        name: item.name,
        layer: item.layer,
        format: item.format,
        sample: item.samples[0],
        reference: reference.reference,
        version: reference.version,
      });
    }
  }
  const layerRank = (layer: string) => (layer === 'IDENTITY' ? 0 : 1);
  return [...latest.values()].sort(
    (left, right) => layerRank(left.layer) - layerRank(right.layer) || (left.typeCode < right.typeCode ? -1 : left.typeCode > right.typeCode ? 1 : 0),
  );
}

/** 参考表覆盖的国家 / 地区码，去重、按码排。 */
export function referenceCountriesOf(references: readonly RegistrationNumberTypeReferenceRecord[]): string[] {
  return [...new Set(references.map((reference) => reference.countryCode))].sort();
}

/** 目录里已有的类型的键。国家与类型代码之间用不会出现在码里的分隔符。 */
export function typeKeyOf(countryCode: string, typeCode: string): string {
  return `${countryCode}\u0000${typeCode}`;
}

export function typeKeyParts(key: string): { countryCode: string; typeCode: string } {
  const [countryCode = '', typeCode = ''] = key.split('\u0000');
  return { countryCode, typeCode };
}

/**
 * 把勾中的候选收成登记载荷：各登一笔修订 1，名称、层、格式与依据都不带（取自参考配置）。目录里已经有的不再登——
 * 它们在页面上是勾不动的，这里再挡一道。
 */
export function adoptionPayloads(
  candidates: readonly AdoptionCandidate[],
  chosen: ReadonlySet<string>,
  existing: ReadonlySet<string>,
  effectiveFrom: string,
): RegistrationNumberTypeRegistrationPayload[] {
  return candidates
    .filter((candidate) => chosen.has(candidate.typeCode) && !existing.has(typeKeyOf(candidate.countryCode, candidate.typeCode)))
    .map((candidate) => ({
      countryCode: candidate.countryCode,
      typeCode: candidate.typeCode,
      revision: 1,
      adopt: candidate.reference,
      effectiveFrom,
    }));
}

/** 自己登记（或更正）一类时表单上的草稿。 */
export interface CustomTypeDraft {
  countryCode: string;
  typeCode: string;
  name: string;
  layer: string;
  format: string;
  basis: string;
}

/** 号的格式按整串匹配（后端领域门的语义）。写得不成正则时交回 null。 */
function wholeMatch(format: string): RegExp | null {
  try {
    return new RegExp(`^(?:${format})$`);
  } catch {
    return null;
  }
}

/**
 * 草稿哪里还不行；都行交回 null。这里只挡一眼看得出的：空格、码的形状、格式写不成正则。号合不合格式、码有没有被占，
 * 由服务端答。
 */
export function customTypeProblem(draft: CustomTypeDraft): string | null {
  if (!/^[A-Z]{2}$/.test(draft.countryCode.trim())) return '选一个国家 / 地区。';
  if (draft.typeCode.trim() === '') return '填类型代码。';
  if (/\s/.test(draft.typeCode.trim())) return '类型代码里不能有空格。';
  if (draft.name.trim() === '') return '填这一类号的名称。';
  if (!(draft.layer in layerWords)) return '选这一类号用在哪。';
  if (draft.format.trim() === '') return '填号的格式。';
  if (wholeMatch(draft.format.trim()) === null) return '号的格式写得不对：它是一条正则表达式，括号、方括号要成对。';
  if (draft.basis.trim() === '') return '填来源单据。';
  return null;
}

/**
 * 拿一个号试格式：合、不合，或没法试（号或格式空着、格式写不成正则）。只是帮填表的人看一眼——浏览器与服务端的正则方言
 * 略有出入，登记时以服务端为准。
 */
export function trialMatch(format: string, sample: string): 'matches' | 'differs' | 'untested' {
  if (format.trim() === '' || sample.trim() === '') return 'untested';
  const pattern = wholeMatch(format.trim());
  if (pattern === null) return 'untested';
  return pattern.test(sample.trim()) ? 'matches' : 'differs';
}

/** 自己登记的载荷。更正时 revision 是册上最新修订加一，层不许改（表单把那一格钉住）。 */
export function customTypePayload(draft: CustomTypeDraft, revision: number, effectiveFrom: string): RegistrationNumberTypeRegistrationPayload {
  return {
    countryCode: draft.countryCode.trim(),
    typeCode: draft.typeCode.trim(),
    revision,
    name: draft.name.trim(),
    layer: draft.layer,
    format: draft.format.trim(),
    basis: draft.basis.trim(),
    effectiveFrom,
  };
}

/**
 * 「从什么时候起可以用」这一格管什么：登记公司主体、往来单位或公司资料时，那一笔的生效时间落在这之前，这一类就还不算在用，
 * 登记会被拒。所以它不给缺省值——填「现在」的话，早就在经营的公司一家也登不进来。
 */
export const effectiveFromNote =
  '登记公司主体、往来单位时，它们的生效时间不能早于这里。要登记早就在经营的公司，这里要填得比它们的生效时间早。';

/** 给定时区里今年 1 月 1 日零点的墙钟（`YYYY-01-01T00:00`）：填生效时间时常用的一个早的时刻。 */
export function yearStartWallTime(wallTimeNow: string): string {
  return `${wallTimeNow.slice(0, 4)}-01-01T00:00`;
}

/**
 * 只改生效时间：在这一类上再登一笔，内容照旧。采用的那一类照原来那一版参考配置再采用一次（名称、层、格式不带）；自己登的
 * 把册上的四格原样带上，来源单据由人另给。
 */
export function effectiveTimePayload(
  record: Pick<RegistrationNumberTypeRecord, 'countryCode' | 'typeCode' | 'revision' | 'typeName' | 'layer' | 'formatPattern' | 'basis'>,
  effectiveFrom: string,
  basis: string,
): RegistrationNumberTypeRegistrationPayload {
  const source = typeSourceOf(record.basis);
  const head = { countryCode: record.countryCode, typeCode: record.typeCode, revision: record.revision + 1, effectiveFrom };
  if (source.adopted) return { ...head, adopt: source.detail };
  return { ...head, name: record.typeName, layer: record.layer, format: record.formatPattern, basis: basis.trim() };
}

export function deactivationPayload(
  record: Pick<RegistrationNumberTypeRecord, 'countryCode' | 'typeCode' | 'revision'>,
  basis: string,
  at: string,
): RegistrationNumberTypeDeactivationPayload {
  return { countryCode: record.countryCode, typeCode: record.typeCode, revision: record.revision + 1, basis: basis.trim(), at };
}

export interface TypeWriteAnswer {
  /** 册上已经是要的样子（新落的，或原本就一样）。 */
  landed: boolean;
  tone: 'success' | 'info' | 'warning';
  words: string;
}

const outcomeWords: Readonly<Record<string, TypeWriteAnswer>> = {
  REGISTERED: { landed: true, tone: 'success', words: '已登记。' },
  DEACTIVATED: { landed: true, tone: 'success', words: '已停用。' },
  ALREADY_REGISTERED: { landed: true, tone: 'info', words: '册上已经有一模一样的一笔，没有重复登记。' },
  CONTENT_CONFLICT: { landed: false, tone: 'warning', words: '册上这一笔修订已经是别的内容，没有覆盖。刷新后对着册面再改。' },
  NOT_FOUND: { landed: false, tone: 'warning', words: '册上没有这一类，无从停用。刷新后再看。' },
};

/** 写口的答复说成一句话。未受理时把服务端给的那句原因带上——它说得出是修订错位、改了层，还是格式不成立。 */
export function typeWriteAnswerOf(answer: ApiResult<RegistrationNumberTypeWriteResponseBody>, what: string): TypeWriteAnswer {
  if (answer.kind === 'outcome') {
    const known = outcomeWords[answer.body.outcome];
    if (known) return known;
    if (answer.body.outcome === 'NOT_ACCEPTED') {
      return { landed: false, tone: 'warning', words: `没有受理${answer.body.cause ? `：${answer.body.cause}` : '。'}` };
    }
    return { landed: false, tone: 'warning', words: `${what}答了一个界面不认识的结果（${answer.body.outcome}）；刷新后看册上现状。` };
  }
  if (answer.kind === 'unconfigured') return { landed: false, tone: 'warning', words: `${what}：这一口的接入渠道尚未配置。` };
  if (isOperatorRefusal(answer)) return { landed: false, tone: 'warning', words: operatorRefusalMessage(answer.kind, what) };
  if (answer.kind === 'callerProblem') {
    return { landed: false, tone: 'warning', words: answer.detail ? `${what}：${answer.detail}` : `${what}：填的内容服务端不收，检查国家、类型代码与格式。` };
  }
  if (answer.kind === 'noAnswer') return { landed: false, tone: 'warning', words: `${what}：服务端没有形成答案，什么也没有落，可稍后重试。` };
  return { landed: false, tone: 'warning', words: `${what}：请求没有到达服务端。` };
}
