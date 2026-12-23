import { queryClient } from '../../query/client';
import { currentTenantKey } from '../../query/session';
import { casesHash, unadmittedObjectsHash } from '../customs/cases-address';
import { disputedStatementsHash } from '../settlement/reconciliation-address';
import { settlementStallsHash } from '../settlement/parameters-address';
import type { ClaimStageCode } from '../visibility/claim-stages';
import { claimsAtStageHash, compensationsAtHash, progressAwaitingPayment, progressToPay, recoveriesAtHash } from '../visibility/claims-address';
import type { RecoveryStageCode } from '../visibility/recovery-stages';
import { stalledGoodsHash } from '../stalled-work/stalled-address';
import {
  abandonedDeliveryTally,
  acceptanceReviewTally,
  authorizedDispositionTally,
  billingStallTally,
  channelTieTally,
  claimItemTally,
  compensationToPayTally,
  controlReleaseTally,
  customsHeldTally,
  customsNotConfiguredTally,
  disputedStatementTally,
  draftApprovalTally,
  draftReleaseTally,
  exceptionCaseTally,
  initialRouteTieTally,
  mergedReading,
  overdueClaimTally,
  ownPendingDrafts,
  ownPendingProposals,
  pendingCaseParcelTally,
  pendingEffectiveTimeTally,
  postIntakeManualItemTally,
  postIntakeRequestTally,
  priceApprovalTally,
  priceReleaseTally,
  proposalToConfirmTally,
  readingOf,
  recoveryTally,
  rerouteSuggestionTally,
  segmentAwaitingClosureTally,
  seriesRegistrationTally,
  seriesReviewTally,
  stalledAcceptanceTally,
  stalledObjectTally,
  undecidedRequestTally,
  type QueueDuty,
  type QueueReading,
} from './work-queues';

// 产品里「在等人处理」的队列登记表：工作台与左栏的件数都从这里来，一支队列只在这里说一次——点进去去哪页、读哪个读口、
// 办它要哪种授予。各域的 api 按队列动态引入：首页在入口块里，静态引会把它们钉回入口块。页名一律取导航，这里只给页 id。
//
// 一页上有几支各有主人的队列时各占一行（清关单的卡关与待建清关单）；背后是同一件事的两个读口合成一行（待受理复核、
// 货物处置、路线规划）。没进表的队列是首页今天数不出来的，列在 uncountedQueuePages。

export interface WorkQueueSpec extends QueueDuty {
  /** 表里的键。 */
  readonly key: string;
  /** 点进去的页 id。 */
  readonly page: string;
  /** 一页上不止一支队列时，页名后标出是哪一支，与页上那个签或筛选开关同名。 */
  readonly part?: string;
  /** 落在筛好的那一签的地址；缺席即只开页。 */
  readonly hash?: string;
  /** 有件数时那一句：这些件在等什么。 */
  readonly waiting: string;
  /** 配置缺口：办法是补配置，不是处置业务。归管配置的人，摆在「上线与配置」里。 */
  readonly configuration?: boolean;
  readonly load: (me: string | null) => Promise<QueueReading>;
}

// 一轮刷新里几支队列问同一个读口（卡关与配置缺口、提议的待确认与我发起的），只问一次：答复按键记几秒。
const SHARED_FOR = 5_000;

export function forgetSharedAnswers(page?: string): void {
  const queryKey = [currentTenantKey(), 'queue', ...(page ? [page] : [])];
  void queryClient.cancelQueries({ queryKey });
  void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
}

function once<Answer extends { kind: string }>(key: string, ask: () => Promise<Answer>): Promise<Answer> {
  return queryClient.fetchQuery({
    queryKey: [currentTenantKey(), 'queue', key],
    queryFn: ask,
    staleTime: q => q.state.data?.kind === 'outcome' ? SHARED_FOR : 0,
  });
}

const unadmittedObjects = () => once('customs-cases', async () => (await import('../customs/api')).listUnadmittedObjects());
const proposals = () => once('stage-admission', async () => (await import('../governance/registration-api')).listProposals());
// 下面几支队列所在的册缺省是新的在前。首页要的是等得最久的那几件，所以点名按时刻正序取：件数超过一页时，手上那一页正是
// 最久的一页，「最久的一件」才不是从最新的一页里挑出来的。缺省已是正序的册（待受理复核、卡关等）不必点名。
const openDrafts = () =>
  once('pending-publications', async () => (await import('../party/publication-draft-api')).listOpenPublicationDrafts({ sort: 'submittedAt', pageSize: 200 }));

/** 审批规则要不要换一个人批；没读到就当要，不把自己交的催给自己。 */
const distinctApprover = async () => {
  const rule = await import('../party/approval-duty-rule');
  return rule.approverMustDiffer(await once('approval-duty-rule', rule.readApprovalDutyRule).catch(() => null));
};
/** 批准的人不必有登记权限：按审批规则指的那一格判。 */
const approvalEntry = '/commercial-publication-draft-approvals';

const openPriceCards = () =>
  once('price-card-catalog', async () => (await import('../pricing/api')).listPriceCardDrafts({ pageSize: 200, filters: { status: ['DRAFT', 'VALIDATED', 'APPROVED'] } }));
/** 价卡的审批规则只有管授予的人读得到，别人不去问；读不到当要换人批。 */
const distinctPriceApprover = async () => {
  const [{ readHeldGrants }, { mayAdministerAccess }] = await Promise.all([import('../use-operator-grants'), import('../operator-grants')]);
  if (!mayAdministerAccess(await readHeldGrants().catch(() => undefined))) return true;
  const answer = await once('price-card-approval-rule', async () => (await import('../pricing/duty-rules')).readPricingDutyRules()).catch(() => null);
  return !(answer?.kind === 'outcome' && answer.body.priceCardApproval.requiresDistinctSubjects === false);
};

const seriesValues = () => once('reference-series', async () => (await import('../pricing/api')).listReferenceSeriesCoverage({ pageSize: 200 }));

const claimsAt = async (stage: ClaimStageCode) => {
  const api = await import('../visibility/case-api');
  return api.listClaimsRecoveryRecords(api.claimsRecoveryConditions('claim-item', { sort: 'submittedAt', filters: { stage: [stage] } }));
};

const recoveriesAt = async (stage: RecoveryStageCode) => {
  const api = await import('../visibility/case-api');
  const answer = await api.listClaimsRecoveryRecords(api.claimsRecoveryConditions('recovery-matter', { sort: 'stageSince', filters: { stage: [stage] } }));
  return readingOf(answer, recoveryTally);
};

const pendingBy = (sort: string) => ({ sort, filters: { state: ['PENDING'] } }) as const;

export const workQueues: readonly WorkQueueSpec[] = [
  {
    key: 'acceptance-review',
    page: 'acceptance-review',
    waiting: '运单等人工复核，或提交后受理没有跑起来',
    decisions: ['MANUAL_REVIEW_COMPLETION', 'ACTIVE_REJECTION'],
    load: async () => {
      const [api, stalledApi] = await Promise.all([import('../shipment-request/api'), import('../shipment-request/stalled-acceptance')]);
      const [review, stalled] = await Promise.all([api.listAcceptanceReviewQueue(), stalledApi.listStalledAcceptances()]);
      return mergedReading(readingOf(review, acceptanceReviewTally), readingOf(stalled, stalledAcceptanceTally));
    },
  },
  {
    key: 'authorized-disposition',
    page: 'authorized-disposition',
    waiting: '运单受限，等有权的同事决定去向',
    decisions: ['AUTHORIZED_DISPOSITION'],
    load: async () => readingOf(await (await import('../shipment-request/api')).listAuthorizedDispositionQueue(), authorizedDispositionTally),
  },
  {
    key: 'post-intake-disposition',
    page: 'post-intake-disposition',
    waiting: '已收寄的货等决定继续、拦截、改址或退运，或决定了等人去办',
    decisions: ['POST_INTAKE_SERVICE_DISPOSITION', 'POST_INTAKE_MANUAL_ITEM_HANDLING'],
    load: async () => {
      const api = await import('../shipment-request/api');
      const [requests, items] = await Promise.all([api.listPostIntakeDispositionRequests(), api.listPostIntakeManualItems()]);
      return mergedReading(readingOf(requests, postIntakeRequestTally), readingOf(items, postIntakeManualItemTally));
    },
  },
  {
    key: 'undecided-requests',
    page: 'stalled-work',
    part: '久等不决的运单',
    waiting: '提交超过一天还没有受理结果，清单上写着该谁处理',
    decisions: ['MANUAL_REVIEW_COMPLETION', 'AUTHORIZED_DISPOSITION'],
    registryWrite: true,
    load: async () => readingOf(await (await import('../stalled-work/api')).listUndecidedRequests(), undecidedRequestTally),
  },
  {
    key: 'stalled-goods',
    page: 'stalled-work',
    part: '停在路上的货',
    hash: stalledGoodsHash,
    waiting: '承运商三天没有动静、派送时间已过，或末端接了货却没建起派送任务',
    decisions: ['MANUAL_TRANSPORT_FACT_ENTRY', 'DISPATCH_TASK_REGISTRATION'],
    load: async () => readingOf(await (await import('../stalled-work/api')).listStalledObjects(), stalledObjectTally),
  },
  {
    key: 'control-release-refusals',
    page: 'control-release-refusals',
    waiting: '占用的资金没能自动释放，等人核对',
    decisions: ['CONTROL_RELEASE_REFUSAL_HANDLING'],
    load: async () => readingOf(await (await import('../shipment-request/api')).listControlReleaseRefusals(), controlReleaseTally),
  },
  {
    key: 'route-plans',
    page: 'route-plans',
    waiting: '改路建议等人裁，或几条路线成本并列等人定走哪条',
    decisions: ['AUTHORIZED_REROUTE'],
    load: async () => {
      const api = await import('../network/api');
      const [suggestions, ties] = await Promise.all([api.listRerouteSuggestions(pendingBy('recordedAt')), api.listInitialRouteTies(pendingBy('settledAt'))]);
      return mergedReading(readingOf(suggestions, rerouteSuggestionTally), readingOf(ties, initialRouteTieTally));
    },
  },
  {
    key: 'channel-selection-decisions',
    page: 'channel-selection-decisions',
    waiting: '几个渠道分不出先后，等人定用哪个',
    decisions: ['LABEL_CHANNEL_TIE_RULING'],
    load: async () => {
      const api = await import('../channel-selection/api');
      return readingOf(await api.listTiedChannelSelectionDecisions(api.tiedChannelSelectionConditions('awaiting', undefined, { sort: 'decidedAt' })), channelTieTally);
    },
  },
  {
    key: 'transport-segments',
    page: 'transport-segments',
    part: '待关段',
    waiting: '货都已离段，运输段还没关',
    decisions: ['SEGMENT_CLOSURE'],
    load: async () => {
      const api = await import('../operations/segment-records');
      // 段册没有「待关起点」这一可排维（没有离场的段那一格是空的），按成立时刻正序是最接近的：先成立的段大体也先走完。
      const conditions = api.segmentConditions('actual-fulfillment-segment', { sort: 'establishedAt', filters: { standing: ['AWAITING_CLOSURE'] } });
      const { listSegmentAutoClosureRules, segmentAutoClosureStateOf } = await import('../operations/segment-auto-closure');
      const [rows, rules] = await Promise.all([api.listSegmentRecords(conditions), listSegmentAutoClosureRules()]);
      const closesByItself = segmentAutoClosureStateOf(rules).quietHours !== undefined;
      return readingOf(rows, (body) => segmentAwaitingClosureTally(body, closesByItself));
    },
  },
  {
    key: 'effective-time-judgment',
    page: 'effective-time-judgment',
    waiting: '承运商回传的轨迹等人确认从什么时候起算',
    decisions: ['EFFECTIVE_TIME_JUDGMENT'],
    load: async () =>
      readingOf(await (await import('../operations/effective-time-judgment-api')).listPendingEffectiveTimeSources(), pendingEffectiveTimeTally),
  },
  {
    key: 'customs-held',
    page: 'customs-cases',
    part: '卡关',
    hash: unadmittedObjectsHash,
    waiting: '运单最近一次放行检查被拦下或没有结论',
    decisions: ['CUSTOMS_CASE_ESTABLISHMENT', 'CUSTOMS_DECLARATION_SUBMISSION', 'CUSTOMS_EXTERNAL_RESULT_ENTRY', 'CUSTOMS_MANUAL_LODGEMENT'],
    load: async () => readingOf(await unadmittedObjects(), customsHeldTally),
  },
  {
    key: 'customs-pending-cases',
    page: 'customs-cases',
    part: '待建清关单',
    hash: casesHash('#/customs-cases', { tab: 'pending', unadmittedOnly: false }),
    waiting: '包裹要清关，清关单还没建',
    decisions: ['CUSTOMS_CASE_ESTABLISHMENT'],
    load: async () => readingOf(await (await import('../customs/api')).listPendingCaseParcels(), pendingCaseParcelTally),
  },
  {
    key: 'exception-cases',
    page: 'exception-cases',
    waiting: '异常还没处理完',
    decisions: ['EXCEPTION_CASE_TAKE_UP', 'EXCEPTION_CASE_CLOSURE'],
    load: async () => {
      const api = await import('../visibility/case-api');
      return readingOf(await api.listExceptionCaseRecords({ sort: 'establishedAt', filters: { phase: ['AWAITING_RESPONSE', 'IN_PROGRESS'] } }), exceptionCaseTally);
    },
  },
  {
    key: 'claims-to-screen',
    page: 'claims-recovery',
    part: '待核资格',
    hash: claimsAtStageHash('AWAITING_SCREEN'),
    waiting: '客户提了索赔，等核对能不能受理',
    decisions: ['CLAIM_ELIGIBILITY_SCREENING', 'CLAIM_ELIGIBILITY_RULING'],
    load: async () => readingOf(await claimsAt('AWAITING_SCREEN'), claimItemTally),
  },
  {
    key: 'claims-supplement-overdue',
    page: 'claims-recovery',
    part: '补充期限已过',
    hash: claimsAtStageHash('SUPPLEMENT_OVERDUE'),
    waiting: '客户没有按期补齐索赔材料，等人定延期、继续还是不予受理',
    decisions: ['CLAIM_ELIGIBILITY_RULING'],
    load: async () => readingOf(await claimsAt('SUPPLEMENT_OVERDUE'), overdueClaimTally),
  },
  {
    key: 'claims-to-conclude',
    page: 'claims-recovery',
    part: '待认定责任',
    hash: claimsAtStageHash('AWAITING_CONCLUSION'),
    waiting: '索赔已受理，等认定该不该赔',
    decisions: ['CLAIM_LIABILITY_CONCLUSION'],
    load: async () => readingOf(await claimsAt('AWAITING_CONCLUSION'), claimItemTally),
  },
  {
    key: 'claims-to-compensate',
    page: 'claims-recovery',
    part: '待核定赔付',
    hash: claimsAtStageHash('AWAITING_COMPENSATION'),
    waiting: '责任已经认定，等核定赔多少',
    decisions: ['CLAIM_COMPENSATION'],
    load: async () => readingOf(await claimsAt('AWAITING_COMPENSATION'), claimItemTally),
  },
  {
    key: 'compensations-to-pay',
    page: 'claims-recovery',
    part: '赔付待付款',
    hash: compensationsAtHash(progressToPay),
    waiting: '赔付已经核定为另行付款，等财务付给客户、再核销',
    decisions: ['FUNDS_MAPPING', 'FUNDS_APPLICATION'],
    load: async () => {
      const { listClaimCompensations } = await import('../settlement/claim-compensation-api');
      return readingOf(await listClaimCompensations({ sort: 'decidedAt', filters: { progress: progressAwaitingPayment } }), compensationToPayTally);
    },
  },
  {
    key: 'recoveries-to-value',
    page: 'claims-recovery',
    part: '待定追偿金额',
    hash: recoveriesAtHash('AMOUNT_PENDING'),
    waiting: '要向供应商或责任方追，等核定该要多少',
    decisions: ['RECOVERY_AMOUNT'],
    load: () => recoveriesAt('AMOUNT_PENDING'),
  },
  {
    key: 'recoveries-to-claim',
    page: 'claims-recovery',
    part: '追偿待提出',
    hash: recoveriesAtHash('TO_CLAIM'),
    waiting: '该要多少已经定了，等赶在期限前向对方提出',
    decisions: ['RECOVERY_HANDLING'],
    load: () => recoveriesAt('TO_CLAIM'),
  },
  {
    key: 'recoveries-materials-wanted',
    page: 'claims-recovery',
    part: '追偿要补材料',
    hash: recoveriesAtHash('MATERIALS_WANTED'),
    waiting: '对方要补材料，补齐了才往下审',
    decisions: ['RECOVERY_HANDLING'],
    load: () => recoveriesAt('MATERIALS_WANTED'),
  },
  {
    key: 'recoveries-refused',
    page: 'claims-recovery',
    part: '追偿被拒',
    hash: recoveriesAtHash('REFUSED'),
    waiting: '对方拒赔，等定再提一次还是不追了',
    decisions: ['RECOVERY_HANDLING', 'RECOVERY_CLOSURE'],
    load: () => recoveriesAt('REFUSED'),
  },
  {
    key: 'recoveries-to-collect',
    page: 'claims-recovery',
    part: '追偿待收款',
    hash: recoveriesAtHash('AWAITING_PAYMENT'),
    waiting: '对方认可了，等收到钱或从应付里扣下、再核销',
    decisions: ['FUNDS_MAPPING', 'FUNDS_APPLICATION'],
    load: () => recoveriesAt('AWAITING_PAYMENT'),
  },
  {
    key: 'reconciliation',
    page: 'reconciliation',
    part: '有异议',
    hash: disputedStatementsHash,
    waiting: '客户对账单上有异议，等核实或处置',
    decisions: ['STATEMENT_DISPUTE_RESOLUTION'],
    load: async () => readingOf(await (await import('../settlement/api')).listDisputedCustomerStatements(), disputedStatementTally),
  },
  {
    key: 'pending-publications',
    page: 'pending-publications',
    part: '等批准',
    waiting: '交上来的合同、价格等改动等批准',
    entry: approvalEntry,
    load: async (me) => {
      const [answer, distinct] = await Promise.all([openDrafts(), distinctApprover()]);
      return readingOf(answer, (body) => draftApprovalTally(body, me, distinct));
    },
  },
  {
    key: 'publications-to-release',
    page: 'pending-publications',
    part: '发布与修改',
    waiting: '批过了可以发布，或退回来要改',
    registryWrite: true,
    load: async (me) => readingOf(await openDrafts(), (body) => draftReleaseTally(body, me, Date.now())),
  },
  {
    key: 'price-cards-to-approve',
    page: 'price-card-catalog',
    part: '等批准',
    waiting: '新录的价卡等批准；批准并发布以前，还按旧价算',
    entry: '/pricing-price-card-draft-approvals',
    load: async (me) => {
      const [answer, distinct] = await Promise.all([openPriceCards(), distinctPriceApprover()]);
      return readingOf(answer, (body) => priceApprovalTally(body, me, distinct));
    },
  },
  {
    key: 'price-cards-to-release',
    page: 'price-card-catalog',
    part: '发布与修改',
    waiting: '价卡批过了可以发布，或导入时没通过检查要改',
    registryWrite: true,
    load: async (me) => {
      const answer = await openPriceCards();
      const unread = answer.kind !== 'outcome' || !answer.body.drafts.some((draft) => draft.status === 'DRAFT');
      const cards = unread ? null : await once('price-card-register', async () => (await import('../pricing/api')).listPriceCards({ pageSize: 200 })).catch(() => null);
      return readingOf(answer, (body) => priceReleaseTally(body, me, cards?.kind === 'outcome' ? cards.body.cards : []));
    },
  },
  {
    key: 'series-review',
    page: 'reference-series',
    part: '等复核',
    waiting: '新登的汇率或费率等人复核；通过之前，计价还在用旧数值',
    entry: '/pricing-reference-series-reviews',
    load: async () => readingOf(await seriesValues(), seriesReviewTally),
  },
  {
    key: 'series-registration',
    page: 'reference-series',
    part: '该登新一期',
    waiting: '来源该公布新一期汇率或费率了还没登，或退回的那一版还没重登；计价还在用旧数值',
    registryWrite: true,
    load: async () => readingOf(await seriesValues(), seriesRegistrationTally),
  },
  {
    key: 'governance-proposals',
    page: 'stage-admission',
    part: '待确认的提议',
    waiting: '别人提的治理提议，要你确认才生效',
    decisions: ['GOVERNANCE_CONFIRMATION'],
    load: async (me) => readingOf(await proposals(), (body) => proposalToConfirmTally(body, me)),
  },
  {
    key: 'event-deliveries',
    page: 'event-deliveries',
    waiting: '系统内部的事件，下游多次没处理成，已停止自动重投。查清原因、修好之后点「重新投递」',
    decisions: ['ENVELOPE_REDELIVERY'],
    load: async () => readingOf(await (await import('../event-deliveries/api')).readParkedDeliveries(['ABANDONED']), abandonedDeliveryTally),
  },
  {
    key: 'customs-not-configured',
    page: 'customs-cases',
    part: '配置没配完',
    hash: unadmittedObjectsHash,
    waiting: '放行检查答「未配置」：节点没登关区或规则没配全。这不是海关扣货：补上配置（关区的起点要早于那次动作），再由能做「放行门禁核对」的人到清单上点「重新检查」',
    registryWrite: true,
    configuration: true,
    load: async () => readingOf(await unadmittedObjects(), customsNotConfiguredTally),
  },
  {
    key: 'billing-stalls',
    page: 'settlement-parameters',
    part: '计费停摆',
    hash: settlementStallsHash,
    waiting: '缺一项结算参数，费用算到一半停住了',
    registryWrite: true,
    configuration: true,
    load: async () => readingOf(await (await import('../settlement/api')).listSettlementParameters(), billingStallTally),
  },
];

/**
 * 有待办、但首页今天数不出来的页：「待办」只是页面上的一个筛选，或是页面从几个读口的和派生的呈现词，读口上没有这一格。照实列出来，不报 0。
 */
export const uncountedQueuePages: readonly (QueueDuty & { page: string })[] = [
  { page: 'supplier-bills', decisions: ['SUPPLIER_BILL_AUDIT', 'SUPPLIER_BILL_DISPUTE_DECISION'] },
  { page: 'settlement-application', decisions: ['FUNDS_MAPPING', 'FUNDS_APPLICATION'] },
];

/** 自己发起、在等别人办的一件：办的人不是自己，但卡住的是自己的事。 */
export interface OutgoingItem {
  key: string;
  page: string;
  title: string;
  /** 在等谁做什么。 */
  awaiting: string;
  since: string;
  /** 叫得动这个写口的人自己就办得了，不算在等别人。 */
  unless?: string;
}

/** 读不到就是空：这一段只是提醒，哪一份读不到在它自己的页上说。 */
export async function loadOutgoing(me: string | null): Promise<OutgoingItem[]> {
  if (me === null) return [];
  const [proposalAnswer, draftAnswer] = await Promise.all([proposals().catch(() => null), openDrafts().catch(() => null)]);
  const distinct = await distinctApprover();
  const items: OutgoingItem[] = [];
  if (proposalAnswer?.kind === 'outcome' && Array.isArray(proposalAnswer.body?.proposals)) {
    const { proposalCommandLabels } = await import('../governance/registration-forms');
    for (const proposal of ownPendingProposals(proposalAnswer.body, me)) {
      items.push({
        key: `proposal/${proposal.proposalId}`,
        page: 'stage-admission',
        title: `治理提议：${proposalCommandLabels[proposal.command] ?? proposal.command}`,
        awaiting: '等另一位操作者确认',
        since: proposal.proposedAt,
      });
    }
  }
  if (draftAnswer?.kind === 'outcome' && Array.isArray(draftAnswer.body?.drafts)) {
    for (const draft of ownPendingDrafts(draftAnswer.body, me)) {
      items.push({
        key: `draft/${draft.kind}/${draft.objectId}/${draft.version}`,
        page: 'pending-publications',
        title: `待发布的改动：${draft.objectId}（${draft.version}）`,
        awaiting: distinct ? '等另一位同事批准' : '等有审批权限的同事批准',
        since: draft.submittedAt,
        unless: distinct ? undefined : approvalEntry,
      });
    }
  }
  return items.sort((left, right) => left.since.localeCompare(right.since));
}
