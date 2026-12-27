import { queryClient } from '../../query/client';
import { currentTenantKey } from '../../query/session';
import { chargesHash, progressOfTask, type ChargeTask } from '../charges/charges-address';
import { claimsAtHash, claimsHash, stagesOfTask } from '../claims/claims-address';
import { casesHash, unadmittedObjectsHash } from '../customs/cases-address';
import { exceptionsHash } from '../exceptions/exceptions-address';
import { disputedStatementsHash } from '../statements/statements-address';
import { settlementStallsHash } from '../settlement-parameters/settlement-parameters-address';
import { billsHash, mineOnly, progressOfTask as progressOfBillTask, supplierBillsPage } from '../supplier-bills/supplier-bills-address';
import { routeHash, routePage, type RouteTask } from '../network/route-address';
import { nodeOpsHash, nodeOpsPage, type NodeOpsTask } from '../operations/node-ops-address';
import { transportHash, transportPage, type TransportTask } from '../operations/transport-address';
import { labelHash, labelPage, type LabelTask } from '../shipment-request/label-address';
import { shipmentPage, shipmentTaskHash, type ShipmentTask } from '../shipment-request/shipment-address';
import { trackingHash, trackingPage } from '../tracking/tracking-address';
import type { ClaimStageCode } from '../visibility/claim-stages';
import type { RecoveryStageCode } from '../visibility/recovery-stages';
import {
  abandonedDeliveryTally,
  billingStallTally,
  chargeTally,
  claimItemTally,
  compensationToPayTally,
  customsHeldTally,
  customsNotConfiguredTally,
  disputedStatementTally,
  draftApprovalTally,
  draftReleaseTally,
  exceptionCaseTally,
  overdueClaimTally,
  ownPendingDrafts,
  ownPendingProposals,
  pendingCaseParcelTally,
  pendingEffectiveTimeTally,
  priceApprovalTally,
  priceReleaseTally,
  proposalToConfirmTally,
  readingOf,
  recoveryTally,
  seriesRegistrationTally,
  seriesReviewTally,
  supplierBillTally,
  waitingSignalTally,
  type QueueDuty,
  type QueueReading,
} from './work-queues';

// 产品里「在等人处理」的队列登记表：工作台与左栏的件数都从这里来，一支队列只在这里说一次——点进去去哪页、读哪个读口、
// 办它要哪种授予。各域的 api 按队列动态引入：首页在入口块里，静态引会把它们钉回入口块。页名一律取导航，这里只给页 id。
//
// 一页上有几支各有主人的队列时各占一行（清关单的卡关与待建清关单）。
// 没进表的队列是首页今天数不出来的，列在 uncountedQueuePages。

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
// 最久的一页，「最久的一件」才不是从最新的一页里挑出来的。缺省已是正序的册（运单的几队、卡关等）不必点名。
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

const casesIn = async (phase: string) => (await import('../visibility/case-api')).listExceptionCaseRecords({ sort: 'establishedAt', filters: { phase: [phase] } });
const signalsWhere = async (filters: Readonly<Record<string, readonly string[]>>) => {
  const api = await import('../visibility/case-api');
  return api.listExceptionTriageRecords(api.exceptionTriageConditions('signal-episode', { sort: 'startedAt', filters }));
};
const claimsAt = async (stage: ClaimStageCode) => {
  const api = await import('../visibility/case-api');
  return api.listClaimsRecoveryRecords(api.claimsRecoveryConditions('claim-item', { sort: 'submittedAt', filters: { stage: [stage] } }));
};

const recoveriesAt = async (stage: RecoveryStageCode) => {
  const api = await import('../visibility/case-api');
  const answer = await api.listClaimsRecoveryRecords(api.claimsRecoveryConditions('recovery-matter', { sort: 'stageSince', filters: { stage: [stage] } }));
  return readingOf(answer, recoveryTally);
};

const chargesIn = async (task: ChargeTask) => {
  const api = await import('../settlement/api');
  return readingOf(await api.listSettlementCharges(api.registryConditions('customer-charge', { sort: 'formedAt', filters: { progress: [progressOfTask[task]] } })), chargeTally);
};
/** 供应商账单里的一队；付不付只由登记的审核人定，`auditor` 给了就只数归这个人审的，点进去看的也是这几张。 */
const billsIn = async (task: keyof typeof progressOfBillTask, auditor?: string | null) => {
  if (auditor === null) return { kind: 'count', total: 0, since: [] } as const;
  const api = await import('../settlement/api');
  const filters = { progress: [progressOfBillTask[task]], ...(auditor ? { auditor: [auditor] } : {}) };
  return readingOf(await api.listSettlementStatements(api.registryConditions('supplier-bill-reception', { sort: 'receivedAt', filters })), supplierBillTally);
};
const pendingBy = (sort: string) => ({ sort, filters: { state: ['PENDING'] } }) as const;

/** 运单页「要办的事」里的一队：点进去就是筛好的那一队，件数与那一页的胶囊读的是同一份。 */
const shipmentQueue = (task: ShipmentTask, duty: Pick<WorkQueueSpec, 'part' | 'waiting' | 'decisions' | 'registryWrite' | 'configuration'>): WorkQueueSpec => ({
  key: `shipment-${task}`,
  page: shipmentPage,
  hash: shipmentTaskHash(task),
  load: async () => (await import('../shipment-request/shipment-queues')).readShipmentQueue(task),
  ...duty,
});

const labelQueue = (task: LabelTask, duty: Pick<WorkQueueSpec, 'part' | 'waiting' | 'decisions'>): WorkQueueSpec => ({
  key: `label-${task}`,
  page: labelPage,
  hash: labelHash({ task }),
  load: async () => (await import('../shipment-request/label-queues')).readLabelQueue(task),
  ...duty,
});

const routeQueue = (task: RouteTask, duty: Pick<WorkQueueSpec, 'part' | 'waiting' | 'decisions' | 'registryWrite' | 'configuration'>): WorkQueueSpec => ({
  key: `route-${task}`,
  page: routePage,
  hash: routeHash({ task }),
  load: async () => (await import('../network/route-queues')).readRouteQueue(task),
  ...duty,
});

const nodeOpsQueue = (task: NodeOpsTask, duty: Pick<WorkQueueSpec, 'part' | 'waiting' | 'decisions'>): WorkQueueSpec => ({
  key: `node-ops-${task}`,
  page: nodeOpsPage,
  hash: nodeOpsHash({ task }),
  load: async () => (await import('../operations/node-ops-tally')).readNodeOpsQueue(task),
  ...duty,
});

const transportQueue = (task: TransportTask, duty: Pick<WorkQueueSpec, 'part' | 'waiting' | 'decisions'>): WorkQueueSpec => ({
  key: `transport-${task}`,
  page: transportPage,
  hash: transportHash({ task }),
  load: async () => (await import('../operations/transport-tally')).readTransportQueue(task),
  ...duty,
});

export const workQueues: readonly WorkQueueSpec[] = [
  shipmentQueue('review', { part: '等人复核', waiting: '规则要求人看过才能受理', decisions: ['MANUAL_REVIEW_COMPLETION', 'ACTIVE_REJECTION'] }),
  shipmentQueue('restricted', { part: '付款检查没过', waiting: '预付的钱不够、信用超了额度这一类，等有权的人定', decisions: ['AUTHORIZED_DISPOSITION'] }),
  shipmentQueue('stalled', { part: '受理没跑起来', waiting: '提交以后没有结果，也没在等谁', decisions: ['MANUAL_REVIEW_COMPLETION'] }),
  shipmentQueue('supplement', { part: '等客户补资料', waiting: '客户补来以后，照他的原件替他填上', decisions: ['SHIPMENT_REQUEST_RECORD_ON_BEHALF'] }),
  shipmentQueue('stop', { part: '客户要停', waiting: '货已经收寄，等定继续送、拦下、改送、退运还是终止', decisions: ['POST_INTAKE_SERVICE_DISPOSITION'] }),
  shipmentQueue('items', { part: '处置等人去办', waiting: '去向定了，等人去扣件、装车、规划退运路线，办完登一笔', decisions: ['POST_INTAKE_MANUAL_ITEM_HANDLING'] }),
  shipmentQueue('conflict', { part: '取消和收寄撞了', waiting: '取消成立以后才传来收寄记录，等定哪一头算数', decisions: ['CANCELLATION_ORDER_CONFLICT_RESOLUTION'] }),
  shipmentQueue('goods', {
    part: '停在路上',
    waiting: '承运商三天没有动静、派送时间已过，或末端接了货却没建起派送任务',
    decisions: ['MANUAL_TRANSPORT_FACT_ENTRY', 'DISPATCH_TASK_REGISTRATION'],
  }),
  shipmentQueue('release', { part: '占着的钱没放', waiting: '运单撤回、拒绝以后，占着的余额或额度没放掉', decisions: ['CONTROL_RELEASE_REFUSAL_HANDLING'] }),
  labelQueue('unlabelled', { part: '要出面单', waiting: '受理了，还有件没有能用的面单', decisions: ['LABEL_TRANSACTION_OPERATION'] }),
  labelQueue('tied', { part: '等人定渠道', waiting: '几家一样便宜，系统选不出一家', decisions: ['LABEL_CHANNEL_TIE_RULING'] }),
  labelQueue('awaiting', { part: '等渠道结果', waiting: '向渠道下过单，等照回执录结果', decisions: ['LABEL_CHANNEL_RESULT_ENTRY'] }),
  routeQueue('choice', { part: '等人定走哪条', waiting: '几条线路一样便宜，系统选不出一条', decisions: ['AUTHORIZED_REROUTE'] }),
  routeQueue('reroute', { part: '等人改路', waiting: '原来的路走不了，有别的路能走，系统不能自己改', decisions: ['AUTHORIZED_REROUTE'] }),
  nodeOpsQueue('designate', { part: '等人指定是哪件', waiting: '货上的号对上好几件包裹，要看过货才说得准', decisions: ['IDENTITY_CONFLICT_DISPOSITION'] }),
  nodeOpsQueue('identify', { part: '认不出是谁的', waiting: '货收进来了，号码没对上，或者还没有单据说明是替谁送的', decisions: ['MANUAL_RECEPTION_ENTRY', 'PENDING_IDENTITY_RECHECK'] }),
  nodeOpsQueue('confirm', { part: '送货单等确认', waiting: '确认了是替谁送的，单上还没认出来的货系统会自己再认', decisions: ['DELIVERY_HANDOVER_CONFIRMATION'] }),
  transportQueue('dispatch', { part: '没派送任务', waiting: '货给了派送的承运商，系统建任务时缺了东西', decisions: ['DISPATCH_TASK_REGISTRATION'] }),
  transportQueue('result', { part: '等派送结果', waiting: '派出去了，等照签收单登送到没有', decisions: ['MANUAL_TRANSPORT_FACT_ENTRY'] }),
  transportQueue('confirm', { part: '派送结果说不准', waiting: '承运商报来的和单据对不上，问清楚以后定', decisions: ['DELIVERY_ATTEMPT_RESULT_CONFIRMATION'] }),
  transportQueue('sign', { part: '没登签收', waiting: '登了妥投，谁签收的还没登', decisions: ['MANUAL_TRANSPORT_FACT_ENTRY'] }),
  transportQueue('again', { part: '要再派', waiting: '没送到，或者签收撤销了，要另约时间', decisions: ['DISPATCH_TASK_REGISTRATION'] }),
  transportQueue('adopt', { part: '没定谁来运', waiting: '没定是委托承运商还是本公司自己运，供应商成本算不出来', decisions: ['FULFILLMENT_SEGMENT_COMMISSION_ADOPTION', 'FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION'] }),
  transportQueue('uncosted', { part: '没算出成本', waiting: '货运完了，照委托上的协议算不出供应商成本', decisions: ['TRANSPORT_COMMISSION_AGREEMENT_REVISION'] }),
  transportQueue('close', { part: '等关段', waiting: '货都离开了，运输段还没关', decisions: ['SEGMENT_CLOSURE'] }),
  {
    key: 'tracking-time',
    page: trackingPage,
    part: '等定时间',
    hash: trackingHash({ task: 'time' }),
    waiting: '承运商报来的轨迹，定了从何时起算才进物流动态',
    decisions: ['EFFECTIVE_TIME_JUDGMENT'],
    load: async () => readingOf(await (await import('../tracking/tracking-registers')).listWaitingSources(), pendingEffectiveTimeTally),
  },
  {
    key: 'customs-held',
    page: 'customs-cases',
    part: '货走不了',
    hash: unadmittedObjectsHash,
    waiting: '运单最近一次放行检查被拦下或没有结论',
    decisions: ['CUSTOMS_CASE_ESTABLISHMENT', 'CUSTOMS_DECLARATION_SUBMISSION', 'CUSTOMS_EXTERNAL_RESULT_ENTRY', 'CUSTOMS_MANUAL_LODGEMENT'],
    load: async () => readingOf(await unadmittedObjects(), customsHeldTally),
  },
  {
    key: 'customs-pending-cases',
    page: 'customs-cases',
    part: '待建单',
    hash: casesHash({ task: 'establish' }),
    waiting: '包裹要清关，清关单还没建',
    decisions: ['CUSTOMS_CASE_ESTABLISHMENT'],
    load: async () => readingOf(await (await import('../customs/api')).listPendingCaseParcels(), pendingCaseParcelTally),
  },
  {
    key: 'exceptions-to-review',
    page: 'exception-cases',
    part: '要复核',
    hash: exceptionsHash({ task: 'review' }),
    waiting: '出了异常，还没定立案、并案还是不用管',
    decisions: ['EXCEPTION_CASE_TAKE_UP', 'EXCEPTION_CASE_MERGE', 'SIGNAL_EPISODE_END'],
    load: async () => readingOf(await signalsWhere({ step: ['REVIEW', 'ATTACH'] }), waitingSignalTally),
  },
  {
    key: 'exceptions-to-take-up',
    page: 'exception-cases',
    part: '待接单',
    hash: exceptionsHash({ task: 'respond' }),
    waiting: '立了案，还没有人接',
    decisions: ['EXCEPTION_CASE_TAKE_UP'],
    load: async () => readingOf(await casesIn('AWAITING_RESPONSE'), exceptionCaseTally),
  },
  {
    key: 'exceptions-in-progress',
    page: 'exception-cases',
    part: '处理中',
    hash: exceptionsHash({ task: 'progress' }),
    waiting: '异常还没处理完',
    decisions: ['EXCEPTION_CASE_CLOSURE'],
    load: async () => readingOf(await casesIn('IN_PROGRESS'), exceptionCaseTally),
  },
  {
    key: 'exceptions-to-notify',
    page: 'exception-cases',
    part: '要告诉客户',
    hash: exceptionsHash({ task: 'notify' }),
    waiting: '规则定了要告诉客户，还没告诉到',
    decisions: ['CUSTOMER_DISCLOSURE_AUTHORIZATION', 'CUSTOMER_EXCEPTION_NOTIFICATION'],
    load: async () => readingOf(await signalsWhere({ notice: ['AWAITING_AUTHORIZATION', 'TO_SEND', 'SEND_FAILED'] }), waitingSignalTally),
  },
  {
    key: 'claims-to-screen',
    page: 'claims-recovery',
    part: '待核资格',
    hash: claimsAtHash('claims', 'AWAITING_SCREEN'),
    waiting: '客户提了索赔，等核对能不能受理',
    decisions: ['CLAIM_ELIGIBILITY_SCREENING', 'CLAIM_ELIGIBILITY_RULING'],
    load: async () => readingOf(await claimsAt('AWAITING_SCREEN'), claimItemTally),
  },
  {
    key: 'claims-supplement-overdue',
    page: 'claims-recovery',
    part: '补充期限已过',
    hash: claimsAtHash('claims', 'SUPPLEMENT_OVERDUE'),
    waiting: '客户没有按期补齐索赔材料，等人定延期、继续还是不予受理',
    decisions: ['CLAIM_ELIGIBILITY_RULING'],
    load: async () => readingOf(await claimsAt('SUPPLEMENT_OVERDUE'), overdueClaimTally),
  },
  {
    key: 'claims-to-conclude',
    page: 'claims-recovery',
    part: '待认定责任',
    hash: claimsAtHash('claims', 'AWAITING_CONCLUSION'),
    waiting: '索赔已受理，等认定该不该赔',
    decisions: ['CLAIM_LIABILITY_CONCLUSION'],
    load: async () => readingOf(await claimsAt('AWAITING_CONCLUSION'), claimItemTally),
  },
  {
    key: 'claims-to-compensate',
    page: 'claims-recovery',
    part: '待核定赔付',
    hash: claimsAtHash('claims', 'AWAITING_COMPENSATION'),
    waiting: '责任已经认定，等核定赔多少',
    decisions: ['CLAIM_COMPENSATION'],
    load: async () => readingOf(await claimsAt('AWAITING_COMPENSATION'), claimItemTally),
  },
  {
    key: 'compensations-to-pay',
    page: 'claims-recovery',
    part: '赔付待付款',
    hash: claimsHash({ task: 'pay' }),
    waiting: '赔付已经核定为另行付款，等财务付给客户、再核销',
    decisions: ['FUNDS_MAPPING', 'FUNDS_APPLICATION'],
    load: async () => {
      const { listClaimCompensations } = await import('../settlement/claim-compensation-api');
      return readingOf(await listClaimCompensations({ sort: 'decidedAt', filters: { progress: stagesOfTask('pay') } }), compensationToPayTally);
    },
  },
  {
    key: 'recoveries-to-value',
    page: 'claims-recovery',
    part: '待定追偿金额',
    hash: claimsAtHash('recoveries', 'AMOUNT_PENDING'),
    waiting: '要向供应商或责任方追，等核定该要多少',
    decisions: ['RECOVERY_AMOUNT'],
    load: () => recoveriesAt('AMOUNT_PENDING'),
  },
  {
    key: 'recoveries-to-claim',
    page: 'claims-recovery',
    part: '追偿待提出',
    hash: claimsAtHash('recoveries', 'TO_CLAIM'),
    waiting: '该要多少已经定了，等赶在期限前向对方提出',
    decisions: ['RECOVERY_HANDLING'],
    load: () => recoveriesAt('TO_CLAIM'),
  },
  {
    key: 'recoveries-materials-wanted',
    page: 'claims-recovery',
    part: '追偿要补材料',
    hash: claimsAtHash('recoveries', 'MATERIALS_WANTED'),
    waiting: '对方要补材料，补齐了才往下审',
    decisions: ['RECOVERY_HANDLING'],
    load: () => recoveriesAt('MATERIALS_WANTED'),
  },
  {
    key: 'recoveries-refused',
    page: 'claims-recovery',
    part: '追偿被拒',
    hash: claimsAtHash('recoveries', 'REFUSED'),
    waiting: '对方拒赔，等定再提一次还是不追了',
    decisions: ['RECOVERY_HANDLING', 'RECOVERY_CLOSURE'],
    load: () => recoveriesAt('REFUSED'),
  },
  {
    key: 'recoveries-to-collect',
    page: 'claims-recovery',
    part: '追偿待收款',
    hash: claimsAtHash('recoveries', 'AWAITING_PAYMENT'),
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
  routeQueue('unrouted', { part: '没定出路线', waiting: '网络或价格表缺了东西，补好以后系统会自动再定；地址缺的要重新下单', registryWrite: true, configuration: true }),
  routeQueue('blocked', { part: '没有路可走', waiting: '线路都走不了，或者系统比不出该走哪条；货下一次交接时会再比一次', registryWrite: true }),
  shipmentQueue('registration', { part: '缺登记', waiting: '受理停在缺的那一项配置上，登上以后系统接着办', registryWrite: true, configuration: true }),
  {
    key: 'customs-not-configured',
    page: 'customs-cases',
    part: '配置没配完',
    hash: unadmittedObjectsHash,
    waiting: '放行检查答「未配置」：节点没登关区或规则没配全。这不是海关扣货：补上配置（关区的起点要早于那次动作），再由能做放行检查的人到清单上点「再查一次」',
    registryWrite: true,
    configuration: true,
    load: async () => readingOf(await unadmittedObjects(), customsNotConfiguredTally),
  },
  {
    key: 'charges-to-confirm',
    page: 'charges-billing',
    part: '要人确认',
    hash: chargesHash({ task: 'confirm' }),
    waiting: '要等的事已经到了，系统没有自己确认上，等人补一下',
    decisions: ['CHARGE_CONFIRMATION'],
    load: () => chargesIn('confirm'),
  },
  {
    key: 'charges-rate-missing',
    page: 'charges-billing',
    part: '没登收费比例',
    hash: chargesHash({ task: 'rate' }),
    waiting: '货没签收就结束了，按原费用收几成还没登',
    registryWrite: true,
    load: () => chargesIn('rate'),
  },
  {
    key: 'charges-condition-missing',
    page: 'charges-billing',
    part: '没登确认条件',
    hash: chargesHash({ task: 'condition' }),
    waiting: '费用项目要等到什么事才算数还没登，费用停在预估',
    registryWrite: true,
    load: () => chargesIn('condition'),
  },
  {
    key: 'supplier-bills-to-audit',
    page: supplierBillsPage,
    part: '要审',
    hash: billsHash({ task: 'audit', only: mineOnly }),
    waiting: '登记给你审的供应商账单，逐行核完才形成应付',
    decisions: ['SUPPLIER_BILL_AUDIT'],
    load: (me) => billsIn('audit', me),
  },
  {
    key: 'supplier-bills-disputed',
    page: supplierBillsPage,
    part: '争议要再审',
    hash: billsHash({ task: 'dispute', only: mineOnly }),
    waiting: '和供应商核实以后，定争着的钱付还是不付',
    decisions: ['SUPPLIER_BILL_DISPUTE_DECISION'],
    load: (me) => billsIn('dispute', me),
  },
  {
    key: 'supplier-bills-no-auditor',
    page: supplierBillsPage,
    part: '没登审核人',
    hash: billsHash({ task: 'auditor' }),
    waiting: '这几家供应商的账单由谁审还没登，账单停着',
    registryWrite: true,
    load: () => billsIn('auditor'),
  },
  {
    key: 'billing-stalls',
    page: 'settlement-parameters',
    part: '停着的计费',
    hash: settlementStallsHash,
    waiting: '缺了一样，费用或成本算到一半停住了',
    registryWrite: true,
    configuration: true,
    load: async () => readingOf(await (await import('../settlement/api')).listSettlementParameters(), billingStallTally),
  },
];

/**
 * 有待办、但首页今天数不出来的页：「待办」只是页面上的一个筛选，或是页面从几个读口的和派生的呈现词，读口上没有这一格。照实列出来，不报 0。
 */
export const uncountedQueuePages: readonly (QueueDuty & { page: string })[] = [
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
