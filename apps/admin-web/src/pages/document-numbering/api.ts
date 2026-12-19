// 单据编号规则册各口（ADR-0355 决定六）。形状镜像 internal/platform/docnumber/docnumberhttp 的包注释（那里是契约，
// 改那里须同改这里）：读口与预览口挂主数据与运营查阅读，两个登记口与加扰密钥生成口挂登记册配置写。租户只取自认证信封，
// 载荷里不带。
//
// 规则册是编号技术组件的配置，不属任何限界上下文（CONTEXT-MAP「公司级技术组件」）；单据号本身归各单据所属的上下文。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

export type { ApiResult } from '../catalogue-api';

export type RuleSource = 'PRODUCT_DEFAULT' | 'TENANT_RULE';

/** 日期按谁的时区出（docnumber.DateTimeZoneSource）。 */
export type DateTimeZoneSource = 'ISSUER_BUSINESS_TIME_ZONE' | 'TENANT_NUMBERING_TIME_ZONE';

export type NumberingTimeZoneStatus = 'CONFIGURED' | 'NOT_CONFIGURED';

/** 校验位算法（docnumber.CheckAlgorithm）。NONE 即不带校验位。 */
export type CheckAlgorithm = 'NONE' | 'MOD10' | 'LUHN' | 'MOD11';

/** 随开立方取值的部件（docnumber.ContextToken）：法人、网点或仓、客户或货主。 */
export type ContextToken = 'le' | 'site' | 'owner';

/** 一类单据的格式里可以用的一个部件，与样例号里顶替它的占位。 */
export interface ContextTokenRecord {
  token: ContextToken | string;
  sample: string;
}

/** 一条号段在一个周期里用到了哪儿。 */
export interface SeriesUsageRecord {
  /** 周期键：按日 20261102、按月 202611、按季 2026Q4、按年 2026，不分周期是空串。 */
  period: string;
  /** 分号段的各部件取值；空数组是不分号段的那一条。 */
  series: { token: ContextToken | string; value: string }[];
  lastSequence: number;
  /** 上一个出的号。缺席表示这一行是升级前的序列带过来的，那时还没记号。 */
  lastNumber?: string;
  lastIssuedAt: string;
}

export interface Change {
  revision: string;
  reason: string;
  immediate?: boolean;
  review?: string;
  confirmOverlap?: boolean;
  withdraw?: boolean;
}
interface History {
  reason?: string;
  withdrawal?: { at: string; by: string; reason: string };
}

export interface RuleVersionRecord extends History {
  /** 只在登记口的答复里有；读口的历次版本挂在类型下面，不重复带。 */
  documentType?: string;
  template: string;
  /** 每个周期流水数起的那个数；不带这一格的后端按 1 读。 */
  startSequence?: number;
  /** 不带这一格的后端按 NONE 读。 */
  checkAlgorithm?: CheckAlgorithm | string;
  effectiveFrom: string;
  /** 「OPERATOR/<发行方>#<sub>」或受控登记口的「CONTROLLED-CLI/…」。 */
  registeredBy: string;
  registeredAt: string;
}

export interface TimeZoneVersionRecord extends History {
  /** IANA 时区名，租户取值。 */
  timeZone: string;
  effectiveFrom: string;
  registeredBy: string;
  registeredAt: string;
}

export interface NumberingTimeZoneRecord {
  status: NumberingTimeZoneStatus;
  /** 以下各格只在 CONFIGURED 时在场。 */
  timeZone?: string;
  effectiveFrom?: string;
  registeredBy?: string;
  registeredAt?: string;
}

export interface DocumentTypeRecord {
  documentType: string;
  defaultTemplate: string;
  source: RuleSource;
  /** 此刻生效的模板原文（租户版或产品默认）。 */
  template: string;
  /** 此刻生效的起始流水与校验位算法；用产品默认时是 1 与 NONE。 */
  startSequence?: number;
  checkAlgorithm?: CheckAlgorithm | string;
  /** 这类单据的格式里可以用的随开立方取值的部件。 */
  context?: ContextTokenRecord[];
  /** 只随租户版本在场；产品默认没有生效时刻。 */
  effectiveFrom?: string;
  resetPeriod: string;
  dateTimeZone: {
    source: DateTimeZoneSource | string;
    numberingTimeZoneStatus: NumberingTimeZoneStatus;
    numberingTimeZone?: string;
  };
  /** 按生效规则与单据编号时区渲染的样例号，流水取起始流水；单据编号时区未配置时缺席。 */
  sample?: string;
  /** 此刻按单据编号时区算的周期键，据此在 usage 里认出本期；单据编号时区未配置时缺席。不分周期的类型是空串。 */
  currentPeriod?: string;
  /** 最近用过的号段行，最近的在前。 */
  usage?: SeriesUsageRecord[];
  /** 本公司这一类的历次规则版本，按生效时刻升序。 */
  versions: RuleVersionRecord[];
}

/**
 * 加扰密钥此刻的状态。只有这三格：有没有、谁生成的、什么时刻。密钥本身不在任何答复里——它由服务端生成、只存在库里，
 * 页面拿不到、也不该拿到。
 */
export interface ScrambleSecretRecord {
  status: 'CONFIGURED' | 'NOT_CONFIGURED';
  /** 以下两格只在 CONFIGURED 时在场。 */
  registeredBy?: string;
  registeredAt?: string;
}

export interface DocumentNumberingReadBody {
  outcome: 'DOCUMENT_NUMBERING_READ';
  revision?: string;
  /** 服务端答这一问的时刻：「此刻生效」都按它判。 */
  at: string;
  numberingTimeZone: NumberingTimeZoneRecord;
  numberingTimeZoneVersions: TimeZoneVersionRecord[];
  /** 加扰密钥的状态。读口还没有这一格的后端不带它，页面按「不知道」摆，不当成没生成。 */
  scrambleSecret?: ScrambleSecretRecord;
  documentTypes: DocumentTypeRecord[];
}

export function readDocumentNumbering(): Promise<ApiResult<DocumentNumberingReadBody>> {
  return exchangeMasterData<DocumentNumberingReadBody>('/document-numbering/rules');
}

export interface PreviewPayload {
  documentType: string;
  template: string;
  /** 不给按 1；样例就是按它出的那个周期的第一个号。 */
  startSequence?: number;
  /** 不给按 NONE。 */
  checkAlgorithm?: CheckAlgorithm;
  /** 不给取租户的单据编号时区。 */
  timeZone?: string;
  /** 样例时刻；不给取此刻。登记新规则时传生效时刻，样例就是生效那一刻的号。 */
  at?: string;
}

export interface PreviewOverlapRecord {
  example?: string;
  source: RuleSource;
  template: string;
  /** 产品默认没有生效时刻。 */
  effectiveFrom?: string;
}

/** 预览口的三种 200 答复。拒因放在 200 的 reason 里：边填边预览时半截格式被拒是常态，不是请求错了。 */
export type PreviewBody =
  | {
      outcome: 'PREVIEW_RENDERED';
      review?: string;
      sample: string;
      timeZone: string;
      at: string;
      resetPeriod: string;
      overlaps: PreviewOverlapRecord[];
      /** 只在格式用了开立方的代码时出现：这些代码合计最多能有几个字符，号才不超出长度上限。 */
      contextRoom?: number;
    }
  | { outcome: 'PREVIEW_REJECTED'; reason: string; resetPeriod?: string }
  | { outcome: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED'; resetPeriod: string };

/** 预览不写册、不占号（同试算挂查阅读面），所以边填边调。 */
export function previewDocumentNumber(payload: PreviewPayload): Promise<ApiResult<PreviewBody>> {
  return postMasterData<PreviewBody>('/document-numbering/previews', payload);
}

export interface RuleRegistrationPayload {
  documentType: string;
  template: string;
  startSequence: number;
  checkAlgorithm: CheckAlgorithm;
  effectiveFrom?: string;
  change: Change;
}

export type RegistrationOutcome = 'VERSION_REGISTERED' | 'VERSION_EXISTING' | 'EFFECTIVE_FROM_TAKEN';

export interface RuleRegistrationBody {
  outcome: RegistrationOutcome;
  version: RuleVersionRecord;
}

export function registerRuleVersion(payload: RuleRegistrationPayload): Promise<ApiResult<RuleRegistrationBody>> {
  return postMasterData<RuleRegistrationBody>('/document-numbering/rule-registrations', payload);
}

export interface TimeZoneRegistrationPayload {
  timeZone: string;
  effectiveFrom?: string;
  change: Change;
}

export interface TimeZoneRegistrationBody {
  outcome: RegistrationOutcome;
  version: TimeZoneVersionRecord;
}

export function registerNumberingTimeZone(payload: TimeZoneRegistrationPayload): Promise<ApiResult<TimeZoneRegistrationBody>> {
  return postMasterData<TimeZoneRegistrationBody>('/document-numbering/time-zone-registrations', payload);
}

export interface ScrambleSecretGenerationBody {
  /** 首次生成答 201 的 GENERATED；本公司已经有一把时答 200 的 EXISTING，那一把不换。 */
  outcome: 'SCRAMBLE_SECRET_GENERATED' | 'SCRAMBLE_SECRET_EXISTING';
  scrambleSecret: ScrambleSecretRecord;
}

/** 给本公司生成加扰密钥。载荷是空对象：密钥由服务端出，没有可填的格。挂登记册配置写。 */
export function generateScrambleSecret(): Promise<ApiResult<ScrambleSecretGenerationBody>> {
  return postMasterData<ScrambleSecretGenerationBody>('/document-numbering/scramble-secret-generations', {});
}

export interface UsagePage {
  outcome: 'SERIES_USAGE';
  usage: SeriesUsageRecord[];
  more: boolean;
}
export function readSeries(code: string, period: string, series: string, offset: number, issuer: string) {
  const params = new URLSearchParams({ usageType: code, period, series, issuer, offset: String(offset) });
  return exchangeMasterData<UsagePage>('/document-numbering/rules?' + params);
}
export function withdrawVersion(code: string | undefined, effectiveFrom: string, change: Change) {
  const path = code ? '/document-numbering/rule-registrations' : '/document-numbering/time-zone-registrations';
  return postMasterData<{ outcome: 'VERSION_WITHDRAWN' }>(path, {
    documentType: code,
    effectiveFrom,
    change: { ...change, withdraw: true },
  });
}
