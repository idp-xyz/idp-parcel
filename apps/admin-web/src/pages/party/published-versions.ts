// 发布一份批过的稿以前，看这个编号还有哪几版在用：旧版要跟着让位。列表翻到的那一页不全，读到末页。
import { commercialPolicyConditions, listCommercialPolicyPage, listCustomerContracts } from './api';
import { registerOfKind } from './approval-queue';
import { contractKnownVersions, policyKnownVersions, type KnownVersion } from './known-versions';
import type { CommercialObjectKindName } from './publication-draft-api';
import { readWholeRegister } from './whole-register';

/** 没读到是 null，不当成没有旧版；产品与供应商协议各在自己那一页发布，不从这里问。 */
export async function everyKnownVersion(kind: CommercialObjectKindName): Promise<KnownVersion[] | null> {
  const register = registerOfKind(kind);
  const answer = register
    ? await readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions(register, { pageSize: 200 }), after), policyKnownVersions)
    : await readWholeRegister((after) => listCustomerContracts({ pageSize: 200 }, after), (body) => contractKnownVersions(body));
  return answer.kind === 'outcome' ? answer.body : null;
}
