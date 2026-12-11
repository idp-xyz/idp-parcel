import { shortPrincipalRef } from '../../components/principal-ref';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { channelBasisStopText } from './channel-basis-stop';
import { exclusionWithAdvice } from '../channel-selection/channel-selection-decisions';
import { labelTransactionEntryForm } from './label-transaction-forms';

/**
 * 面单交易的经办入口（dox/decisions.md「产品形态」），两条路进同一套交易：没有接渠道连接器的租户，操作员照合同手工指名
 * 渠道依据建立交易、在渠道门户上下单后标成已提交、再照渠道的回执或邮件录入结果；渠道账号登了渠道端点的，建立之后
 * 「发往渠道」由系统去买面单并记下结果，「查渠道结果」「在渠道上作废」同走连接器。各口都是逐格表单
 * （label-transaction-forms.ts）；选口即换表单。按映射择优建立与并列裁决也在这一组里：这个商业范围没登渠道择优取数时
 * 择优如实答停下，最低价并列时答并列、由持并列裁决授予的人裁。
 */

export const labelTransactionEntryEndpoints = {
  establishment: '/label-transactions/establishments',
  selectedEstablishment: '/label-transactions/selected-establishments',
  tieRuling: '/label-transactions/tie-rulings',
  submission: '/label-transactions/channel-submissions',
  uncertainty: '/label-transactions/result-uncertainties',
  channelResult: '/label-transactions/channel-results',
  followUp: '/label-transactions/follow-up-actions',
  channelDispatch: '/label-transactions/channel-dispatches',
  channelSettlement: '/label-transactions/channel-settlements',
  channelVoid: '/label-transactions/channel-voids',
  channelEndpoint: '/label-channel-endpoint-registrations',
} as const;

const transactionHint = 'transaction 是这笔面单交易的标识，在「面单交易」签的交易列里。';

/** 六口共用的答案代数（应用层 LabelTransactionOutcome 原名）。 */
export const labelTransactionOutcomeLabels: Record<string, string> = {
  APPLIED: '这一步已记下',
  ALREADY_APPLIED: '这一步先前已经记过（交回的是既有那一笔，没有覆盖）',
  STATE_NOT_ADMITTED: '这笔交易此刻不在允许这一步的状态上，请先看它停在哪一格',
  PRIOR_NOT_FINALIZED: '指回的原交易还没定案，不能对它建重试或替代',
  INPUT_NOT_ACCEPTED: '内容不完整或不成立（例如包裹结果与覆盖对不上、时间早于提交渠道的时间），没有受理',
  REVISION_CONFLICT: '别人刚改过这笔交易，请重读之后再录一次',
  PARCEL_CONTINUED_ATTEMPT_CLOSED: '覆盖的包裹里有的已取消、已受控关闭或已有终局，不能纳入新交易，没有建立交易',
};

/** 择优建立口的答案代数（应用层 SelectedLabelTransactionOutcome 原名），连同建立一步那几格（见 establishmentAnswer）。 */
export const selectedLabelTransactionOutcomeLabels: Record<string, string> = {
  ...labelTransactionOutcomeLabels,
  ESTABLISHED: '择优落定并建立了交易',
  SELECTION_TIED: '候选并列，择优已记下待人裁，没有建立交易；由持「裁决渠道并列」授予的人在「裁决并列」里点名一个',
  NO_QUALIFIED_CANDIDATE: '一个渠道都没选出来，没有建立交易；每个渠道为什么出局、该去补什么列在下面，补齐之后再出一次面单',
  RULING_WITHOUT_TIE: '这一次没有并列（已经选得出唯一一个，或没有合格的候选），裁决没有可裁的东西，没有建立交易；请改用「建立（按映射择优）」',
  RULED_CANDIDATE_NOT_TIED: '点名的渠道不在这一次并列的候选之中，没有建立交易；请到「渠道择优」页看并列的是哪几个',
};

/** 发往渠道口的答案代数（应用层 LabelDispatchOutcome 原名）。 */
export const labelDispatchOutcomeLabels: Record<string, string> = {
  RESULT_RECORDED: '渠道答了，结果已记在交易上；买到的面单在「面单交易」签的面单文件一列（被渠道拒绝的也在这一格，交易结果是失败）',
  RESULT_UNCERTAIN: '渠道没答清楚，交易已标成结果不确定；不要重发，用「查渠道结果」问，或照渠道门户录入结果。答复的 evidence 里若列了面单号，那几张已经买到',
  CHANNEL_NOT_CONFIGURED:
    '渠道连接器还没配好，什么也没发出去：这笔交易的渠道账号没登记渠道端点（或登的那家连接器产品里没有）；答复的 missing 若列了项，是端点上缺的固定取值（setting）或服务器上还没配值的凭据变量（credential variable）。补齐后再发，或改走手工标成已提交',
  CONTENT_INCOMPLETE:
    '运单资料缺面单要的内容（答复的 missing 列出缺哪几格），什么也没发出去；请客户补报或更正之后再发。missing 里若说某件包裹属于另一张运单：一笔交易只能给同一张运单的包裹买面单，请按运单分开建交易',
  STEP_REFUSED: '这笔交易此刻不在能发往渠道的状态上（只有刚建立、还没提交的交易能发），或交易不存在',
  PARCEL_ALREADY_LABELLED:
    '覆盖的包裹里有的已经有一张还算数的面单，或它所在的另一笔交易渠道结果还没定（答复的 missing 逐件列出是哪一笔），什么也没发出去。' +
    '重试请只覆盖没买到的那几件；要换单请建「替代」关系的交易，或先在渠道上作废原面单',
};

/** 面单交易上由人经手的那两步，屏上的叫法。 */
export const labelManualEntryStepLabels: Record<string, string> = {
  ESTABLISHMENT: '建立',
  CHANNEL_RESULT: '渠道结果',
};

/**
 * 「录入」一格的每一行：哪一步是谁录的、凭哪份原件。没有留痕的交易答空——建立是择优出来的、结果是连接器交来的，
 * 页面据此说「不是人录的」，不由交易标识的样子去猜。
 */
export function labelManualEntryLines(entries: readonly { step: string; enteredBy: string; original?: string }[] | undefined): string[] {
  return (entries ?? []).map((entry) => {
    const who = shortPrincipalRef(entry.enteredBy.startsWith('OPERATOR/') ? entry.enteredBy.slice('OPERATOR/'.length) : entry.enteredBy);
    const original = entry.original && entry.original.trim() !== '' ? `，原件：${entry.original}` : '';
    return `${labelManualEntryStepLabels[entry.step] ?? entry.step} · ${who}${original}`;
  });
}

/** 查渠道结果口的答案代数（应用层 LabelSettlementOutcome 原名）。 */
export const labelSettlementOutcomeLabels: Record<string, string> = {
  RESULT_RECORDED: '查到了渠道对原提交的答复，结果已记在交易上',
  STILL_UNCERTAIN: '渠道仍说不清原提交受理了没有，稍后再查',
  QUERY_NOT_OFFERED_BY_CHANNEL: '这家渠道没有查询口；请到渠道门户核对后，用「录入渠道结果」照回执录入',
  CHANNEL_NOT_CONFIGURED: '这笔交易的渠道账号没有登记渠道端点，没有去查',
  STEP_REFUSED: '这笔交易不在结果不确定的状态上，不需要查',
};

/** 在渠道上作废口的答案代数（应用层 LabelVoidOutcome 原名）。 */
export const labelVoidOutcomeLabels: Record<string, string> = {
  VOID_RECORDED: '渠道已作废这张面单，交易上记下了渠道作废',
  VOID_REFUSED: '渠道没有作废这张面单（原因在答复的 evidence 里），交易上什么也没记',
  VOID_UNCERTAIN: '渠道没答清楚作废了没有，交易上什么也没记；请到渠道门户核对，作废了再用「后续动作」记下',
  VOID_NOT_OFFERED_BY_CHANNEL: '这家渠道的连接器没有作废口；请在渠道门户作废，再用「后续动作」记下',
  CHANNEL_NOT_CONFIGURED: '这笔交易的渠道账号没有登记渠道端点，没有去作废',
  NO_ACCEPTED_LABEL: '这件包裹在这笔交易上没有买到面单，无可作废',
  VOID_ALREADY_RECORDED: '这件包裹在这笔交易上已经记过渠道作废，没有再调渠道',
  STEP_REFUSED: '交易不存在',
  VOIDED_AT_CHANNEL_NOT_RECORDED:
    '渠道已经作废这张面单，但交易上没记下这条渠道作废。不要再点一次作废；请用「后续动作」补记一条渠道作废（指名这件包裹）',
};

export const labelChannelEndpointOutcomeLabels: Record<string, string> = {
  REGISTERED: '渠道端点已登记（每次登记是一条新修订，此后按最新一条发）',
};

export const labelTransactionEntryTargets: RegistrationTarget[] = [
  {
    id: 'establishment',
    form: labelTransactionEntryForm('establishment'),
    label: '建立（手工指名渠道）',
    title: '照合同指名渠道依据建立面单交易',
    endpoint: `POST ${labelTransactionEntryEndpoints.establishment}`,
    snapshotHint:
      '请填 transaction（给这笔交易起的标识，重录要用同一个）、parcels（覆盖的包裹号数组）、basis（渠道依据，七格都要：channelAccount 渠道账号、' +
      'accountHolder 账号属于谁、channelServicer 渠道服务方、settlementCounterparty 结算对象、contract 合同、rate 费率、responsibilityBasis 接受时的商业解析引用）、' +
      'original（所凭合同或指令的引用，可不填）；重试或替代另一笔时成对填 priorTransaction 与 priorLink（RETRY / REPLACEMENT）。' +
      '录入人由系统按登录身份记下；需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitEstablishment(labelTransactionEntryEndpoints.establishment, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'selected-establishment',
    form: labelTransactionEntryForm('selected-establishment'),
    label: '建立（按映射择优）',
    title: '按产品—渠道映射择优建立面单交易',
    endpoint: `POST ${labelTransactionEntryEndpoints.selectedEstablishment}`,
    snapshotHint:
      '请填 transaction、parcels（同手工建立）、scope（商业范围引用）、mapping（产品—渠道映射标识）；重试或替代时成对填 priorTransaction 与 priorLink。' +
      '渠道由系统按映射与成本卡择优选出；这个商业范围还没登渠道择优取数时会答「择优停下」，请改走手工指名或先登取数。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitEstablishment(labelTransactionEntryEndpoints.selectedEstablishment, snapshot),
    outcomeLabels: selectedLabelTransactionOutcomeLabels,
  },
  {
    id: 'tie-ruling',
    form: labelTransactionEntryForm('tie-ruling'),
    label: '裁决并列',
    title: '择优并列时点名一个渠道并建立面单交易',
    endpoint: `POST ${labelTransactionEntryEndpoints.tieRuling}`,
    snapshotHint:
      '请填 transaction、parcels、scope、mapping（同按映射择优）、candidate（裁给哪个渠道，必须是并列的候选之一）、basis（裁决依据，必填）；重试或替代时成对填 priorTransaction 与 priorLink。' +
      '系统会重比一遍：并列仍在、点名的在并列之中才按它建立；裁的人由系统按登录身份记下。需要持有「裁决渠道并列」的授予。',
    submit: (snapshot) => submitEstablishment(labelTransactionEntryEndpoints.tieRuling, snapshot),
    outcomeLabels: selectedLabelTransactionOutcomeLabels,
  },
  {
    id: 'submission',
    form: labelTransactionEntryForm('submission'),
    label: '标成已提交渠道',
    title: '把交易标成已提交渠道',
    endpoint: `POST ${labelTransactionEntryEndpoints.submission}`,
    snapshotHint: `请填 transaction。${transactionHint}在渠道门户上下完单之后再标；标过之后才能录结果。需要持有「经办面单交易」的授予。`,
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.submission, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'channel-result',
    form: labelTransactionEntryForm('channel-result'),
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
    form: labelTransactionEntryForm('uncertainty'),
    label: '标成结果不确定',
    title: '记下暂时无法确认渠道是否受理',
    endpoint: `POST ${labelTransactionEntryEndpoints.uncertainty}`,
    snapshotHint: `请填 transaction。${transactionHint}标过之后不会再按失败处理，渠道答复清楚了再录结果。需要持有「经办面单交易」的授予。`,
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.uncertainty, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'follow-up',
    form: labelTransactionEntryForm('follow-up'),
    label: '后续动作',
    title: '追加渠道作废、退款或替换记录',
    endpoint: `POST ${labelTransactionEntryEndpoints.followUp}`,
    snapshotHint:
      '请填 transaction、kind（CHANNEL_VOID 渠道作废 / CHANNEL_REFUND 渠道退款 / REPLACEMENT 替换）、reason（原因引用）、occurredAt（渠道那边发生的时间，RFC 3339，不能晚于现在）、' +
      'parcels（只涉及部分包裹时填包裹号数组；不填即整笔）。原结果不改写，动作与它并列。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.followUp, snapshot),
    outcomeLabels: labelTransactionOutcomeLabels,
  },
  {
    id: 'channel-dispatch',
    form: labelTransactionEntryForm('channel-dispatch'),
    label: '发往渠道（连接器）',
    title: '由系统向渠道买面单并记下结果',
    endpoint: `POST ${labelTransactionEntryEndpoints.channelDispatch}`,
    snapshotHint:
      `请填 transaction。${transactionHint}只对刚建立、还没提交的交易有效，并且它的渠道账号要先登记过渠道端点。` +
      '面单上的寄收件地址与重量尺寸取自运单资料（下单时报的姓名、街道、城市、州 / 省、邮编、国家与逐件重量），缺了会答缺哪几格。' +
      '同一笔交易只发一次：渠道没答清楚时不要再发，否则可能买到两张面单。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.channelDispatch, snapshot),
    outcomeLabels: labelDispatchOutcomeLabels,
  },
  {
    id: 'channel-settlement',
    form: labelTransactionEntryForm('channel-settlement'),
    label: '查渠道结果（连接器）',
    title: '向渠道查一笔结果不确定的交易落在哪',
    endpoint: `POST ${labelTransactionEntryEndpoints.channelSettlement}`,
    snapshotHint: `请填 transaction。${transactionHint}只对结果不确定的交易有效；渠道没有查询口时会如实说，请改用「录入渠道结果」。需要持有「经办面单交易」的授予。`,
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.channelSettlement, snapshot),
    outcomeLabels: labelSettlementOutcomeLabels,
  },
  {
    id: 'channel-void',
    form: labelTransactionEntryForm('channel-void'),
    label: '在渠道上作废（连接器）',
    title: '向渠道作废一张已买的面单',
    endpoint: `POST ${labelTransactionEntryEndpoints.channelVoid}`,
    snapshotHint:
      `请填 transaction、parcel（要作废面单的那件包裹号，一次一件）、reason（原因引用）。${transactionHint}` +
      '渠道受理之后交易上自动记一条渠道作废；渠道没受理就什么也不记。需要持有「经办面单交易」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.channelVoid, snapshot),
    outcomeLabels: labelVoidOutcomeLabels,
  },
  {
    id: 'channel-endpoint',
    form: labelTransactionEntryForm('channel-endpoint'),
    label: '登记渠道端点',
    title: '登记一个渠道账号走哪家连接器',
    endpoint: `POST ${labelTransactionEntryEndpoints.channelEndpoint}`,
    snapshotHint:
      '请填 channelAccount（渠道账号，与建立交易时 basis 里填的同一个）、kind（连接器，目前只有 USPS）、endpoint（渠道接口地址，只收 https）、' +
      'credentialVar（凭据在服务器环境里的变量名，形如 IDP_PARCEL_LABEL_<本公司租户标识>__<名字>：租户标识转大写、字母数字以外的字符各换成一个下划线，' +
      '后面是两个下划线，例如租户 SYN-TENANT-01 写 IDP_PARCEL_LABEL_SYN_TENANT_01__USPS；别的公司的变量填不进来。这里只填名字，凭据的值由部署方配在服务器上，USPS 的值是 clientId:clientSecret）、' +
      'timeoutMs（一次调用最多等多少毫秒，必填）、settings（这家渠道要的固定取值。USPS 必填 mailClass 邮寄类别、rateIndicator、processingCategory、CRID、MID、' +
      'accountType（EPS 或 PERMIT）、accountNumber；可填 imageType、labelType、manifestMID、senderZIPCode、destinationEntryFacilityType、mailingTimeZone（交寄地时区，面单上的交寄日期按它取当天，不填按 UTC））。' +
      '再登一次即新修订，此后按最新一条发。需要持有「登记渠道端点」的授予。',
    submit: (snapshot) => submitLabelTransactionEntry(labelTransactionEntryEndpoints.channelEndpoint, snapshot),
    outcomeLabels: labelChannelEndpointOutcomeLabels,
  },
];

/** 这一组口自己的错误说明：页面上别的口的说明讲的是别的字段。 */
export function labelTransactionEntryProblemNote(code: string, reason?: string): string {
  if (code === 'MALFORMED_REQUEST') {
    return '内容格式不对：请核对 basis 七格是否填齐、original 是否填了（录结果必填）、裁决依据是否填了、时间是否不晚于现在（北京时间请写 +08:00，不要写 Z）；登记渠道端点时另核对 endpoint 是否 https、credentialVar 是否是 IDP_PARCEL_LABEL_<本公司租户标识>__<名字> 的形状。';
  }
  if (code === 'OPERATOR_NOT_GRANTED') {
    return '你没有这一口需要的授予（经办面单交易 / 录入面单渠道结果 / 登记渠道端点 / 裁决渠道并列）。';
  }
  if (code === 'SHIPMENT_REQUEST_NOT_VISIBLE') {
    return '这一步动到的包裹里有你办不了的：填的包裹不在本公司已接受的委托里，或它的客户不在你的数据可见范围里；指名一笔交易时，这笔交易不存在或它覆盖的包裹里有你看不见的客户的。请核对标识，或请管理员在「操作者与授予」里核对你的数据可见范围。';
  }
  if (code === 'LABEL_CHANNEL_CALL_FAILED') {
    return '向渠道的这次调用没有进行到拿回答复。发往渠道时交易已经停在「已提交渠道」：不要再发，到渠道门户核对之后标成结果不确定或照回执录入结果。';
  }
  if (code === 'CHANNEL_SELECTION_STOPPED') {
    return '择优停下了：这个商业范围还没登渠道择优取数，或包裹没申报重量、收件邮编，或成本卡要的分区目录此刻读不回。补齐之后再试，也可以改走「建立（手工指名渠道）」。';
  }
  if (code === 'CHANNEL_BASIS_TRANSLATION_STOPPED') {
    return channelBasisStopText(reason);
  }
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请记下交易标识联系系统管理员。`;
}

export function submitLabelTransactionEntry(endpoint: string, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>(endpoint, snapshot);
}

type EstablishmentBody = RegistrationResponseBody & {
  closedParcels?: unknown;
  establishment?: { outcome?: unknown; closedParcels?: unknown };
  selectionDecision?: SelectionDecisionSummary;
};

/** 择优停在并列或没选出时答复带的那条决定摘要（服务端 selectionDecisionSummaryBody 的镜像）。 */
interface SelectionDecisionSummary {
  decisionId?: unknown;
  candidates?: unknown;
}

/** 择优决定页上打开某一条的地址：页面把地址上的检索词当决定号。 */
export function channelSelectionDecisionHash(decisionId: string): string {
  return `#/channel-selection-decisions?q=${encodeURIComponent(decisionId)}`;
}

/**
 * 没选出时逐个渠道的那一行：哪个渠道、为什么出局、去哪里补。没有出局因由的候选（不该出现在没选出里）照列渠道不编原因。
 */
export function unselectedCandidateLines(summary: SelectionDecisionSummary | undefined): string[] {
  const candidates = Array.isArray(summary?.candidates) ? summary.candidates : [];
  return candidates.flatMap((raw) => {
    const row = raw as { candidate?: unknown; exclusion?: unknown };
    if (typeof row.candidate !== 'string') return [];
    const why = typeof row.exclusion === 'string' ? exclusionWithAdvice(row.exclusion) : '';
    return [why ? `${row.candidate}：${why}` : row.candidate];
  });
}

/**
 * 建立类三口的答复整成面板读得懂的一格。择优与裁决外层答 `ESTABLISHED` 只说择优走完了，建立一步答的是什么在内层：内层没落下
 * （包裹不开放、同标识先前建过……）时按内层那一格示出，不让「择优落定并建立了交易」盖住它。拒在包裹不开放时点名是哪几件——
 * 只说「有的」，操作员得一件件去查。
 */
export function establishmentAnswer(body: RegistrationResponseBody): RegistrationResponseBody {
  const raw = body as EstablishmentBody;
  const inner = raw.establishment;
  const answered: EstablishmentBody =
    raw.outcome === 'ESTABLISHED' && inner && typeof inner.outcome === 'string' && inner.outcome !== 'APPLIED'
      ? { ...raw, outcome: inner.outcome, closedParcels: inner.closedParcels }
      : raw;
  const decisionId = typeof raw.selectionDecision?.decisionId === 'string' ? raw.selectionDecision.decisionId : '';
  if ((answered.outcome === 'NO_QUALIFIED_CANDIDATE' || answered.outcome === 'SELECTION_TIED') && decisionId !== '') {
    // 没选出的逐个渠道写出局因由与续办；并列的只给去处，并列的是哪几家在那条决定上看、在那里裁。
    return {
      ...answered,
      pageLines: answered.outcome === 'NO_QUALIFIED_CANDIDATE' ? unselectedCandidateLines(raw.selectionDecision) : undefined,
      pageLinks: [{ label: `看这次择优（决定 ${decisionId}）`, href: channelSelectionDecisionHash(decisionId) }],
    };
  }
  const closed = Array.isArray(answered.closedParcels)
    ? answered.closedParcels.filter((parcel): parcel is string => typeof parcel === 'string')
    : [];
  if (answered.outcome !== 'PARCEL_CONTINUED_ATTEMPT_CLOSED' || closed.length === 0) return answered;
  return { ...answered, cause: `不开放的包裹：${closed.join('、')}` };
}

async function submitEstablishment(endpoint: string, snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> {
  const answer = await submitLabelTransactionEntry(endpoint, snapshot);
  return answer.kind === 'outcome' ? { ...answer, body: establishmentAnswer(answer.body) } : answer;
}
