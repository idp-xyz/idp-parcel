// 基础数据目录查阅（GET /reference-data/countries、/subdivisions、/country-groups、/currencies、/units）。形状镜像
// internal/platform/refdata/refdatahttp 的读口契约（ADR-0335 决定六）：产品内置的只读目录，不分租户，不分页。
// 页面与译名显示件都整表取回、在前端检索与分组，服务端的 ?q= / ?region= / ?category= 留给表单候选之类的后续消费者。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';

export type { ApiResult } from '../catalogue-api';

/** 一个国家 / 地区的地址上邮编怎么写。 */
export interface PostalRuleRecord {
  /** 假即当地的地址不写邮编（中国香港、阿联酋）。 */
  used: boolean;
  /** 真即当地的地址必须带邮编。 */
  required: boolean;
  /** 整段匹配的正则，对去掉首尾空白、转成大写的邮编用；数据集没给格式时缺席。 */
  pattern?: string;
  examples?: string[];
}

export interface CountryRecord {
  code: string;
  nameZh: string;
  nameEn: string;
  /** 封闭七词（大洲），译法在词典的 refdata-region 册。 */
  region: string;
  /** ISO 3166-1 的三位字母码与三位数字码（带前导零）。 */
  alpha3: string;
  numeric: string;
  /** 国际电话区号，不带「+」；没有独立电话编号的地区缺席。 */
  callingCode?: string;
  postal: PostalRuleRecord;
  /** 省州这一级在当地的叫法（封闭词，译法在词典的 refdata-subdivision-kind 册）；目录没收这个国家 / 地区的省州时缺席。 */
  subdivisionKind?: string;
  subdivisionCount: number;
  /** 所在的国家组的码。 */
  groups: string[];
  /** 当地现行的法定货币，主要的在前；目录不知道的是空表。 */
  currencies: string[];
  /** 真即不是 ISO 官方分配的码，是承运商与邮政通行的用户指派码。 */
  userAssigned?: boolean;
}

export interface SubdivisionRecord {
  /** 地址上的写法：承运商面单与当地邮政认的那一个。 */
  key: string;
  name: string;
  /** 拉丁字母的写法，当地文字不是拉丁字母时才有。 */
  latinName?: string;
  /** ISO 3166-2 的码；数据集没给的缺席。 */
  isoCode?: string;
}

export interface SubdivisionListResponseBody {
  outcome: 'SUBDIVISIONS_LISTED';
  country: string;
  kind?: string;
  subdivisions: SubdivisionRecord[];
}

/** 随产品发布的国家组：一组国家 / 地区的现成名单，给成批挑选用。 */
export interface CountryGroupRecord {
  code: string;
  nameZh: string;
  nameEn: string;
  members: string[];
}

export interface CountryGroupListResponseBody {
  outcome: 'COUNTRY_GROUPS_LISTED';
  groups: CountryGroupRecord[];
}

export interface CurrencyRecord {
  code: string;
  nameZh: string;
  nameEn: string;
  symbol: string;
  /** 最小币单位的小数位，0..3。 */
  minorUnitScale: number;
  /** ISO 4217 的三位数字码（带前导零）。 */
  numeric: string;
  /** 把它当现行法定货币的国家 / 地区（两位码，按码排）；已撤销的币种是空表。 */
  countries: string[];
  /** 有即 ISO 4217 已撤销这个码，写到月（「2026-01」）：照旧列出来供已有的金额查名称与小数位，新登记不收。 */
  withdrawnOn?: string;
  /** 接替它的现行码，只在已撤销时有。 */
  replacedBy?: string;
}

export interface UnitRecord {
  code: string;
  nameZh: string;
  /** 英文名与通行的符号（kg、lb、m³）。 */
  nameEn: string;
  symbol: string;
  /** 联合国 UN/ECE 第 20 号建议书的单位代码（KGM、LBR）；同一个量的两种写法共用一个。 */
  commonCode: string;
  /** 封闭四词（类别），译法在词典的 refdata-unit-category 册。 */
  category: string;
  baseUnit: string;
  /** 1 个本单位等于多少基准单位，精确十进制文本，原样示出、不经浮点。 */
  factorToBase: string;
}

export interface CountryListResponseBody {
  outcome: 'COUNTRIES_LISTED';
  countries: CountryRecord[];
}

export interface CurrencyListResponseBody {
  outcome: 'CURRENCIES_LISTED';
  currencies: CurrencyRecord[];
}

export interface UnitListResponseBody {
  outcome: 'UNITS_LISTED';
  units: UnitRecord[];
}

export function listCountries(): Promise<ApiResult<CountryListResponseBody>> {
  return exchangeMasterData<CountryListResponseBody>('/reference-data/countries');
}

/** 一个国家 / 地区的省州；目录没收它的省州时答空表。 */
export function listSubdivisions(country: string): Promise<ApiResult<SubdivisionListResponseBody>> {
  return exchangeMasterData<SubdivisionListResponseBody>(`/reference-data/subdivisions?country=${encodeURIComponent(country)}`);
}

export function listCountryGroups(): Promise<ApiResult<CountryGroupListResponseBody>> {
  return exchangeMasterData<CountryGroupListResponseBody>('/reference-data/country-groups');
}

export function listCurrencies(): Promise<ApiResult<CurrencyListResponseBody>> {
  return exchangeMasterData<CurrencyListResponseBody>('/reference-data/currencies');
}

export function listUnits(): Promise<ApiResult<UnitListResponseBody>> {
  return exchangeMasterData<UnitListResponseBody>('/reference-data/units');
}

// —— 启用范围（ADR-0345）——
// 读回：GET /reference-data/enablement?kind=COUNTRY|CURRENCY，答本公司册上登过的每个码此刻的状态与全部历史；册上没有行的码
// 不在结果里（未配置由缺席表达）。登记：POST /reference-data/enablement-registrations，启用与停用同是追加一笔。
// 启用范围管住新登记（用户 2026-12-03 定）：公司主体、往来单位、它们的资料与注册号类型只收此刻启用着的国家 / 地区与币种。
// 形状镜像 internal/partycommercial/adapters/http 的 reference_enablement.go。


export type EnablementKind = 'COUNTRY' | 'CURRENCY';

/** 此刻的状态：封闭三词。NOT_CONFIGURED 只出现在读回的 standing 上，不是可登记的状态。 */
export type EnablementStanding = 'ENABLED' | 'DISABLED' | 'NOT_CONFIGURED';

export interface EnablementRevisionRecord {
  revision: number;
  /** 登记时说的话：ENABLED 或 DISABLED。 */
  status: 'ENABLED' | 'DISABLED';
  effectiveFrom: string;
  /** 登记者写下的来源单据；没写就缺席。 */
  source?: string;
  /** 登记责任方：取自认证信封，“发行方#sub”。 */
  registeredBy: string;
  recordedAt: string;
}

export interface EnablementRecord {
  code: string;
  standing: EnablementStanding;
  /** 此刻生效的那一行的生效时点；没有生效的行时缺席。 */
  effectiveFrom?: string;
  /** 册上最新的修订号；下一笔登记它加一。 */
  latestRevision: number;
  history: EnablementRevisionRecord[];
}

export interface EnablementListResponseBody {
  outcome: 'REFERENCE_ENABLEMENTS_LISTED';
  kind: EnablementKind;
  asOf: string;
  enablements: EnablementRecord[];
}

export function listEnablements(kind: EnablementKind): Promise<ApiResult<EnablementListResponseBody>> {
  return exchangeMasterData<EnablementListResponseBody>(`/reference-data/enablement?kind=${kind}`);
}

/**
 * 两个种类各一个模块级的读函数，给登记表单读「本公司启用着哪些」用：取数层的缓存按读函数本身认（useLoaded），写成内联箭头
 * 每次渲染都是一份新缓存。
 */
export function listCountryEnablements(): Promise<ApiResult<EnablementListResponseBody>> {
  return listEnablements('COUNTRY');
}

export function listCurrencyEnablements(): Promise<ApiResult<EnablementListResponseBody>> {
  return listEnablements('CURRENCY');
}

export interface EnablementRegistrationPayload {
  kind: EnablementKind;
  code: string;
  revision: number;
  status: 'ENABLED' | 'DISABLED';
  effectiveFrom: string;
  source?: string;
}

/** 登记口的封闭答复：REGISTERED（201）之外都是 200 的业务答复，理由在 refusalReason（未受理时）。 */
export interface EnablementAnswerBody {
  outcome: 'REGISTERED' | 'ALREADY_REGISTERED' | 'CONTENT_CONFLICT' | 'NOT_ACCEPTED';
  refusalReason?: 'CODE_NOT_IN_CATALOGUE' | 'REVISION_OUT_OF_SEQUENCE' | 'EFFECTIVE_BEFORE_PRIOR' | 'INPUT_NOT_WELL_FORMED';
  /** 散文，原样示出、不据此分支。 */
  cause?: string;
}

export function registerEnablement(payload: EnablementRegistrationPayload): Promise<ApiResult<EnablementAnswerBody>> {
  return postMasterData<EnablementAnswerBody>('/reference-data/enablement-registrations', payload);
}

type UsageCounts = Record<string, number>;

export interface CountryUsage {
  outcome: 'COUNTRY_USAGE_LISTED';
  companies: UsageCounts;
  parties: UsageCounts;
  types: UsageCounts;
  areas: UsageCounts;
  fulfillment?: {
    warehouses: UsageCounts;
    goods: UsageCounts;
    allWarehouses: boolean;
    allCustomers: boolean;
  };
}

export function listCountryUsage() {
  return exchangeMasterData<CountryUsage>('/reference-data/country-usage');
}

export function registerImmediateChange(kind: EnablementKind, change: Omit<EnablementRegistrationPayload, 'kind' | 'effectiveFrom'>) {
  return postMasterData<EnablementAnswerBody>('/reference-data/enablement-registrations', { ...change, kind, immediate: true });
}

export interface CurrencyRate {
  series: string;
  from: string;
  to?: string;
  available: boolean;
}

export interface CurrencyUsage {
  outcome: 'CURRENCY_USAGE_LISTED';
  counts: Record<string, UsageCounts>;
  rates: Record<string, CurrencyRate[]>;
  allCustomers: boolean;
}

export function listCurrencyUsage() {
  return exchangeMasterData<CurrencyUsage>('/reference-data/currency-usage');
}
