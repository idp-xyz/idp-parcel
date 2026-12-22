// 「定怎么结」表单的纯逻辑：打开时填好什么、每一项从哪天到哪天、哪几样没填对、送上去的载荷。提交、批准、发布与旧版让位在
// settle-run.ts，摆在 SettleForm.tsx；node:test 直接跑。
//
// 结算政策一份只管一项费用、一种币种。人想的是「这份合同怎么结」，所以一张表单填一份合同的几项，提交时一项一份。版本与政策正文
// 各有一对有效期，接单时两对都要罩得住，分开填只会填出对不上的，这里一处填、两处用；业务范围照合同的，换了范围就找不到它。
import type { MasterRule } from '../document-numbering/master-codes';
import { afterLastDay, agreementInstant, lastDay, localClock, startOfDay } from './agreement-period';
import { dayText, untilText } from './party-network';
import type { CommercialPublicationPayload, VocabularySetRecord } from './publication-draft-api';
import { companiesFor, companyShort, feeWords, methodName, partyShort, type Cover, type CoverContract, type Fee, type SettlementDraft, type Term } from './settlement-cover';

export interface SettleItem {
  id: string;
  chargeScope: string;
  method: string;
  currency: string;
  /** 自己填的编号；空着由系统取号。 */
  code: string;
  /** 接着哪一条出新版，编号不换：改结法、续期，或把合同上一版定的带过来。 */
  from?: Term;
  /** 改的是一份还没批准的稿：编号和版本号都照它的，存上去是换掉它。 */
  draft?: SettlementDraft;
}
export interface SettleDraft {
  /** amend：改这份合同已经定过的几项，或给它们续期；new：定还没定的。 */
  mode: 'new' | 'amend';
  renew: boolean;
  contractKey: string;
  legalEntity: string;
  counterparty: string;
  items: SettleItem[];
  startsAt: string;
  /** 空串是不定到期日；null 是各跟各的现在那一条，只有 amend 有。 */
  endsAt: string | null;
  /** 凭什么改：给旧版让位时留底。 */
  reference: string;
}
export type SettleStart =
  /** 定还没定的：点名一项就只定那一项；给了 terms 是照着别的合同定。合同空着，表单上再选。 */
  | { kind: 'new'; contractKey: string; feeKey?: string; terms?: readonly Term[] }
  | { kind: 'amend' | 'renew'; feeKeys: readonly string[] }
  /** revise：改还没批的那份审批稿；publish：把批过的那份发布出去。 */
  | { kind: 'revise' | 'publish'; feeKey: string };

let serial = 0;
export const newItem = (item: Partial<SettleItem> = {}): SettleItem => ({ chargeScope: '', method: '', currency: '', code: '', ...item, id: 'item-' + (serial += 1) });
const second = (at: number) => new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z');
const today = (now: number, zone: string) => agreementInstant(startOfDay(localClock(second(now), zone).slice(0, 10)), zone)!;
const same = (a: string, b: string) => a === b || Date.parse(a) === Date.parse(b);
const earliest = (texts: readonly (string | undefined)[]) => texts.filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? '';
const endOf = (r: { effectiveEndsAt?: string; selectionEndsAt?: string; retiredAt?: string }) => earliest([r.effectiveEndsAt, r.selectionEndsAt, r.retiredAt]);

/** 合同的起止。合同还没开始时从此刻起：起点在将来的那一版要到那天才发布得了，等到那天才定就晚了。 */
export function contractSpan(contract: CoverContract, now: number): { startsAt: string; endsAt: string } {
  const start = contract.record?.effectiveStartsAt;
  return { startsAt: start && Date.parse(start) <= now ? start : second(now), endsAt: contract.record ? endOf(contract.record) : '' };
}
/** 接着的那一条到哪为止、新的最早能从哪开始：还在用的不能早过它自己的起点，已经到期的从到期那一刻接上。 */
const floorOf = (t: Term) => (t.stage === 'past' ? endOf(t.record) || t.record.effectiveStartsAt : t.record.effectiveStartsAt);

const fromFee = (f: Fee): SettleItem => newItem({ chargeScope: f.chargeScope, currency: f.currency, method: f.carry?.record.method ?? '', from: f.carry });
const fromTerm = (t: Term): SettleItem => newItem({ chargeScope: t.record.chargeScope, currency: t.record.currency, method: t.record.method, from: t });

export function startDraft(cover: Cover, start: SettleStart, now: number, zone: string): SettleDraft | null {
  if (start.kind === 'new') {
    const contract = cover.contracts.get(start.contractKey);
    if (!contract) return start.contractKey ? null : { mode: 'new', renew: false, contractKey: '', legalEntity: '', counterparty: '', items: [newItem()], startsAt: second(now), endsAt: '', reference: '' };
    const missing = contract.fees.filter((f) => f.state === 'missing' && (!start.feeKey || f.key === start.feeKey));
    // 一张表单只有一对收付双方：接单依据替不同公司各要一项时，先定头一对的。
    const lead = missing.find((f) => f.legalEntity);
    const own = missing.filter((f) => !lead || !f.legalEntity || (f.legalEntity === lead.legalEntity && f.counterparty === lead.counterparty));
    const needed = (contract.basis ?? []).find((v) => v.scope === contract.record?.scope && v.settlement)?.settlement?.counterparty;
    const items = start.terms ? start.terms.map((t) => ({ ...fromTerm(t), from: undefined })) : own.map(fromFee);
    return {
      mode: 'new',
      renew: false,
      contractKey: contract.key,
      legalEntity: (!start.terms && lead?.legalEntity) || companiesFor(cover, contract).picked,
      counterparty: (!start.terms && lead?.counterparty) || needed || contract.customerId,
      items: items.length ? items : [newItem()],
      ...contractSpan(contract, now),
      reference: '',
    };
  }
  const fees = ('feeKey' in start ? [start.feeKey] : start.feeKeys).flatMap((key) => cover.fees.get(key) ?? []);
  const [first] = fees;
  const contract = first && cover.contracts.get(first.contractKey);
  if (!contract) return null;
  const shared = { contractKey: contract.key, legalEntity: first.legalEntity, counterparty: first.counterparty, reference: '' };
  if ('feeKey' in start) {
    const draft = first.draft;
    if (!draft?.body) return null;
    const live = first.terms.find((t) => t.stage !== 'past' && t.record.objectId === draft.objectId);
    const item = newItem({ chargeScope: first.chargeScope, currency: first.currency, method: draft.body.method, from: live ?? first.terms.find((t) => t.record.objectId === draft.objectId), draft });
    return { ...shared, mode: live ? 'amend' : 'new', renew: false, items: [item], startsAt: draft.startsAt, endsAt: draft.endsAt ?? '' };
  }
  const own = fees.filter((f) => f.term && f.contractKey === contract.key);
  if (!own.length) return null;
  const renew = start.kind === 'renew';
  const over = own.every((f) => f.term!.stage === 'past');
  return {
    ...shared,
    mode: 'amend',
    renew,
    items: own.map((f) => fromTerm(f.term!)),
    startsAt: over ? earliest(own.map((f) => floorOf(f.term!))) : today(now, zone),
    endsAt: renew || over ? contractSpan(contract, now).endsAt : null,
  };
}

/** 同一份合同、同一对收付双方里，还能一起改的那几项。 */
export function alsoAmendable(cover: Cover, draft: SettleDraft): Fee[] {
  if (draft.mode !== 'amend' || draft.items.some((i) => i.draft)) return [];
  const taken = new Set(draft.items.map((i) => i.from?.key));
  return (cover.contracts.get(draft.contractKey)?.fees ?? []).filter((f) => f.term && !f.draft && !taken.has(f.term.key) && f.legalEntity === draft.legalEntity && f.counterparty === draft.counterparty && ['using', 'ending', 'over'].includes(f.state));
}
/** 同一份合同里还没定、又不在表单上的那几项。 */
export function alsoMissing(cover: Cover, draft: SettleDraft): Fee[] {
  if (draft.mode !== 'new' || draft.items.some((i) => i.draft)) return [];
  return (cover.contracts.get(draft.contractKey)?.fees ?? []).filter(
    (f) => f.state === 'missing' && (!f.legalEntity || (f.legalEntity === draft.legalEntity && f.counterparty === draft.counterparty)) && !draft.items.some((i) => i.chargeScope.trim() === f.chargeScope && (!f.currency || i.currency === f.currency)),
  );
}
export const addFees = (draft: SettleDraft, fees: readonly Fee[]): SettleDraft => ({
  ...draft,
  // 还空着的那一行让出来。
  items: [...draft.items.filter((i) => i.chargeScope.trim() || i.method || i.currency), ...fees.map((f) => (draft.mode === 'amend' ? fromTerm(f.term!) : fromFee(f)))],
});
/** 再加一行：币种照上面几行的，几行不一样就空着。 */
export function addItem(draft: SettleDraft): SettleDraft {
  const currencies = [...new Set(draft.items.map((i) => i.currency))];
  return { ...draft, items: [...draft.items, newItem({ currency: currencies.length === 1 ? currencies[0] : '' })] };
}

/** 这一项实际从哪天到哪天。 */
export function periodOf(draft: SettleDraft, item: SettleItem): { startsAt: string; endsAt: string } {
  const old = draft.mode === 'amend' ? item.from : undefined;
  const floor = old && floorOf(old);
  return {
    startsAt: floor && Date.parse(floor) > Date.parse(draft.startsAt) ? floor : draft.startsAt,
    endsAt: draft.endsAt ?? (old ? endOf(old.record) : ''),
  };
}
export const sameAsContract = (draft: SettleDraft, contract: CoverContract, now: number) => {
  const span = contractSpan(contract, now);
  // 合同没开始时的「此刻」每次算都往后走，只要起点不晚于此刻就是跟着合同的。
  const started = !!contract.record && Date.parse(contract.record.effectiveStartsAt) <= now;
  return draft.endsAt !== null && same(draft.endsAt, span.endsAt) && (started ? same(draft.startsAt, span.startsAt) : Date.parse(draft.startsAt) <= now);
};
export const firstDay = (instant: string, zone: string) => (instant ? localClock(instant, zone).slice(0, 10) : '');
export const finalDay = (instant: string, zone: string) => (instant ? lastDay(localClock(instant, zone)) : '');
/** 按天填：从那天零点起，到那天过完为止。日期没填全是空串。 */
export const dayStart = (day: string, zone: string) => (day && agreementInstant(startOfDay(day), zone)) || '';
export const dayEnd = (day: string, zone: string) => (day && agreementInstant(afterLastDay(day), zone)) || '';

/** 新版发布以后要让位的旧版：同一编号、同一份合同里还没到期的。 */
export function yieldsOf(cover: Cover, draft: SettleDraft, item: SettleItem): Term[] {
  if (draft.mode !== 'amend' || !item.from) return [];
  const { objectId } = item.from.record;
  const startsAt = Date.parse(periodOf(draft, item).startsAt);
  const fee = (cover.contracts.get(draft.contractKey)?.fees ?? []).find((f) => f.terms.some((t) => t.key === item.from!.key));
  return (fee?.terms ?? []).filter((t) => t.record.objectId === objectId && t.stage !== 'past' && t.endsAt > startsAt);
}
/** 改结法时没动的那几项不送。 */
export function changedItems(draft: SettleDraft): SettleItem[] {
  if (draft.mode === 'new') return draft.items;
  return draft.items.filter((i) => i.draft || !i.from || i.from.stage === 'past' || i.method !== i.from.record.method || !same(periodOf(draft, i).endsAt || 'open', endOf(i.from.record) || 'open'));
}
/** 这一项已经定过，或已经有一份在审批的。没定的才在这里定，定过的去改那一条。`own` 是这张表单自己交上去过的编号，不算占着。 */
export function occupied(cover: Cover, draft: SettleDraft, item: SettleItem, own: ReadonlySet<string> = new Set()): Fee | undefined {
  if (draft.mode !== 'new' || item.draft) return undefined;
  return (cover.contracts.get(draft.contractKey)?.fees ?? []).find(
    (f) => f.chargeScope === item.chargeScope.trim() && f.currency === item.currency && f.legalEntity === draft.legalEntity && f.counterparty === draft.counterparty && (f.terms.length > 0 || (!!f.draft && !own.has(f.draft.objectId))),
  );
}

export type SettleProblems = Record<string, string>;
interface SettleRules {
  /** 没有编号规则，编号得自己填。 */
  needsCode?: boolean;
  /** 提交的人自己就能批准发布，旧版接着在这里让位；要等别人批的，凭据留到让位那时再问。 */
  closes?: boolean;
  own?: ReadonlySet<string>;
}
export function settleProblems(cover: Cover, draft: SettleDraft, { needsCode = false, closes = false, own }: SettleRules = {}): SettleProblems {
  const problems: SettleProblems = {};
  const say = (key: string, text: string) => {
    problems[key] ??= text;
  };
  const contract = cover.contracts.get(draft.contractKey);
  if (!contract?.record) say('contract', '选一份客户合同');
  if (!draft.legalEntity) say('legalEntity', '选由我们哪家公司来结');
  if (!draft.counterparty) say('counterparty', '选和谁结');
  if (!Number.isFinite(Date.parse(draft.startsAt))) say('startsAt', '选开始的日期');
  if (!draft.items.length) say('items', '至少定一项费用');
  const seen = new Set<string>();
  for (const item of draft.items) {
    const at = (field: string) => item.id + '.' + field;
    const scope = item.chargeScope.trim();
    if (!scope) say(at('chargeScope'), '写明是哪项费用');
    if (!item.method) say(at('method'), '选预付还是账期');
    if (!item.currency) say(at('currency'), '选币种');
    if (needsCode && !item.from && !item.draft && !item.code.trim()) say(at('code'), '填一个编号');
    const cell = JSON.stringify([scope, item.currency]);
    if (scope && item.currency && seen.has(cell)) say(at('chargeScope'), '和上面一行是同一项');
    seen.add(cell);
    if (occupied(cover, draft, item, own)) say(at('chargeScope'), '这一项已经定过');
  }
  const codes = draft.items.map((i) => i.code.trim());
  draft.items.forEach((i, n) => {
    if (codes[n] && codes.indexOf(codes[n]) < n) say(i.id + '.code', '和上面一行的编号一样');
  });
  const send = changedItems(draft);
  if (draft.mode === 'amend' && !send.length) say('items', '还没有改动');
  for (const item of send) {
    const { startsAt, endsAt } = periodOf(draft, item);
    if (endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) say('endsAt', '不能早于开始的那天');
    const old = yieldsOf(cover, draft, item).find((t) => endsAt && Date.parse(endsAt) < t.endsAt);
    // 旧版只能让位给接得住它的新版，提前收掉一截服务端不收。
    if (old) say('endsAt', `现在这一条${Number.isFinite(old.endsAt) ? untilText(endOf(old.record)) : '不定到期日'}，新的不能比它早到期`);
  }
  const span = contract?.record && contractSpan(contract, cover.book.now);
  if (span?.endsAt && Date.parse(draft.startsAt) >= Date.parse(span.endsAt)) say('startsAt', `合同只${untilText(span.endsAt)}`);
  if (closes && send.some((i) => yieldsOf(cover, draft, i).length) && !draft.reference.trim()) say('reference', '写明凭什么改');
  return problems;
}

export function settlementPayloadOf(contract: CoverContract, draft: SettleDraft, item: SettleItem, objectId: string, version: string): CommercialPublicationPayload {
  const { startsAt, endsAt } = periodOf(draft, item);
  const span = { effectiveStartsAt: startsAt, ...(endsAt ? { effectiveEndsAt: endsAt } : {}) };
  return {
    kind: 'SETTLEMENT_POLICY',
    objectId,
    version,
    scope: contract.record!.scope,
    ...span,
    // 同一份合同写两处：正文里的合同是「按哪份合同找」，这一处让合同没发布时政策也发不出去。服务端核两处相同。
    references: { CUSTOMER_CONTRACT: contract.objectId },
    settlementPolicy: {
      method: item.method,
      legalEntity: draft.legalEntity,
      counterparty: draft.counterparty,
      contract: { objectId: contract.objectId, version: contract.version },
      chargeScope: item.chargeScope.trim(),
      currency: item.currency,
      ...span,
    },
  };
}
/** 服务端点名的那一格在表单上是哪一格；认不出的归到这一项名下。 */
export function problemKeyOf(item: SettleItem, path: string): string {
  const field = path.replace(/^settlementPolicy\./, '');
  if (field === 'chargeScope' || field === 'currency' || field === 'method') return item.id + '.' + field;
  if (field === 'objectId') return item.id + '.code';
  if (field.startsWith('contract') || field.startsWith('references') || field === 'scope') return 'contract';
  if (field === 'legalEntity' || field === 'counterparty') return field;
  if (field === 'effectiveStartsAt') return 'startsAt';
  if (field === 'effectiveEndsAt') return 'endsAt';
  return item.id + '.chargeScope';
}

/** 有哪几种结算方式由服务端说；词表里没有这一集交回 null，表单据此说读不到，不自己造码。 */
export function methodCodesOf(sets: readonly VocabularySetRecord[]): string[] | null {
  const set = sets.find((candidate) => candidate.name === 'method');
  return set ? [...set.codes] : null;
}

/** 办过一回的那一项：取到的编号留着，再来一次接着用。 */
type Tried = { item: SettleItem; objectId: string };
/** 这一项已经定下来的编号：审批稿上的、在改的那一条的、自己填的，或上一回取到的；都没有是空串。 */
export const numberOf = (item: SettleItem, prior?: Tried): string =>
  (item.draft?.objectId ?? item.from?.record.objectId ?? item.code.trim()) || (prior && !prior.item.code.trim() ? prior.objectId : '');

/** 预告每一项会拿到的编号。真正的号在提交时取，中途别人取走一个就往后顺。 */
export function comingCodes(items: readonly SettleItem[], rule: MasterRule | null | undefined, priorOf: (item: SettleItem) => Tried | undefined = () => undefined): Map<string, string> {
  const codes = new Map<string, string>();
  let next = rule ? Number(rule.next.slice(rule.prefix.length + 1)) : NaN;
  for (const item of items) {
    const known = numberOf(item, priorOf(item));
    if (known) codes.set(item.id, known);
    else if (rule && Number.isFinite(next)) codes.set(item.id, rule.prefix + '-' + String(next++).padStart(rule.width, '0'));
  }
  return codes;
}

/** 核对时说给人听的一项；`olds` 是新版发布以后要让位的那几版。 */
export function itemWords(cover: Cover, draft: SettleDraft, item: SettleItem, now: number): { title: string; period: string; before: string; olds: string; later: string } {
  const { startsAt, endsAt } = periodOf(draft, item);
  const was = item.from?.record.method;
  return {
    title: feeWords(item, item.method),
    period: `${dayText(startsAt)} 起，${endsAt ? untilText(endsAt) : '不定到期日'}`,
    before: was && was !== item.method ? '原来是' + methodName(was) : '',
    olds: yieldsOf(cover, draft, item).map((t) => t.record.version).join('、'),
    later: Date.parse(startsAt) > now ? `要到 ${dayText(startsAt)} 才能发布` : '',
  };
}
export const payerWords = (cover: Cover, draft: SettleDraft) => `${partyShort(cover.book, draft.counterparty)} 和 ${companyShort(cover.book, draft.legalEntity)} 结`;
