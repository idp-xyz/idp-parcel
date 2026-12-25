// 记账凭证页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import { customerVisibilityNotes } from '../../components/action-feedback';
import type { ApiResult } from '../catalogue-api';
import { generateVouchers, moveVoucherBatch, type VoucherBatchMove, type VoucherGenerationPayload, type VoucherGenerationResponseBody } from '../settlement/voucher-api';
import { good, read, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { batchName, holdOf, numberRange } from './vouchers-words';

const problems: Readonly<Record<string, string>> = {
  ...customerVisibilityNotes,
  VOUCHER_BATCH_NOT_FOUND: '没有这一批了，关掉刷新看看。',
  OUTSIDE_ADMISSION_SCOPE: '公司还没有放行这件事。请管理员在「试点治理」的「生产写入放行」里放行后再办。',
};

/** left 是编出来却没勾、留着的张数。 */
export function readGeneration(answer: ApiResult<VoucherGenerationResponseBody>, period: string, left: number): Reading {
  return read(
    answer,
    {
      VOUCHER_BATCH_GENERATED: ({ batch }) => ({
        ...good([batch ? `${batchName(batch)}，凭证号 ${numberRange(batch.firstNumber, batch.lastNumber)}，共 ${batch.vouchers} 张` : '凭证生成好了', ...(left > 0 ? [`没勾的 ${left} 张还在「出凭证」里`] : [])].join('；')),
        ...(batch ? { opens: batch.batch } : {}),
      }),
      VOUCHER_PREVIEW_STALE: '没有生成：打开以后账上又有了变化，或者刚才那次已经生成好了。关掉重新看一遍；「出过的批次」里也看一眼。',
      NOTHING_TO_GENERATE: '没有能出的凭证了，没有生成。关掉重新看一遍。',
      VOUCHER_GENERATION_REFUSED: ({ refusal = '' }) => `没有生成：${holdOf(refusal, period)?.title ?? '这个月此刻编不出来'}。`,
    },
    problems,
  );
}
export const generationJob = (payload: VoucherGenerationPayload, left: number): ShipmentJob => ({
  key: 'generate',
  content: payload,
  run: async () => readGeneration(await generateVouchers(payload), payload.period, left),
});

const moved: Readonly<Record<VoucherBatchMove, string>> = { post: '登成已入账了', withdraw: '撤回了，又回到待入账', void: '作废了，里面的业务可以重新出' };
export const readMove = (move: VoucherBatchMove, name: string, answer: ApiResult<{ outcome: string }>): Reading =>
  read(answer, { VOUCHER_BATCH_MOVED: good(`${name}${moved[move]}`), VOUCHER_BATCH_STATE_CHANGED: `没有办成：${name}已经不在刚才那一步了，别人先动过，或者刚才那次已经办成。关掉看看它现在怎样。` }, problems);
export const moveJob = (move: VoucherBatchMove, { batch, period, sequence }: { batch: string; period: string; sequence: number }, reason: string): ShipmentJob => ({
  key: `${move}/${batch}`,
  content: reason,
  run: async () => readMove(move, batchName({ period, sequence }), await moveVoucherBatch(move, batch, reason.trim())),
});
