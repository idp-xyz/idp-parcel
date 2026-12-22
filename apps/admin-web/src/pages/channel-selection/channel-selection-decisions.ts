// 渠道择优页的判读与行转写(票 label-channel/23)。
//
// 单独成模块而不写在页面里:这一页的风险都在「每一格该显示什么」上——「此刻没有并列冲突」与「接入渠道
// 未配置」分不分得开、按标识查不到是终局答案还是故障、出局因由会不会被折成一句笼统的「失败」——而页面
// 组件要跑起来得有 React 与 DOM。判读是纯函数就能拿测试钉住(同 effective-time-judgment 的先例)。
// 屏上说运营的话:错误只说下一步做什么,状态码与问题码由页面收进技术详情。

import type { OperatorRefusal } from '../../auth/access-refusal';
import type { ModuleInfo } from '../../navigation';
import type { TemplateViewState } from '../../templates/state-slot';
import type { TechnicalRow } from '../../components/TechnicalDetails';
import { shortPrincipalRef } from '../../components/principal-ref';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import type { ApiResult } from '../catalogue-api';
import type {
  ChannelSelectionDecisionRecord,
  ChannelSelectionDecisionResponseBody,
  ChannelSelectionSubjectFilter,
  TiedChannelSelectionDecisionsResponseBody,
  TiedChannelSelectionView,
} from './api';

/** 逐候选结果封闭四格(parcelshipment domain ChannelCandidateOutcome),中文取票 14 裁决原词。 */
export const candidateOutcomeLabels: Record<string, string> = {
  SELECTED: '选中',
  NOT_SELECTED: '落选',
  EXCLUDED: '出局',
  TIED: '并列',
};

/** 结论三格(domain ChannelSelectionConclusion):与比较器的三种非错误出口一一对应。 */
export const conclusionLabels: Record<string, string> = {
  SELECTED: '选出唯一一家',
  TIED: '几家并列',
  NONE_QUALIFIED: '没有渠道可选',
};

/**
 * 出局因由四格(domain ChannelCostUnavailability),一一对应 parcel-pricing 四种非完成结果。四格续办各不相同,页面不把它们
 * 折成一句「不可计价」:屏上先说出了什么事,再说去哪里做什么(exclusionAdvice)。渠道停用、授权失效、协议不在用三格
 * 在比价之前就出局,没有价可看。登记配错的(授权给了别的公司、协议对不上服务方)不在这里——选出之后核到才停,答的是停因码;
 * 客户渠道约束在装配候选时就把不许的渠道筛掉了,它们不进候选。
 */
export const exclusionLabels: Record<string, string> = {
  CHANNEL_NOT_OFFERED: '渠道已停用,或还没到它的开始时间',
  ACCOUNT_USE_NOT_IN_FORCE: '账号授权用不了:已撤销,或不在有效期里',
  AGREEMENT_NOT_IN_FORCE: '供应商协议没有在用的版本:已到期、已收尾,或还没生效',
  PENDING_EVIDENCE: '没有可用的采购价卡:取数登记里没给这个渠道指价卡,或指的那张此刻一版都不在用',
  RATECARD_EXCLUSION: '价卡不收这一件:超重、超尺寸或目的地不在这张卡的范围里',
  CONFLICT: '价卡有两版同时在用:旧版没收尾,新版就生效了,系统不替人挑',
  NOT_FORMED: '这次没算出来:计算没完成',
};

/** 出局因由逐格的续办:去哪一页、做什么。未收录的格不给建议,只照原名示出。 */
export const exclusionAdvice: Record<string, string> = {
  CHANNEL_NOT_OFFERED: '要接着用,到「渠道产品」改它的有效期;不用了,到「登记取数」把它从候选里去掉',
  ACCOUNT_USE_NOT_IN_FORCE: '到「渠道产品 › 账号使用授权」改有效期;撤销过的另登一笔,再到「登记取数」改指新的那一笔',
  AGREEMENT_NOT_IN_FORCE: '到「供应商与采购」续签这份协议;取数锁定了旧版的,到「登记取数」改成随协议换版',
  PENDING_EVIDENCE: '到「价格表」登这个渠道的采购价卡,或在本页「登记取数」给它指一张在用的卡,再重新出面单',
  RATECARD_EXCLUSION: '这张卡不收这件货,换渠道:在出面单那里改用「建立(手工指名渠道)」,或在「登记取数」加一个收得下它的候选',
  CONFLICT: '到「价格表」把旧的那一版收尾(价格表 › 后继截止),再重新出面单',
  NOT_FORMED: '原样再出一次面单',
};

/** 一格出局因由连同续办,一句话说完;没有因由答空串。 */
export function exclusionWithAdvice(exclusion: string | undefined): string {
  if (!exclusion) return '';
  const advice = exclusionAdvice[exclusion];
  return advice ? `${wordOf(exclusionLabels, exclusion)}——${advice}` : wordOf(exclusionLabels, exclusion);
}

/** 择优规则引用(domain ChannelSelectionRule)。首发只有成本单维。 */
export const ruleLabels: Record<string, string> = {
  COST_ONLY: '只比成本',
};

/** 并列决定的去向四格(parcelshipment domain ChannelTieStanding):还等不等人裁,由它之后发生了什么判出。 */
export const tieStandingLabels: Record<string, string> = {
  AWAITING: '等人裁',
  SUPERSEDED: '此后又比过一次',
  ESTABLISHED: '已建立面单交易',
  UNTRACEABLE: '没记包裹,判不出',
};

/** 没选出的决定的去向:同一组原名,说法换成「还没出面单」那一路。 */
export const unselectedStandingLabels: Record<string, string> = {
  AWAITING: '还没出面单',
  SUPERSEDED: '此后又比过一次',
  ESTABLISHED: '已建立面单交易',
  UNTRACEABLE: '没记包裹,判不出',
};

/** 词表没收录的词原样示出,不猜格:某天新增一格时页面宁可显示英文原名,也不让它冒充既有一格。 */
export function wordOf(table: Record<string, string>, code: string): string {
  return table[code] ?? code;
}

export interface DecisionRow {
  key: string;
  decisionId: string;
  values: Readonly<Record<string, string>>;
}

/**
 * 并列冲突一行。tiedCandidates 列出并列的那几家——冲突列表要答的正是「哪几家并列」,人工裁决从这里起步;
 * 出局与落选的不进这一列,逐候选明细在展开面板里。决定号、范围与映射引用不上列,进面板的技术详情。
 */
export function decisionRowsOf(body: TiedChannelSelectionDecisionsResponseBody): DecisionRow[] {
  return body.decisions.map((decision) => ({
    key: `decision:${decision.decisionId}`,
    decisionId: decision.decisionId,
    values: {
      decisionId: decision.decisionId,
      scope: decision.scope,
      mapping: decision.mapping,
      decidedAt: formatInstant(decision.decidedAt),
      assembledAsOf: formatInstant(decision.assembledAsOf),
      rule: wordOf(ruleLabels, decision.rule),
      conclusion: wordOf(conclusionLabels, decision.conclusion),
      candidateCount: String(decision.candidates.length),
      tiedCandidates: decision.candidates
        .filter((candidate) => candidate.outcome === 'TIED')
        .map((candidate) => candidate.candidate)
        .join('、'),
      parcel: decision.parcel ?? '',
      shipment: decision.documentNumber ?? decision.shipmentRequest ?? '',
      exclusions: decision.candidates
        .filter((candidate) => candidate.outcome === 'EXCLUDED')
        .map((candidate) => `${candidate.candidate}:${wordOf(exclusionLabels, candidate.exclusion ?? '')}`)
        .join('\n'),
      standing: decision.conclusion === 'NONE_QUALIFIED' ? unselectedStandingWords(decision) : tieStandingWords(decision),
    },
  }));
}

/** 没选出的决定在列表「去向」一格里的话:已建立的带出那笔交易。 */
export function unselectedStandingWords(
  decision: Pick<ChannelSelectionDecisionRecord, 'unselectedStanding' | 'establishedTransaction'>,
): string {
  if (decision.unselectedStanding === undefined) return '—';
  if (decision.unselectedStanding === 'ESTABLISHED' && decision.establishedTransaction) {
    return `已建立交易 ${decision.establishedTransaction}`;
  }
  return wordOf(unselectedStandingLabels, decision.unselectedStanding);
}

/** 没选出的决定在面板里的那一句:接下来该做什么。逐候选怎么补在明细表的续办一列。不是没选出的决定没有。 */
export function unselectedStandingNote(
  decision: Pick<ChannelSelectionDecisionRecord, 'conclusion' | 'unselectedStanding' | 'establishedTransaction'>,
): string | null {
  if (decision.conclusion !== 'NONE_QUALIFIED') return null;
  switch (decision.unselectedStanding) {
    case 'AWAITING':
      return '这件包裹一个渠道都没选出来,面单还没出:照下表每个渠道的续办补齐,再到运单上点「出面单」重新择优。';
    case 'ESTABLISHED':
      return `这条决定之后,这件包裹已经建立了面单交易${decision.establishedTransaction ? ` ${decision.establishedTransaction}` : ''},不用再补。`;
    case 'SUPERSEDED':
      return '同一件包裹此后又比过一次,还要不要补看更新的那一条。';
    case 'UNTRACEABLE':
      return '这条决定没记是给哪件包裹比的,判不出之后有没有出过面单;补之前先到「面单」页查这件包裹有没有已建立的交易。';
    default:
      return null;
  }
}

/** 运单详情的地址:运单页第二段放委托标识整串也打得开那张详情。 */
export function shipmentDetailHash(shipmentRequest: string): string {
  return `#/shipment-request-inquiry/${encodeURIComponent(shipmentRequest)}`;
}

/**
 * 并列决定在列表「去向」一格里的话。裁决与去向是两件事,合在一句里说:等人裁而已有裁决,是裁了、交易却没建成;已建立
 * 交易的带出那笔交易,有裁决的另说裁给了谁。
 */
export function tieStandingWords(
  decision: Pick<ChannelSelectionDecisionRecord, 'tieStanding' | 'ruling' | 'establishedTransaction'>,
): string {
  const ruled = decision.ruling ? `裁给 ${decision.ruling.candidate}` : '';
  switch (decision.tieStanding) {
    case 'AWAITING':
      return ruled ? `已${ruled},交易还没建成` : tieStandingLabels.AWAITING;
    case 'ESTABLISHED': {
      const transaction = decision.establishedTransaction ? `已建立交易 ${decision.establishedTransaction}` : tieStandingLabels.ESTABLISHED;
      return ruled ? `${transaction}(${ruled})` : transaction;
    }
    case undefined:
      return ruled ? `已${ruled}` : '—';
    default:
      return wordOf(tieStandingLabels, decision.tieStanding);
  }
}

/** 这条决定上还摆不摆「裁给它」:结论是并列,去向是等人裁或判不出。别的格要么已经有交易,要么该看更新的那一条。 */
export function tieRulable(decision: Pick<ChannelSelectionDecisionRecord, 'conclusion' | 'tieStanding'>): boolean {
  return decision.conclusion === 'TIED' && (decision.tieStanding === 'AWAITING' || decision.tieStanding === 'UNTRACEABLE');
}

/** 去向在决定面板里的那一句:接下来该做什么。不是并列的决定没有。 */
export function tieStandingNote(
  decision: Pick<ChannelSelectionDecisionRecord, 'tieStanding' | 'ruling' | 'establishedTransaction'>,
): string | null {
  switch (decision.tieStanding) {
    case 'AWAITING':
      return decision.ruling
        ? '这条已经裁过,但面单交易没有建成(多半是账号使用授权或供应商协议没对上);补齐之后在并列的那一家上再裁一次。'
        : '这件包裹还等人裁:在并列的那一家上点「裁给它」。';
    case 'ESTABLISHED':
      return `这条决定之后,这件包裹已经建立了面单交易${decision.establishedTransaction ? ` ${decision.establishedTransaction}` : ''},不用再裁。`;
    case 'SUPERSEDED':
      return '同一件包裹此后又比过一次,还等不等人裁看更新的那一条。';
    case 'UNTRACEABLE':
      return '这条决定没记是给哪件包裹比的,判不出之后有没有处理过;裁之前先到「面单」页查这件包裹有没有已建立的交易。';
    default:
      return null;
  }
}

export interface CandidateRow {
  key: string;
  values: Readonly<Record<string, string>>;
}

/**
 * 逐候选明细一行。评价引用缺席显 `—`(没登记价卡的候选没经过评价,不是漏了);出局因由只在出局行上有字,
 * 其余行留空——非出局不得带因由,是决定记录自己的形状。
 */
export function candidateRowsOf(decision: ChannelSelectionDecisionRecord): CandidateRow[] {
  return decision.candidates.map((candidate) => ({
    key: `candidate:${decision.decisionId}#${candidate.candidate}`,
    values: {
      candidate: candidate.candidate,
      outcome: wordOf(candidateOutcomeLabels, candidate.outcome),
      evaluation: candidate.evaluation ?? '—',
      exclusion: candidate.exclusion ? wordOf(exclusionLabels, candidate.exclusion) : '',
      advice: candidate.exclusion ? (exclusionAdvice[candidate.exclusion] ?? '') : '',
    },
  }));
}

/** 裁的人:操作证据 `OPERATOR/<发行方>#<sub>` 取主体的短名;别的形状原样示出。全文由页面放进悬停提示。 */
export function rulerWords(ruledBy: string): string {
  return shortPrincipalRef(ruledBy.startsWith('OPERATOR/') ? ruledBy.slice('OPERATOR/'.length) : ruledBy);
}

/** 一条决定的技术详情:决定号、范围与映射引用、候选装配时点、各候选所用的评价引用。 */
export function decisionTechnicalRows(decision: ChannelSelectionDecisionRecord): TechnicalRow[] {
  return [
    { label: '决定标识', value: decision.decisionId },
    { label: '包裹', value: decision.parcel ?? '' },
    { label: '委托', value: decision.shipmentRequest ?? '' },
    { label: '商业范围引用', value: decision.scope },
    { label: '产品—渠道映射', value: decision.mapping },
    { label: '择优规则码', value: decision.rule },
    { label: '结论码', value: decision.conclusion },
    { label: '候选装配时点', value: decision.assembledAsOf },
    ...decision.candidates.map((candidate) => ({
      label: `评价引用 · ${candidate.candidate}`,
      value: candidate.evaluation ?? '',
    })),
  ];
}

interface TiedListViewOptions {
  module: ModuleInfo;
  endpoint: string;
}

/**
 * 列表区的呈现态。HTTP 那半(未配置 / 调用方问题 / 未形成答案 / 传输失败)转交 catalogueViewState,不在
 * 这里抄第二份;本函数只管空册措辞:两种看法、收窄与不收窄各一句。
 *
 * 空册是真答案不是缺陷:没有等人裁的说的是「此刻没有等人工裁决的择优」——与 403 的「接入渠道未配置」是两件事;
 * 它也不说明没并列过,处理过的在「全部并列」里。
 */
export function tiedListViewState(
  answer: ApiResult<TiedChannelSelectionDecisionsResponseBody> | null,
  view: TiedChannelSelectionView,
  subject: ChannelSelectionSubjectFilter | undefined,
  rowCount: number,
  retry: () => void,
  options: TiedListViewOptions,
): TemplateViewState {
  const empty =
    view === 'unselected'
      ? {
          title: subject ? '这个范围与映射下现在没有没选出的' : '现在没有没选出的择优',
          description:
            '出面单时一个渠道都没选出来(价卡没登、两版同时在用、价卡不收这件货……)的停在这里,补齐之后重新出面单就离开清单;现在没有。',
        }
      : view === 'awaiting'
      ? subject
        ? {
            title: '这个范围与映射下现在没有等人裁的并列',
            description: '在这个商业范围下按这条产品—渠道映射做过的择优里,没有还等人裁的;处理过的在「全部并列」里,去掉收窄可看全部。',
          }
        : {
            title: '现在没有等人裁的并列',
            description: '系统给一票货比渠道时,几家并列、选不出唯一一家的停在这里等人裁;现在没有。处理过的在「全部并列」里。',
          }
      : subject
        ? {
            title: '这个范围与映射下还没有并列过',
            description: '在这个商业范围下按这条产品—渠道映射做过的择优里,没有比出过并列;去掉收窄可看全部。',
          }
        : {
            title: '还没有并列过的渠道择优',
            description: '系统给一票货比渠道时,几家并列、选不出唯一一家的记在这里;到现在一次也没有。',
          };
  return catalogueViewState(answer, rowCount, retry, {
    module: options.module,
    endpoint: options.endpoint,
    emptyTitle: empty.title,
    emptyDescription: empty.description,
  });
}

/**
 * 单份查阅的呈现态。404 CHANNEL_SELECTION_DECISION_NOT_VISIBLE 是终局业务答案(`统一不可见结果`:不存在与
 * 属别的租户同答),自成一格、不当错误重试;其余 4xx 与 5xx 各归调用方问题与未形成答案。
 * message 只说下一步做什么,状态码与问题码在 technical 里,页面放进技术详情。
 */
export type DecisionDetailState =
  | { kind: 'loading' }
  | { kind: 'decision'; decision: ChannelSelectionDecisionRecord }
  | { kind: 'notVisible'; decisionId: string }
  | { kind: 'unconfigured' }
  | OperatorRefusal
  | { kind: 'error'; message: string; canRetry: boolean; technical: TechnicalRow[] };

export function decisionDetailState(
  answer: ApiResult<ChannelSelectionDecisionResponseBody> | null,
  decisionId: string,
): DecisionDetailState {
  if (!answer) return { kind: 'loading' };
  switch (answer.kind) {
    case 'outcome':
      return { kind: 'decision', decision: answer.body.decision };
    case 'unconfigured':
    case 'loginRequired':
    case 'notGranted':
      return { kind: answer.kind };
    case 'callerProblem':
      if (answer.status === 404 && answer.code === 'CHANNEL_SELECTION_DECISION_NOT_VISIBLE') {
        return { kind: 'notVisible', decisionId };
      }
      return {
        kind: 'error',
        message: '按这个决定号查不到,请核对后再查;原样重查不会有不同结果。',
        canRetry: false,
        technical: [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '问题码', value: answer.code },
        ],
      };
    case 'noAnswer':
      return {
        kind: 'error',
        message: '这次没有读到,可以稍后再试。',
        canRetry: true,
        technical: [
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '问题码', value: answer.code },
        ],
      };
    case 'transport':
      return { kind: 'error', message: '没有连上服务器,请检查网络后再试。', canRetry: true, technical: [{ label: '错误', value: answer.message }] };
  }
}
