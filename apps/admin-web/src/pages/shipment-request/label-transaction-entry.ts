import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 面单交易的经办入口（dox/decisions.md「产品形态」）：没有接渠道连接器的租户，操作员照合同手工指名渠道依据建立交易、
 * 在渠道门户上下单后标成已提交、再照渠道的回执或邮件录入结果。先用登记面板接上——照提示填一份 JSON——不是引导式表单。
 * 五口一组，选口即换草稿；按映射择优建立也在这一组里，租户没登记渠道约束与价卡之前它会如实答停下。
 */

export const labelTransactionEntryEndpoints = {
  establishment: '/label-transactions/establishments',
  selectedEstablishment: '/label-transactions/selected-establishments',
  submission: '/label-transactions/channel-submissions',
  uncertainty: '/label-transactions/result-uncertainties',
  channelResult: '/label-transactions/channel-results',
  followUp: '/label-transactions/follow-up-actions',
} as const;

const transactionHint = 'transaction 是这笔面单交易的标识，在「面单交易」签的交易列里。';

/** 五步共用的答案代数（应用层 LabelTransactionOutcome 原名）。 */
export const labelTransactionOutcomeLabels: Record<string, string> = {
  APPLIED: '这一步已记下',
  ALREADY_APPLIED: '这一步先前已经记过（交回的是既有那一笔，没有覆盖）',
  STATE_NOT_ADMITTED: '这笔交易此刻不在允许这一步的状态上，请先看它停在哪一格',
  PRIOR_NOT_FINALIZED: '指回的原交易还没定案，不能对它建重试或替代',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立（例如包裹结果与覆盖对不上、时间早于提交渠道的时间），没有受理',
  REVISION_CONFLICT: '别人刚改过这笔交易，请重读之后再录一次',
  PARCEL_CONTINUED_ATTEMPT_CLOSED: '覆盖的包裹里有的已受控关闭或已有终局，不能纳入新交易',
};

/** 择优建立口的答案代数（应用层 SelectedLabelTransactionOutcome 原名）。 */
export const selectedLabelTransactionOutcomeLabels: Record<string, string> = {
  ESTABLISHED: '择优落定并建立了交易',
  SELECTION_TIED: '候选并列，择优已记下待人裁，没有建立交易',
  NO_QUALIFIED_CANDIDATE: '没有合格的候选，择优已记下；请补价卡或放宽约束',
};

export const labelTransactionEntryTargets: RegistrationTarget[] = [
  {
    id: 'establishment',
    label: '建立（手工指名渠道）',
    title: '照合同指名渠道依据建立面单交易',
    endpoint: `POST ${labelTransactionEntryEndpoints.establishment}`,
    snapshotHint:
      '请填 transaction（给这笔交易起的标识，重录要用同一个）、parcels（覆盖的包裹号数组）、basis（渠道依据，七格都要：channelAccount 渠道账号、' +
      'accountHolder 账号属于谁、channelServicer 渠道服务方、settlementCounterparty 结算对象、contract 合同、rate 费率、responsibilityBasis 接受时的商业解析引用）、' +
      'original（所凭合同或指令的引用，可不填）；重试或替代另一笔时成对填 priorTransaction 与 priorLink（RETRY / REPLACEMENT）。' +
      '录入人由系统按登录身份记下；需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.establishment, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'selected-establishment',
    label: '建立（按映射择优）',
    title: '按产品—渠道映射择优建立面单交易',
    endpoint: `POST ${labelTransactionEntryEndpoints.selectedEstablishment}`,
    snapshotHint:
      '请填 transaction、parcels（同手工建立）、scope（商业范围引用）、mapping（产品—渠道映射标识）；重试或替代时成对填 priorTransaction 与 priorLink。' +
      '渠道由系统按映射与价卡择优选出；租户还没登记渠道约束、计价输入或价卡时会答「择优停下」，请改走手工指名。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.selectedEstablishment, snapshot),
    outcomeLabels: selectedLabelTransactionOutcomeLabels,
  },
  {
    id: 'submission',
    label: '标成已提交渠道',
    title: '把交易标成已提交渠道',
    endpoint: `POST ${labelTransactionEntryEndpoints.submission}`,
    snapshotHint: `请填 transaction。${transactionHint}在渠道门户上下完单之后再标；标过之后才能录结果。需要持有「经办面单交易」的授予。`,
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.submission, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'channel-result',
    label: '录入渠道结果',
    title: '照渠道的回执录入结果',
    endpoint: `POST ${labelTransactionEntryEndpoints.channelResult}`,
    snapshotHint:
      '请填 transaction、outcome（SUCCEEDED 成功 / PARTIALLY_SUCCEEDED 部分成功 / FAILED 失败）、observedAt（渠道给出结果的时间，RFC 3339，不能晚于现在、不能早于提交渠道的时间）、' +
      'parcels（覆盖的每件包裹各一条：parcel 包裹号、accepted 是否受理、受理的填 identifier 渠道面单号、未受理的填 reason 原因）、' +
      'original（所凭原件：渠道回执、邮件或门户截图的编号或存档引用，必填）。录入人由系统按登录身份记下；需要持有「录入面单渠道结果」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.channelResult, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'uncertainty',
    label: '标成结果不确定',
    title: '记下暂时无法确认渠道是否受理',
    endpoint: `POST ${labelTransactionEntryEndpoints.uncertainty}`,
    snapshotHint: `请填 transaction。${transactionHint}标过之后不会再按失败处理，渠道答复清楚了再录结果。需要持有「经办面单交易」的授予。`,
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.uncertainty, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'follow-up',
    label: '后续动作',
    title: '追加渠道作废、退款或替换记录',
    endpoint: `POST ${labelTransactionEntryEndpoints.followUp}`,
    snapshotHint:
      '请填 transaction、kind（CHANNEL_VOID 渠道作废 / CHANNEL_REFUND 渠道退款 / REPLACEMENT 替换）、reason（原因引用）、occurredAt（渠道那边发生的时间，RFC 3339，不能晚于现在）、' +
      'parcels（只涉及部分包裹时填包裹号数组；不填即整笔）。原结果不改写，动作与它并列。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.followUp, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
];

/** 这一组口自己的错误说明：页面上别的口的说明讲的是别的字段。 */
export function labelTransactionEntryProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对是否多填了字段、basis 七格是否填齐、outcome / kind / priorLink 是否用了提示里的词、original 是否填了（录结果必填）、时间是否 RFC 3339 且不晚于现在（北京时间请写 +08:00，不要写 Z）。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') {
    return '你没有这一口需要的授予（经办面单交易 / 录入面单渠道结果），或填的包裹不在本公司已接受的委托里。';
  }
  if (code === 'CHANNEL_SELECTION_STOPPED') {
    return '择优停下了：渠道约束、计价输入或价卡还没登记，或依赖暂不可用。可以改走「建立（手工指名渠道）」。';
  }
  if (code === 'CHANNEL_BASIS_TRANSLATION_STOPPED') {
    return '择优选出了渠道，但账号使用授权或供应商协议还没登记或对不上，没有建立交易。';
  }
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下交易标识联系系统管理员。`;
}

export function submitLabelTransactionEntry(endpoint: string, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(endpoint, snapshot);
}
