import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { labelDocumentFormatOf, maxLabelDocumentBytes } from './label-document-upload';
import { labelManifestEndpoints } from './label-manifest-entry';

/**
 * 录入清单结果(POST /label-manifests/channel-results)的纯逻辑:表单草稿 → 线格式。没有连接器的渠道,操作员在渠道门户
 * 出了清单之后照回执录入:受理的带渠道给的清单号,可以把门户上下载的清单文件一并交进来;未受理的带原因、不带文件
 * (后端对未受理而带文件的答不受理)。原件必填。文件的格式词取扩展名,与上传面单文件同一个读法。
 */

export interface LabelManifestResultDraft {
  manifest: string;
  accepted: boolean;
  channelReference: string;
  reason: string;
  /** datetime-local 的值:本机时区的时刻。 */
  observedAt: string;
  original: string;
  /** 没选文件为空串。 */
  fileName: string;
  fileSize: number;
}

export interface LabelManifestResultPayload {
  manifest: string;
  accepted: boolean;
  channelReference?: string;
  reason?: string;
  observedAt: string;
  original: string;
  document?: { format: string; body: string };
}

export type LabelManifestResultProblem = Partial<Record<keyof LabelManifestResultDraft, string>>;

export function validateLabelManifestResult(draft: LabelManifestResultDraft, now: Date): LabelManifestResultProblem {
  const problem: LabelManifestResultProblem = {};
  if (!draft.manifest.trim()) problem.manifest = '请填清单标识,在「交接清单」签的清单列里';
  if (draft.accepted && !draft.channelReference.trim()) problem.channelReference = '已受理的清单要填渠道给的清单号';
  if (!draft.accepted && !draft.reason.trim()) problem.reason = '未受理的清单要填原因';
  if (!draft.original.trim()) problem.original = '请填所凭原件:渠道门户上的单号或存档引用';
  if (!draft.observedAt.trim()) {
    problem.observedAt = '请填渠道给出结果的时间';
  } else {
    const instant = new Date(draft.observedAt);
    if (Number.isNaN(instant.getTime())) problem.observedAt = '时间格式不对';
    else if (instant.getTime() > now.getTime()) problem.observedAt = '时间不能晚于现在';
  }
  if (draft.fileName) {
    if (!draft.accepted) problem.fileName = '未受理的清单没有清单文件,请去掉文件';
    else if (!labelDocumentFormatOf(draft.fileName)) problem.fileName = '文件名要带扩展名,格式按它记';
    else if (draft.fileSize <= 0) problem.fileName = '这份文件是空的';
    else if (draft.fileSize > maxLabelDocumentBytes) problem.fileName = '文件超过 8 MiB';
  }
  return problem;
}

/** 把草稿与已读出的 base64(没选文件给 null)装成线格式。调用前要先过 validateLabelManifestResult。 */
export function buildLabelManifestResultPayload(draft: LabelManifestResultDraft, bodyBase64: string | null): LabelManifestResultPayload {
  const payload: LabelManifestResultPayload = {
    manifest: draft.manifest.trim(),
    accepted: draft.accepted,
    observedAt: new Date(draft.observedAt).toISOString(),
    original: draft.original.trim(),
  };
  if (draft.accepted) payload.channelReference = draft.channelReference.trim();
  else payload.reason = draft.reason.trim();
  if (draft.accepted && draft.fileName && bodyBase64) {
    payload.document = { format: labelDocumentFormatOf(draft.fileName), body: bodyBase64 };
  }
  return payload;
}

export function submitLabelManifestResult(payload: LabelManifestResultPayload): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(labelManifestEndpoints.result, payload);
}
