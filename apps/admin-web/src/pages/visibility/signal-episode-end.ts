import { formatInstant } from '../moment';
import type { SignalEpisodeEndDraft, SignalEpisodeEndResponseBody, SignalEpisodeRecord } from './case-api';

// 结束一条异常信号（领域词「结束信号发作期」）的纯逻辑：载荷怎么拼、答复怎么说。node:test 直接钉。
//
// 结束说的是这段影响已经过去，要写下凭什么这么说（解除依据）。它不关闭关联的案件，也不改分诊结论；同一原因以后再出现，
// 会另开一条信号重新分诊。结束不能撤回，所以页面在提交前再问一遍。

/** 解除依据没填时的那句话；填了就是 undefined。 */
export function releaseBasisBlockedReason(releaseBasis: string): string | undefined {
  return releaseBasis.trim() === '' ? '请先写明凭什么说这条信号已经过去' : undefined;
}

/** 指名这一期信号，带上去掉首尾空白的解除依据。 */
export function signalEpisodeEndDraftOf(episode: Pick<SignalEpisodeRecord, 'parcel' | 'kind' | 'episodeId'>, releaseBasis: string): SignalEpisodeEndDraft {
  return { parcel: episode.parcel, signalKind: episode.kind, episodeId: episode.episodeId, releaseBasis: releaseBasis.trim() };
}

/** 确认层的正文：结束的是哪件包裹的哪条信号、凭什么、之后会怎样。 */
export function signalEpisodeEndConfirmText(parcel: string, kindLabel: string, releaseBasis: string): string {
  return (
    `将结束包裹 ${parcel} 的这条「${kindLabel}」信号，依据：${releaseBasis.trim()}。` +
    '结束之后不能撤回；关联的案件不会跟着关闭，同一原因以后再出现会另开一条信号。'
  );
}

/** 业务答复的中文。已结束的那一格交回的是先落下的依据与时刻，照实写出来，免得以为这次填的依据生效了。 */
export function signalEpisodeEndOutcomeText(body: SignalEpisodeEndResponseBody): string {
  switch (body.outcome) {
    case 'ENDED':
      return '已结束这条信号。';
    case 'ALREADY_ENDED':
      return `这条信号此前已经结束${body.endedAt ? `（${formatInstant(body.endedAt)}）` : ''}，这次没有改动${
        body.releaseBasis ? `；在册的依据是：${body.releaseBasis}` : ''
      }。`;
    case 'NOT_FOUND':
      return '找不到这条信号，可能列表已经过时，请刷新后再看。';
    case 'NOT_ACCEPTED':
      return '没有受理：依据没填，或系统时间早于这条信号最近一次发生的时间。';
    default:
      return '结束信号已处理，结果见技术详情。';
  }
}
