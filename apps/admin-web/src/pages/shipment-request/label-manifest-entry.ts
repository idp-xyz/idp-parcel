import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 渠道交接清单的经办入口：交货前把一批买到的面单汇成一张清单交给渠道（USPS 叫 SCAN form）。两条路进同一张清单：
 * 渠道账号登了渠道端点的，「发往渠道」由连接器向渠道要清单；没有连接器的，在渠道门户出了清单之后照回执录入结果。
 * 清单受理之后不会自动形成承运商收寄：承运方扫了清单，仍要凭清单号走收寄判断。
 */

export const labelManifestEndpoints = {
  establishment: '/label-manifests/establishments',
  dispatch: '/label-manifests/channel-dispatches',
  result: '/label-manifests/channel-results',
} as const;

/** 建立与录入结果两口的答案代数（应用层 LabelManifestOutcome 原名）。 */
export const labelManifestOutcomeLabels: Record<string, string> = {
  APPLIED: '这一步已记下',
  ALREADY_APPLIED: '这张清单先前已经记过这一步（交回的是既有那一张，没有覆盖）',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立，没有受理；原因在答复的 refusal 里（例如面单不属于这个渠道账号、还没买到、已作废或被替代、已经列在另一张清单上）',
  MANIFEST_NOT_FOUND: '没有这张清单',
  STATE_NOT_ADMITTED: '这张清单此刻不在允许这一步的状态上',
  WRITE_CONFLICT: '别人刚改过这张清单，请重读之后再录一次',
};

/** 发往渠道口的答案代数（应用层 LabelManifestDispatchOutcome 原名）。 */
export const labelManifestDispatchOutcomeLabels: Record<string, string> = {
  RESULT_RECORDED: '渠道答了，结果已记在清单上；受理的清单带渠道给的清单号与清单文件',
  RESULT_UNCERTAIN: '渠道没答清楚，清单已标成结果待确认；不要重发，到渠道门户核对之后照回执录入结果',
  CHANNEL_NOT_CONFIGURED: '渠道连接器还没配好，什么也没发出去：这个渠道账号没登记渠道端点，或答复的 missing 里列的固定取值、凭据变量还缺；补齐后再发，或在渠道门户出清单后录入结果',
  MANIFEST_NOT_OFFERED_BY_CHANNEL: '这家渠道的连接器没有清单口；请在渠道门户出清单，再用「录入清单结果」照回执录入',
  STEP_REFUSED: '这张清单此刻不在能发往渠道的状态上（只有刚建立的能发），或清单不存在',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });
const manifest = text('manifest', '清单', { hint: '在「交接清单」签的清单列里' });

const forms = {
  establishment: {
    fields: [
      text('manifest', '清单标识', { autoIdPrefix: 'MF', hint: '给这张清单起的标识；重录同一张要用同一个' }),
      text('channelAccount', '渠道账号', { hint: '清单上的面单都要是这个账号买的' }),
      {
        path: 'labels',
        label: '面单',
        kind: 'rows',
        required: true,
        rowLabel: '面单',
        hint: '逐张指名：哪一笔面单交易上的哪一件包裹。面单号不用填，从交易上读',
        rowFields: [text('transaction', '面单交易'), text('parcel', '包裹号')],
      },
      { path: 'handoverDate', label: '交接日期', kind: 'date', required: true, hint: '交接地点的当地日期' },
      text('entryPostalCode', '交接地点邮编'),
      text('origin.street', '发件街道地址'),
      text('origin.city', '发件城市'),
      text('origin.region', '发件州 / 省', { required: false }),
      text('origin.postalCode', '发件邮编'),
    ],
  },
  dispatch: { fields: [manifest] },
  result: {
    fields: [
      manifest,
      { path: 'accepted', label: '渠道已受理这张清单', kind: 'boolean' },
      text('channelReference', '渠道给的清单号', { required: false, hint: '已受理的填' }),
      text('reason', '未受理原因', { required: false, hint: '未受理的填' }),
      { path: 'observedAt', label: '渠道给出结果的时间', kind: 'datetime', required: true, hint: '写全秒与时区；北京时间写 +08:00，不要写 Z；不能晚于现在' },
      text('original', '所凭原件', { hint: '渠道门户上的单号或存档引用' }),
    ],
    validate: (_values, payload) => {
      if (payload.accepted === true && !payload.channelReference) return '已受理的清单要填渠道给的清单号';
      if (payload.accepted !== true && !payload.reason) return '未受理的清单要填原因';
      return null;
    },
  },
} satisfies Record<string, GuidedFormDefinition>;

/** 清单各口 problem+json 错误码的说明。 */
export function labelManifestProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对清单标识、渠道账号、每张面单的交易与包裹号是否填齐，录结果的原件是否填了、时间是否不晚于现在（北京时间请写 +08:00，不要写 Z）。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') {
    return '你没有这一口需要的授予：建立与发往渠道要「经办面单交易」，录入结果要「录入面单渠道结果」。';
  }
  if (code === 'LABEL_CHANNEL_CALL_FAILED') {
    return '向渠道的这次调用没有进行到拿回答复。不要再发，到渠道门户核对之后照回执录入结果。';
  }
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下清单标识联系系统管理员。`;
}

export function labelManifestForm(id: keyof typeof forms): GuidedFormDefinition {
  return forms[id];
}

function submit(endpoint: string, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(endpoint, snapshot);
}

export const labelManifestTargets: RegistrationTarget[] = [
  {
    id: 'establishment',
    label: '建立清单',
    title: '把一批买到的面单汇成一张交接清单',
    endpoint: `POST ${labelManifestEndpoints.establishment}`,
    snapshotHint:
      '请填 manifest（清单标识）、channelAccount（渠道账号）、labels（逐张：transaction 面单交易、parcel 包裹号）、handoverDate（交接日期 YYYY-MM-DD）、' +
      'entryPostalCode（交接地点邮编）、origin（发件地址：street、city、region、postalCode）。需要持有「经办面单交易」的授予。',
    form: labelManifestForm('establishment'),
    submit: (snapshot) => submit(labelManifestEndpoints.establishment, snapshot),
    outcomeLabels: labelManifestOutcomeLabels,
  },
  {
    id: 'dispatch',
    label: '发往渠道（连接器）',
    title: '由系统向渠道要这张清单',
    endpoint: `POST ${labelManifestEndpoints.dispatch}`,
    snapshotHint: '请填 manifest。只对刚建立的清单有效，并且渠道账号要先登记过渠道端点。同一张清单只发一次。需要持有「经办面单交易」的授予。',
    form: labelManifestForm('dispatch'),
    submit: (snapshot) => submit(labelManifestEndpoints.dispatch, snapshot),
    outcomeLabels: labelManifestDispatchOutcomeLabels,
  },
  {
    id: 'result',
    label: '录入清单结果',
    title: '照渠道的回执录入清单结果',
    endpoint: `POST ${labelManifestEndpoints.result}`,
    snapshotHint:
      '请填 manifest、accepted（渠道是否受理）、受理的填 channelReference（渠道给的清单号）、未受理的填 reason、observedAt（渠道给出结果的时间）、original（所凭原件，必填）。' +
      '清单文件这里不收，要随结果一并存进来请走接口。录入人由系统按登录身份记下；需要持有「录入面单渠道结果」的授予。',
    form: labelManifestForm('result'),
    submit: (snapshot) => submit(labelManifestEndpoints.result, snapshot),
    outcomeLabels: labelManifestOutcomeLabels,
  },
];
