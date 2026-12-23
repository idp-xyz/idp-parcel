// 「价格表」左边那一棵：价卡册、草稿册、供应商协议与客户合同对在一起，答出每张价卡给谁用、此刻差哪一步。协议或合同已经写了、册上
// 还没有的也占一行——算不出价多半就断在这里，只列登过的看不出来。哪一本没读到就不拿它下结论。

import { agreementStart, agreementState } from '../party/agreement-management';
import { planRefs } from '../party/agreement-terms';
import { dayText } from '../party/party-network';
import type { CustomerContractRecord, SupplierAgreementRecord } from '../party/api';
import { pinnedVersionOf } from '../party/purchase-plan-pin';
import type { PriceCardDraftRow, PriceCardRecord } from './api';
import { clashOf, type Clash } from './price-card-closure';
import { priceCardStatus } from './price-card-content';
import { priceCardPeriodEnd } from './price-card-list';

export type Side = 'SELL' | 'BUY' | 'INTERNAL' | '';
export type PlanTask = 'missing' | 'problem' | 'approve' | 'publish' | 'broken' | 'yield' | 'ending';
export type PlanState = PlanTask | 'using' | 'later' | 'gone';

export interface PlanUser {
  agreement: SupplierAgreementRecord;
  /** 锁定的那一版；随价卡调价的是空串。 */
  pin: string;
  /** 照协议这样写算不出成本，差在哪；算得出是空串。 */
  trouble: string;
}
export interface PlanLine {
  /** 方案编号；合同等着的那一格还没有编号，是空串。 */
  planId: string;
  key: string;
  side: Side;
  scope: string;
  /** 册上各版，起用晚的在前。 */
  versions: PriceCardRecord[];
  /** 说了算的那一版：在用的，没有就是还没开始的、最后结束的。 */
  record?: PriceCardRecord;
  /** 还没发布的，最近录的在前。 */
  drafts: PriceCardDraftRow[];
  /** 撤下的，和没通过检查、后来换别的版本登上了的。 */
  withdrawn: PriceCardDraftRow[];
  users: PlanUser[];
  /** 撞上的新旧两版。 */
  clash?: Clash;
  state: PlanState;
  /** 在用的那一版到哪一刻；没有终点是无穷。 */
  endsAt: number;
}
export interface PlanGroup {
  key: string;
  kind: 'scope' | 'supplier' | 'idle' | 'unclear';
  /** 范围编号，或各家供应商。 */
  ids: string[];
  /** 售价：指名了这个范围的合同。 */
  contracts: CustomerContractRecord[];
  lines: PlanLine[];
}
export interface PriceBook {
  sides: { side: Side; groups: PlanGroup[]; count: number }[];
  lines: ReadonlyMap<string, PlanLine>;
  tasks: ReadonlyMap<PlanTask, number>;
}
export interface PriceSources {
  cards: readonly PriceCardRecord[];
  drafts: readonly PriceCardDraftRow[];
  /** 没读到是 null：不说「没有协议用它」，也不说「还没登」。 */
  agreements: readonly SupplierAgreementRecord[] | null;
  contracts: readonly CustomerContractRecord[] | null;
}

export const taskOrder: readonly PlanTask[] = ['approve', 'publish', 'problem', 'missing', 'broken', 'yield', 'ending'];
/** 还有这么久到期、又没有新版接上的，提醒一声。 */
const soon = 30 * 86400000;

const time = (at?: string) => (at ? Date.parse(at) : Number.NaN);
const byStart = (a: PriceCardRecord, b: PriceCardRecord) => time(b.effectiveFrom) - time(a.effectiveFrom) || b.planVersion.localeCompare(a.planVersion, 'zh-CN', { numeric: true });
const endOf = (row: PriceCardRecord) => time(priceCardPeriodEnd(row)?.at ?? undefined) || Infinity;
const openStates = ['DRAFT', 'VALIDATED', 'APPROVED'];

/** 协议锁定的那一版或随价卡调价的那个方案，照协议的范围找不找得到。方案一版都没登的不在这里说，那是「还没登」。 */
function troubleOf(agreement: SupplierAgreementRecord, pin: string, versions: readonly PriceCardRecord[], now: number): string {
  if (!versions.length) return '';
  const scope = agreement.agreementScope ?? agreement.scope;
  const named = pin ? versions.filter((v) => v.planVersion === pin) : versions;
  if (!named.length) return `协议锁定的 ${pin} 还没登`;
  const buying = named.filter((v) => v.direction === 'BUY');
  if (!buying.length) return '协议写的这张不是成本价卡';
  const placed = buying.filter((v) => v.scope === scope);
  if (!placed.length) return '和协议的业务范围对不上';
  // 协议还没开始的，按它开始那天看。
  const at = new Date(Math.max(now, time(agreementStart(agreement)) || now));
  if (placed.some((v) => priceCardStatus(v, at) === 'IN_FORCE')) return '';
  const next = placed.filter((v) => priceCardStatus(v, at) === 'NOT_YET').sort(byStart).pop();
  if (next) return `${pin ? `协议锁定的 ${pin}` : next.planVersion} 要到 ${dayText(next.effectiveFrom)} 才起用`;
  return pin ? `协议锁定的 ${pin} 已经不用了` : '协议要用的时候没有在用的版本';
}

function stateOf(line: Omit<PlanLine, 'state' | 'endsAt'>, now: number): { state: PlanState; endsAt: number } {
  const { record, drafts, versions } = line;
  const status = record && priceCardStatus(record, new Date(now));
  const endsAt = record ? endOf(record) : Infinity;
  const say = (state: PlanState) => ({ state, endsAt });
  // 没通过检查的那份挡不住别人批准另一版，也撤不下来：几份都在时先说离用得上最近的，在用的几版出了岔子也先说。
  if (drafts.some((d) => d.status === 'APPROVED')) return say('publish');
  if (drafts.some((d) => d.status === 'VALIDATED')) return say('approve');
  if (!versions.length) return say(drafts.length ? 'problem' : 'missing');
  if (line.clash) return say('yield');
  if (line.users.some((u) => u.trouble && !drafts.some((d) => d.plan.version === u.pin))) return say('broken');
  if (drafts.length) return say('problem');
  const followed = versions.some((v) => v !== record && time(v.effectiveFrom) <= endsAt && endOf(v) > endsAt);
  if (status === 'IN_FORCE') return say(endsAt - now <= soon && !followed ? 'ending' : 'using');
  return say(status === 'NOT_YET' ? 'later' : 'gone');
}

/** 哪几份协议还算数：在用的和已经发布、还没开始的。 */
const counts = (agreement: SupplierAgreementRecord, now: number) => ['已生效', '待生效'].includes(agreementState(agreement, now));
const live = (contract: CustomerContractRecord, now: number) => {
  const end = contract.selectionEndsAt ?? contract.effectiveEndsAt;
  return ['EFFECTIVE', 'PUBLISHED'].includes(contract.status) && !contract.retiredAt && !(end && time(end) <= now);
};

export function priceBookOf({ cards, drafts, agreements, contracts }: PriceSources, now: number): PriceBook {
  const plans = new Map<string, { versions: PriceCardRecord[]; drafts: PriceCardDraftRow[]; withdrawn: PriceCardDraftRow[]; users: { agreement: SupplierAgreementRecord; pin: string }[] }>();
  const plan = (id: string) => plans.get(id) ?? plans.set(id, { versions: [], drafts: [], withdrawn: [], users: [] }).get(id)!;
  for (const card of cards) plan(card.planId).versions.push(card);
  for (const draft of drafts) {
    const passed = draft.status === 'DRAFT' && plan(draft.plan.id).versions.some((v) => time(v.registeredAt) > time(draft.submittedAt));
    if (passed) plan(draft.plan.id).withdrawn.push(draft);
    else if (openStates.includes(draft.status)) plan(draft.plan.id).drafts.push(draft);
    else if (draft.status === 'WITHDRAWN') plan(draft.plan.id).withdrawn.push(draft);
  }
  for (const agreement of agreements ?? []) {
    if (!agreement.supplier || !counts(agreement, now)) continue;
    for (const reference of planRefs(agreement)) {
      const pinned = pinnedVersionOf(reference);
      plan(pinned?.planId ?? reference).users.push({ agreement, pin: pinned?.version ?? '' });
    }
  }

  const lines = new Map<string, PlanLine>();
  const waiting = new Map<string, CustomerContractRecord[]>();
  for (const contract of contracts ?? []) {
    if (!live(contract, now)) continue;
    for (const { pricingScope } of contract.sellPriceArrangement?.sources ?? []) waiting.set(pricingScope, [...(waiting.get(pricingScope) ?? []), contract]);
  }
  for (const [planId, held] of plans) {
    const versions = [...held.versions].sort(byStart);
    const status = (v: PriceCardRecord) => priceCardStatus(v, new Date(now));
    const record = versions.find((v) => status(v) === 'IN_FORCE') ?? [...versions].reverse().find((v) => status(v) === 'NOT_YET') ?? [...versions].sort((a, b) => endOf(b) - endOf(a))[0];
    // 只剩撤下的，也照它写的归到那一边，不说成「没填对」。
    const content = [...held.drafts, ...held.withdrawn].find((d) => d.content)?.content;
    const users = held.users.map((u) => ({ ...u, trouble: troubleOf(u.agreement, u.pin, versions, now) }));
    const base = {
      planId,
      key: 'plan:' + planId,
      side: (record?.direction ?? content?.direction ?? (users.length ? 'BUY' : '')) as Side,
      scope: record?.scope ?? content?.scope ?? users.map((u) => u.agreement.agreementScope ?? u.agreement.scope)[0] ?? '',
      versions,
      record,
      drafts: [...held.drafts].sort((a, b) => time(b.submittedAt) - time(a.submittedAt)),
      withdrawn: held.withdrawn,
      users,
      clash: clashOf(versions, new Date(now)),
    };
    // 只剩撤下的草稿、也没有谁要用的，不是一张还缺的价卡。
    if (!versions.length && !base.drafts.length && !users.length) lines.set(base.key, { ...base, state: 'gone', endsAt: -Infinity });
    else lines.set(base.key, { ...base, ...stateOf(base, now) });
  }
  // 合同指名了一个范围，而那里没有一版还算数的售价卡，也没有谁在录：到期了的那一张要续，从来没有的占一行。按各版自己的范围认，
  // 同一张价卡换过范围的，两边都要看得到。
  for (const scope of waiting.keys()) {
    const sells = (v: { direction: string; scope: string } | undefined) => v?.direction === 'SELL' && v.scope === scope;
    const held = cards.some((v) => sells(v) && ['IN_FORCE', 'NOT_YET'].includes(priceCardStatus(v, new Date(now)))) || drafts.some((d) => openStates.includes(d.status) && sells(d.content));
    if (held) continue;
    const lapsed = [...lines.values()].filter((l) => l.state === 'gone' && sells(l.record)).sort((a, b) => b.endsAt - a.endsAt)[0];
    if (lapsed) {
      lines.set(lapsed.key, { ...lapsed, state: 'ending' });
      continue;
    }
    lines.set('scope:' + scope, { planId: '', key: 'scope:' + scope, side: 'SELL', scope, versions: [], drafts: [], withdrawn: [], users: [], state: 'missing', endsAt: Infinity });
  }

  const groups = new Map<string, PlanGroup & { side: Side }>();
  const place = (line: PlanLine): PlanGroup & { side: Side } => {
    const { side } = line;
    const suppliers = side === 'BUY' ? [...new Set(line.users.map((u) => u.agreement.supplier!))].sort() : [];
    const kind = side === '' ? 'unclear' : side !== 'BUY' ? 'scope' : suppliers.length ? 'supplier' : 'idle';
    const ids = kind === 'scope' ? [line.scope] : suppliers;
    const key = ['group', side, kind, ...ids].join(':');
    return groups.get(key) ?? groups.set(key, { key, kind, ids, side, contracts: kind === 'scope' && side === 'SELL' ? (waiting.get(line.scope) ?? []) : [], lines: [] }).get(key)!;
  };
  for (const line of lines.values()) place(line).lines.push(line);
  const tasks = new Map<PlanTask, number>();
  for (const { state } of lines.values()) if ((taskOrder as readonly string[]).includes(state)) tasks.set(state as PlanTask, (tasks.get(state as PlanTask) ?? 0) + 1);
  const kinds: readonly PlanGroup['kind'][] = ['unclear', 'scope', 'supplier', 'idle'];
  const sides = (['', 'SELL', 'BUY', 'INTERNAL'] as const).flatMap((side) => {
    const own = [...groups.values()].filter((g) => g.side === side);
    if (!own.length) return [];
    for (const g of own) g.lines.sort((a, b) => a.planId.localeCompare(b.planId, 'zh-CN', { numeric: true }));
    own.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.ids.join().localeCompare(b.ids.join(), 'zh-CN', { numeric: true }));
    return [{ side, groups: own, count: own.reduce((n, g) => n + g.lines.length, 0) }];
  });
  return { sides, lines, tasks };
}
