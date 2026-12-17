import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 手工登记称重量方（node-operations「实际测量」）：网点没有联网的秤时，操作员照称量单把一次称重量方录进来，与设备上报同走
 * 一个登记用例、答同一套结果。对象可以是作业实物，也可以是集运单元——袋子按一件计价时，供应商成本就照这里登的袋子重量方算。
 * 格名就是载荷的键；录入人由系统按登录身份记下，不在表单上。不替租户填任何取值：网点、对象、单位都照单据写。
 */

export const manualMeasurementEndpoint = '/node-operations/manual-measurements';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const decimal = (path: string, label: string, hint: string): GuidedFieldSpec => ({ path, label, kind: 'decimal', required: true, hint });

export const manualMeasurementForm: GuidedFormDefinition = {
  fields: [
    text('sourceId', '登记标识', { autoIdPrefix: 'MANUAL-MEAS', hint: '每开一次表单起一个；网络断了重录同一笔要用同一个；复测是另起一个' }),
    text('node', '网点', { hint: '称量的网点编码，在「网络与网点」页' }),
    {
      path: 'objectKind',
      label: '称的是',
      kind: 'select',
      required: true,
      options: [
        { value: 'HANDLING_UNIT', label: '作业实物（一件货）' },
        { value: 'CONSOLIDATION_UNIT', label: '集运单元（袋子、托盘）' },
      ],
    },
    text('objectId', '对象标识', { hint: '作业实物写网点贴的内部标签；集运单元写单元编号（「集运单元」区可查）' }),
    text('location', '称量位置', { hint: '现场的台位或区域，照写' }),
    text('basis', '作业依据', { hint: '这次称量依据的作业：收寄、封袋或交接的单号' }),
    text('performedBy', '执行方', { hint: '谁称的：操作员或秤的标识' }),
    text('evidenceRef', '称量证据', { hint: '磅单、称量单或照片的编号' }),
    {
      path: 'occurredAt',
      label: '称量时间',
      kind: 'datetime',
      required: true,
      hint: '照称量单上的时间写全秒与时区；北京时间写 +08:00。不能晚于此刻',
    },
    decimal('weightValue', '毛重', '照称量单写，正数，例如 12.40'),
    text('weightUnit', '重量单位', { placeholder: 'KG', hint: '照「参考数据」页计量单位目录写：KG、G、LB……' }),
    decimal('length', '长', '正数'),
    decimal('width', '宽', '正数'),
    decimal('height', '高', '正数'),
    text('dimensionUnit', '长度单位', { placeholder: 'CM', hint: '三边共用一个，照计量单位目录写：CM、MM、IN……' }),
    text('originalDocument', '所凭原件', { hint: '照着录的那张称量单的编号或存档引用' }),
  ],
};

/** 测量登记口的答案代数（应用层 RecordActualMeasurementOutcome 原名），与作业端同一套。 */
export const manualMeasurementOutcomeLabels: Record<string, string> = {
  MEASUREMENT_RECORDED: '称重量方已记下；按它计价的费用会照新的重量重算',
  EXISTING_RESULT: '这一笔先前已经登过（交回的是既有那一笔，没有覆盖）',
  SOURCE_CONFLICT: '这个登记标识已经用过、内容不同；换一个登记标识再录',
  NOT_ACCEPTED: '没有记下：数字要是正数、单位要在计量单位目录上、称量时间不能晚于此刻；改好后再录',
};

export function manualMeasurementProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对登记标识、网点、对象、毛重与长宽高及两个单位、所凭原件是否都填了，称量时间是否写全秒与时区。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「录入称重量方」的授予；请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后用同一个登记标识原样再录一次，仍不行请联系系统管理员。`;
}

export const manualMeasurementInvalidationEndpoint = '/node-operations/manual-measurement-invalidations';

/**
 * 手工作废一笔称重量方：录错了（时间、对象、数字）就作废那一笔、再登一笔对的，册上两笔都留着。作废不带数字，只指回被作废那一笔的
 * 来源标识；从列表右栏打开时这一格已带入。作废与登记是同一种运营决定（「录入称重量方」），同样留录入人与所凭原件。
 */
export const manualMeasurementInvalidationForm: GuidedFormDefinition = {
  fields: [
    text('sourceId', '作废登记标识', { autoIdPrefix: 'MANUAL-VOID', hint: '每开一次表单起一个；网络断了重录同一笔要用同一个' }),
    text('targetSourceId', '作废哪一笔', { hint: '被作废那一笔称重量方的来源标识；从列表右栏打开时已带入' }),
    text('reason', '作废理由', { hint: '照实写，例如：称量时间录错、秤未校准、称错了件' }),
    text('performedBy', '执行方', { hint: '谁决定作废的' }),
    text('evidenceRef', '作废依据', { hint: '更正单或复核记录的编号' }),
    {
      path: 'occurredAt',
      label: '作废时间',
      kind: 'datetime',
      required: true,
      hint: '照更正单上的时间写全秒与时区；北京时间写 +08:00。不能晚于此刻',
    },
    text('originalDocument', '所凭原件', { hint: '照着办的那张更正单的编号或存档引用' }),
  ],
};

/** 作废口的答案代数（应用层 InvalidateActualMeasurementOutcome 原名）。 */
export const manualMeasurementInvalidationOutcomeLabels: Record<string, string> = {
  INVALIDATION_RECORDED: '已作废；按它计价的费用会照仍有效的那一笔重算，一笔都不剩就停在「还没称重量方」，要再登一笔对的',
  EXISTING_RESULT: '这一笔作废先前已经登过（交回的是既有那一笔，没有覆盖）',
  SOURCE_CONFLICT: '这个作废登记标识已经用过、内容不同；换一个再录',
  NOT_ACCEPTED: '没有记下：各格都要填，作废时间要写全秒与时区、不能晚于此刻；改好后再录',
  TARGET_MISSING: '册上没有这个来源标识的称重量方；核对「作废哪一笔」',
  ALREADY_VOID: '这一笔已经作废过了，不重复作废',
  TARGET_AT_ANOTHER_NODE: '这一笔登在别的网点上，这个来路不能作废它',
};

export function manualMeasurementInvalidationProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对作废登记标识、作废哪一笔、理由、执行方、依据与所凭原件是否都填了，作废时间是否写全秒与时区。';
  }
  return manualMeasurementProblemNote(code);
}

export const manualMeasurementInvalidationTarget: RegistrationTarget = {
  id: 'manual-measurement-invalidation',
  label: '作废这一笔称重量方',
  title: '照更正单手工作废一笔称重量方',
  endpoint: `POST ${manualMeasurementInvalidationEndpoint}`,
  form: manualMeasurementInvalidationForm,
  snapshotHint:
    '请填 sourceId（作废登记标识）、targetSourceId（被作废那一笔的来源标识）、reason、performedBy、evidenceRef、' +
    'occurredAt（RFC 3339，不晚于此刻）、originalDocument（所凭原件，必填）。录入人由系统按登录身份记下；需要持有「录入称重量方」的授予。',
  submit: (snapshot) =>
    postMasterData<RegistrationResponseBody>(manualMeasurementInvalidationEndpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>,
  outcomeLabels: manualMeasurementInvalidationOutcomeLabels,
};

export const manualMeasurementTarget: RegistrationTarget = {
  id: 'manual-measurement',
  label: '手工登记称重量方',
  title: '照称量单手工登记一次称重量方',
  endpoint: `POST ${manualMeasurementEndpoint}`,
  form: manualMeasurementForm,
  snapshotHint:
    '请填 sourceId（登记标识）、node（网点编码）、objectKind（HANDLING_UNIT 作业实物 / CONSOLIDATION_UNIT 集运单元）、objectId、location、basis、' +
    'performedBy、evidenceRef、occurredAt（RFC 3339，不晚于此刻）、weightValue 与 weightUnit、length / width / height 与 dimensionUnit、' +
    'originalDocument（所凭原件，必填）。录入人由系统按登录身份记下；需要持有「录入称重量方」的授予。',
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(manualMeasurementEndpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>,
  outcomeLabels: manualMeasurementOutcomeLabels,
};
