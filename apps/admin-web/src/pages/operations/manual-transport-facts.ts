import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { goodsNumberReaders } from './handover-goods';
import { goodsLookupUnavailable, goodsNotRecognised, submitHandoverSheet, type HandoverSheetResponseBody } from './handover-sheet';

/**
 * 运输外包的手工登记（transport-fulfillment「入口」；dox/decisions.md「产品形态」）：没有场外作业设备的租户，货交给承运方、承运方
 * 派送签收，凭的是交接单与签收单。交接、派送结果、有效交付三口各接设备口背后的同一条编排，登错的签收另有撤销一口，录入人由系统按登录身份记下、所凭原件
 * 必填；交接一张单登一次，单上的货逐件进册；建派送任务是原有的运营决定，交付条件没声明、任务没自动形成时由运营照工作范围建。格名就是载荷的键，不替租户填任何取值。
 */

export const manualHandoverEndpoint = '/transport-fulfillment-handover-manual-entries';
export const dispatchTaskEndpoint = '/transport-fulfillment-dispatch-task-registrations';
export const manualDeliveryAttemptEndpoint = '/transport-fulfillment-delivery-attempt-manual-entries';
export const manualDeliveryEndpoint = '/transport-fulfillment-delivery-manual-entries';
export const deliveryRevocationEndpoint = '/transport-fulfillment-delivery-revocations';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const at = (path: string, label: string, hint = '照单据上的时间写全秒与时区；北京时间写 +08:00'): GuidedFieldSpec => ({
  path,
  label,
  kind: 'datetime',
  required: true,
  hint,
});

const original = text('originalDocument', '所凭原件', { hint: '照着录的那张交接单或签收单的编号或存档引用' });

const has = (payload: Record<string, unknown>, key: string) => typeof payload[key] === 'string' && (payload[key] as string) !== '';

export const manualHandoverForm: GuidedFormDefinition = {
  fields: [
    {
      path: 'objects',
      label: '货物',
      kind: 'string-list',
      required: true,
      placeholder: '一行一个号，可以整列粘贴',
      hint: '这张交接单上的货，一次写全。包裹号、运单号（整票货都算）、客户包裹号、面单上的承运单号、集运单元号与箱袋号都认；装在袋里的货写袋就行',
    },
    text('scope', '交接范围', { autoIdPrefix: 'HOS', hint: '这张交接单；单上的货共用这一个' }),
    text('version', '交接版本', { autoIdPrefix: 'HOV', hint: '每开一次表单起一个；网络断了重录同一张单要用同一个' }),
    text('releasedBy', '交出方', { hint: '交货的一方：网点编码，或上一段承运方的参与方标识' }),
    text('receivedBy', '接收方', { hint: '接货的一方：承运方的参与方标识，或下一个网点编码' }),
    {
      path: 'verdict',
      label: '交接结果',
      kind: 'select',
      required: true,
      options: [
        { value: 'HANDED_OVER', label: '已交接（对方签收了）' },
        { value: 'REFUSED', label: '对方拒收' },
        { value: 'PENDING_CONFIRMATION', label: '待确认（单据对不上）' },
      ],
    },
    text('releasingEvidence', '交出凭证', { hint: '交出方签字的交接单编号' }),
    text('receivingEvidence', '接收凭证', { hint: '接收方签收的单据编号；同一张交接单两边都签就写同一个' }),
    text('rule', '交接规则', { hint: '按哪条交接规则判的：承运协议或交接作业规范的引用' }),
    text('basis', '依据', { required: false, hint: '拒收与待确认时必填：原因或缺口' }),
    at('judgedAt', '交接时间'),
    text('segment', '实际履约段', { required: false, autoIdPrefix: 'SEG', hint: '这次交接把货送进哪一段，单上的货都进这一段；空着就不立段，承运方之后派送不了' }),
    text('plannedSegment', '计划履约段', { required: false, hint: '路线规划里这一段的引用，可空' }),
    {
      path: 'segmentServiceAction',
      label: '这一段做什么',
      kind: 'select',
      options: [
        { value: 'LINEHAUL', label: '干线或接驳运输' },
        { value: 'FINAL_DELIVERY', label: '末端派送' },
        { value: 'OFFSITE_PICKUP', label: '上门揽收' },
      ],
      hint: '交给末端派送商时选末端派送：派送任务只在货凭已交接进入派送段时形成',
    },
    text('releasingNode', '交出网点', { required: false, hint: '从网点交出时填网点编码；海关监管下的出口要据它问放行' }),
    text('receivingNode', '接收网点', { required: false }),
    text('onwardNode', '去向网点', { required: false }),
    original,
  ],
  validate: (_values, payload) => {
    if (payload.verdict !== 'HANDED_OVER' && payload.verdict !== undefined && !has(payload, 'basis')) return '拒收与待确认要填依据';
    if (payload.verdict === 'HANDED_OVER' && has(payload, 'basis')) return '已交接不填依据';
    if (has(payload, 'segmentServiceAction') && !has(payload, 'segment')) return '声明了这一段做什么，要一起填实际履约段';
    return null;
  },
};

export const dispatchTaskForm: GuidedFormDefinition = {
  fields: [
    text('task', '任务标识', { autoIdPrefix: 'TASK', hint: '每开一次表单起一个；不能以 DELIVERY-DISPATCH/ 开头（那是系统自动形成的任务）' }),
    {
      path: 'kind',
      label: '任务种类',
      kind: 'select',
      required: true,
      options: [
        { value: 'DELIVERY', label: '末端派送' },
        { value: 'PICKUP', label: '上门揽收' },
      ],
    },
    { path: 'objects', label: '货物', kind: 'string-list', required: true, hint: '这项任务要派的货，一行一件' },
    text('place', '收件地点', { hint: '收件地点引用：运单详情里的收件地点，或照派送单写' }),
    at('windowFrom', '派送窗口起'),
    at('windowTo', '派送窗口止'),
    text('conditions', '交付条件', { hint: '照哪份交付条件派：服务产品或合同上声明的交付条件引用' }),
    at('openedAt', '建任务时间'),
  ],
  validate: (_values, payload) =>
    typeof payload.task === 'string' && payload.task.startsWith('DELIVERY-DISPATCH/') ? '任务标识不能以 DELIVERY-DISPATCH/ 开头' : null,
};

export const manualDeliveryAttemptForm: GuidedFormDefinition = {
  fields: [
    text('task', '派送任务', { hint: '这次派送属于哪项任务：任务标识' }),
    text('attempt', '派送尝试', { autoIdPrefix: 'ATT', hint: '每开一次表单起一个；网络断了重录同一笔要用同一个' }),
    text('executedBy', '派送方', { hint: '谁去派的：末端派送商的参与方标识' }),
    text('place', '派送地点', { hint: '与派送任务的收件地点同一个引用' }),
    at('plannedFrom', '计划窗口起'),
    at('plannedTo', '计划窗口止'),
    at('arrivedAt', '到场时间'),
    text('evidence', '到场凭证', { hint: '派送商给的派送记录或签收单编号' }),
    {
      path: 'objects',
      label: '逐件结果',
      kind: 'rows',
      required: true,
      rowLabel: '货物',
      hint: '这一趟派的每件货各一行',
      rowFields: [
        text('object', '货物'),
        {
          path: 'outcome',
          label: '结果',
          kind: 'select',
          required: true,
          options: [
            { value: 'DELIVERED', label: '妥投' },
            { value: 'NO_ONE_TO_RECEIVE', label: '无人签收' },
            { value: 'WRONG_ADDRESS', label: '地址错误' },
            { value: 'REFUSED', label: '收件人拒收' },
          ],
        },
        text('basis', '原因依据', { required: false, hint: '妥投不填，其余必填' }),
        at('occurredAt', '发生时间'),
      ],
    },
    original,
  ],
};

export const manualDeliveryForm: GuidedFormDefinition = {
  fields: [
    text('attempt', '派送尝试', { hint: '登过妥投的那一次派送尝试' }),
    text('object', '货物'),
    text('method', '交付方式', { hint: '照交付条件允许的方式写，如当面交付收件人' }),
    text('recipient', '签收人', { hint: '签收单上签收的人或代收点的标识' }),
    text('proof', '交付证明', { hint: '签收单、签名照片或验证码记录的引用' }),
    original,
  ],
};

export const deliveryRevocationForm: GuidedFormDefinition = {
  fields: [
    text('object', '货物', { hint: '从上面的签收记录里挑一条，这三格会一起带进来' }),
    text('attempt', '派送尝试'),
    text('version', '签收版本', { hint: '你核对的那一版；之后签收单又更正过，系统会请你重新核对' }),
    at('revokedAt', '撤销时间', '查明货没有交到的时间，写全秒与时区；北京时间写 +08:00'),
    text('reason', '为什么撤销', { hint: '如：收件人否认收到，承运方核实投错' }),
    text('originalDocument', '所凭原件', { hint: '承运方的更正回执、收件人的声明或调查记录的编号' }),
  ],
};

/** 整张单的答复；逐件的话在 handoverSheetWords。 */
export const handoverOutcomeLabels: Record<string, string> = {
  ENTRIES_PROCESSED: '这张交接单处理完了',
  [goodsNotRecognised]: '有的号对不上货，整张单都没有登记；改好再提交',
  [goodsLookupUnavailable]: '没读到货号，什么都没有登记；稍后原样再提交一次',
};

export const dispatchTaskOutcomeLabels: Record<string, string> = {
  DISPATCH_TASK_OPENED: '派送任务已建，可以登记派送结果了',
  DISPATCH_TASK_ALREADY_OPEN: '这项任务先前已经建过（交回的是原任务的工作范围）',
  INPUT_NOT_ACCEPTED: '工作范围不全或不成立（例如窗口止早于窗口起），没有受理',
  DISPATCH_TASK_UNDECIDED: '暂时定不了，稍后用同一个任务标识原样再建一次即可',
};

export const deliveryAttemptOutcomeLabels: Record<string, string> = {
  ATTEMPT_RECORDED: '派送结果已登记；妥投的货接着登记有效交付',
  EXISTING_RESULT: '这一次派送先前已经登过（交回的是既有那一笔）',
  SOURCE_CONFLICT: '这个派送尝试标识已经用过、内容不同；换一个再录',
  DELIVERY_TASK_NOT_OPEN: '找不到这项派送任务，或它已经结束；先建派送任务',
  OBJECT_OUTSIDE_TASK: '有货不在这项派送任务里',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立（例如妥投填了原因依据，或失败没填），没有受理',
  DELIVERY_ATTEMPT_UNDECIDED: '暂时定不了，稍后原样再录一次即可',
};

export const deliveryOutcomeLabels: Record<string, string> = {
  DELIVERY_REGISTERED: '有效交付已登记；这件货的服务到了终局',
  EXISTING_VERSION: '这份交付先前已经登过（交回的是既有那一份）',
  SOURCE_CONFLICT: '这件货在这次派送上已经登过另一份交付；没有覆盖',
  NOT_EFFECTIVE: '这次派送这件货没有妥投，登不出交付',
  DELIVERY_RESULT_PENDING_CONFIRMATION: '这件货的派送结果还待确认，先确认结果再登交付',
  SOURCE_NOT_ACCEPTED: '内容不完整或不成立，或找不到这次派送；没有受理',
  DELIVERY_UNDECIDED: '暂时定不了，稍后原样再录一次即可',
  DELIVERY_IS_REVOKED: '这次派送的签收已经撤销过；重新派送成功的，先登新的派送尝试，再在那一次上登签收',
};

export const deliveryRevocationOutcomeLabels: Record<string, string> = {
  DELIVERY_REVOKED: '签收已撤销；这件货退回未完结，客户看到的签收随之撤下，已确认的费用按计费规则冲回',
  ALREADY_REVOKED: '这份签收先前已经撤销过；没有再记一笔',
  DELIVERY_NOT_FOUND: '找不到这份签收，核对货物与派送尝试',
  DELIVERY_VERSION_MOVED: '你核对之后签收单又更正过；重新挑一次、核对现在这一版再撤',
  REVOCATION_TIME_NOT_ACCEPTED: '撤销时间不对：不能早于签收时间，也不能晚于现在',
  SOURCE_NOT_ACCEPTED: '内容不完整，没有受理；原因与所凭原件都要填',
};

export function manualTransportFactProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对必填的格与所凭原件是否填了、结果是否选了、时间是否写全秒与时区（北京时间写 +08:00）。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有这一项授予：交接、派送结果与交付要「手工登记运输事实」，建派送任务要「派送任务登记」。请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后用同一个标识原样再录一次，仍不行请联系系统管理员。`;
}

/**
 * 有效交付的交付方式从随产品发布的候选里选——服务产品与合同的交付条件引用的是同一份，登成同一个值两头才对得上；条件上写的
 * 是租户自己的说法时改为照着写。候选读不到（`null`）退回原来的手填格。
 */
export function manualDeliveryFormWith(methods: readonly GuidedSelectOption[] | null): GuidedFormDefinition {
  if (methods === null || methods.length === 0) return manualDeliveryForm;
  const written = (values: GuidedFormValues) => values.methodSource === 'OWN';
  return {
    ...manualDeliveryForm,
    fields: manualDeliveryForm.fields.flatMap((field): GuidedFieldSpec[] =>
      field.path === 'method'
        ? [
            {
              path: 'methodSource',
              label: '交付方式怎么填',
              kind: 'select',
              required: true,
              local: true,
              initial: 'LISTED',
              options: [
                { value: 'LISTED', label: '从常用方式里选' },
                { value: 'OWN', label: '照交付条件上自己的写法填' },
              ],
            },
            { ...field, kind: 'select', options: methods, hint: '选服务产品或合同的交付条件允许的那一种', shownWhen: (values) => !written(values) },
            { ...field, shownWhen: written },
          ]
        : [field],
    ),
  };
}

const post = (endpoint: string) => (snapshot: unknown) =>
  postMasterData<RegistrationResponseBody>(endpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>;

const entrant = '录入人由系统按登录身份记下；需要持有「手工登记运输事实」的授予。';

/** 登记签的各口，有效交付那一口带上读回的交付方式候选。 */
export function manualTransportFactTargetsWith(methods: readonly GuidedSelectOption[] | null): RegistrationTarget[] {
  return manualTransportFactTargets.map((target) => (target.id === 'delivery' ? { ...target, form: manualDeliveryFormWith(methods) } : target));
}

export const manualTransportFactTargets: RegistrationTarget[] = [
  {
    id: 'handover',
    label: '交接',
    title: '照交接单登记整张单',
    endpoint: `POST ${manualHandoverEndpoint}`,
    form: manualHandoverForm,
    snapshotHint: `一张交接单登一次：表头填一遍，单上的货一起进同一段。${entrant}`,
    submit: (snapshot) =>
      submitHandoverSheet(snapshot, goodsNumberReaders, (sheet) => postMasterData<HandoverSheetResponseBody>(manualHandoverEndpoint, sheet)),
    outcomeLabels: handoverOutcomeLabels,
  },
  {
    id: 'dispatch-task',
    label: '派送任务',
    title: '建一项派送任务',
    endpoint: `POST ${dispatchTaskEndpoint}`,
    form: dispatchTaskForm,
    snapshotHint: '交付条件没声明、派送任务没自动形成时，照工作范围建。需要持有「派送任务登记」的授予。',
    submit: post(dispatchTaskEndpoint),
    outcomeLabels: dispatchTaskOutcomeLabels,
  },
  {
    id: 'delivery-attempt',
    label: '派送结果',
    title: '照签收单登记一次派送的逐件结果',
    endpoint: `POST ${manualDeliveryAttemptEndpoint}`,
    form: manualDeliveryAttemptForm,
    snapshotHint: `与作业设备报派送尝试同一份内容，另加 originalDocument（所凭原件，必填）。${entrant}`,
    submit: post(manualDeliveryAttemptEndpoint),
    outcomeLabels: deliveryAttemptOutcomeLabels,
  },
  {
    id: 'delivery',
    label: '有效交付',
    title: '照签收单登记有效交付',
    endpoint: `POST ${manualDeliveryEndpoint}`,
    form: manualDeliveryForm,
    snapshotHint: `与作业设备报交付同一份内容，另加 originalDocument（所凭原件，必填）。${entrant}`,
    submit: post(manualDeliveryEndpoint),
    outcomeLabels: deliveryOutcomeLabels,
  },
  {
    id: 'delivery-revocation',
    label: '撤销签收',
    title: '撤销一份登错的签收',
    endpoint: `POST ${deliveryRevocationEndpoint}`,
    form: deliveryRevocationForm,
    snapshotHint: `登成妥投、货其实没交到时用。撤销不能反悔；货重新派送成功，登新的派送尝试与签收。${entrant}`,
    submit: post(deliveryRevocationEndpoint),
    outcomeLabels: deliveryRevocationOutcomeLabels,
  },
];
