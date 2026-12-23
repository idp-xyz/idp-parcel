// 「客户与合同」的地址。平时带检索词，看列表时另带是哪一本册；别的页（往来单位、结算政策、报价）带着要办的一件过来，认下以后地址就
// 恢复成平时的样子。纯函数，node:test 直接跑。
//
// `?tab=` 的取值沿用改版前的：三本列表 `contracts`、`accounts`、`keys`，三件要办的 `publish-contract`、`register`、`register-key`，
// 收藏过、发给同事过的地址照样认。

import { hashQueryValue, hashWithQueryValue, SAVED_VIEW_PARAM } from '../../templates/address-query';

const tabParam = 'tab';
const accountParam = 'account';
const companyParam = 'company';
const fromParam = 'from';
const origins: readonly string[] = ['business-parties', 'commercial-policies'];

export type PartyContractsList = 'contracts' | 'accounts' | 'keys';
const lists: readonly string[] = ['contracts', 'accounts', 'keys'];

/** 过来就要打开的表单。`from` 是办完、不办了回哪一页，空着就留在这里。 */
export type CustomerAsk = { open: 'contract'; account: string; from: string } | { open: 'account'; from: string } | { open: 'basis'; account: string; company: string; from: string };

const base = '#/party-contracts';
const withAll = (hash: string, values: Readonly<Record<string, string>>) => Object.entries(values).reduce((next, [key, value]) => hashWithQueryValue(next, key, value), hash);

export const partyContractsListHash = (list: PartyContractsList) => withAll(base, { [tabParam]: list });
export const newContractHash = (account = '', from = '') => withAll(base, { [tabParam]: 'publish-contract', [accountParam]: account, [fromParam]: from });
export const contractForAccountHash = (account: string, from = '') => newContractHash(account, from);
export const resolutionKeyForAccountHash = (account: string, companyId = '', from = '') => withAll(base, { [tabParam]: 'register-key', [accountParam]: account, [companyParam]: companyId, [fromParam]: from });

export function customerAskOf(hash: string): CustomerAsk | null {
  const at = (key: string) => hashQueryValue(hash, key).trim();
  const from = origins.includes(at(fromParam)) ? at(fromParam) : '';
  switch (at(tabParam)) {
    case 'publish-contract':
      return { open: 'contract', account: at(accountParam), from };
    case 'register':
      return { open: 'account', from };
    case 'register-key':
      return { open: 'basis', account: at(accountParam), company: at(companyParam), from };
    default:
      return null;
  }
}
/** 地址点名要看的那本列表；没点名是 null。保存的视图存的是一本册的筛选，打开它就是看那本册。 */
export function customerListOf(hash: string): PartyContractsList | null {
  const tab = hashQueryValue(hash, tabParam);
  if (lists.includes(tab)) return tab as PartyContractsList;
  return hashQueryValue(hash, SAVED_VIEW_PARAM) ? 'contracts' : null;
}
/** 认下以后的地址。`list` 是正看着的那本列表，不在看列表是 null，那时也不再算在用哪份保存的视图。 */
export function customerPlainHash(hash: string, list: PartyContractsList | null): string {
  const bare = withAll(hash, { [accountParam]: '', [companyParam]: '', [fromParam]: '', ...(list ? {} : { [SAVED_VIEW_PARAM]: '' }) });
  return hashWithQueryValue(bare, tabParam, list ?? '');
}
