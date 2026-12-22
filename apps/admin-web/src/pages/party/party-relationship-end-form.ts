// 一段合作、一条代送授权怎么结束的纯逻辑，组件 PartyRelationshipEndActions.tsx 只负责摆。结束有两种：办到今天为止不再合作
// （服务端的 revocation，册上记`已撤销`），和约定的结束时间已经过了、登记它到期（expiration，册上记`已到期`）。
//
// 这里只管三件事：此刻该摆哪一种，草稿怎么换成载荷，按下之前向人复述什么。能不能结束、时刻晚不晚于登记时刻，仍由服务端按
// 册面答。依据不裁首尾空白、载荷不带租户格，理由同 business-party-form.ts。

import type { PartyRelationshipEndingAction, PartyRelationshipRecord } from './api';
import { formatInstant, wallTimeToRfc3339 } from '../moment';
import { cooperationCategory } from './cooperation';
import { labelOf, partyRoleLabels } from './presentation';

/**
 * 这一行此刻摆得出哪几种结束，头一个是缺省的那种。只有`已生效`的能结束；约定的结束时间过了才说得上到期。时间拿浏览器的钟比，
 * 只决定摆不摆，收不收由服务端的钟判。
 */
export function endingsOf(row: PartyRelationshipRecord, now: Date): PartyRelationshipEndingAction[] {
  if (row.status !== 'EFFECTIVE') return [];
  return row.effectiveEndsAt && Date.parse(row.effectiveEndsAt) <= now.getTime() ? ['expiration', 'revocation'] : ['revocation'];
}

/** 这一种结束对这一行怎么叫：按钮、时间格与确认框的标题。 */
export function endingWords(row: PartyRelationshipRecord, action: PartyRelationshipEndingAction): { verb: string; at: string; title: string } {
  const [what, one] = { DELIVERY: ['授权', '这条代送授权'], LEGACY: ['关系', '这段关系'], DIRECT: ['合作', '这段合作'], INTERNAL: ['合作', '这段合作'] }[
    cooperationCategory(row)
  ];
  return action === 'expiration'
    ? { verb: '登记到期', at: '到期时间', title: `登记${one}已经到期？` }
    : { verb: '结束' + what, at: '结束时间', title: `结束${one}？` };
}

export interface RelationshipEndingDraft {
  basis: string;
  /** `datetime-local` 原值（操作者本地墙钟）。 */
  at: string;
}

/** RFC 3339 时刻在给定区的墙钟原值（`YYYY-MM-DDTHH:mm:ss`），供 `datetime-local` 预填；取不出交回空串。 */
export function wallTimeOf(instant: string, timeZone: string): string {
  const shown = formatInstant(instant, { timeZone });
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(shown);
  return match ? `${match[1]}T${match[2]}` : '';
}

/**
 * 草稿的初值：撤销是即时结束，时刻预填此刻；到期预填区间终点——到期时刻不早于终点，终点本身就是最常填的那一格。两格都
 * 只是预填，操作者可以改；依据一律空着，凭什么结束要人自己写。
 */
export function initialEndingDraft(
  row: PartyRelationshipRecord,
  action: PartyRelationshipEndingAction,
  now: Date,
  timeZone: string,
): RelationshipEndingDraft {
  const instant = action === 'expiration' && row.effectiveEndsAt ? row.effectiveEndsAt : now.toISOString();
  return { basis: '', at: wallTimeOf(instant, timeZone) };
}

/** 终止修订的落点：这一行是操作者看到的最新修订，落点就是它的下一号；册面已被推进时服务端答修订错位。 */
export function endingRevisionOf(row: PartyRelationshipRecord): number {
  return row.revision + 1;
}

const payloadSection: Record<PartyRelationshipEndingAction, 'revocations' | 'expirations'> = {
  revocation: 'revocations',
  expiration: 'expirations',
};

/** 键名逐字取服务端批文一项的 json 标签。 */
export interface RelationshipEndingItem {
  relationshipId: string;
  revision: number;
  basis: string;
  at?: string;
}

/** 草稿 → 载荷：一节恰一项。时刻换不出来时该键缺席，由 endingLocalProblems 在送之前拦。 */
export function endingPayloadOf(
  row: PartyRelationshipRecord,
  action: PartyRelationshipEndingAction,
  draft: RelationshipEndingDraft,
  timeZone: string,
): Record<string, RelationshipEndingItem[]> {
  const item: RelationshipEndingItem = {
    relationshipId: row.relationshipId,
    revision: endingRevisionOf(row),
    basis: draft.basis,
  };
  const at = wallTimeToRfc3339(draft.at, timeZone);
  if (at !== null) item.at = at;
  return { [payloadSection[action]]: [item] };
}

/** 两格各缺什么，按格名归组；空对象即可以进确认框。打开时不摆，点了才说。 */
export function endingLocalProblems(draft: RelationshipEndingDraft, timeZone: string): Record<string, string[]> {
  return {
    ...(draft.basis.trim() ? {} : { basis: ['必填，不能留空'] }),
    ...(wallTimeToRfc3339(draft.at, timeZone) === null ? { at: ['请填写日期和时间'] } : {}),
  };
}

/** 一句话说清是哪一段。名称查不到的写编码。 */
export function relationshipSentence(row: PartyRelationshipRecord): string {
  const holder = (row.holderNameKnown && row.holderName) || row.holderId;
  const counterparty = (row.counterpartyNameKnown && row.counterpartyName) || row.counterpartyId;
  return cooperationCategory(row) === 'DELIVERY'
    ? `${holder} 替 ${counterparty} 送货`
    : `${holder} 是 ${counterparty} 的${labelOf(partyRoleLabels, row.role)}`;
}

/** 确认框正文：从什么时候起、什么不受影响、能不能恢复——按下之前要读到这三样。 */
export function endingConfirmMessage(row: PartyRelationshipRecord, draft: RelationshipEndingDraft, timeZone: string): string {
  const at = formatInstant(wallTimeToRfc3339(draft.at, timeZone) ?? draft.at, { timeZone, precision: 'minute' });
  const again = cooperationCategory(row) === 'DELIVERY' ? '要再授权须另登一条' : '要再合作须另登一段';
  return `从 ${at} 起不能再按它办新业务，已经办的不受影响。登记后不能恢复，${again}。`;
}
