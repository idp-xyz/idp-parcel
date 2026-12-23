// 界面用语词典 · 状态与枚举码（改版第一步，设计源「四、用语词典」）。
//
// 代码、CONTEXT、ADR 里的领域词不动；**界面上显示的词**一律经这里翻译，一处定义、全站生效。英文枚举值不再直接上屏：
// 查不到的码在开发模式告警一次并原样显示，让漏译的码在开发时就被看见，而不是在用户面前变成一串大写字母。
//
// 中文按运营一线的叫法而不是系统内部的叫法（`SUBMITTED` 对客服是「待受理」，不是「已提交」；`REGISTERED` 的身份对配置员是
// 「待生效」）。领域文档里的原词（`已提交`、`已登记`）仍是领域语言，只是界面上换成一线的话——两套词之间的对照就是这张表。
//
// 色调按设计原则四：待处理琥珀（warn）、推进中蓝（info）、成立 / 有利终局绿（good）、失败 / 阻断红（bad）、中性或已结束灰（muted）。
// 色调是管理台的呈现判断，不是领域状态本身；也不把各源状态拼成统一状态机（GLOSSARY「追踪摘要」的约束同样管着这张表）。
//
// 同一个码在不同册里意思不同时（`REGISTERED` 的身份是待生效、作业设备是在用），按册另给一份放 scopedStatusVocabulary，
// 查时先按册、再落总表。只在意思真不同时才开一册，同义不同册的码只登总表一处。
//
// 本文件不引任何组件库，也不读环境变量：告警钩子由装配点注入（main.tsx 只在开发模式注入 console.warn），node:test 里
// 用桩钉它；测试链按 CommonJS 发射，import.meta 在这里编不过。
//
// 物流动态那一段里的里程碑词（DELIVERED / PICKED_UP…）与各源事实类型（node-intake / effective-delivery…）是开放词表，
// 里程碑目录本身是租户登记的实例参数。这里收的是随产品发布的**参考译法**：演示租户 SYN-TENANT-01 按真实租户对待
// （ADR-0150），它登记的码先译好；别的租户登了新码，页面如实露码并告警，由那张票补译，不猜。

import { catalogueEntry } from './charge-code-catalogue';
import { referenceChargeCodeNames } from './charge-code-library';

export type StatusTone = 'good' | 'info' | 'warn' | 'bad' | 'muted';

export interface StatusEntry {
  label: string;
  tone: StatusTone;
}

const good = (label: string): StatusEntry => ({ label, tone: 'good' });
const info = (label: string): StatusEntry => ({ label, tone: 'info' });
const warn = (label: string): StatusEntry => ({ label, tone: 'warn' });
const bad = (label: string): StatusEntry => ({ label, tone: 'bad' });
const muted = (label: string): StatusEntry => ({ label, tone: 'muted' });

/** 总表：码 → 界面词与色调。 */
export const statusVocabulary: Record<string, StatusEntry> = {
  // —— 运单（委托）生命周期 · parcel-shipment ——
  SUBMITTED: warn('待受理'),
  ACCEPTED: good('已受理'),
  REJECTED: bad('已拒绝'),
  WITHDRAWN: muted('已撤回'),
  CANCELLED: muted('已取消'),
  PARCEL_CANCELLED: muted('已取消'),
  DISPOSITION_PENDING: warn('待处置'),
  // 接受判断任务：判完了（已完成）与没人再判了（已停止）是两个事实，词不合并。
  RUNNING: info('处理中'),
  COMPLETE: good('已完成'),
  COMPLETED: good('已完成'),
  STOPPED: muted('已停止'),
  UNDECIDED: warn('未决'),
  // 准入控制：OPEN 只表示没有生效暂停，不表示允许建单，所以不是 good。
  OPEN: info('开放'),
  PAUSED: warn('已暂停'),

  // —— 身份与关系 · party-commercial ——
  // 已登记但生效时点未到，对配置员就是「待生效」；候选关系是等批准，对配置员就是「待确认」。
  REGISTERED: warn('待生效'),
  EFFECTIVE: good('已生效'),
  DEACTIVATED: muted('已停用'),
  // 本公司对国家 / 地区与币种的启用范围登记（ADR-0345）：说的是“有没有登记过”，不是“能不能用”。未登记的码照常可用，
  // “未配置”这个词取总表已有的那一条；基础数据页里它占绝大多数行，页面在胶囊上另指灰色，免得满屏琥珀。
  ENABLED: good('已启用'),
  DISABLED: muted('已停用'),
  CANDIDATE: warn('待确认'),
  EXPIRED: muted('已到期'),
  // 撤销是携依据的主动终止，边界之后仍拿这段关系做决定就是错，要点出来；到期与替代是时间到了、有后继接着，中性。
  REVOKED: warn('已撤销'),
  SUPERSEDED: muted('已替代'),

  // —— 商业版本、价格表草稿与发布稿 · party-commercial / parcel-pricing ——
  DRAFT: muted('草稿'),
  VALIDATED: info('已校验'),
  PENDING_APPROVAL: warn('待批准'),
  APPROVED: good('已批准'),
  PUBLISHED: info('已发布'),
  RETIRED: muted('已退役'),
  // 后继接手、选用区间走到截止点的旧版（party/version-period.ts）。与退役一样是正常换版的结局，不等人处理。
  CUT_OFF: muted('已截止'),

  // —— 费用与账务 · settlement-accounting ——
  // 预估、暂估是费用的正常阶段不是风险，归中性；争议与未分配等人核，琥珀。
  ESTIMATED: muted('预估'),
  PROVISIONAL: muted('暂估'),
  CONFIRMED: good('已确认'),
  SETTLED: good('已结算'),
  PARTIALLY_ACCEPTED: warn('部分接受'),
  PENDING_REVIEW: warn('待复核'),
  DISPUTED: warn('争议'),
  UNAPPLIED: warn('未分配'),

  // —— 物流动态 · 标准里程碑（租户登记的实例参数，这里是参考译法，见文件头）——
  PICKED_UP: good('已揽收'),
  IN_TRANSIT: info('运输中'),
  DEPARTED: info('已发出'),
  ARRIVED: info('已到达'),
  OUT_FOR_DELIVERY: info('派送中'),
  DELIVERED: good('已签收'),
  DELIVERY_FAILED: bad('派送失败'),
  CUSTOMS_SUBMITTED: info('已申报'),
  CUSTOMS_HOLD: warn('海关查验'),
  CUSTOMS_MOVEMENT: info('关区转运'),
  CUSTOMS_CLEARED: good('已放行'),
  EXCEPTION: bad('异常'),
  // 终局责任结果（parcel-shipment 的终局来源结果）：有效送达对一线就是签收。
  EFFECTIVE_DELIVERY: good('已签收'),
  RETURN_COMPLETED: muted('已退回'),
  SERVICE_TERMINATED: bad('服务终止'),
  REGULATORY_DISPOSITION: bad('监管处置'),
  REGULATORY_DISPOSITION_EXECUTED: bad('监管处置'),
  LABEL_SERVICE_OUTCOME: muted('面单服务已结束'),
  LABEL_SERVICE_FAILURE: bad('面单没出成'),
  PARCEL_LOST: bad('已丢失'),

  // —— 物流动态 · 各源事实类型（源上下文拥有的开放词表，参考译法）——
  'final-outcome-adopted': good('已完结'),
  'initial-route-formed': info('已规划路线'),
  'route-reassessed': info('路线已复核'),
  'node-intake': good('已收寄'),
  // 节点间交出是路上的一步（蓝），与运输的权威交接结果「已交接」（绿、成立）不是一个词，免得同词异色。
  'node-handover': info('已交出'),
  'effective-delivery': good('已签收'),
  'effective-delivery-revoked': bad('签收已撤销'),
  // 承运商回传的一条轨迹；原始状态词不进类型词，里程碑映射没收这一类时它就以这个词示出。
  'external-carrier-tracking': info('承运商轨迹'),
  'declaration-submitted': info('已申报'),
  // 清关单立了、申报的提交版本成了：都是放行之前的一步，还不是海关的答复。
  'customs-case-established': info('已立清关单'),
  'declaration-submission-formed': info('已提交申报'),
  'external-result-release-full': good('已放行'),
  'external-result-regulatory-receipt': info('海关已接收'),
  'external-result-business-acceptance': info('申报已受理'),
  'external-result-process-decision': warn('海关处理决定'),
  'external-result-assessed-duty': info('税费已核定'),
  'external-result-disposition-decision': bad('海关处置决定'),
  'final-outcome-not-adopted': muted('终局未采认'),
  'final-outcome-revoked': muted('终局已失效'),
  'initial-route-no-current-route': warn('没有在用路线'),
  'offsite-pickup': good('上门揽收'),
  'movement-in-transit': info('运输中'),
  'movement-arrival': info('已到达'),
  'handover-refused': bad('交接被拒'),
  'handover-pending-confirmation': warn('交接待确认'),
  'exception-journey-alternate': warn('改派中'),
  'warehouse-outbound-confirmed': info('仓库已出库'),
  'external-result-release-partial': warn('部分放行'),
  'external-result-release-conditional': warn('附条件放行'),
  'transport-departed': info('已发出'),
  'transport-arrived': info('已到达'),
  // 异常动线上客户拒收后形成退运的那条事实（演示租户四段动线之一）。
  'exception-journey-return': warn('退运中'),

  // —— 清关 · customs-compliance ——
  FULL: good('全部放行'),
  PARTIAL: warn('部分放行'),
  CONDITIONAL: warn('附条件放行'),
  CLEARED: good('已放行'),
  HELD: warn('查验中'),
  REGISTERED_PENDING_SEND: warn('待发送'),
  ACKNOWLEDGED: good('已确认'),
  FAILED: bad('失败'),
  PENDING_CONFIRMATION: warn('待确认'),
  PENDING: warn('待确认'),
  MET: good('满足'),
  UNMET: bad('未满足'),
  PARTIALLY_MET: warn('部分满足'),
  CONFLICTING: bad('冲突'),
  // 放行检查的准入答案：ADMITTED 对一线就是「可放行」；NOT_GUARDED 是本就不用检查，不是没检查。
  NOT_GUARDED: muted('无需检查'),
  // 门禁目录登了、放行之外没有别的前提：这一步只等海关完整放行。
  RELEASE_ONLY: warn('只等海关放行'),
  ADMITTED: good('可放行'),
  NOT_CONFIGURED: warn('未配置'),
  CONFIGURED: good('已配置'),
  BLOCKED: bad('已拦截'),
  CONCLUDED: muted('已结束'),
  HANDED_OVER: good('已交接'),
  UNRESOLVED: warn('未解决'),
  NONE: muted('无覆盖'),
  COVERED: good('已覆盖'),
  NO_DELTA: good('无差额'),
  SHORT: bad('不足'),
  EXCESS: warn('超额'),
  VALID: good('有效'),
  INVALIDATED: muted('已失效'),

  // —— 运输与网点 · transport-fulfillment / node-operations / network-routing ——
  REFUSED: bad('已拒绝'),
  INTAKE_FORMED: good('已收寄'),
  PENDING_IDENTIFICATION: warn('待识别'),
  SEALED: info('已封装'),
  CLOSED: muted('已关闭'),
  CURRENTLY_EFFECTIVE: good('当前有效'),
  LAPSED: muted('已失效'),

  // —— 异常与索赔 · visibility-exception ——
  AWAITING_RESPONSE: warn('待响应'),
  IN_PROGRESS: info('处理中'),
  SUPPLEMENT_REQUIRED: warn('要求补充'),
  AUTO_ESTABLISH: info('自动立案'),
  ATTACH_TO_EXISTING: info('关联既有案件'),
  MANUAL_REVIEW: warn('进入人工复核'),
  NO_CASE: muted('不立案'),
  ELIGIBLE: good('符合条件'),
  INELIGIBLE: bad('不符合'),
  AWAITING_SUPPLEMENT: warn('等待补充材料'),
  FULLY_ESTABLISHED: good('全部成立'),
  PARTIALLY_ESTABLISHED: warn('部分成立'),
  NOT_ESTABLISHED: bad('不成立'),
  UNDETERMINABLE: warn('无法认定'),
  PREPARED: muted('已准备'),
  CHANNEL_ACCEPTED: info('渠道已接受'),
  SUBMISSION_FAILED: bad('提交失败'),
  SHOWN: good('展示'),
  NOT_DISCLOSED: muted('不披露'),
  CANCELLATION_ACCEPTED: good('取消已接受'),
  PARTIALLY_CANCELLED: warn('部分取消'),
  NO_LONGER_CANCELLABLE: muted('已不可取消'),
  CANCELLATION_REFUSED: bad('取消被拒'),

  // —— 计价与渠道择优 · parcel-pricing / parcel-shipment ——
  CONFLICT: bad('冲突'),
  UNRATABLE: bad('不可计价'),
  SELECTED: good('选中'),
  NOT_SELECTED: muted('落选'),
  EXCLUDED: muted('出局'),
  TIED: warn('并列'),

  // —— 账务 · settlement-accounting 的其余封闭集（费用页、对账单页、收付款页、经营核算页）——
  // 确认条件目录里「要哪一种依据」：词取各上下文的事实名。
  EFFECTIVE_DELIVERY_FINALIZED: muted('签收终局'),
  NODE_INTAKE_RECORDED: muted('网点收寄'),
  // 供应商预期成本的收费发生原因。
  ACTUAL_FULFILLMENT: muted('实际履约'),
  CUSTOMS_CLEARANCE: muted('报关（海关放行）'),
  PLANNED_FULFILLMENT: muted('计划履约'),
  CORRECTION: warn('纠错'),
  // 外部资金事实的种类：到账是收到了钱，已付出是付出了钱；付款失败与退回都要人去看。
  RECEIPT_CONFIRMED: good('已到账'),
  PAYMENT_CONFIRMED: good('已付出'),
  PAYMENT_FAILED: bad('付款失败'),
  FUNDS_RETURNED: warn('资金退回'),
  // 收付方向（是收付不是借贷）。
  RECEIVABLE: muted('应收'),
  PAYABLE: muted('应付'),
  // 后续账期纳入的来源。
  ADJUSTMENT: muted('调整'),
  LATE_CHARGE: warn('迟到费用'),
  // 经营结果组成项的增减向与角色（ADR-0087 决定三按口径分组的采用物）。
  INCREASES: good('增加'),
  DECREASES: bad('减少'),
  CUSTOMER_ESTIMATE: muted('客户预估费用'),
  SUPPLIER_EXPECTED_COST: muted('供应商预期成本'),
  CUSTOMER_OPERATING_RECEIVABLE: muted('客户应收'),
  AUDITED_PAYABLE: muted('审核应付'),
  SUPPLIER_CREDIT_NOTE: muted('供应商贷项'),
  SETTLED_CUSTOMER_RECEIVABLE: muted('已核销客户应收'),
  SETTLED_AUDITED_PAYABLE: muted('已核销审核应付'),
  SETTLED_SUPPLIER_CREDIT_NOTE: muted('已核销供应商贷项'),
  // 面单渠道直接成本答不出毛利时的当前答案。它们不是口径，也不带金额。
  INDETERMINATE: warn('判不出'),
  INCOMPLETE_COST: warn('成本不全'),
  PENDING_JUDGMENT: warn('待判断'),
  // 资金可核到的目标。
  STATEMENT: muted('客户对账单'),
  CREDIT_NOTE: muted('供应商贷项'),
  ACCOUNT: muted('结算账户'),
  CUSTOMER_COMPENSATION: muted('客户赔付或退款'),
  RECOVERY_ACKNOWLEDGEMENT: muted('追偿认可金额'),
  COLLECTED_PRINCIPAL: muted('代收货款本金'),

  // —— 代收货款 · collection-remittance 回汇批次 ——
  COLLECTED: info('已归集'),
  HANDED_FOR_PAYMENT: good('已交付汇付'),

  // —— 清关 · customs-compliance 的其余封闭集（清关单页、合规限制与税费页、口岸路径页、规则库页）——
  IMPORT: muted('进口'),
  EXPORT: muted('出口'),
  // 受放行检查约束的动作四值，词取 CONTEXT 硬句逐词。
  OUTBOUND_RELEASE: muted('出库'),
  LOADING_DEPARTURE: muted('装载出发'),
  CROSS_CUSTOMS_MOVEMENT: muted('跨关区移动'),
  FINAL_DELIVERY: muted('交付'),
  // 放行检查问的是哪一步动作。
  DEPARTURE: muted('出发'),
  HANDOVER: muted('交出'),
  DELIVERY: muted('交付'),
  // 跨关区判断。
  NOT_ASKED: muted('未问'),
  SAME_ZONE: muted('同关区'),
  CROSSING: info('跨关区'),
  UNDETERMINED: warn('未能判定'),
  // 海关结果六层（监管接收、业务受理、过程决定、核定税费、放行结果、处置决定）。
  REGULATORY_RECEIPT: info('海关已接收'),
  BUSINESS_ACCEPTANCE: info('海关已受理'),
  PROCESS_DECISION: info('海关过程决定'),
  ASSESSED_DUTY: warn('核定税费'),
  RELEASE_RESULT: good('放行结果'),
  DISPOSITION_DECISION: bad('海关处置决定'),
  // 税费付款的义务依据：明确无需付款是一条带依据的结论，不是「没有结果所以不用付」。
  EXPLICITLY_NOT_REQUIRED: muted('明确无需付款'),
  // 清关单的最新进展（页面按已有事实取最靠后的一层，见 pages/customs/record-rows.ts 的 caseProgress）。
  CUSTOMS_PENDING_DECLARATION: warn('待申报'),
  DECLARATION_PENDING_SEND: warn('待发送'),
  DECLARATION_SENT: info('已发送'),
  DECLARATION_SEND_FAILED: bad('发送失败'),
  CUSTOMS_RELEASED: good('已放行'),
  CUSTOMS_CASE_CLOSED: muted('已关案'),

  // —— 扫描设备与试点治理的作业范围种类 ——
  NODE: muted('网点'),
  OFFSITE: muted('场外'),
  WAREHOUSE: muted('仓库'),

  // —— 试点治理 · 生产权威区间与接管上的能力与事实种类（ADR-0083；码取各命令面的事实名，词按一线叫法）——
  OPERATION_DECISION: muted('运营决定'),
  WORK_FACT_REGISTRATION: muted('作业事实登记'),
  CUSTOMER_COMMAND: muted('客户指令'),
  EXTERNAL_FACT: muted('外部事实'),
  SHIPMENT_REQUEST_SUBMISSION: muted('新建运单'),
  SHIPMENT_REQUEST_SUPPLEMENT: muted('补充运单资料'),
  SHIPMENT_REQUEST_WITHDRAWAL: muted('撤回运单'),
  SOURCE_DATA_AMENDMENT: muted('修改来源资料'),
  MANUAL_REVIEW_COMPLETION: muted('人工复核完成'),
  ACTIVE_REJECTION: muted('主动拒收'),
  AUTHORIZED_DISPOSITION: muted('授权处置'),
  AUTHORIZED_REROUTE: muted('授权改路'),
  ALTERNATE_JOURNEY_START: muted('启用备选路线'),
  PARCEL_CANCELLATION: muted('取消运单'),
  POST_INTAKE_SERVICE_DISPOSITION: muted('收寄后处置'),
  POST_INTAKE_MANUAL_ITEM_HANDLING: muted('收寄后人工处理'),
  IDENTITY_CONFLICT_DISPOSITION: muted('身份冲突处置'),
  PENDING_IDENTITY_RECHECK: muted('待识别复核'),
  CONTROL_RELEASE_REFUSAL_HANDLING: muted('释放拒收处理'),
  NODE_COLLABORATION_ACCEPTANCE: muted('网点协作受理'),
  NODE_COLLABORATION_EXECUTION: muted('网点协作执行'),
  DISPATCH_TASK_REGISTRATION: muted('派送任务登记'),
  DELIVERY_DISPATCH_REASK: muted('重新派送'),
  DELIVERY_ATTEMPT_RESULT_CONFIRMATION: muted('派送结果确认'),
  PICKUP_ATTEMPT_RESULT_CONFIRMATION: muted('揽收结果确认'),
  DELIVERY_HANDOVER_CONFIRMATION: muted('交付交接确认'),
  DELIVERY_HANDOVER_NOTE_OPENING: muted('交接单开立'),
  DELIVERY_HANDOVER_NOTE_ASSIGNMENT: muted('交接单分派'),
  DELIVERY_HANDOVER_NOTE_CLOSURE: muted('交接单关闭'),
  DELIVERY_PRE_ADVICE_SUBMISSION: muted('预报提交'),
  DELIVERY_PRE_ADVICE_WITHDRAWAL: muted('预报撤回'),
  CARRIER_FIRST_EFFECTIVE_PICKUP_JUDGMENT: muted('承运商首次有效揽收判断'),
  CARRIER_BOOKING_ANSWER: muted('承运商订舱答复'),
  EXTERNAL_REGULATORY_MANIFEST: muted('外部监管舱单'),
  BOOKING_REQUEST_SUBMISSION: muted('订舱申请'),
  BOOKING_REQUEST_CANCELLATION: muted('订舱取消'),
  CAPACITY_RESERVATION: muted('舱位预留'),
  CAPACITY_RELEASE: muted('舱位释放'),
  LOAD_ASSIGNMENT: muted('装载分派'),
  SEGMENT_CLOSURE: muted('运段关闭'),
  TRANSPORT_COMMISSION_SUBMISSION: muted('运输委托提交'),
  TRANSPORT_COMMISSION_CANCELLATION: muted('运输委托取消'),
  // 运输委托与收费发生项这几种取上下文原词：委托换到同一协议的另一版叫「换版」（不是改协议条文的「修订」）；发生项长出失效版本、
  // 还能照同一事实再登叫「失效」（不是对账单那种另发新号的「作废」）；解除段的采用叫「解除」。
  TRANSPORT_COMMISSION_AGREEMENT_REVISION: muted('运输委托协议换版'),
  FULFILLMENT_SEGMENT_COMMISSION_ADOPTION: muted('运段委托采用'),
  FULFILLMENT_SEGMENT_COMMISSION_ADOPTION_WITHDRAWAL: muted('运段委托采用解除'),
  FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION: muted('运段自营声明'),
  FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL: muted('运段自营声明解除'),
  TRANSPORT_CHARGE_OCCURRENCE_REGISTRATION: muted('运输收费发生项登记'),
  TRANSPORT_CHARGE_OCCURRENCE_INVALIDATION: muted('运输收费发生项失效'),
  EFFECTIVE_TIME_JUDGMENT: muted('外部轨迹时间确认'),
  PARTICIPATION_TERMINATION: muted('参与终止'),
  CONTROLLED_CLOSURE: muted('受控关闭'),
  CONTROLLED_REOPENING: muted('受控重开'),
  CUSTOMS_CASE_ESTABLISHMENT: muted('立清关单'),
  CUSTOMS_CASE_CLOSURE: muted('清关单关案'),
  CUSTOMS_DECLARATION_SUBMISSION: muted('报关申报'),
  CUSTOMS_SUBMISSION_AUTHORIZATION: muted('申报授权'),
  CUSTOMS_EXTERNAL_RESULT: muted('海关结果'),
  INTERNAL_RESTRICTION_ESTABLISHMENT: muted('建立内部限制'),
  INTERNAL_RESTRICTION_DECISION: muted('内部限制决定'),
  REGULATORY_RESTRICTION_ESTABLISHMENT: muted('建立监管限制'),
  REGULATORY_RESTRICTION_RELEASE: muted('解除监管限制'),
  EXCEPTION_CASE_TAKE_UP: muted('异常案件接单'),
  EXCEPTION_CASE_CLOSURE: muted('异常案件关闭'),
  EXCEPTION_CASE_MERGE: muted('异常案件归并'),
  SIGNAL_EPISODE_END: muted('结束异常信号'),
  EXCEPTION_SIGNAL_RECORD: muted('登记异常'),
  CLAIM_RECORD_ON_BEHALF: muted('索赔代登记'),
  CLAIM_ELIGIBILITY_SCREENING: muted('索赔资格审核'),
  CLAIM_ELIGIBILITY_RULING: muted('索赔资格裁定'),
  CLAIM_LIABILITY_CONCLUSION: muted('索赔责任认定'),
  CLAIM_LIABILITY_REVIEW: muted('索赔结论复核'),
  CLAIM_COMPENSATION: muted('索赔赔付核定'),
  RECOVERY_HANDLING: muted('追偿办理'),
  RECOVERY_AMOUNT: muted('应追偿金额核定'),
  RECOVERY_CLOSURE: muted('追偿结束'),
  VOUCHER_PREPARATION: muted('生成记账凭证'),
  VOUCHER_POSTING_CONFIRMATION: muted('登记凭证已入账'),
  SHIPMENT_REQUEST_RECORD_ON_BEHALF: muted('运单代录'),
  EVIDENCE_SUBMISSION: muted('证据登记'),
  EVIDENCE_APPRAISAL: muted('证据评价'),
  EVIDENCE_DISCLOSURE_PREPARATION: muted('证据披露版本准备'),
  CUSTOMER_DISCLOSURE_DECISION: muted('客户披露判断'),
  CUSTOMER_DISCLOSURE_AUTHORIZATION: muted('客户披露授权'),
  CUSTOMER_EXCEPTION_NOTIFICATION: muted('客户异常通知'),
  RELEASE_GATE_VERIFICATION: muted('放行检查'),
  REGULATORY_CREDENTIAL: muted('监管凭证'),
  REGULATORY_CREDENTIAL_REGISTRATION: muted('监管凭证登记'),
  REGULATORY_DISPOSITION_ACCEPTANCE: muted('海关处置接受'),
  CHARGE_CONFIRMATION: muted('费用确认'),
  STATEMENT_PUBLICATION: muted('对账单发布'),
  SUPPLIER_BILL_RECEPTION: muted('供应商账单接收'),
  SUPPLIER_BILL_AUDIT: muted('供应商账单审核'),
  SUPPLIER_BILL_DISPUTE_DECISION: muted('供应商账单争议决定'),
  STATEMENT_DISPUTE_REGISTRATION: muted('登记对账单争议'),
  STATEMENT_DISPUTE_RESOLUTION: muted('处理对账单争议'),
  CHARGE_ADJUSTMENT_REGISTRATION: muted('登记费用调整'),
  STATEMENT_VOID: muted('作废对账单'),
  LATE_CHARGE_INCLUSION: muted('后到费用纳入后续账期'),
  ADJUSTMENT_INCLUSION: muted('调整纳入后续账期'),
  CUSTOMS_EXTERNAL_RESULT_ENTRY: muted('录入海关结果'),
  CUSTOMS_INTERFACE_RESULT_CORRECTION: muted('更正接口送来的海关结果'),
  EXTERNAL_TRACKING_ENTRY: muted('录入承运商轨迹'),
  CUSTOMS_MANUAL_LODGEMENT: muted('标记申报已线下递交'),
  BOOKING_ANSWER_ENTRY: muted('录入承运方的订舱答复'),
  EXTERNAL_MANIFEST_ENTRY: muted('录入外部舱单引用'),
  ETA_ENTRY: muted('录入预计到达'),
  MANUAL_MEASUREMENT_ENTRY: muted('录入称重量方'),
  MANUAL_RECEPTION_ENTRY: muted('手工登记收寄'),
  MANUAL_TRANSPORT_FACT_ENTRY: muted('手工登记运输事实'),
  CANCELLATION_ORDER_CONFLICT_RESOLUTION: muted('解开取消冲突'),
  GOODS_RECORD_ON_BEHALF: muted('商品代录'),
  INBOUND_PRE_ADVICE_RECORD_ON_BEHALF: muted('入库预报代录'),
  INBOUND_PRE_ADVICE_CLOSE: muted('入库预报完结'),
  RECEIPT_DISCREPANCY_RECORD_ON_BEHALF: muted('收货差异代录'),
  UNCLAIMED_ARRIVAL_CLAIM: muted('认领到货'),
  UNCLAIMED_ARRIVAL_DISPOSITION: muted('处置待认领到货'),
  CONDITION_RESTORE: muted('次品转良品'),
  PROCESSING_INSTRUCTION: muted('加工指令'),
  RELABEL_INSTRUCTION: muted('换标指令'),
  STOCK_FREEZE: muted('库存冻结与解冻'),
  STOCK_COUNT: muted('盘点'),
  STOCK_ADJUSTMENT_APPROVAL: muted('批准库存调整'),
  STOCK_ADJUSTMENT_SUBMISSION: muted('提交库存调整'),
  OUTBOUND_REQUEST_RECORD_ON_BEHALF: muted('出库请求代录'),
  WAVE_RELEASE: muted('放进波次'),
  OUTBOUND_CONFIRMATION_CORRECTION: muted('出库确认更正'),
  RETURN_RECORD_ON_BEHALF: muted('退货代录'),
  STOCK_IMPORT_SUBMISSION: muted('建账导入提交'),
  LABEL_TRANSACTION_OPERATION: muted('经办面单交易'),
  LABEL_CHANNEL_RESULT_ENTRY: muted('录入面单渠道结果'),
  LABEL_CHANNEL_ENDPOINT_REGISTRATION: muted('登记渠道端点'),
  SUPPLIER_COST_ADJUSTMENT_REGISTRATION: muted('人工登记供应商成本'),
  CHANNEL_SELECTION_SOURCING_REGISTRATION: muted('登记渠道择优取数'),
  LABEL_CHANNEL_TIE_RULING: muted('裁决渠道并列'),
  EXTERNAL_FUNDS_FACT: muted('外部收付款'),
  EXTERNAL_FUNDS_FACT_ADOPTION: muted('收付款登记'),
  FUNDS_MAPPING: muted('资金映射'),
  FUNDS_APPLICATION: muted('核销'),
  FUNDS_APPLICATION_REVERSAL: muted('撤销核销'),
  // 平台运维动作，不属哪个上下文：让一份停放的事件投递再送一次（设置 → 事件投递）。
  ENVELOPE_REDELIVERY: muted('重新投递事件'),
  // 试点治理页的登记动作：开通准入、登记暂停，与两人确认的提议、确认、撤回。不进任何角色组、逐人授予。
  GOVERNANCE_ADMISSION_OPENING: muted('开通准入'),
  GOVERNANCE_SUSPENSION: muted('登记暂停'),
  GOVERNANCE_PROPOSAL: muted('提议治理登记'),
  GOVERNANCE_CONFIRMATION: muted('确认治理登记'),
  GOVERNANCE_PROPOSAL_WITHDRAWAL: muted('撤回治理提议'),
  CLAIM_SUBMISSION: muted('索赔提交'),
  // —— 接受判断(复核、授权处置页的已记录判断)· parcel-shipment ——
  REACHABLE: good('可送达'),
  UNREACHABLE: bad('不可送达'),
  INSUFFICIENT_EVIDENCE: warn('依据不足'),
  NOT_APPLICABLE: muted('不适用'),
  SATISFIED: good('已通过'),
  RESTRICTED: warn('受限'),
  ALL_CONTROLS_PASS: good('全部通过'),
  CREDIT_EXPOSED: warn('信用敞口'),
  PREPAID_FREEZE: info('预付冻结'),
  CREDIT_CHECK: info('信用检查'),
  CREDIT_LIMIT_EXCEEDED: bad('超出信用额度'),
  RECORDED: good('已记录'),
  FORMED: good('已形成'),
  ALREADY_COMPLETED: muted('已有记录'),
  COMMERCIAL_BASIS_UNAVAILABLE: warn('商务依据暂不可用'),

  // —— 面单交易(交易级结果与后续动作)· parcel-shipment ——
  ESTABLISHED: info('已建立'),
  SUBMITTED_TO_CHANNEL: info('已提交渠道'),
  RESULT_UNCERTAIN: warn('结果待确认'),
  SUCCEEDED: good('成功'),
  PARTIALLY_SUCCEEDED: warn('部分成功'),
  CHANNEL_VOID: muted('渠道作废'),
  CHANNEL_REFUND: muted('渠道退款'),
  REPLACEMENT: info('替代'),
  RETRY: info('重试'),

  // —— 线路与运力 · network-routing 目录（网络与网点、服务区域、路线规划三页）——
  // 版本此刻在不在期（页面按生效区间现算的呈现判断，见 pages/network/network-rows.ts 的 validityOf）。
  IN_FORCE: good('生效中'),
  NOT_YET_EFFECTIVE: info('未生效'),
  LIFTED: muted('已解除'),
  // 服务形态（线路与路由判断的适用范围、服务目的）。
  NETWORK_SERVICE: muted('网络运输服务'),
  LABEL_CHANNEL_SERVICE: muted('面单渠道服务'),
  // 路线策略的排序形态、冻结形态与自动改道形态。
  COST_SINGLE_DIMENSION: muted('成本最低优先'),
  REMAINING_SEGMENT_COUNT: muted('剩余段数不超过所填时冻结'),
  COST_IMPROVEMENT: muted('成本改善超过门槛时自动改道'),
  // 服务日历与停运调整的适用对象类别（NODE 已在扫描设备一段）。
  CONNECTION: muted('运输连接'),
  LINE: muted('线路'),
  // 网络可用性调整四种：停运与关闭要人留意，恢复是好消息，范围调整是中性推进。
  SUSPENSION: warn('临时停运'),
  CLOSURE: bad('关闭'),
  RESUMPTION: good('恢复'),
  SCOPE_ADJUSTMENT: info('范围调整'),
  // 初始路由判断结论：无可用路线是明确判断，不是空行。
  ROUTE_FORMED: good('已定路线'),
  NO_CURRENT_ROUTE: bad('无可用路线'),
  // 路由复核走向。
  STILL_APPLICABLE: good('路线仍可用'),
  PLAN_LAPSED: warn('路线失效'),
  FIRST_PLAN_FORMED: good('首次定路线'),
  REROUTED: info('已改路'),
  // 复核时的备选评估与改路判定。
  CANDIDATES_AVAILABLE: info('有备选路线'),
  NO_QUALIFIED_CANDIDATES: bad('无合格备选'),
  CANDIDATE_REVIEW_UNDECIDED: warn('备选待评审'),
  AUTOMATIC_ALLOWED: info('可自动改路'),
  SUGGESTION_ONLY: warn('只出建议'),
  BARRED: bad('不许改路'),
  // 改路建议的状态与建议里各候选的结局。
  DECIDED: good('已决定'),
  QUALIFIED: good('合格'),
  ELIMINATED: muted('淘汰'),
  EVIDENCE_UNKNOWN: warn('依据不明'),

  // —— 线路与运力 · transport-fulfillment（运输班次页）——
  // 签收方式是开放词表（承运商回传），这里收演示租户已登的码作参考译法，别的码如实露码并告警。
  HANDED_TO_RECIPIENT: muted('交给收件人'),
  // 订舱状态与承运商答复里总表还没有的几格。
  WAITLISTED: warn('候补'),
  PARTIALLY_CONFIRMED: warn('部分确认'),

  // —— 追踪规则与通知披露（设置区）· visibility-exception 的开放引用，参考译法 ——
  // 事实类型、信号类型、可信度、通知渠道与义务判据都是租户登记的开放引用；这里先译演示租户登记的码（ADR-0150），
  // 别的租户的新码如实露码并告警。可信度与渠道不是状态，归中性灰。
  'handover-handed-over': good('已交接'),
  'movement-departure': info('已发出'),
  ETA_GAP: warn('时效缺口'),
  SOURCE_FACT_CONFLICT: warn('动态互相矛盾'),
  CARRIER_CONFIRMED: muted('承运商确认'),
  SOURCE_CONFIRMED: muted('来源方确认'),
  MONITOR_DERIVED: muted('系统监测得出'),
  HEURISTIC: muted('推测'),
  EMAIL: muted('邮件'),
  CUSTOMER_NOTIFIED: muted('通知送达客户'),

  // —— 供应商账单逐行匹配 · settlement-accounting（domain.MatchClassification，UC-SA-004；票 document-numbering/11）——
  // 已对上的那一行才能去审核；除它之外的分类都是对不上的样子，各有依据，要先核实，不能直接审核，所以都是琥珀。
  MATCHED: good('已对上'),
  QUANTITY_VARIANCE: warn('数量不符'),
  PRICE_VARIANCE: warn('价格不符'),
  NO_MATCHING_OCCURRENCE: warn('找不到对应的成本'),
  DUPLICATE_BILLING: warn('重复收费'),

  // —— 称重量方与复磅差额 · node-operations / settlement-accounting ——
  // 复磅是再登一条完整的实测。包裹的计价重量因此变了、而费用已经确认时，只记差额：评价用的重量出自哪里、差额记成哪一种调整与哪个方向、
  // 自动调整为什么停下，界面都读这一段。称重量方册行上的两格也收在这里：「对象种类」取总表，「是否作废」因键是 true / false、
  // 离了册没有意思，另开 measurement-voided 一册（见 scopedStatusVocabulary）。
  // 评价用的实重与尺寸出自实测还是申报。MEASUREMENT_SOURCE 不是作业状态：费用册的来源文字在出自实测时用它点出那条称重量方的来源身份。
  'actual-measurement': muted('实测'),
  'declared-measurement': muted('申报'),
  MEASUREMENT_SOURCE: muted('称重量方'),
  // 一次实测指向的作业对象种类（nodeoperations domain MeasurementObjectKind 的封闭两格）：作业实物与集运单元是两种身份。
  // 这两个码在总表里没有别的意思，不开册。
  HANDLING_UNIT: muted('作业实物'),
  CONSOLIDATION_UNIT: muted('集运单元'),
  // 已确认费用上的调整种类（纠错必引新评价，让利必引有效授权）与方向（借项加收、贷项减收）。
  PRICING_CORRECTION: muted('计价纠错'),
  COMMERCIAL_CONCESSION: muted('商业让利'),
  FINAL_OUTCOME_RATE: muted('按包裹结局计收'),
  DEBIT: muted('借项'),
  CREDIT: muted('贷项'),
  // 要记差额调整却停下的两个原因（domain.EvaluationStopCause）：这一户没采用「实测差异自动调整」；差额贷项会把费用连同既有调整让成负数。
  REWEIGH_ADJUSTMENT_NOT_ADOPTED: warn('实测差异自动调整未采用'),
  REWEIGH_ADJUSTMENT_EXCEEDS_CHARGE: bad('差额贷项越过费用'),
};

/**
 * 分册覆盖：同一个码在这几本册里意思与总表不同。册名是页面自己起的呈现分组名，不是限界上下文名——
 * 一本册里的码只在那本册里这么读。
 */
export const scopedStatusVocabulary: Record<string, Record<string, StatusEntry>> = {
  // 作业设备册：REGISTERED 是在用、不是等生效（设备没有生效时点）。
  'work-device': { REGISTERED: good('在用'), DEACTIVATED: muted('已停用') },
  // 价格评价：PENDING 等的是下游判断，FAILED 是评价没形成。
  'pricing-evaluation': { PENDING: warn('待判断'), FAILED: bad('未形成') },
  // 一次追偿通知或索赔走到哪（domain.RecoveryMilestone 封闭集）：送的是给责任方的函，不是派送包裹。
  'claim-recovery': {
    SUBMITTED: info('已发出'),
    DELIVERED: good('已送达'),
    ACKNOWLEDGED: good('对方确认收到'),
    SUBMISSION_FAILED: bad('没发出去'),
    DELIVERY_FAILED: bad('没送到'),
  },
  // 一项追偿走到哪一步（domain.RecoveryStage 封闭集）。等我方动手的琥珀，等对方的蓝。
  'recovery-stage': {
    AMOUNT_PENDING: warn('待定应追偿金额'),
    TO_CLAIM: warn('待提出'),
    AWAITING_ANSWER: info('等对方答复'),
    MATERIALS_WANTED: warn('要补材料'),
    AWAITING_PAYMENT: warn('待收款'),
    RECOVERED: good('已收齐'),
    REFUSED: bad('对方拒赔'),
    ENDED: muted('已结束'),
  },
  // 对方怎么答的（domain.RecoveryAnswer 封闭集）。
  'recovery-answer': {
    MORE_INFORMATION: warn('要我们补材料'),
    UNDER_REVIEW: info('还在审'),
    ACCEPTED: good('全部认可'),
    PARTIALLY_ACCEPTED: good('部分认可'),
    REJECTED: bad('拒赔'),
  },
  // 权威运输交接结果：REFUSED 是收货方拒收这一票实物。
  handover: { REFUSED: bad('已拒收') },
  // 关务关闭义务：HANDED_OVER 是义务交由他方承接，CONCLUDED 是义务终结。
  'customs-obligation': { HANDED_OVER: good('已承接'), CONCLUDED: muted('已终结') },
  // 技术回执层：ACKNOWLEDGED / FAILED 说的是报文有没有送达，不是业务受理。
  'customs-receipt': { ACKNOWLEDGED: good('技术成功'), FAILED: bad('技术失败') },
  // 提交版本上此刻的实测与申报时记下的那一条是否还是同一条。UNDETERMINED 在总表是「未能判定」，这里说的是哪一条实测。
  'member-measurement': {
    SAME: good('与申报时相同'),
    CHANGED: warn('与申报时不同'),
    NONE_NOW: warn('申报时的实测已作废'),
    UNDETERMINED: warn('定不下用哪一条'),
    UNAVAILABLE: bad('此刻读不到'),
  },
  // 集运单元阶段：OPEN 是还能往里装。
  consolidation: { OPEN: info('开放装入') },
  // 称重量方册的「是否作废」（册读口 ports.ActualMeasurementPages 的 voided 筛选维，布尔）：false 是没有作废指过来，true 是已有作废指过来。
  // 作废不改测量行、只在册上另有留痕，两格都是说明，不着警色；「已作废」与对账单上的同词同取中性。
  'measurement-voided': { false: muted('仍有效'), true: muted('已作废') },
  // 税费覆盖：PARTIAL 是部分覆盖，不是部分放行。
  'duty-coverage': { PARTIAL: warn('部分覆盖') },
  // 对账单异议的裁定：ACCEPTED 是异议被接受（客户说得对），不是运单受理。
  dispute: { ACCEPTED: good('接受'), REJECTED: bad('拒绝') },
  // 供应商账单一段金额的审核结果（ADR-0357）：是给出的那一种结果，不是一份单据的状态——REJECTED 说「拒绝」这一段，不说「已拒绝」。
  'supplier-bill-audit': { PASSED: good('通过'), DISPUTED: warn('争议'), REJECTED: bad('拒绝') },
  // 资金核到的目标种类：PAYABLE 是供应商审核应付这一本，不是收付方向。
  'funds-target': { PAYABLE: muted('供应商审核应付') },
  // 基础数据目录里的封闭词（ADR-0335）：大洲与计量单位类别。COUNT、VOLUME 这类通用词只在这两本册里取这个意思，不进总表。
  'country-standing': { NOT_CONFIGURED: muted('未启用'), PENDING_ENABLE: info('待启用'), PENDING_DISABLE: info('待停用') },
  'refdata-region': {
    ASIA: muted('亚洲'),
    EUROPE: muted('欧洲'),
    AFRICA: muted('非洲'),
    NORTH_AMERICA: muted('北美洲'),
    SOUTH_AMERICA: muted('南美洲'),
    OCEANIA: muted('大洋洲'),
    ANTARCTICA: muted('南极洲'),
  },
  // 省州这一级在各国的叫法（refdata 包的 SubdivisionKind）：只给「省州」那一格换个更准的标签。
  'refdata-subdivision-kind': {
    AREA: muted('地区'),
    COUNTY: muted('郡'),
    DEPARTMENT: muted('省'),
    DISTRICT: muted('区'),
    DO_SI: muted('道 / 市'),
    EMIRATE: muted('酋长国'),
    ISLAND: muted('岛'),
    OBLAST: muted('州'),
    PARISH: muted('堂区'),
    PREFECTURE: muted('都道府县'),
    PROVINCE: muted('省'),
    STATE: muted('州'),
  },
  // 计价费用代码（parcel-pricing 的「计价费用代码」）：开放词表，码由租户在「账务 › 费用代码」页登记、名称由租户起；这里只是
  // 目录读不回时的参考名称，由行业参考费用代码库生成，不在这里另写一份。参考库之外的码如实露码并告警。
  'charge-code': Object.fromEntries(Object.entries(referenceChargeCodeNames()).map(([code, name]) => [code, muted(name)])),
  'refdata-unit-category': {
    WEIGHT: muted('重量'),
    LENGTH: muted('长度'),
    VOLUME: muted('体积'),
    COUNT: muted('件数'),
  },
  // 接受前财务控制的结果:HELD 是占用已成立,不是查验。
  'financial-control': { HELD: good('已占用'), RESTRICTED: warn('受限'), NOT_APPLICABLE: muted('不适用'), CREDIT_EXPOSED: warn('信用敞口') },
  // 接受判断任务停在哪一步等谁(ResumePath):词说「等谁」,不说分诊结论。
  'resume-path': {
    MANUAL_REVIEW: warn('等人工复核'),
    AUTHORIZED_DISPOSITION: warn('等授权处置'),
    CUSTOMER_SUPPLEMENT: warn('等客户补充'),
    INTERNAL_RETRY: info('系统重试中'),
    OPERATOR_REGISTRATION: warn('等运营登记'),
  },
  // —— 异常与索赔区 · visibility-exception ——
  // 异常信号类型与可信度是租户登记的开放引用（分诊规则册里的键）：这里是随产品发布的参考译法，演示租户的码先译好，
  // 别的租户的新码如实露码并告警，同 charge-code 一册的做法。
  'exception-signal': {
    DELIVERY_FAILED: bad('派送失败'),
    CUSTOMS_HOLD: warn('海关查验'),
    ETA_GAP: warn('轨迹超时未更新'),
    SOURCE_FACT_CONFLICT: warn('各方信息不一致'),
    DEPARTURE_GATE_BLOCKED: bad('放行检查拦下出发'),
  },
  'signal-confidence': {
    CARRIER_CONFIRMED: muted('承运商已确认'),
    SOURCE_CONFIRMED: muted('来源已确认'),
    MONITOR_DERIVED: muted('系统监测推算'),
    HEURISTIC: muted('系统推测'),
  },
  // 案件关闭结论：受控归并以 MERGED 关闭（并入主案件继续处理），其余结论是开放引用。
  'case-conclusion': { MERGED: muted('已并入其他案件') },
  // 处置请求的接收方判断：ACCEPTED 是对方接下了这项处置，不是运单受理。
  'disposition-judgment': { ACCEPTED: good('已接受') },
  // 客户异常通知的过程节点（封闭六值）：DELIVERED 是通知送达客户，不是包裹签收；FAILED 是这一次没送到。
  'customer-notification': {
    GENERATED: warn('待发送'),
    DELIVERED: good('已送达'),
    FAILED: bad('送达失败'),
    CUSTOMER_CONFIRMED: good('客户已确认'),
  },
  // 索赔类型是合同责任范围里登记的开放引用；参考译法同上。
  'claim-kind': {
    LOSS: muted('丢失'),
    DAMAGE: muted('破损'),
    DELAY: muted('延误'),
  },
  // 索赔走到哪一步（domain.ClaimStage 封闭集）。等我方动手的几步琥珀，等客户的蓝；已有结论的一步在行上改显结论本身。
  'claim-stage': {
    AWAITING_SCREEN: warn('待核资格'),
    AWAITING_SUPPLEMENT: info('等客户补材料'),
    SUPPLEMENT_OVERDUE: warn('补充期限已过'),
    AWAITING_CONCLUSION: warn('待认定责任'),
    AWAITING_COMPENSATION: warn('待核定赔付'),
    CONCLUDED: muted('已有结论'),
    INELIGIBLE: muted('不予受理'),
    WITHDRAWN: muted('已撤回'),
  },
  // 一次赔付核定走到哪（settlement-accounting 的 CompensationProgress 封闭集）。
  'compensation-progress': {
    AWAITING_PAYMENT: warn('待付款'),
    PARTLY_PAID: warn('付了一部分'),
    AWAITING_STATEMENT: info('待进对账单'),
    ON_STATEMENT: good('已进对账单'),
    PAID: good('已付清'),
    NOTHING_TO_GIVE: muted('没有要给的'),
    SUPERSEDED: muted('已被改定替代'),
  },
  // 资格审核里一件事核出什么（domain.ClaimCheckOutcome 封闭集）。
  'claim-check': {
    PASSED: good('通过'),
    DENIED: bad('不通过'),
    SHORT_OF_MATERIALS: warn('缺材料'),
    UNDECIDED: warn('要人判断'),
    REFUSED: bad('不能受理'),
  },
  // 放行检查答复的依据种类（customs-compliance 的 AdmissionCause 封闭集），只在放行记录「逐项检查」一格里作说明用，故一律中性色；
  // 是哪一格答复由旁边的结论胶囊说，这里不再着色。
  'admission-cause': {
    GATE_NOT_APPLICABLE: muted('这一步不用检查'),
    OUTSIDE_CUSTOMS_BOOKS: muted('不在关务范围内'),
    OUTSIDE_CASE_JURISDICTION: muted('这一步不在这张清关单的辖区里'),
    RELEASED_IN_FULL: muted('海关已全部放行'),
    CUSTOMS_SCOPE_UNRESOLVED: muted('申报范围未定'),
    DECLARATION_UNIT_NOT_FORMED: muted('报关批次未形成'),
    DUTY_VERIFICATION_ABSENT: muted('税费未核对'),
    DUTY_VERIFICATION_PENDING: muted('税费核对中'),
    RELEASE_PARTIAL_ONLY: muted('海关只部分放行'),
    RELEASE_CONDITIONAL_ONLY: muted('海关附条件放行'),
    GATE_RELEASE_DISCREPANCY: muted('检查结果与海关放行对不上'),
    INTERNAL_RESTRICTION_UNCONFIRMED: muted('内部限制待确认'),
    INTERNAL_RESTRICTION_CONFLICTING: muted('内部限制有冲突'),
    IMPORT_CASE_NOT_ESTABLISHED: muted('货已到进口国，进口清关单还没立'),
    NODE_ZONE_NOT_REGISTERED: muted('网点所属关区未登记'),
    GATE_CATALOG_NOT_REGISTERED: muted('放行检查项目未登记'),
    DUTY_PAYMENT_RULE_NOT_REGISTERED: muted('税费付款规则未登记'),
    DUTY_PAYMENT_FINDING_BESIDE_RULE: muted('税费付款结论与规则不符'),
    WEIGHT_DISCREPANCY_RULE_NOT_REGISTERED: muted('毛重差异规则未登记'),
    WEIGHT_DISCREPANCY_FINDING_BESIDE_RULE: muted('毛重差异结论与规则不符'),
    DECLARATION_SUBMISSION_ABSENT: muted('提交版本未形成'),
    MEMBER_MEASUREMENT_ABSENT: muted('成员还没有实测毛重'),
    MEMBER_MEASUREMENT_UNDETERMINED: muted('成员实测定不下来'),
    RESTRICTION_IN_FORCE: muted('监管限制生效中'),
    INTERNAL_RESTRICTION_IN_FORCE: muted('内部限制生效中'),
    GATE_UNMET: muted('检查项目未满足'),
    GATE_PARTIALLY_MET: muted('检查项目部分满足'),
    GATE_CONFLICTING: muted('检查项目有冲突'),
    RELEASE_NOT_RECEIVED: muted('还没收到海关放行'),
  },
  // 单据编号规则的来源（ADR-0355 决定五）：产品默认是随产品发布的内置格式，不是「没配置」，所以不用琥珀；本公司登过
  // 自己的格式是蓝，提示这一类与产品默认不同。
  'document-numbering-source': { PRODUCT_DEFAULT: muted('产品默认'), TENANT_RULE: info('本公司规则') },
  // 准入要求的事实类型（试点治理页「现状」）：作业事实、外部回传与仓配货主写入三族的词，全局表里没有的在这里补。作业事实
  // 取仓配作业录入页的叫法，两处读到的是同一个词；运营决定与客户命令两族的码全局表里已有，不在这里重复。
  'admission-requirement': {
    RECEIPT_CONFIRMATION: muted('收货确认'),
    WAREHOUSE_MEASUREMENT: muted('仓测尺寸重量'),
    UNCLAIMED_ARRIVAL: muted('待认领到货登记'),
    INTERNAL_MOVE: muted('上架 / 移库 / 补货'),
    FORM_CONVERSION: muted('形态转换'),
    CONDITION_CONVERSION: muted('状态转换'),
    SHORTAGE: muted('短少观察登记'),
    PROCESSING_EXECUTION: muted('加工 / 拆分执行'),
    RELABEL_EXECUTION: muted('商品换标执行'),
    UNBOXING: muted('整箱开箱'),
    COUNT_ENTRY: muted('盘点清点录入'),
    PICK: muted('拣货确认'),
    OUTBOUND_CHECK: muted('出库复核'),
    PACK: muted('打包称重'),
    OUTBOUND_CONFIRMATION: muted('出库确认'),
    PICKUP_HANDOVER: muted('自提交付'),
    RETURN_RECEIPT: muted('退货到仓入库'),
    CARRIER_TRACKING: muted('承运商轨迹回传'),
    CARRIER_FIRST_EFFECTIVE_PICKUP_EVIDENCE: muted('承运商首次有效收寄证据'),
    GOODS_MAINTENANCE: muted('商品资料维护'),
    INBOUND_PRE_ADVICE_SUBMISSION: muted('入库预报提交'),
    INBOUND_PRE_ADVICE_ARRIVAL_NOTICE: muted('入库预报到货通知'),
    INBOUND_PRE_ADVICE_WITHDRAWAL: muted('入库预报撤回'),
    RECEIPT_DISCREPANCY_CONCLUSION: muted('收货差异结论'),
    PROCESSING_INSTRUCTION_SUBMISSION: muted('加工指令提交'),
    PROCESSING_INSTRUCTION_WITHDRAWAL: muted('加工指令撤回'),
    RELABEL_INSTRUCTION_SUBMISSION: muted('换标指令提交'),
    RELABEL_INSTRUCTION_WITHDRAWAL: muted('换标指令撤回'),
    OUTBOUND_REQUEST_SUBMISSION: muted('出库申请提交'),
    OUTBOUND_CANCELLATION: muted('出库取消'),
    RETURN_PRE_ADVICE_SUBMISSION: muted('退货预报提交'),
    RETURN_DISPOSITION: muted('退货处置'),
  },
};

type UnknownCodeHandler = (code: string) => void;

let warnUnknown: UnknownCodeHandler | null = null;
const warned = new Set<string>();

/**
 * 装配点注入「查不到的码」的告警去处（开发模式给 console.warn，生产不注入）；传 null 关掉。每个码只告警一次——
 * 同一个码在一张表里出现几十次，警几十遍只会把真正的新码淹掉。
 */
export function configureVocabularyWarnings(handler: UnknownCodeHandler | null): void {
  warnUnknown = handler;
  warned.clear();
}

/**
 * 一册里全部码的「码 → 词」表，给只要词、不要色调的消费者用（筛选胶囊按读口词表的键出词）。键序即词典里的登记序；
 * 册名写错是编码错误而不是租户新码，所以抛出来，不像查不到的码那样原样露码。
 */
export function scopeLabels(scope: string): Readonly<Record<string, string>> {
  const table = scopedStatusVocabulary[scope];
  if (table === undefined) throw new Error(`用语词典没有「${scope}」这一册`);
  const labels: Record<string, string> = {};
  for (const [code, entry] of Object.entries(table)) labels[code] = entry.label;
  return labels;
}

/** 码的界面词与色调；查不到的码原样作词、色调中性，并按文件头说的告警一次。 */
export function statusEntryFor(code: string, scope?: string): StatusEntry {
  const scoped = scope !== undefined ? scopedStatusVocabulary[scope]?.[code] : undefined;
  const entry = scoped ?? statusVocabulary[code];
  if (entry !== undefined) return entry;
  if (warnUnknown !== null && !warned.has(code)) {
    warned.add(code);
    warnUnknown(code);
  }
  return { label: code, tone: 'muted' };
}

export function labelFor(code: string, scope?: string): string {
  return statusEntryFor(code, scope).label;
}

/**
 * 计价费用代码的界面词：租户在「费用代码」目录上起的名称优先，没起名落参考译法。目录里有、参考译法里没有的码按码本身显示，
 * 不告警——那是租户自己的码；目录与参考译法都查不到的才原样作词并告警一次（与状态码同一机制）。
 */
export function chargeCodeLabel(code: string): string {
  const entry = catalogueEntry(code);
  if (entry?.name) return entry.name;
  if (entry && scopedStatusVocabulary['charge-code']?.[code] === undefined) return code;
  return labelFor(code, 'charge-code');
}

/** 认得的名称：目录上起的名称，否则参考译法；都没有答 undefined，不告警。价卡上写进规则说明那一格用它。 */
export function knownChargeCodeName(code: string): string | undefined {
  return catalogueEntry(code)?.name || scopedStatusVocabulary['charge-code']?.[code]?.label;
}

/** 名称连码，选单与配置页里人要对得上码时用，例如「基础运费（BASE_FREIGHT）」。名称就是码本身时只示码。 */
export function chargeCodeWithCode(code: string): string {
  const label = chargeCodeLabel(code);
  return label === code ? code : `${label}（${code}）`;
}

export function toneFor(code: string, scope?: string): StatusTone {
  return statusEntryFor(code, scope).tone;
}

/**
 * 按界面词反查色调，给只拿得到词、拿不到码的格用（行模型为了能在 node:test 里跑只交字符串）。同一个词被几个码共用时
 * 它们的色调一致——这是词典自己守的约定（status.test.ts 钉着），所以取第一个命中的就够。查不到答中性。
 */
export function toneForLabel(label: string): StatusTone {
  for (const entry of Object.values(statusVocabulary)) {
    if (entry.label === label) return entry.tone;
  }
  for (const scoped of Object.values(scopedStatusVocabulary)) {
    for (const entry of Object.values(scoped)) {
      if (entry.label === label) return entry.tone;
    }
  }
  return 'muted';
}

/** 总表收录的全部码，给测试与工具数覆盖面用。 */
export const knownStatusCodes: readonly string[] = Object.keys(statusVocabulary);
