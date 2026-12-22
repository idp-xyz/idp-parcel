// 往来单位的一行怎么读：是不是我方公司、担任哪些角色、类型怎么称呼，以及右栏有哪几签。全部是纯函数，node:test 钉着。
//
// 「类型」不是身份上的一格：参与方是客户还是承运商，由它在关系册上持有的角色说（CONTEXT：角色由关系表达，身份本体不带角色）；
// 客户角色另认未停用客户账户的所属客户（ADR-0367 决定四）；被未停用的责任法人钉着的另算我方公司。这条规则的判定在后端一处
// （ADR-0378）：读口在每一行上答 `categories`——它此刻持有的各个角色，加「我方公司」「无角色」两个词，永不为空。管理台只照着
// 摆，自己不推（票 business-party-redesign/09）。

import type { BusinessPartyRecord, GroupLegalEntityRecord } from './api';
import { labelOf, partyRoleLabels, partyTypeLabel } from './presentation';

/** 读口 `categories` 里不是角色的两个词（ADR-0378 决定三）：被未停用的责任法人钉着；前面各项都不成立。 */
export const ourCompanyCategory = 'OUR_COMPANY';
const noRoleCategory = 'NO_ROLE';

/** 这一行是不是我方公司：读口答的类别里有那个词。 */
export function partyIsOurCompany(row: Pick<BusinessPartyRecord, 'categories'>): boolean {
  return row.categories.includes(ourCompanyCategory);
}

/**
 * 这一行此刻持有的角色：读口答的类别里去掉不是角色的那两个词，按词表序排——类型标签、名录栏的那一句、图标块都照这个次序。
 * 词表之外的词（服务端新增的角色）排在后面原样留着：它是读口说的事实，没有中文可显也不该藏起来。
 */
export function partyRolesOf(row: Pick<BusinessPartyRecord, 'categories'>): string[] {
  const held = row.categories.filter((category) => category !== ourCompanyCategory && category !== noRoleCategory);
  const order = Object.keys(partyRoleLabels);
  const rank = (role: string) => (order.includes(role) ? order.indexOf(role) : order.length);
  return [...new Set(held)].sort((left, right) => rank(left) - rank(right));
}

/**
 * 法人册上有公司主体钉着的参与方，已停用的也算——与后端「我方公司不登号、不登参与方资料」那道门同一口径（ADR-0367 决定一、
 * ADR-0369 决定二）。对象页据它收起这两处写入口。它与类别里的「我方公司」不是一回事：那一个只认未停用的责任法人，这一个连
 * 已停用的也算，所以不能拿行上的类别顶。法人册没取到即空集。
 */
export function partiesPinnedByLegalEntities(entities: readonly GroupLegalEntityRecord[] | null): ReadonlySet<string> {
  return new Set((entities ?? []).map((row) => row.partyId));
}

/** 往来单位详情栏的签，顺序即签条上的顺序。值存在视图状态里，换名会让旧状态失配。 */
export type BusinessPartyPanelTab = 'summary' | 'contacts' | 'profile' | 'identity' | 'overview';

/** 公司主体钉着的单位只读主体联系人，资料修订仍由公司主体维护（ADR-0369）。 */
export function businessPartyPanelTabsOf(pinned: boolean | null): readonly BusinessPartyPanelTab[] {
  return pinned === true ? ['summary', 'contacts', 'identity', 'overview'] : ['summary', 'contacts', 'profile', 'identity', 'overview'];
}

/** 记下的签这一行没有（翻到了我方公司那一行）就显概要；记下的值不动，翻回别的行仍停在那一签。 */
export function shownBusinessPartyPanelTab(
  stored: BusinessPartyPanelTab,
  tabs: readonly BusinessPartyPanelTab[],
): BusinessPartyPanelTab {
  return tabs.includes(stored) ? stored : 'summary';
}

/** 「我方公司」在类型列与筛选里的词；只在这一处。 */
export const ourCompanyLabel = '我方公司';

/**
 * 类型列的文字：我方公司排在它持有的角色前面（一家我方公司也可以在关系册上对别人担任客户），不是我方公司就照角色称呼，
 * 一个角色都没有的叫「往来单位」（partyTypeLabel）。
 */
export function businessPartyTypeLabel(ours: boolean, roles: readonly string[]): string {
  if (!ours) return partyTypeLabel(roles);
  return [ourCompanyLabel, ...roles.map((role) => labelOf(partyRoleLabels, role))].join(' / ');
}
