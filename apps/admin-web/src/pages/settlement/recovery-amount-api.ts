// 应追偿金额：看一项追偿该向对方要多少、核定。形状以 internal/settlementaccounting/adapters/http 的 recovery_amount.go 为准。金额一律是
// 最小币单位的整数串。怎么算只在服务端有一份：换了币种、改了货损就再问一次。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { CompensationComputationRecord, CompensationMoney } from './claim-compensation-api';

/** 一次核定。basis 是凭哪一版协议，或凭别的什么依据。 */
export interface RecoveryAmountDecisionRecord {
  sequence: number;
  basis: string;
  currency: string;
  goodsMinor: string;
  freightMinor: string;
  totalMinor: string;
  reason?: string;
  decidedBy: string;
  decidedAt: string;
  computation: CompensationComputationRecord;
}

export interface RecoveryAmountStandingRecord {
  matter: { matter: string; parcel: string; kind: string; counterparty: string; agreement?: string; grounds?: string; legalEntity: string };
  /** 此刻为什么核定不了；在场时 computation 缺席。 */
  hold?: string;
  currency?: string;
  declaredValue?: CompensationMoney;
  declaredValueAbsence?: string;
  /** 对应那项客户索赔核定给客户的合计，只给人参照。 */
  paidToCustomer?: CompensationMoney;
  computation?: CompensationComputationRecord;
  decisions: RecoveryAmountDecisionRecord[];
}

export interface RecoveryAmountStandingResponseBody {
  outcome: string;
  /** 填的货损哪里不成立；在场时 standing 是按条款默认算的那一份。 */
  lossRefusal?: string;
  standing: RecoveryAmountStandingRecord;
}

/** currency 空即按系统默认的币种。 */
export function readRecoveryAmount(matter: string, currency = '', loss?: CompensationMoney): Promise<ApiResult<RecoveryAmountStandingResponseBody>> {
  const query = new URLSearchParams({ matter });
  if (currency !== '') query.set('currency', currency);
  if (loss) {
    query.set('lossCurrency', loss.currency);
    query.set('lossMinor', loss.amountMinor);
  }
  return exchangeMasterData<RecoveryAmountStandingResponseBody>(`/settlement-recovery-amount?${query.toString()}`);
}

export interface RecoveryAmountPayload {
  matter: string;
  priorDecisions: number;
  currency: string;
  loss: CompensationMoney | null;
  goodsMinor: string;
  freightMinor: string;
  reason: string;
}

export interface RecoveryAmountDecisionResponseBody {
  outcome: string;
  refusal?: string;
  standing?: RecoveryAmountStandingRecord;
}

export function decideRecoveryAmount(payload: RecoveryAmountPayload): Promise<ApiResult<RecoveryAmountDecisionResponseBody>> {
  return postMasterData<RecoveryAmountDecisionResponseBody>('/settlement-recovery-amount-decisions', payload);
}
