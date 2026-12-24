// 规则册在页上「先改、改完一起登」的那一套。册子只收整版，人要改的多半只有一两格：改动先记成「哪一格改成什么」，登的时候照最近一版
// 套上去拼成整版。纯函数，node:test 直接跑。
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { unanswered } from '../party/publication-run';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { registrationRefusalReasonLabels } from './presentation';

export interface RuleVersion {
  version: string;
  effectiveFrom: string;
  effectiveTo?: string;
  approvedBy: string;
}
/** 从头算起：归类按动态发生的时间取哪一版，头一版定在这一刻，起用以前发生、之后才报上来的也归得了。 */
export const fromTheStart = '2000-01-01T00:00:00.000Z';
/** 从哪天起用；从头算起的不写那个假日子。 */
export const sinceText = (at: string) => (Date.parse(at) <= Date.parse(fromTheStart) ? '从头算起' : `${formatInstant(at, { timeZone: currentDisplayTimeZone(), precision: 'minute' })} 起`);
export const spanText = (from: string, to?: string) => `${sinceText(from)}${to ? `，到 ${formatInstant(to, { timeZone: currentDisplayTimeZone(), precision: 'minute' })}` : ''}`;

export interface Standing<Version> {
  /** 此刻在用的。 */
  now: Version | null;
  /** 登好了、还没到日子的那一版。 */
  next: Version | null;
  /** 起用最晚的一版：改动照它改，它可能还没起用，也可能已经写明用完了。 */
  latest: Version | null;
}

export function standingOf<Version extends RuleVersion>(versions: readonly Version[], at: number): Standing<Version> {
  const sorted = [...versions].sort((a, b) => Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom));
  return {
    now: sorted.find((v) => Date.parse(v.effectiveFrom) <= at && (!v.effectiveTo || Date.parse(v.effectiveTo) > at)) ?? null,
    next: sorted.find((v) => Date.parse(v.effectiveFrom) > at) ?? null,
    latest: sorted[sorted.length - 1] ?? null,
  };
}

/** 还排着没起用的怎么说。改动总是接在最晚那一版后面，排着两版时要说清改的是哪一版。 */
export function queued({ next, latest }: Standing<RuleVersion>): string {
  if (!next || !latest) return '';
  const when = (each: RuleVersion) => `${each.version} 定在 ${spanText(each.effectiveFrom)}`;
  return next === latest ? `；${when(next)}，下面摆的、改的都是它` : `；${when(next)}，最晚的 ${when(latest)}，下面摆的、改的都是 ${latest.version}`;
}

/** 一格改成什么；null 是去掉这一格。 */
export type Edits<Value> = ReadonlyMap<string, Value | null>;
export type Held<Value> = ReadonlyMap<string, Value>;
export interface Change<Value> {
  key: string;
  before?: Value;
  after?: Value;
}
type Same<Value> = (one: Value, other: Value) => boolean;

/** 套上改动以后是什么样。 */
export function withEdits<Value>(held: Held<Value>, edits: Edits<Value>): Map<string, Value> {
  const after = new Map(held);
  for (const [key, value] of edits) {
    if (value === null) after.delete(key);
    else after.set(key, value);
  }
  return after;
}

/** 真改了的那几格。册子刚被别人改成一样的，就不算了。 */
export function changesOf<Value>(held: Held<Value>, edits: Edits<Value>, same: Same<Value>): Change<Value>[] {
  return [...edits].flatMap(([key, value]): Change<Value>[] => {
    const before = held.get(key);
    if (value === null) return before === undefined ? [] : [{ key, before }];
    return before !== undefined && same(before, value) ? [] : [{ key, ...(before === undefined ? {} : { before }), after: value }];
  });
}

/** 两边各改了同一处的不同部分，合得起来就合；`clash` 是有一部分两边改得不一样。合不起来是 null。 */
export type Merge<Value> = (base: Value, mine: Value, theirs: Value) => { to: Value; clash: boolean } | null;
/** 一本册上攒着的改动。`base` 是照着哪一份改的：册子重读以后要拿它认出哪些是自己改的、哪些是别人改的。 */
export interface EditState<Value> {
  base: Held<Value>;
  version?: string;
  edits: Edits<Value>;
  /** 自己改过、别人也刚改过的那几处：登下去会把别人的换掉，要写出来给人看。 */
  clashes: ReadonlySet<string>;
  /** 正在登的那一份。答复回来以前又改的，不能跟着它一起当成登过了。 */
  sending: Edits<Value> | null;
}
const alike = <Value>(one: Value | null | undefined, other: Value | null | undefined, same: Same<Value>) => (one === null || one === undefined ? other === null || other === undefined : other !== null && other !== undefined && same(one, other));
const only = (keys: ReadonlySet<string>, edits: Edits<unknown>): ReadonlySet<string> => new Set([...keys].filter((key) => edits.has(key)));

/** 再改几处。正在登的那几处改回原样也要记着：登上以后，原样就又是一处改动了。 */
export function put<Value>(state: EditState<Value>, next: Iterable<readonly [string, Value | null]>, same: Same<Value>): EditState<Value> {
  const touched = [...next];
  const edits = new Map(state.edits);
  for (const [key, value] of touched) edits.set(key, value);
  const real = new Set(changesOf(state.base, edits, same).map((change) => change.key));
  const kept = new Map([...edits].filter(([key]) => real.has(key) || state.sending?.has(key)));
  const again = new Set(touched.map(([key]) => key));
  return { ...state, edits: kept, clashes: new Set([...only(state.clashes, kept)].filter((key) => !again.has(key))) };
}
/** 这几处不改了；不写是哪几处的，全不改了。 */
export function dropped<Value>(state: EditState<Value>, keys?: readonly string[]): EditState<Value> {
  const edits = new Map(keys ? [...state.edits].filter(([key]) => !keys.includes(key)) : []);
  return { ...state, edits, clashes: only(state.clashes, edits) };
}
/** `sent` 登上了：登过的去掉，途中又改的留着，照登上的那一份接着算。 */
export function landedWith<Value>(state: EditState<Value>, sent: Edits<Value>, version: string | undefined, same: Same<Value>): EditState<Value> {
  const base = withEdits(state.base, sent);
  const edits = new Map([...state.edits].filter(([key, value]) => !(sent.has(key) && alike(sent.get(key), value, same)) && !alike(base.get(key), value, same)));
  return { base, version: version || state.version, edits, clashes: only(state.clashes, edits), sending: null };
}
/** 册子重读了：改动接到新的一份上。已经是那样的去掉，别人改过别的部分就合起来，撞在同一处的留自己的、记下来。 */
export function caughtUp<Value>(state: EditState<Value>, read: { version?: string; held: Held<Value> }, same: Same<Value>, merge?: Merge<Value>): EditState<Value> {
  const edits = new Map<string, Value | null>();
  const clashes = new Set<string>();
  for (const [key, mine] of state.edits) {
    const [was, theirs] = [state.base.get(key), read.held.get(key)];
    if (alike(theirs, mine, same)) continue;
    if (alike(was, theirs, same)) {
      edits.set(key, mine);
      if (state.clashes.has(key)) clashes.add(key);
      continue;
    }
    const met = was !== undefined && theirs !== undefined && mine !== null && merge ? merge(was, mine, theirs) : null;
    if (met && same(met.to, theirs!)) continue;
    edits.set(key, met ? met.to : mine);
    if (!met || met.clash) clashes.add(key);
  }
  return { ...state, base: read.held, version: read.version, edits, clashes };
}
/** 一份名单两边各加各减：两边的都算。自己要清空的、合到一个不剩的，不替人定。 */
export const mergeList: Merge<readonly string[]> = (base, mine, theirs) => {
  if (!mine.length) return null;
  const to = [...theirs.filter((each) => mine.includes(each) || !base.includes(each)), ...mine.filter((each) => !base.includes(each) && !theirs.includes(each))];
  return to.length ? { to, clash: false } : null;
};

/** 版本号接着排：在最近一版末尾的数字上加一，撞上用过的再往后；末尾没有数字的接上 -V2。 */
export function nextVersion(latest: string | undefined, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!latest) {
    let first = 1;
    while (used.has(`V${first}`)) first += 1;
    return `V${first}`;
  }
  const [, stem, digits] = /^(.*?)(\d{1,9})$/.exec(latest) ?? [undefined, `${latest}-V`, '1'];
  let number = Number(digits);
  let name = latest;
  do {
    number += 1;
    name = stem + String(number).padStart(digits.length, '0');
  } while (used.has(name));
  return name;
}

/** 没登成时的一句；登成了是空串。 */
export function refusal(body: RegistrationResponseBody, own: Readonly<Record<string, string>> = {}): string {
  if (body.outcome === 'REGISTERED') return '';
  const reason = body.refusalReason ?? '';
  return own[reason] ?? registrationRefusalReasonLabels[reason] ?? `没有登上（${reason || body.outcome}）`;
}

export interface RuleStep {
  /** 登的是什么，没登成时拿它说话。 */
  what: string;
  /** 同一步再按一次认得出来。 */
  key: string;
  post: () => Promise<ApiResult<RegistrationResponseBody>>;
  /** 上一次没等到答复：它其实登上了没有。读不到是 null。 */
  landed: () => Promise<boolean | null>;
  /** 没登上的原因在这一步该怎么说；没写的照各册通用的说。 */
  refused?: Readonly<Record<string, string>>;
}
/** 每一步走到哪儿：问过没等到答复的，再按时先去查。 */
export type RuleProgress = Map<string, 'asked' | 'done'>;

/** 一步一步登，登过的不再登；停下时答一句为什么，全登上是空串。 */
export async function runRules(steps: readonly RuleStep[], progress: RuleProgress, going: () => boolean = () => true): Promise<string> {
  for (const step of steps) {
    if (!going()) return '停下了';
    if (progress.get(step.key) === 'done') continue;
    if (progress.get(step.key) === 'asked') {
      const there = await step.landed();
      if (there === null) return `${step.what}上一次登上了没有，还没查到，请再试一次`;
      if (there) {
        progress.set(step.key, 'done');
        continue;
      }
    }
    progress.set(step.key, 'asked');
    const answer = await step.post();
    if (answer.kind !== 'outcome') {
      // 送都没送到、或者根本没让进门的，没什么可查。
      if (answer.kind !== 'transport' && answer.kind !== 'noAnswer') progress.delete(step.key);
      return unanswered(answer, `登${step.what}`);
    }
    const issue = refusal(answer.body, step.refused);
    if (issue) {
      progress.delete(step.key);
      return `${step.what}：${issue}`;
    }
    progress.set(step.key, 'done');
  }
  return '';
}
