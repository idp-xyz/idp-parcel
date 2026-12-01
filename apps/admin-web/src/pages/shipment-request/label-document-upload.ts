import type { RegistrationResponseBody } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 上传面单文件(POST /label-transactions/label-documents)的纯逻辑:表单草稿 → 线格式。操作员从渠道门户下载的那份件
 * 原样 base64 进 body;格式词取文件扩展名(渠道叫它什么就填什么,PDF / PNG / ZPL……);粒度按覆盖几件推——填一件是 PER_PARCEL,
 * 多件是 PER_BATCH,不让人再选一次。原件必填:门户的下单号或存档引用,与录入渠道结果同一条纪律。
 */

export const labelDocumentUploadEndpoint = '/label-transactions/label-documents';

/** 一份上传件解码后的上限,与后端 maxLabelDocumentBodyBytes 同数。 */
export const maxLabelDocumentBytes = 8 * 1024 * 1024;

export interface LabelDocumentUploadDraft {
  transaction: string;
  /** 覆盖的包裹号,一行一个或逗号分隔。 */
  parcels: string;
  role: string;
  observedAt: string;
  original: string;
  fileName: string;
  fileSize: number;
}

export interface LabelDocumentUploadPayload {
  transaction: string;
  role: string;
  format: string;
  granularity: 'PER_PARCEL' | 'PER_BATCH';
  parcels: string[];
  observedAt: string;
  original: string;
  body: string;
}

export type LabelDocumentUploadProblem = Partial<Record<keyof LabelDocumentUploadDraft, string>>;

export function splitParcelNumbers(raw: string): string[] {
  const seen = new Set<string>();
  const parcels: string[] = [];
  for (const piece of raw.split(/[\n,;，；]+/)) {
    const value = piece.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    parcels.push(value);
  }
  return parcels;
}

/** 文件扩展名就是格式词,大写;没有扩展名不猜。 */
export function labelDocumentFormatOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match ? match[1].toUpperCase() : '';
}

export function validateLabelDocumentUpload(draft: LabelDocumentUploadDraft, now: Date): LabelDocumentUploadProblem {
  const problem: LabelDocumentUploadProblem = {};
  if (!draft.transaction.trim()) problem.transaction = '请填这笔面单交易的标识';
  if (splitParcelNumbers(draft.parcels).length === 0) problem.parcels = '请填这份件覆盖的包裹号,至少一件';
  if (!draft.role.trim()) problem.role = '请填渠道给这份件的名目(如 LABEL、CUSTOMS_FORM)';
  if (!draft.original.trim()) problem.original = '请填所凭原件:渠道门户的下单号或存档引用';
  if (!draft.fileName) {
    problem.fileName = '请选一份从渠道门户下载的文件';
  } else if (!labelDocumentFormatOf(draft.fileName)) {
    problem.fileName = '文件名要带扩展名,格式按它记';
  } else if (draft.fileSize <= 0) {
    problem.fileName = '这份文件是空的';
  } else if (draft.fileSize > maxLabelDocumentBytes) {
    problem.fileName = '文件超过 8 MiB';
  }
  if (!draft.observedAt.trim()) {
    problem.observedAt = '请填渠道交出这份件的时间';
  } else {
    const instant = new Date(draft.observedAt);
    if (Number.isNaN(instant.getTime())) problem.observedAt = '时间格式不对';
    else if (instant.getTime() > now.getTime()) problem.observedAt = '时间不能晚于现在';
  }
  return problem;
}

/** 把草稿与已读出的 base64 装成线格式。调用前要先过 validateLabelDocumentUpload。 */
export function buildLabelDocumentUploadPayload(draft: LabelDocumentUploadDraft, bodyBase64: string): LabelDocumentUploadPayload {
  const parcels = splitParcelNumbers(draft.parcels);
  return {
    transaction: draft.transaction.trim(),
    role: draft.role.trim(),
    format: labelDocumentFormatOf(draft.fileName),
    granularity: parcels.length === 1 ? 'PER_PARCEL' : 'PER_BATCH',
    parcels,
    observedAt: new Date(draft.observedAt).toISOString(),
    original: draft.original.trim(),
    body: bodyBase64,
  };
}

/** 把 File 读成不带 data: 前缀的 base64。 */
export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function submitLabelDocumentUpload(payload: LabelDocumentUploadPayload): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(labelDocumentUploadEndpoint, payload);
}
