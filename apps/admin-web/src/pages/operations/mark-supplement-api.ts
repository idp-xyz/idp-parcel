// 补录货物上的号码命令口（POST /node-operations/mark-supplements）。
//
// 形状以后端补录口的响应为准，此处只做镜像不虚构。写行走 postMasterData：它挂操作者渠道「运营决定」能力面的 Intake，与手工登记
// 收寄同一种决定。

import { postMasterData, type ApiResult } from '../catalogue-api';

export type { ApiResult } from '../catalogue-api';

/**
 * 一次补录的载荷：指名一版判断，写货上的号与所凭依据。**没有租户、没有补录人**——身份从操作者信封来，服务端对载荷里出现的身份键
 * 一律按未知键拒。
 */
export interface MarkSupplementRequest {
  judgmentVersion: string;
  mark: string;
  basis: string;
}

/**
 * 补录口的封闭响应形状。`outcome` 取补录结果枚举原名（INTAKE_FORMED / IDENTITY_CONFLICT / STILL_PENDING_IDENTIFICATION /
 * EXISTING_RESULT / SUPPLEMENT_CONFLICT / IDENTITY_CONFLICT_RECORDED / SOURCE_NOT_PRESERVED / NOT_PENDING_IDENTIFICATION）。
 * supplementedVersion 恒在场；judgmentVersion 只随追加了一版的各格出现；currentVersion 与 recordedOutcome 随已有结果与补录冲突出现。
 * 其余几格与重核口同名同义，说的是答复所指的那一版；markSupplement 是那一版来源里的补录，补录冲突时就是先补录的那个号。
 */
export interface MarkSupplementResponseBody {
  outcome: string;
  supplementedVersion: string;
  judgmentVersion?: string;
  currentVersion?: string;
  recordedOutcome?: string;
  unit?: string;
  node?: string;
  association?: string;
  candidates?: string[];
  identityConflict?: boolean;
  identityConflictCause?: string;
  serviceMarkers?: string[];
  serviceResultCheck?: string;
  identityCheck?: string;
  markSupplement?: { mark: string; recordedBy: string; basis: string };
  deliveryScopeCheck?: string;
  deliveryScopeUnverifiedReason?: string;
  deliveryScopeInapplicability?: string;
}

export function supplementMark(request: MarkSupplementRequest): Promise<ApiResult<MarkSupplementResponseBody>> {
  return postMasterData<MarkSupplementResponseBody>('/node-operations/mark-supplements', request);
}
