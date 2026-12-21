import { useLookup } from '../../query/answers';
import { listCustomerAccounts } from '../party/api';
import { customerNameIndexOf, type CustomerNameIndex } from './shipment-request-list';

// 运单列表上的「客户」显名称不显编码：名称在参与方册的客户账户上，这里把那本册读回来建一份编码 → 名称的索引（与参与方页
// 「名称从参与方册转写」同一做法，设计源第八节第一行）。客户账户读口分页（ADR-0144），一页一页走到末页，账户再多也不漏。
//
const emptyIndex: CustomerNameIndex = new Map();

async function loadAllCustomerNames(): Promise<CustomerNameIndex | null> {
  const merged = new Map<string, string>();
  let after: string | null = null;
  do {
    const answer = await listCustomerAccounts({}, after);
    const page = customerNameIndexOf(answer);
    if (page === null) return null;
    for (const [account, name] of page) merged.set(account, name);
    after = answer.kind === 'outcome' ? answer.body.page.next : null;
  } while (after !== null);
  return merged;
}

export function useCustomerNames(): CustomerNameIndex {
  return useLookup(['party', 'customer-names'], loadAllCustomerNames) ?? emptyIndex;
}
