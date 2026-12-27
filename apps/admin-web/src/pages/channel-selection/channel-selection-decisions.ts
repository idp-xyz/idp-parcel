// 一次比价怎么说：各家怎样、选出来没有、出局的是什么缘故、去哪里补、后来怎样了。面单页与别处的链接共用，纯函数。

import type { TechnicalRow } from '../../components/TechnicalDetails';
import { currencyMinorScale } from '../refdata-names';
import { decimalMoney } from '../shipment-request/major-unit-money';
import type { ChannelSelectionCandidateRecord, ChannelSelectionDecisionRecord } from './api';

/** 逐候选结果封闭四格（parcelshipment domain ChannelCandidateOutcome）。 */
export const candidateOutcomeLabels: Record<string, string> = {
  SELECTED: '选中',
  NOT_SELECTED: '比它贵',
  EXCLUDED: '用不了',
  TIED: '一样便宜',
};

/** 结论三格（domain ChannelSelectionConclusion）：与比较器的三种非错误出口一一对应。 */
export const conclusionLabels: Record<string, string> = {
  SELECTED: '选出了一家',
  TIED: '几家一样便宜',
  NONE_QUALIFIED: '一家都用不了',
};

/**
 * 出局因由（domain ChannelCostUnavailability）。各格补法各不相同，不折成一句「算不出价」：先说出了什么事，再说去哪里做什么
 * （exclusionAdvice）。渠道停用、授权失效、协议不在用三格在比价之前就出局，没有价可看。登记配错的（授权给了别的公司、协议对不上
 * 服务方）不在这里——选出之后核到才停，答的是停因码；客户不许走的在装配候选时就筛掉了，不进候选。
 */
export const exclusionLabels: Record<string, string> = {
  CHANNEL_NOT_OFFERED: '渠道停用了，或还没到开始时间',
  ACCOUNT_USE_NOT_IN_FORCE: '账号授权撤销了，或不在有效期里',
  AGREEMENT_NOT_IN_FORCE: '供应商协议没有在用的一版',
  PENDING_EVIDENCE: '没有能用的采购价卡，或运单缺一格算不了价',
  RATECARD_EXCLUSION: '价卡不收这一件：超重、超尺寸，或送不到那里',
  CONFLICT: '采购价卡有两版同时在用',
  NOT_FORMED: '这一次没算完',
};

/** 逐格的补法：去哪一页、做什么。没收录的不给建议，只照原名示出。 */
export const exclusionAdvice: Record<string, string> = {
  CHANNEL_NOT_OFFERED: '还要用，到「产品与渠道」改有效期；不用了，到「渠道怎么选」去掉它',
  ACCOUNT_USE_NOT_IN_FORCE: '到「产品与渠道 › 按渠道」续期；撤销过的另登一笔，再到「渠道怎么选」改选',
  AGREEMENT_NOT_IN_FORCE: '到「供应商与采购」续签；锁定了旧版的，到「渠道怎么选」改成随协议换版',
  PENDING_EVIDENCE: '到「价格表」看这张卡在不在用；在用的，到「计价试算」照这件货算一次，会点名差哪一格',
  RATECARD_EXCLUSION: '换一家：在「出面单」里选「指定一家」，或到「渠道怎么选」加一家收得下的',
  CONFLICT: '到「价格表」让旧的那一版让位，再重新出面单',
  NOT_FORMED: '原样再出一次',
};

/** 一格出局因由连同补法，一句话说完；没有因由答空串。 */
export function exclusionWithAdvice(exclusion: string | undefined): string {
  if (!exclusion) return '';
  const advice = exclusionAdvice[exclusion];
  return advice ? `${wordOf(exclusionLabels, exclusion)}。${advice}` : wordOf(exclusionLabels, exclusion);
}

/** 词表没收录的词原样示出，不猜格：某天新增一格时宁可显示英文原名，也不让它冒充既有一格。 */
export const wordOf = (table: Record<string, string>, code: string): string => table[code] ?? code;

/** 这一家当时比的成本；用不了的、早先没记的答空串。 */
export const costText = (candidate: Pick<ChannelSelectionCandidateRecord, 'cost'> | undefined): string =>
  candidate?.cost ? decimalMoney(candidate.cost.amount, candidate.cost.currency, currencyMinorScale(candidate.cost.currency)) : '';

/** 没选出的那一次后来怎样；已出面单的带出那一笔。 */
export function unselectedStandingWords(decision: Pick<ChannelSelectionDecisionRecord, 'unselectedStanding' | 'establishedTransaction'>): string {
  switch (decision.unselectedStanding) {
    case undefined:
      return '—';
    case 'AWAITING':
      return '还没出面单';
    case 'ESTABLISHED':
      return `后来出了面单${decision.establishedTransaction ? ` ${decision.establishedTransaction}` : ''}`;
    case 'SUPERSEDED':
      return '后来又比过一次';
    case 'UNTRACEABLE':
      return '没记是哪一件，判不出';
    default:
      return decision.unselectedStanding;
  }
}

/** 一样便宜的那一次后来怎样。定了哪家与出没出成是两件事，合在一句里说：定过而还在等的，是定了、面单却没建成。 */
export function tieStandingWords(decision: Pick<ChannelSelectionDecisionRecord, 'tieStanding' | 'ruling' | 'establishedTransaction'>, channelName: (channel: string) => string = (channel) => channel): string {
  const ruled = decision.ruling ? `定了用${channelName(decision.ruling.candidate)}` : '';
  switch (decision.tieStanding) {
    case undefined:
      return ruled || '—';
    case 'AWAITING':
      return ruled ? `${ruled}，面单还没建成` : '等人定';
    case 'ESTABLISHED':
      return [ruled, `出了面单${decision.establishedTransaction ? ` ${decision.establishedTransaction}` : ''}`].filter(Boolean).join('，');
    case 'SUPERSEDED':
      return '后来又比过一次';
    case 'UNTRACEABLE':
      return ruled || '没记是哪一件，判不出';
    default:
      return decision.tieStanding;
  }
}
/** 还等着人的那一次，接下来做什么；不用再管的答空串。 */
export function nextOfDecision(decision: Pick<ChannelSelectionDecisionRecord, 'conclusion' | 'tieStanding' | 'unselectedStanding' | 'ruling'>): string {
  if (decision.conclusion === 'TIED' && decision.tieStanding === 'AWAITING') return decision.ruling ? '定过一家，面单没建成，多半是账号授权或供应商协议没对上。补好以后再定一次。' : '等人定用哪家。';
  if (decision.conclusion === 'NONE_QUALIFIED' && decision.unselectedStanding === 'AWAITING') return '照下面各家写的补好，再出一次面单。';
  return '';
}
/** 还定不定得了：一样便宜的几家，还等着人。 */
export const tieRulable = (decision: Pick<ChannelSelectionDecisionRecord, 'conclusion' | 'tieStanding'>): boolean => decision.conclusion === 'TIED' && decision.tieStanding === 'AWAITING';

/** 运单详情的地址：运单页第二段放委托标识整串也打得开那张详情。 */
export const shipmentDetailHash = (shipmentRequest: string): string => `#/shipment-request-inquiry/${encodeURIComponent(shipmentRequest)}`;

/** 一次比价的技术详情：编号、范围与映射引用、候选装配时点、各家所用的计费记录。 */
export function decisionTechnicalRows(decision: ChannelSelectionDecisionRecord): TechnicalRow[] {
  return [
    { label: '比价编号', value: decision.decisionId },
    { label: '包裹', value: decision.parcel ?? '' },
    { label: '委托', value: decision.shipmentRequest ?? '' },
    { label: '业务范围', value: decision.scope },
    { label: '渠道安排', value: decision.mapping },
    { label: '比法', value: decision.rule },
    { label: '结论码', value: decision.conclusion },
    { label: '按哪一刻的登记比的', value: decision.assembledAsOf },
    ...decision.candidates.map((candidate) => ({ label: `计费编号 · ${candidate.candidate}`, value: candidate.evaluation ?? '' })),
  ];
}
