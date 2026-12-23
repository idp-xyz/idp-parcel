// 商业规则几本册共用的那半张表单：编号、业务范围、起止，和发布以后让哪几版让位。各册自己的格子与载荷在各自的 *-form.ts。
import { agreementInstant, localClock } from './agreement-period';
import type { KnownVersion } from './known-versions';
import { untilText } from './party-network';
import type { CommercialObjectKindName, CommercialPublicationPayload, PublicationDraftRecord } from './publication-draft-api';

/** 各册草稿都有的几格；两个时刻是显示时区的墙钟。 */
export interface RuleShell {
  objectId: string;
  version: string;
  scope: string;
  effectiveStartsAt: string;
  effectiveEndsAt: string;
}
export interface RuleBook<D extends RuleShell> {
  kind: CommercialObjectKindName;
  payload: (draft: D, zone: string) => CommercialPublicationPayload;
  /** 管的是哪一格。两条不同编号的规则同时管着同一格，用的时候选不出是哪一条；还没填全或本来就不会撞的答空。 */
  slot: (draft: D) => string;
  /** 管着同一格的两条，凭别的格仍分得开时答真；没有这种格的册不写。 */
  apart?: (one: D, other: D) => boolean;
  /** 编不进载荷的格，按 JSON 路径归组。 */
  local: (draft: D, zone: string) => Record<string, string[]>;
  /** 自己这几格里空着的必填格：路径 → 说什么。 */
  missing: (draft: D) => Record<string, string>;
  /** 表单上摆着的路径；服务端点到别处的，话显在表单底部。 */
  paths: (draft: D) => readonly string[];
  /** 正文里也记着范围与起止的册：表单只填一遍，这里照抄进正文。 */
  mirror?: (draft: D) => D;
  /** 正文里那几格的问题，显在表单的哪一格。 */
  alias?: Record<string, string>;
  /** 正文里记范围的那一格：没有单独摆出来（空着，跟业务范围走）时，它的问题显在业务范围上。 */
  innerScope?: { path: string; of: (draft: D) => string };
}
export type RuleProblems = Record<string, string[]>;

export const REFERENCE = 'reference';
const at = (wall: string, zone: string) => Date.parse(agreementInstant(wall, zone) ?? '');
const startOf = (v: KnownVersion) => Date.parse(v.effectiveStartsAt);
const endOf = (v: KnownVersion) => (v.effectiveEndsAt ? Date.parse(v.effectiveEndsAt) : Infinity);

/** 同一条规则、同一范围里还在用的几版，和这一版的日子碰上的。读面不带状态时判不出哪一版在用，一版也不认。 */
export function rivalsOf(known: readonly KnownVersion[], draft: RuleShell, zone: string): KnownVersion[] {
  const from = at(draft.effectiveStartsAt, zone);
  const to = draft.effectiveEndsAt ? at(draft.effectiveEndsAt, zone) : Infinity;
  if (!draft.objectId || Number.isNaN(from)) return [];
  return known.filter((v) => v.objectId === draft.objectId && v.scope === draft.scope && v.status === 'EFFECTIVE' && startOf(v) < to && endOf(v) > from);
}

/**
 * 旧版让不了位的缘故：只能把它截在新版开始那一刻，新版不能插到它前面去；它剩下的日子新版还要接得住，提前收掉一截服务端不收。
 * 发布撤不回来，让不了位就是两版同时算数，所以要在发布之前拦。
 */
export function yieldIssues(rivals: readonly KnownVersion[], from: number, to: number): { start?: string; end?: string } {
  const ahead = rivals.find((v) => startOf(v) > from);
  const longer = rivals.find((v) => endOf(v) > to);
  return {
    ...(ahead ? { start: `${ahead.version} 开始得更晚，两版会同时算数` } : {}),
    ...(longer ? { end: `${longer.version} ${longer.effectiveEndsAt ? untilText(longer.effectiveEndsAt) : '不定到期日'}，新的不能比它早到期` } : {}),
  };
}

/** 别的编号里管着同一格、日子又碰上的几版。各版的草稿由列表的行还原，和这一版用同一个算法算格子。 */
export function twinsOf<D extends RuleShell>(book: RuleBook<D>, others: readonly { version: KnownVersion; draft: D }[], draft: D, zone: string): KnownVersion[] {
  const full = book.mirror ?? ((d: D) => d);
  const slot = book.slot(full(draft));
  const from = at(draft.effectiveStartsAt, zone);
  const to = draft.effectiveEndsAt ? at(draft.effectiveEndsAt, zone) : Infinity;
  if (!slot || Number.isNaN(from)) return [];
  const collides = (d: D) => book.slot(full(d)) === slot && !book.apart?.(draft, d);
  return others.filter(({ version: v, draft: d }) => v.objectId !== draft.objectId && v.status === 'EFFECTIVE' && startOf(v) < to && endOf(v) > from && collides(d)).map(({ version }) => version);
}

export function ruleProblems<D extends RuleShell>(
  book: RuleBook<D>,
  draft: D,
  of: { zone: string; needsCode: boolean; rivals: readonly KnownVersion[]; lands: boolean; reference: string },
): RuleProblems {
  const { zone, rivals } = of;
  const found: RuleProblems = {};
  const say = (path: string, text: string) => {
    found[path] ??= [text];
  };
  if (of.needsCode && !draft.objectId.trim()) say('objectId', '给它起一个编号');
  if (!draft.scope.trim()) say('scope', '选一个业务范围');
  const from = at(draft.effectiveStartsAt, zone);
  if (Number.isNaN(from)) say('effectiveStartsAt', '选从哪天起');
  else if (draft.effectiveEndsAt && !(at(draft.effectiveEndsAt, zone) > from)) say('effectiveEndsAt', '最后一天不能早于开始那天');
  const { start, end } = yieldIssues(rivals, from, draft.effectiveEndsAt ? at(draft.effectiveEndsAt, zone) : Infinity);
  if (start) say('effectiveStartsAt', `${start}；从它开始那天或更晚起`);
  if (end) say('effectiveEndsAt', end);
  for (const [path, text] of Object.entries(book.missing(draft))) say(path, text);
  for (const [path, lines] of Object.entries(book.local(draft, zone))) if (lines.length) say(path, lines[0]);
  if (of.lands && rivals.length && !of.reference.trim()) say(REFERENCE, '写明凭什么改');
  return found;
}

/** 右栏真摆着的格：各册认领的那张表，去掉类别码与版本号——版本号由系统排，两样都没有格子；出新版、改稿时编号也不摆。 */
export const shownPaths = <D extends RuleShell>(book: RuleBook<D>, draft: D, fresh: boolean): string[] => {
  const absent = ['kind', 'version', ...(fresh ? [] : ['objectId'])];
  return book.paths(draft).filter((path) => !absent.includes(path));
};

/** 服务端点名的问题分两堆：落在哪一格，和没有格子可落、要在表单底部说的。 */
export function placed<D extends RuleShell>(book: RuleBook<D>, draft: D, problems: Record<string, string[]>, fresh = true): { found: RuleProblems; loose: string[] } {
  const paths = new Set(shownPaths(book, draft, fresh));
  const inner = book.innerScope && !book.innerScope.of(draft).trim() ? book.innerScope.path : '';
  const found: RuleProblems = {};
  const loose: string[] = [];
  for (const [path, lines] of Object.entries(problems)) {
    const own = path === inner ? 'scope' : (book.alias?.[path] ?? path);
    if (paths.has(own)) found[own] = [...new Set([...(found[own] ?? []), ...lines])];
    else loose.push(...lines);
  }
  return { found, loose };
}

/** 存着的审批稿还原成载荷：正文按册名挂着，和提交时是同一套键。读不出正文的只剩外面几格。 */
/** 正文读不出来的稿，版本壳上的编号、范围和日期还在：照它开表单，其余重新填。 */
export const shellOf = (record: PublicationDraftRecord, zone: string) => ({
  objectId: record.objectId,
  scope: record.scope,
  effectiveStartsAt: localClock(record.effectiveStartsAt, zone),
  effectiveEndsAt: record.effectiveEndsAt ? localClock(record.effectiveEndsAt, zone) : '',
});
export const unreadDraft = '交过的内容读不出来，只剩编号、业务范围和日期，其余请重新填一遍再交。';

export function payloadOfDraft(record: PublicationDraftRecord): CommercialPublicationPayload {
  const { kind, objectId, version, scope, effectiveStartsAt, effectiveEndsAt, references } = record;
  const content = record.readable && record.content && typeof record.content === 'object' ? (record.content as Record<string, unknown>) : {};
  const { canonicalization: _, kind: __, ...body } = content;
  // 存的那份把合同写成「编号/版本」一串，提交时是分开的两格。
  const terms = body.settlementPolicy as Record<string, unknown> | undefined;
  if (typeof terms?.contract === 'string') {
    const at = terms.contract.lastIndexOf('/');
    body.settlementPolicy = { ...terms, contract: { objectId: terms.contract.slice(0, at), version: terms.contract.slice(at + 1) } };
  }
  return {
    ...body,
    kind,
    objectId,
    version,
    scope,
    effectiveStartsAt,
    ...(effectiveEndsAt ? { effectiveEndsAt } : {}),
    ...(references?.length ? { references: Object.fromEntries(references.map((r) => [r.kind, r.objectId])) } : {}),
  } as CommercialPublicationPayload;
}
