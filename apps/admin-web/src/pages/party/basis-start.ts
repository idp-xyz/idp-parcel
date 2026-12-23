// 登接单依据时替人带出来的几格。接单依据上的公司、范围、费用、币种都要和合同、结算政策上写的一样才找得到，手填一遍只会填错，所以从
// 已经定好的合同与政策里挑。只算，不取数。
import type { CreditPolicyRecord, SettlementPolicyRecord } from './api';
import type { AccountNode, ContractLine, CustomerCover } from './customer-cover';
import { emptyResolutionKeyDraft, latestResolutionKey, resolutionKeyDraftOf, type RequiredBase, type ResolutionKeyDraft } from './resolution-key-form';
import { liveOf } from './party-network';
import { contractKeyOf, contractOfLabel, methodName, termKeyOf } from './settlement-cover';
import { versionInUse } from './version-in-use';
import { versionScopeOf } from './version-period';

/** 合同上定好的一项怎么结：选中它，公司、对方、费用、币种一起带出来。 */
export interface SettleChoice {
  key: string;
  legalEntity: string;
  counterparty: string;
  chargeScope: string;
  currency: string;
  method: string;
}
export interface CreditChoice {
  key: string;
  level: string;
  chargeType: string;
}
type Settled = Pick<ResolutionKeyDraft, 'legalEntity' | 'counterparty' | 'chargeScope' | 'currency'>;
const same = (a: Settled, b: Settled) => a.legalEntity === b.legalEntity && a.counterparty === b.counterparty && a.chargeScope === b.chargeScope && a.currency === b.currency;
export const chosenSettlement = (choices: readonly SettleChoice[], draft: ResolutionKeyDraft) => choices.find((c) => same(c, draft));
export const settleWords = (c: SettleChoice) => `${c.chargeScope} · ${methodName(c.method)}`;

const inUse = (r: { status?: string; effectiveEndsAt?: string; selectionEndsAt?: string; retiredAt?: string }, now: number) => versionInUse({ ...r, status: r.status ?? 'EFFECTIVE' }, new Date(now));

/** 接单时会找到的那份合同：在用的，没有就是还没开始的；同时有几份说不准，不替人挑。 */
export function contractFor(node: AccountNode, scope = ''): ContractLine | undefined {
  const lines = node.contracts.filter((l) => l.record && l.state !== 'gone' && l.state !== 'pending' && (!scope || l.record.scope === scope));
  const begun = lines.filter((l) => l.state !== 'later');
  const pool = begun.length ? begun : lines;
  return pool.length === 1 ? pool[0] : undefined;
}

/** 这份合同上还在用的结法，写成同样四格的只留一条。 */
export function settleChoices(cover: CustomerCover, line: ContractLine | undefined, policies: readonly SettlementPolicyRecord[]): SettleChoice[] {
  if (!line?.record) return [];
  const known = new Map(line.versions.map((v) => [contractKeyOf(v), v]));
  const found: SettleChoice[] = [];
  for (const p of policies) {
    if (!inUse(p, cover.book.now) || contractOfLabel(known, p.contractLabel) !== line.record) continue;
    const choice = { key: termKeyOf(p), legalEntity: p.legalEntity, counterparty: p.counterparty, chargeScope: p.chargeScope, currency: p.currency, method: p.method };
    if (!found.some((c) => same(c, choice))) found.push(choice);
  }
  return found.sort((a, b) => a.chargeScope.localeCompare(b.chargeScope, 'zh-CN') || a.currency.localeCompare(b.currency));
}

/** 这家公司、这个范围里还在用的信用政策，写着哪一级、管哪类费用。 */
export function creditChoices(now: number, draft: Pick<ResolutionKeyDraft, 'scope' | 'legalEntity'>, policies: readonly CreditPolicyRecord[]): CreditChoice[] {
  const found = new Map<string, CreditChoice>();
  for (const p of policies) {
    const scope = versionScopeOf(p);
    if (!inUse(p, now) || p.legalEntity !== draft.legalEntity || (scope !== undefined && scope !== draft.scope)) continue;
    const key = JSON.stringify([p.authorityLevel, p.chargeType]);
    if (!found.has(key)) found.set(key, { key, level: p.authorityLevel, chargeType: p.chargeType });
  }
  return [...found.values()];
}

/**
 * 还没登过的换成另一个账户。替人带出来的几格是照原来那个账户的合同带的，跟着换；人自己改过的留着，给几个账户登一样的常见。
 * `picked`：怎么结是从原账户的合同上挑的，那一项整个跟着合同走。
 */
export function basisMoved(draft: ResolutionKeyDraft, before: ResolutionKeyDraft, next: ResolutionKeyDraft, picked: boolean): ResolutionKeyDraft {
  const moved = { ...draft, customerAccountId: next.customerAccountId, scope: next.scope || (draft.scope === before.scope ? '' : draft.scope) };
  for (const key of ['legalEntity', 'counterparty', 'chargeScope', 'currency'] as const) if (picked || draft[key] === before[key]) moved[key] = next[key];
  return moved;
}

/** 别的账户都勾同样几种时，新账户照着勾好；各勾各的就不替人定。 */
export function commonBases(cover: CustomerCover): RequiredBase[] {
  const sets = [...cover.accounts.values()].flatMap((a) => (a.basis && a.state !== 'stopped' ? [a.basis.version.requiredBases] : []));
  return sets.length && sets.every((s) => JSON.stringify(s) === JSON.stringify(sets[0])) ? (sets[0] as RequiredBase[]) : [];
}

export interface BasisSource {
  accountId: string;
  /** 从别的页带过来时知道由哪家公司接。 */
  companyId?: string;
  /** 照哪个账户的登。 */
  like?: string;
}
/**
 * 打开时各格填什么。登过的从最新一版改起；没登过的，范围取合同的，公司、费用、币种在只有一种可能时取结算政策上的，和谁结是客户自己。
 * 照别的账户登时，公司、要找的几种与费用照它的，范围与客户还是自己的。
 */
export function basisStart(cover: CustomerCover, { accountId, companyId = '', like }: BasisSource, policies: readonly SettlementPolicyRecord[]): ResolutionKeyDraft {
  const node = cover.accounts.get(accountId);
  const own = node?.basis ? resolutionKeyDraftOf(node.basis.record) : null;
  const model = like ? cover.accounts.get(like)?.basis : undefined;
  const from = model && latestResolutionKey(model.record);
  if (own && !from) return own;
  const base = own ?? { ...emptyResolutionKeyDraft(), customerAccountId: accountId };
  const line = node && contractFor(node);
  const scope = line?.record?.scope ?? (own?.scope || from?.scope || '');
  const self = node?.customerId ?? '';
  if (from) {
    const theirs = resolutionKeyDraftOf(model!.record);
    const theirSelf = cover.accounts.get(like!)?.customerId;
    const { legalEntity, requiredBases, chargeScope, currency, creditLevel, creditChargeType } = theirs;
    // 对方和它自己的客户结，这边就和自己的客户结；和第三家结的照抄。
    const counterparty = theirs.counterparty && theirs.counterparty !== theirSelf ? theirs.counterparty : theirs.counterparty && self;
    return { ...base, scope, legalEntity, requiredBases, counterparty, chargeScope, currency, creditLevel, creditChargeType };
  }
  const choices = settleChoices(cover, line, policies).filter((c) => !companyId || c.legalEntity === companyId);
  const only = choices.length === 1 ? choices[0] : undefined;
  const companies = [...new Set(choices.map((c) => c.legalEntity))];
  // 合同上还没定怎么结：这家客户只和我们一家公司合作的，就是那一家；还没登合作的，我们只有一家公司时也只能是它。
  const partners = new Set(liveOf(cover.book, self).map((r) => r.companyId));
  const single = cover.book.companies.filter((c) => !c.closed && (!partners.size || partners.has(c.id)));
  const legalEntity = companyId || (companies.length === 1 ? companies[0] : companies.length === 0 && single.length === 1 && single[0].entityIds.length === 1 ? single[0].entityIds[0] : '');
  return { ...base, scope, legalEntity, requiredBases: commonBases(cover), counterparty: only?.counterparty ?? self, chargeScope: only?.chargeScope ?? '', currency: only?.currency ?? '' };
}
