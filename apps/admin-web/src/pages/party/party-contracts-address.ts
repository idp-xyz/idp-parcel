// 客户与合同页「地址 → 视图」的判读（票 commercial-registers-edit-containers/02）。纯函数、只引零依赖的 address-query，node:test 直接跑。
//
// 视图由 hash 的 `?tab=` 定：`contracts`（缺省，合同目录工作台）、`accounts`（客户账户册）、`keys`（接单依据）三本是列表；
// `publish-contract`（签订合同）、`register`（新增客户账户）、`register-key`（登记接单依据）是整页登记视图。键值沿用此前页签的值。
// 列表之间换签只替换地址，进登记视图压一条历史、出来后退或替换——做法与服务产品页同一套。

import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';

export const PARTY_CONTRACTS_VIEW_PARAM = 'tab';

export type PartyContractsList = 'contracts' | 'accounts' | 'keys';
export type PartyContractsRegisterView = 'publish-contract' | 'register' | 'register-key';
export type PartyContractsView = PartyContractsList | PartyContractsRegisterView;
const views: readonly PartyContractsView[] = ['contracts', 'accounts', 'keys', 'publish-contract', 'register', 'register-key'];

export function partyContractsViewOf(hash: string): PartyContractsView {
  const tab = hashQueryValue(hash, PARTY_CONTRACTS_VIEW_PARAM);
  return (views as readonly string[]).includes(tab) ? (tab as PartyContractsView) : 'contracts';
}

/** 登记视图离开时回的是哪本列表：签订合同回合同，新增账户回账户，登记接单依据回接单依据。 */
export function partyContractsListOf(view: PartyContractsView): PartyContractsList {
  if (view === 'register' || view === 'accounts') return 'accounts';
  if (view === 'register-key' || view === 'keys') return 'keys';
  return 'contracts';
}

export function isPartyContractsRegisterView(view: PartyContractsView): view is PartyContractsRegisterView {
  return view === 'publish-contract' || view === 'register' || view === 'register-key';
}

const accountParam = 'account';
const companyParam = 'company';

/** 写回地址：路径与检索词等别的键原样；缺省的合同目录不写，地址保持最短。带过来的那一户只跟着它那一张登记视图，换视图就不带了。 */
export function partyContractsViewHash(hash: string, view: PartyContractsView): string {
  const bare = [accountParam, companyParam].reduce((next, key) => hashWithQueryValue(next, key, ''), hash);
  return hashWithQueryValue(bare, PARTY_CONTRACTS_VIEW_PARAM, view === 'contracts' ? '' : view);
}

/** 从往来单位带过来办的那一户：给它签合同，或登它的接单依据；后者还可带着由哪家公司主体接。 */
export interface PartyContractsStart {
  account: string;
  company: string;
}

export function contractForAccountHash(account: string): string {
  return hashWithQueryValue(partyContractsViewHash('#/party-contracts', 'publish-contract'), accountParam, account);
}

export function resolutionKeyForAccountHash(account: string, companyId = ''): string {
  return hashWithQueryValue(hashWithQueryValue(partyContractsViewHash('#/party-contracts', 'register-key'), accountParam, account), companyParam, companyId);
}

export function partyContractsStartOf(hash: string): PartyContractsStart | null {
  const view = partyContractsViewOf(hash);
  const account = hashQueryValue(hash, accountParam);
  return account !== '' && (view === 'publish-contract' || view === 'register-key') ? { account, company: hashQueryValue(hash, companyParam) } : null;
}
