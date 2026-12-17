import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 手工登记收寄（node-operations「手工登记收寄」）：网点没有作业终端时，操作员照现场的收货单据把一次送站录进来，与设备上报同走
 * 一个收寄用例、答同一套结果。格名就是载荷的键；接收观察的三种搭配照受理门写，表单先拦一遍。录入人由系统按登录身份记下，
 * 不在表单上。不替租户填任何取值：网点、交货人、号码都照单据写。
 */

export const manualReceptionEndpoint = '/node-operations/manual-receptions';

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

export const manualReceptionForm: GuidedFormDefinition = {
  fields: [
    text('sourceId', '登记标识', { autoIdPrefix: 'MANUAL-RCV', hint: '每开一次表单起一个；网络断了重录同一笔要用同一个' }),
    text('node', '网点', { hint: '收货的网点编码，在「网络与网点」页' }),
    text('handlingUnit', '作业实物标签', { autoIdPrefix: 'HU', hint: '网点给这件货贴的内部标签；同一件货再登要用同一个' }),
    text('mark', '货物上的号码', {
      required: false,
      hint: '照货上看到的写：客户件号、跟踪号（渠道面单上的号）或平台箱标号，空白也原样留。不要填运单号：一张运单可以有几件包裹，认不出是哪一件',
    }),
    text('deliveredBy', '交货人', { hint: '谁把货交到网点：客户、司机或代送方的标识' }),
    {
      path: 'claim',
      label: '这一次是',
      kind: 'select',
      required: true,
      options: [
        { value: 'RECEIVED', label: '接收（点验签收了）' },
        { value: 'REFUSED', label: '拒收' },
        { value: 'SCAN_ONLY', label: '只扫了号，还没点验' },
      ],
    },
    text('evidenceRef', '接收证据', { required: false, hint: '接收时必填：签收单、点验记录的编号；拒收与只扫号不填' }),
    text('refusalReason', '拒收原因', { required: false, hint: '拒收时必填' }),
    {
      path: 'occurredAt',
      label: '收货时间',
      kind: 'datetime',
      required: true,
      hint: '照单据上的时间写全秒与时区；北京时间写 +08:00。不能晚于此刻',
    },
    {
      path: 'deliveryScopeBasis.kind',
      label: '出示的依据',
      kind: 'select',
      options: [
        { value: 'DELIVERY_PRE_ADVICE', label: '送站预报' },
        { value: 'DELIVERY_HANDOVER_NOTE', label: '送站交接单' },
      ],
      hint: '交货人出示了送站预报或交接单就选，与下一格成对；按客户件号认货要有它',
    },
    text('deliveryScopeBasis.id', '依据的编号', { required: false }),
    text('originalDocument', '所凭原件', { hint: '照着录的那张收货单据的编号或存档引用' }),
  ],
  validate: (_values, payload) => {
    const claim = payload.claim;
    const has = (key: string) => typeof payload[key] === 'string' && (payload[key] as string) !== '';
    if (claim === 'RECEIVED' && (!has('mark') || !has('evidenceRef') || has('refusalReason'))) {
      return '接收要填货物上的号码与接收证据，不填拒收原因';
    }
    if (claim === 'REFUSED' && (!has('refusalReason') || has('evidenceRef'))) return '拒收要填拒收原因，不填接收证据';
    if (claim === 'SCAN_ONLY' && (!has('mark') || has('evidenceRef') || has('refusalReason'))) {
      return '只扫号要填货物上的号码，接收证据与拒收原因都不填';
    }
    const basis = payload.deliveryScopeBasis as { kind?: string; id?: string } | undefined;
    if (basis && Boolean(basis.kind) !== Boolean(basis.id)) return '出示的依据与它的编号要一起填，或都不填';
    return null;
  },
};

/** 收寄口的答案代数（应用层 ReceptionOutcome 原名），与作业端同一套。 */
export const manualReceptionOutcomeLabels: Record<string, string> = {
  INTAKE_FORMED: '收寄成立：网点已接管这件货，并认出了是哪件包裹',
  PENDING_IDENTIFICATION: '网点已接管这件货，但还认不出是哪件包裹；到「待识别货物」签重核或处置',
  INTAKE_NOT_FORMED: '拒收已记下，网点没有接管这件货',
  RECEPTION_UNDECIDED: '只记下了扫号，网点还没接管；点验之后另起一笔登记接收',
  EXISTING_RESULT: '这一笔先前已经登过（交回的是既有那一笔，没有覆盖），或这件货已在这个网点收过',
  SOURCE_CONFLICT: '这个登记标识已经用过、内容不同；换一个登记标识再录',
};

export function manualReceptionProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对网点、作业实物标签、交货人、所凭原件是否填了，接收、拒收、只扫号三种各要的格是否对，时间是否写全秒与时区、是否晚于此刻（照单补录的收货时间不能在将来）。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「手工登记收寄」的授予；请管理员在「操作者与授予」里授。';
  if (code === 'OUTSIDE_ADMISSION_SCOPE') return '公司还没有放行这件事，什么都没有保存。请管理员在「试点治理」里放行后再办。';
  return `这次提交没有成功（错误码 ${code}）；稍后用同一个登记标识原样再录一次，仍不行请联系系统管理员。`;
}

export const manualReceptionTarget: RegistrationTarget = {
  id: 'manual-reception',
  label: '手工登记收寄',
  title: '照收货单据手工登记一次送站',
  endpoint: `POST ${manualReceptionEndpoint}`,
  form: manualReceptionForm,
  snapshotHint:
    '请填 sourceId（登记标识）、node（网点编码）、handlingUnit（作业实物标签）、deliveredBy（交货人）、claim（RECEIVED 接收 / REFUSED 拒收 / SCAN_ONLY 只扫号）、' +
    'occurredAt（RFC 3339）、originalDocument（所凭原件，必填）；接收另填 mark 与 evidenceRef，拒收另填 refusalReason，只扫号另填 mark；' +
    '出示了送站预报或交接单再填 deliveryScopeBasis（kind 与 id）。录入人由系统按登录身份记下；需要持有「手工登记收寄」的授予。',
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(manualReceptionEndpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>,
  outcomeLabels: manualReceptionOutcomeLabels,
};
