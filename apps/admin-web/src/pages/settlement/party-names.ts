import { useMemo } from 'react';
import { useRegisterList } from '../party/register-list';
import { listBusinessParties, listCustomerAccounts } from '../party/api';

// 账务与清关各页把参与方编码、客户账户号转写成名称用的一问（设计原则二「说运营的话」，词典「客户账户 → 客户（显示名称）」）。
// 名称在参与方册上，这里只读那本册、不另存一份：参与方页也是这么转写的（PartyCell）。转写不到时交回 undefined，
// 由调用方显编码——读不到名字是诚实态，不补「未知客户」之类的假名。

export interface PartyNames {
  /** 参与方编码 → 名称。 */
  party: (partyId: string | undefined) => string | undefined;
  /** 客户账户号 → 持有它的客户名称。 */
  account: (accountId: string | undefined) => string | undefined;
  /** 两问都已回来（不论成败）；回来之前名称列先显编码，免得先空再跳。 */
  settled: boolean;
}

export function usePartyNames(): PartyNames {
  const { answer: parties } = useRegisterList(listBusinessParties);
  const { answer: accounts } = useRegisterList(listCustomerAccounts);
  return useMemo(() => {
    const partyNames = new Map(parties?.kind === 'outcome'
      ? parties.body.parties.map(party => [party.partyId, party.partyName] as const) : []);
    const accountNames = new Map(accounts?.kind === 'outcome' ? accounts.body.accounts
      .filter(account => account.customerPartyNameKnown && account.customerPartyName)
      .map(account => [account.accountId, account.customerPartyName] as const) : []);
    return {
      party: (id: string | undefined) => id ? partyNames.get(id) : undefined,
      account: (id: string | undefined) => id ? accountNames.get(id) : undefined,
      settled: !!parties && !!accounts,
    };
  }, [parties, accounts]);
}
export function namedRef(name: string | undefined, code: string | undefined): { primary: string; secondary?: string } {
  if (!code) return { primary: '—' };
  return name ? { primary: name, secondary: code } : { primary: code };
}
