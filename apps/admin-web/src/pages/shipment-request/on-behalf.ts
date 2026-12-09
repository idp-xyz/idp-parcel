// 运单代录在页面这一侧的纯逻辑（dox/decisions.md「运单代录」）：运营照客户的指令原件替客户撤回运单、取消包裹。
// 撤回页、取消页与运单详情标题区的动作共用这一份——该填什么、缺了怎么说、发出去的草案长什么样只有一处。
// 只做类型导入，好让 run-tests 的 CommonJS 发射直接加载本文件。

import type { CancellationDraft, OnBehalfShipmentRequestDraft, ShipmentCompletion, ShipmentRequestDraft, WithdrawalDraft } from './api';

/** 代录时人要填的两格：客户为什么要这么办、凭的是客户哪一份指令。 */
export interface OnBehalfInstruction {
  reason: string;
  original: string;
}

export const emptyInstruction: OnBehalfInstruction = { reason: '', original: '' };

/** 原件那一格的说明：三处表单同一句。 */
export const originalHint = '客户这份指令的出处：邮件、工单或通话记录的编号。和你的名字一起记在案，事后凭它核对。';

/** 两格缺哪一格说哪一格；都填了是空对象。action 是「撤回」或「取消」。 */
export function instructionProblems(instruction: OnBehalfInstruction, action: string): Partial<Record<keyof OnBehalfInstruction, string>> {
  const problems: Partial<Record<keyof OnBehalfInstruction, string>> = {};
  if (instruction.reason.trim() === '') problems.reason = `请填写${action}原因。`;
  if (instruction.original.trim() === '') problems.original = '请填写客户指令的原件：没有原件的代录不受理。';
  return problems;
}

export function withdrawalDraftOf(shipmentRequestId: string, instruction: OnBehalfInstruction): WithdrawalDraft {
  return { shipmentRequestId, reason: instruction.reason.trim(), original: instruction.original.trim() };
}

/** requestedAt 由调用方在确认那一刻定下、逐件共用：它进取消的内容摘要，同一轮各件带同一个时刻。 */
export function cancellationDraftOf(
  shipmentRequestId: string,
  parcelId: string,
  instruction: OnBehalfInstruction,
  requestedAt: Date,
): CancellationDraft {
  return {
    shipmentRequestId,
    parcelId,
    reason: instruction.reason.trim(),
    requestedAt: requestedAt.toISOString(),
    original: instruction.original.trim(),
  };
}

/** 代录建单时在运单内容之外要填的两格：替哪个客户录、凭的是客户哪一份指令。 */
export interface OnBehalfEnvelope {
  customerAccountId: string;
  original: string;
}

export const emptyEnvelope: OnBehalfEnvelope = { customerAccountId: '', original: '' };

/** 两格缺哪一格说哪一格。键带 onBehalf 前缀：与运单表单自己的错并在一张表里，不撞名。 */
export function envelopeProblems(envelope: OnBehalfEnvelope): Record<string, string> {
  const problems: Record<string, string> = {};
  if (envelope.customerAccountId.trim() === '') problems.onBehalfCustomer = '请选替哪个客户录。';
  if (envelope.original.trim() === '') problems.onBehalfOriginal = '请填写客户指令的原件：没有原件的代录不受理。';
  return problems;
}

/**
 * 运单草案配上代录那两格。请求标识取客户单号：同一个客户的同一张单再录一次，服务端认得出是同一次（答已有结果），
 * 不会建出第二票。
 */
export function onBehalfSubmissionOf(draft: ShipmentRequestDraft, envelope: OnBehalfEnvelope): OnBehalfShipmentRequestDraft {
  return {
    ...draft,
    accessRequestId: draft.customerShipmentReference,
    customerAccountId: envelope.customerAccountId.trim(),
    original: envelope.original.trim(),
  };
}

/** 运单详情上摆哪一个代录动作。 */
export type DetailOnBehalfAction = 'withdraw' | 'cancel';

/**
 * 按运单现在站在哪一步定：还没决定的整票撤回，已受理且还有包裹没到终局的按包裹取消，其余不摆。
 * 这只是摆不摆——能不能撤、哪一件取消得了照旧由服务端裁决；已受理而没读到完成度时照摆，让服务端去答。
 */
export function detailOnBehalfActionOf(view: {
  state: string;
  completion?: ShipmentCompletion;
  declaredParcels?: ReadonlyArray<{ cancelledAt?: string; stopRequestedAt?: string }>;
}): DetailOnBehalfAction | null {
  if (view.state === 'SUBMITTED') return 'withdraw';
  if (view.state !== 'ACCEPTED') return null;
  if (view.completion && view.completion.finalized >= view.completion.total) return null;
  // 每件都已取消或已在收寄后申请过停运：再提一次只会答已有结果，去向在货物处置页定，这里不再摆取消。
  const parcels = view.declaredParcels ?? [];
  if (parcels.length > 0 && parcels.every((parcel) => parcel.cancelledAt || parcel.stopRequestedAt)) return null;
  return 'cancel';
}
