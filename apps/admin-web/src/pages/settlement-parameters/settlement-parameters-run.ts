// 结算参数页送出去的是什么、要对着看的几本册从哪来。

import type { ApiResult } from '../catalogue-api';
import { everyPage } from '../customs/every-page';
import { listOperators } from '../operator-access/api';
import { commercialPolicyConditions, listCommercialPolicyPage, listCustomerContracts, listSupplierAgreements, type CustomerContractRecord, type SettlementPolicyRecord, type SupplierAgreementRecord } from '../party/api';
import { registerSettlementParameter, resumeEvaluation } from '../settlement/api';
import { readRegistration } from '../settlement/registration-reading';
import { good, unread, type ShipmentJob } from '../shipment-request/shipment-draft';
import { auditorOptionsOf, type AuditorOption } from './auditors';
import type { Entry } from './settlement-parameters-draft';
import { resumeNote, type Stall } from './settlement-parameters-words';

const page = { pageSize: 200 } as const;
/** 几本册都读到末页：没读全就说不出谁还没开户、谁还没定。 */
export const loadPolicies = (): Promise<ApiResult<SettlementPolicyRecord[]>> => everyPage((after) => listCommercialPolicyPage(commercialPolicyConditions('SETTLEMENT_POLICY', page), after), (body) => (body.kind === 'SETTLEMENT_POLICY' ? body.policies : []));
export const loadContracts = (): Promise<ApiResult<CustomerContractRecord[]>> => everyPage((after) => listCustomerContracts(page, after), (body) => body.contracts);
export const loadAgreements = (): Promise<ApiResult<SupplierAgreementRecord[]>> => everyPage((after) => listSupplierAgreements(page, after), (body) => body.agreements);
export async function loadAuditors(): Promise<ApiResult<AuditorOption[]>> {
  const answer = await everyPage((after) => listOperators(page, after), (body) => body.operators);
  return answer.kind === 'outcome' ? { ...answer, body: auditorOptionsOf(answer.body) } : answer;
}

export const jobKeys = {
  account: 'account',
  part: (part: string, account: string) => `${part}/${account}`,
  auditor: 'auditor',
  payable: (currency: string) => `payable/${currency}`,
  link: (currency: string) => `link/${currency}`,
  ceiling: (currency: string) => `ceiling/${currency}`,
  company: (key: string) => `company/${key}`,
  resume: (stall: Stall) => (stall.buy ? `buy/${stall.subject}/${stall.version}` : `sell/${stall.subject}`),
} as const;
export const entryJob = (key: string, name: string | undefined, { kind, document }: Entry, done: string): ShipmentJob => ({
  key,
  name,
  content: { kind, document },
  run: async () => readRegistration(await registerSettlementParameter(kind, document), done),
});

/**
 * 续办一件。续办引用照按下的时刻起：没等到答复再按沿用原来那个，办过的不会再发一次；答过「又停下了」的不再送，补好以后重新打开再办。
 */
export const resumeJob = (stall: Stall, name: string): ShipmentJob => ({
  key: jobKeys.resume(stall),
  name,
  content: { subject: stall.subject, version: stall.version },
  run: async (at) => {
    const answer = await resumeEvaluation({ ...(stall.buy ? { direction: 'BUY', occurrence: stall.subject, occurrenceVersion: stall.version } : { direction: 'SELL', parcel: stall.subject }), resumeReference: `admin-${at}` });
    if (answer.kind !== 'outcome') return unread(answer);
    const { text, stuck } = resumeNote(answer.body);
    return stuck ? { done: false, over: true, text } : good(text);
  },
});
/** 同一件货停着几笔的，续办只送一次。 */
export const resumeOnce = (stalls: readonly Stall[]): Stall[] => [...new Map(stalls.map((stall) => [jobKeys.resume(stall), stall])).values()];
