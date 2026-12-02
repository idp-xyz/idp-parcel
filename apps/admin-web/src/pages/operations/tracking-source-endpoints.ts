import type { GuidedFieldSpec, GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

/**
 * 轨迹源端点：哪一家轨迹源接了连接器、接到哪里、替哪个分配方发出的外部承运凭证去问、隔多久问一次、问多久为止。
 * 登进来之后由拉取节拍按它去问；没登的源照旧在「录入轨迹」签手工录入或导入。凭据只登变量名，值由部署方配在服务器上。
 */

export const trackingSourceEndpointPaths = {
  list: '/transport-fulfillment-tracking-source-endpoints',
  registration: '/transport-fulfillment-tracking-source-endpoint-registrations',
} as const;

/** 一个轨迹源的最新一次登记。时长照线上的整数格：timeoutMs 毫秒，其余两格秒。 */
export interface TrackingSourceEndpointRecord {
  source: string;
  kind: string;
  endpoint: string;
  credentialVar: string;
  timeoutMs: number;
  assigner: string;
  pullIntervalSeconds: number;
  pullWindowSeconds: number;
  maxSubjectsPerBeat: number;
  revision: number;
  registeredAt: string;
}

export interface TrackingSourceEndpointsResponseBody {
  outcome: 'TRACKING_SOURCE_ENDPOINTS_LISTED';
  endpoints: TrackingSourceEndpointRecord[];
}

export function listTrackingSourceEndpoints(): Promise<ApiResult<TrackingSourceEndpointsResponseBody>> {
  return exchangeMasterData<TrackingSourceEndpointsResponseBody>(trackingSourceEndpointPaths.list);
}

export const trackingSourceEndpointOutcomeLabels: Record<string, string> = {
  ENDPOINT_REGISTERED: '轨迹源端点已登记（这个源的一条新修订，此后的拉取按它问）',
  INPUT_NOT_ACCEPTED: '内容不成立，没有登记；哪一格不对在答复的 refusal 里（例如接口地址不是 https、凭据变量名不合形状、时长不是正数）',
};

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({ path, label, kind: 'text', required: true, ...extra });
const count = (path: string, label: string, hint: string): GuidedFieldSpec => ({ path, label, kind: 'integer', required: true, hint });

export const trackingSourceEndpointForm: GuidedFormDefinition = {
  fields: [
    text('source', '轨迹来源', { hint: '与时间确认规则、里程碑映射里登记的是同一个词' }),
    text('kind', '连接器', { placeholder: 'USPS', hint: '随产品发布的连接器的名字' }),
    text('endpoint', '轨迹源接口地址', { placeholder: 'https://', hint: '只收 https' }),
    text('credentialVar', '凭据变量名', {
      hint: '形如 IDP_PARCEL_TRACKING_<本公司租户标识>__<名字>；这里只填名字，值由部署方配在服务器上',
    }),
    count('timeoutMs', '一次调用最多等多少毫秒', '例如 10000 就是 10 秒'),
    text('assigner', '分配方', { hint: '外部承运凭证登记册上的分配方；这个源只替它发出的凭证去问' }),
    count('pullIntervalSeconds', '同一份凭证隔多少秒再问', '例如 3600 就是一小时问一次'),
    count('pullWindowSeconds', '一份凭证问多少秒为止', '从凭证的适用起点起算；例如 2592000 就是 30 天'),
    count('maxSubjectsPerBeat', '一拍最多问几份凭证', '拉取节拍每跳一次最多问这么多份'),
  ],
  validate: (_values, payload) => {
    if (Number(payload.pullWindowSeconds) < Number(payload.pullIntervalSeconds)) return '问多久为止要不短于隔多久再问，不然一份凭证只会被问一次';
    return null;
  },
};

export const trackingSourceEndpointTarget: RegistrationTarget = {
  id: 'tracking-source-endpoint',
  label: '登记轨迹源端点',
  title: '登记一个轨迹源的连接器端点',
  endpoint: `POST ${trackingSourceEndpointPaths.registration}`,
  snapshotHint:
    '请填 source（轨迹来源）、kind（连接器）、endpoint（接口地址，https）、credentialVar（凭据变量名，值不填在这里）、timeoutMs、assigner（分配方）、' +
    'pullIntervalSeconds、pullWindowSeconds、maxSubjectsPerBeat。每一格都必填、没有默认。每次登记是这个源的一条新修订。需要持有「登记册配置写」的授予。',
  form: trackingSourceEndpointForm,
  submit: (snapshot) => postMasterData<RegistrationResponseBody>(trackingSourceEndpointPaths.registration, snapshot),
  outcomeLabels: trackingSourceEndpointOutcomeLabels,
};

export function trackingSourceEndpointProblemNote(code: string): string {
  if (code === 'MALFORMED_REQUEST') return '内容格式不对：请核对每一格是否填了，几格数字是否是正整数。';
  if (code === 'OPERATOR_NOT_GRANTED') return '你没有「登记册配置写」的授予，不能登记轨迹源端点。';
  return `这次提交没有成功（错误码 ${code}）；稍后原样再录一次，仍不行请联系系统管理员。`;
}

/** 把秒数说成人读的话：整天、整小时、整分钟各用自己的单位，除不尽的照秒说。 */
export function secondsInWords(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return `${seconds} 秒`;
  for (const [unit, size] of [
    ['天', 86400],
    ['小时', 3600],
    ['分钟', 60],
  ] as const) {
    if (seconds % size === 0) return `${seconds / size} ${unit}`;
  }
  return `${seconds} 秒`;
}
