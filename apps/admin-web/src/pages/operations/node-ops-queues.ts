// 送货单、集包与称重几张表一行上说的话，和它们各自的条件。纯逻辑，不带 React。

import type { CatalogueConditions } from '../catalogue-query';
import type { DeliveryHandoverNoteRecord, DeliveryPreAdviceRecord, HandoverClaimRecord } from './delivery-scope-api';
import type { Pill } from './handling-units';
import type { ConsolidationMemberRecord, ConsolidationUnitRecord } from './records-api';

export const confirmText = {
  text: (count: number | null) => (count === null ? '送货单等确认' : `${count} 张送货单等确认`),
  why: '确认了是替谁送的，单上还没认出来的货系统会自己再认，先开的在前',
};
/** 这一单上还没有结论的几家。有一家说过不是他的，整张就不会成立，也不用再逐家确认。 */
export const openClaims = ({ claims }: Pick<DeliveryHandoverNoteRecord, 'claims'>): HandoverClaimRecord[] => (claims.some(({ conclusion }) => conclusion === 'DENIED') ? [] : claims.filter(({ conclusion }) => !conclusion));
export function notePill(note: Pick<DeliveryHandoverNoteRecord, 'claims' | 'scopeEstablished'>): Pill {
  if (note.claims.some(({ conclusion }) => conclusion === 'DENIED')) return { label: '客户说不是他的', tone: 'warn' };
  if (note.scopeEstablished) return { label: '都确认了', tone: 'good' };
  const open = openClaims(note).length;
  if (open) return { label: note.claims.length === 1 ? '等确认' : `还有 ${open} 家等确认`, tone: 'warn' };
  return { label: note.claims.length ? '都确认了' : '没说替谁送的', tone: 'muted' };
}
/** 几家客户怎么叫：同一家有几个账户的，把账户也写出来，不然分不清谁还没确认。 */
export function namesOfAccounts(accounts: readonly string[], customer: (account: string) => string): ReadonlyMap<string, string> {
  const names = accounts.map(customer);
  return new Map(accounts.map((account, i) => [account, names.filter((name) => name === names[i]).length > 1 ? `${names[i]}（${account}）` : names[i]]));
}
export const claimPill = ({ conclusion }: HandoverClaimRecord): Pill =>
  conclusion === 'CONFIRMED' ? { label: '确认了', tone: 'good' } : conclusion === 'DENIED' ? { label: '说不是他的', tone: 'warn' } : { label: '等确认', tone: 'warn' };
/** 送货单上记的是往来单位的编号，人搜的是名称：只对上一家就换成它的编号，对上几家或一家都没有照字面搜。 */
export function partyTerm(term: string, parties: ReadonlyMap<string, string>): string {
  const found = term ? [...parties].filter(([, name]) => name.includes(term)) : [];
  return found.length === 1 ? found[0][0] : term;
}
export function noteConditions(term: string, { awaiting, node, sort }: { awaiting: boolean; node: string; sort?: string }): CatalogueConditions {
  return { ...(term ? { q: term } : {}), ...(sort ? { sort } : {}), selectors: node ? { node } : {}, filters: { awaiting: awaiting ? ['true'] : [] } };
}
export function adviceConditions(term: string, node: string): CatalogueConditions {
  return { ...(term ? { q: term } : {}), selectors: node ? { node } : {} };
}
export function advicePill({ withdrawn, expectedArrivalAt }: Pick<DeliveryPreAdviceRecord, 'withdrawn' | 'expectedArrivalAt'>, now: number): Pill {
  if (withdrawn) return { label: '客户撤回了', tone: 'muted' };
  return Date.parse(expectedArrivalAt) > now ? { label: '还没到时候', tone: 'muted' } : { label: '该到了', tone: 'good' };
}

const phases: Readonly<Record<string, Pill>> = { OPEN: { label: '还在装', tone: 'warn' }, SEALED: { label: '封好了', tone: 'good' }, CLOSED: { label: '拆完了', tone: 'muted' } };
export const bagPhases = Object.entries(phases).map(([value, { label }]) => ({ value, label }));
export const bagPill = ({ phase }: Pick<ConsolidationUnitRecord, 'phase'>): Pill => phases[phase] ?? { label: phase, tone: 'muted' };

/** 此刻在袋子里的：同一件最后一次是装进去的才算。 */
export function insideOf(bag: string, moves: readonly ConsolidationMemberRecord[]): ConsolidationMemberRecord[] {
  const last = new Map<string, ConsolidationMemberRecord>();
  for (const move of moves.filter(({ unitId }) => unitId === bag)) {
    const before = last.get(move.member);
    if (!before || laterThan(move, before)) last.set(move.member, move);
  }
  return [...last.values()].filter(({ action }) => action === 'ADD_MEMBER').sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}
const laterThan = (a: ConsolidationMemberRecord, b: ConsolidationMemberRecord) => Date.parse(a.recordedAt) > Date.parse(b.recordedAt) || (a.recordedAt === b.recordedAt && Date.parse(a.occurredAt) >= Date.parse(b.occurredAt));
