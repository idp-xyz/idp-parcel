// 参与方模块各登记表单（责任法人 / 业务参与方 / 参与方关系 / 身份停用）共用的纯逻辑（票 admin-web-group-legal-
// entities/13 第 1 / 3 条抬出）。各册的 *-form.ts 各自只留本册的形状（草稿、载荷键、认领路径、修订建议取哪一格作键），
// 跨册同一判的规则住在这里；此前 revisionOf 住在 business-party-form.ts 里导出、别的册反向依赖兄弟模块（票 10 评审 N3），
// 建议值顶格与落地判据则在各表单组件里各写一遍（票 10 评审 N1），「最新修订加一」在各册的 *-form.ts 里各写一遍、只差取键
// 的字段（票 13 判断项 → 票 14 第 2 条）。组件那半的壳是 party-registration-fields.tsx 的 useRegistrationForm，它只调这里的规则。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：只做把格编对的事。

import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';

const positiveInteger = /^[1-9]\d*$/;

/**
 * 修订号编成正整数；编不出交回 undefined，由各表单的问题表拦在送之前、载荷里该键缺席——不造一个假数顶上。
 * 首尾空白在这一格允许：它编成的是数不是身份串，周围空白不构成第二个值；身份串各表单自己裁不裁与它无关。
 */
export function revisionOf(raw: string): number | undefined {
  const trimmed = raw.trim();
  return positiveInteger.test(trimmed) ? Number(trimmed) : undefined;
}

/** 带修订号的草稿：各册的登记都是「一笔一个修订」，这一格各表单同形。 */
export interface RevisionedDraft {
  /** 系统顶进去的号（effectiveDraftOf）；编成整数在组载荷时做。 */
  revision: string;
}

/**
 * 要送的修订号：标识在已取回的册里 → 该行的最新修订 + 1；不在（或册没取到、标识为空）→ 1。**不替服务端作数**：列表答的是
 * 最新修订、且取回那一刻起就可能过期，连续性（登记）或错位（停用）仍由服务端按册面判；这一格省的是操作者翻一次册，
 * 不替服务端作数。
 *
 * 各册的行形各异，取标识的字段由 keyOf 交进来；取出的键与 id **逐字比**，共用体不裁空白——裁不裁是各册载荷的判据
 * （业务参与方 / 关系 / 停用不裁、法人裁，理由各在其 *-form.ts 文件头），建议得与该册送上去的东西说同一个对象，所以要
 * 裁的在自己的包装里裁完再交进来，不在这里替所有册决定。
 */
export function suggestedNextRevision<Row extends { revision: number }>(
  rows: readonly Row[] | null,
  id: string,
  keyOf: (row: Row) => string,
): number {
  if (id === '' || rows === null) return 1;
  const latest = rows.find((row) => keyOf(row) === id);
  return latest ? latest.revision + 1 : 1;
}

/**
 * 草稿的内容键，不含修订号：修订号是建议值顶进去的，落册后册一重取建议值就变，比它会把刚登记完的表单误判成没提交。
 */
export function registrationContentKey<Draft extends RevisionedDraft>(draft: Draft): string {
  return JSON.stringify({ ...draft, revision: '' });
}

/**
 * 表单里有没提交的输入：内容与空表单不同，且不是最近一次落册送出的那一份。`landedKey` 是落册那刻的内容键，没落过册为 null。
 */
export function registrationDraftUnsaved<Draft extends RevisionedDraft>(
  draft: Draft,
  empty: Draft,
  landedKey: string | null,
): boolean {
  const key = registrationContentKey(draft);
  return key !== registrationContentKey(empty) && key !== landedKey;
}

/**
 * 送出与校验用的草稿：修订号一律由系统顶进去（其余格不动），表单上不摆这一格（2026-12-15 定）。登记册只收「头一笔是 1、
 * 之后是最新一笔加一」，人在这一格上没有可选的余地，摆出来只会填错。号仍随请求送上去，是为了两个人同时改同一条时
 * 后保存的那个被登记册拒掉，而不是悄悄盖掉先保存的——所以顶进去的是打开表单时读到的那一册算出来的号，不在保存那一刻重读。
 */
export function effectiveDraftOf<Draft extends RevisionedDraft>(draft: Draft, suggestion: number): Draft {
  return { ...draft, revision: String(suggestion) };
}

/**
 * 登记册答的是这一口的「已落册」线上名（PartyRegistryOutcome 里 PartyIdentityRegistered 的 REGISTERED、
 * PartyIdentityDeactivated 的 DEACTIVATED）才算落地、才该触发读签重取：重放、冲突、未受理都没写进去，未配置与各类
 * 失败更没有——重取只会让人以为写进去了。
 */
export function registrationLanded(answer: ApiResult<RegistrationResponseBody>, landedOutcome: string): boolean {
  return answer.kind === 'outcome' && answer.body.outcome === landedOutcome;
}

/**
 * 表单「高级」一组（修订号与更正依据这类有建议值或只在少数场合要填的格）展开没有。默认收起；这一笔是在册对象的
 * 下一修订（`nextOfKnown`，按已取回的册判，册可能陈旧，所以只是展开、不锁不藏）时自动展开；操作者点过就按他点的。
 * 组里任一格有问题时一律展开，压过操作者的收起：问题挂在格下，格收着就等于把「为什么送不出去」藏了起来。
 */
export function advancedGroupOpen(
  choice: boolean | null,
  problems: Record<string, readonly string[]>,
  groupPaths: readonly string[],
  nextOfKnown: boolean,
): boolean {
  if (groupPaths.some((path) => (problems[path]?.length ?? 0) > 0)) return true;
  return choice ?? nextOfKnown;
}
