// 商业政策页的行转写：把各政策册的响应体转成列表模板的行与列。抽出 .tsx 是为了让它在
// Node 里跑得起来（票 admin-web-audit-followups/02）；这里没有 React，只有形状与词表。

import type { ListColumn } from '../../templates';
import { formatInstant, formatRange } from '../catalogue-view';
import { currencyLabel } from '../refdata-names';
import type {
  AuthorizationRuleRecord,
  CommercialPolicyKind,
  CommercialPolicyListResponseBody,
  CreditPolicyRecord,
  CustomerServiceRuleRecord,
  PreAcceptanceFinancialControlPolicyRecord,
  PricePolicyRecord,
  RulePackageRecord,
  SettlementPolicyRecord,
  VersionStandingEcho,
} from './api';
import {
  authorityLevelLabels,
  authorizedActionLabels,
  commercialDirectionLabels,
  commercialStatusLabels,
  controlFailureDispositionLabels,
  controlKindLabels,
  controlRequirementLabels,
  creditRatioBaseLabels,
  finalOutcomeLabels,
  intakeSourceLabels,
  jointPassConditionLabels,
  labelOf,
  planBindingConversionLabels,
  settlementMethodLabels,
  taxDispositionLabels,
} from './presentation';
import { claimCompensationText } from './claim-compensation-terms';
import { claimDeadlineText, inClaimOrder, minimumMaterialsText } from './claim-deadline-terms';
import { noReferenceTitles, type ReferenceTitles } from './reference-titles';
import { emptyNameDirectory, nameWithId, partyNameOf, type NameDirectory, type RowRefs } from './ref-links';
import { judgmentTypeLabels, ruleCategoryLabels } from './acceptance-rule-package-form';
import type { CatalogueConditions } from '../catalogue-query';
import { versionListConditions, type VersionFacts, type VersionStatusFilter } from './version-groups';
import { versionPeriodText, versionStanding } from './version-period';
import { planIdOfReference } from './publication-form-shared';

/**
 * 这一行对应的读口记录，按册判别（票 party-commercial-uiux/14）：「发新版本」要从记录还原发布表单的草稿，行上只有转写好的
 * 字符串还原不回去。只有有自己发布表单的七本册有；接受前财务控制与接受判断时点策略两本随所属版本发布，没有。
 */
export type PolicySource =
  | { kind: 'ACCEPTANCE_RULE_PACKAGE'; record: RulePackageRecord }
  | { kind: 'PRICE_POLICY'; record: PricePolicyRecord }
  | { kind: 'SETTLEMENT_POLICY'; record: SettlementPolicyRecord }
  | { kind: 'AUTHORIZATION_RULE'; record: AuthorizationRuleRecord }
  | { kind: 'CREDIT_POLICY'; record: CreditPolicyRecord }
  | { kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY'; record: PreAcceptanceFinancialControlPolicyRecord }
  | { kind: 'CUSTOMER_SERVICE_RULE'; record: CustomerServiceRuleRecord };

export interface PolicyRow {
  key: string;
  source?: PolicySource;
  values: Readonly<Record<string, string>>;
  /** 引用别的对象的那几格，页面据它画成链接（票 party-commercial-uiux/07）；行模型只交原值，不碰组件库。 */
  refs?: RowRefs;
  /** 版本排列与「在用」筛选用的几项（票 party-commercial-uiux/08）；声明类两册按所属版本给。 */
  version?: VersionFacts;
}

function col(id: string, header: string, mono = false): ListColumn<PolicyRow> {
  return {
    id,
    header,
    className: mono ? 'font-mono type-body leading-4' : undefined,
    render: (row) => row.values[id] ?? '—',
  };
}

// 按 kind 换列(MCP-3 裁决⑦):各册子的行形状互不相同,列向各随其册。种类命名
// 册子而非商业对象类别;授权规则、信用政策、接受前财务控制策略与客户服务规则几格的名字恰好也是
// 对象类别,不是例外——那几册上列的对象就是那类版本自己(后端 kind 封闭集注释同一句)。
export const kindColumns: Record<CommercialPolicyKind, ListColumn<PolicyRow>[]> = {
  ACCEPTANCE_RULE_PACKAGE: [
    col('identity', '规则包', true),
    col('status', '状态'),
    col('serviceProduct', '服务产品', true),
    col('contract', '客户合同', true),
    col('legalEntity', '公司主体', true),
    col('scope', '适用范围'),
    col('rules', '组装规则'),
    col('allowedIntakeSources', '允许收寄来源'),
    col('intakeQualifications', '收寄资格', true),
    col('finalRules', '完结规则', true),
    col('effective', '有效期', true),
    col('declaredAt', '声明时间', true),
  ],
  PRE_ACCEPTANCE_CONTROL: [
    col('contract', '客户合同', true),
    col('requirement', '接单前要不要做'),
    col('notApplicableBasis', '为什么不用做', true),
    col('declaredAt', '声明时间', true),
  ],
  PRICE_POLICY: [
    col('identity', '政策', true),
    col('status', '状态'),
    col('direction', '方向'),
    col('planRef', '价格表', true),
    col('planDirection', '价格表方向'),
    col('bindingConversion', '绑定转换'),
    col('policyScope', '适用范围'),
    col('caliber', '计价口径'),
    col('effective', '有效期', true),
    col('registeredAt', '登记时间', true),
  ],
  SETTLEMENT_POLICY: [
    col('identity', '政策', true),
    col('status', '状态'),
    col('method', '结算方式'),
    col('legalEntity', '公司主体', true),
    col('counterparty', '相对方', true),
    col('contractLabel', '客户合同', true),
    col('chargeScope', '费用范围', true),
    col('currency', '币种', true),
    col('effective', '有效期', true),
    col('registeredAt', '登记时间', true),
  ],
  AS_OF_POLICY: [
    col('package', '规则包', true),
    col('judgmentType', '判断类型'),
    col('semanticsRef', '判断时点规则'),
    col('policyVersion', '规则版本', true),
    col('declaredAt', '声明时间', true),
  ],
  // 两个请求方各占一列,不并成「取消授权」一栏:「客户可取消」与「运营可取消」是两条
  // 独立授权,合成一栏读不出哪一方缺席。
  AUTHORIZATION_RULE: [
    col('identity', '授权规则', true),
    col('scope', '适用范围'),
    col('status', '状态'),
    col('pricePolicy', '给价卡授权', true),
    col('grant', '授予'),
    col('customerCancellation', '客户取消授权'),
    col('operationsCancellation', '运营取消授权'),
    col('effective', '有效期', true),
    col('publishedAt', '发布时间', true),
  ],
  // 列名取 CONTEXT 原句「信用政策……按责任法人、业务角色、费用类型、金额或比例形成版本」;
  // 金额与比例合成一栏「额度」,因为后端契约是两键恰一在场——分成两列会让每行必有一格空着,
  // 读的人分不出那是「这一格不适用」还是「缺了」。
  CREDIT_POLICY: [
    col('identity', '政策', true),
    col('status', '状态'),
    col('legalEntity', '公司主体', true),
    col('authorityLevel', '授权层级', true),
    col('chargeType', '费用类型', true),
    col('limit', '额度', true),
    col('effective', '有效期', true),
    col('registeredAt', '登记时间', true),
  ],
  // 控制项合成一栏而不是按种类拆列:一版策略里同一种控制可以在多个费用范围上各成一行,
  // 拆成「预付冻结 / 信用校验」两列会把范围与顺序压扁;顺序是正文的一部分,合栏里逐项带上。
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: [
    col('identity', '策略', true),
    col('scope', '适用范围'),
    col('status', '状态'),
    col('contentRegistered', '正文'),
    col('jointPassCondition', '共同通过条件'),
    col('controls', '控制项'),
    col('effective', '有效期', true),
    col('publishedAt', '发布时间', true),
  ],
  // 适用对象一栏而不是「服务产品 / 客户合同」两列:后端契约是两键恰一在场,分成两列会让每行必有一格空着,
  // 读的人分不出那是「这一格不适用」还是「缺了」(判据同信用政策的额度栏);合栏里显哪个就是哪个,不折成
  // 一个「对象」词——同一个标识串作产品与作合同是两件事。几张子表各合成一栏,期限逐项带种类、起算事件、
  // 天数与日历,材料按索赔类型带清单,赔付规则按索赔类型带条款,顺序照后端给的(期限按种类序、材料按索赔类型序)。「适用范围」是
  // 版本壳上的,「规则范围」是正文上的(0023 父行 scope_ref),两处都上列、不抄成一处。
  CUSTOMER_SERVICE_RULE: [
    col('identity', '规则', true),
    col('scope', '适用范围'),
    col('status', '状态'),
    col('contentRegistered', '正文'),
    col('appliesTo', '适用对象', true),
    col('responsibleParty', '责任方', true),
    col('ruleScope', '规则范围'),
    col('claimDeadlines', '索赔期限', true),
    col('minimumMaterials', '最低材料', true),
    col('claimCompensations', '赔付规则', true),
    col('effective', '有效期', true),
    col('publishedAt', '发布时间', true),
  ],
};

// 正文在场与否由服务端的显式布尔说,页面不拿 content 的有无去推:布尔为真而 content 节缺了是响应
// 不合契约,点名而不是折成「—」——那会让一次坏响应长得像一格正常的空(判据同 creditLimitCell)。
// 接受前财务控制策略册与客户服务规则册的「壳 + 正文左连接」同形,这一格两册共用;只读两键,不认册。
function contentRegisteredCell(record: {
  contentRegistered: boolean;
  content?: { registeredAt: string };
}): string {
  if (!record.contentRegistered) return '未登记';
  if (!record.content) return '数据异常：缺正文';
  return `已登记(${formatInstant(record.content.registeredAt)})`;
}

// 控制项三态:未登记 / 已登记且至少一项 / 已登记却零项。第三态按领域规矩不该出现(有父行而零子行
// 是坏数据,内容读口会拒),所以那句写成「已登记,正文为空」而不是一句无害的空话——它是一份坏数据
// 的如实呈现,不该读起来像正常态。未登记那态正是票 admin-write-faces/06 立票时看不见的那一格。
function controlsCell(record: PreAcceptanceFinancialControlPolicyRecord, names: NameDirectory): string {
  if (!record.contentRegistered) return '未登记正文';
  if (!record.content) return '数据异常：缺正文';
  if (record.content.controls.length === 0) return '已登记,正文为空';
  return record.content.controls
    .map(
      (item) =>
        `${item.order}. ${labelOf(controlKindLabels, item.control)}（费用范围 ${item.chargeScope}），` +
        `不通过就${labelOf(controlFailureDispositionLabels, item.onFailure)}，${partyNameOf(names, item.responsibility)}负责`,
    )
    .join('；');
}

// 适用对象四态:未登记正文(壳)、恰一键在场(显哪个就是哪个)、两键皆无、两键皆有。后两态按 0023 的
// CHECK 根本进不了库,读到就是响应不合契约,各自点名——「缺失」与「并存」的续办不同(前者查写侧,后者
// 查读侧转写),不折成同一句。恰一在场时把「服务产品」「客户合同」的名字带上,不合成一个「对象」词:
// 同一个标识串作产品与作合同是两件事,只显标识串会让两类在这一列里长得一模一样。
export function serviceRuleAppliesToCell(record: CustomerServiceRuleRecord): string {
  if (!record.contentRegistered) return '—';
  if (!record.content) return '数据异常：缺正文';
  const { serviceProduct, customerContract } = record.content;
  if (serviceProduct !== undefined && customerContract !== undefined) {
    return '数据异常：适用对象同时填了两项';
  }
  if (serviceProduct !== undefined) return `服务产品:${serviceProduct}`;
  if (customerContract !== undefined) return `客户合同:${customerContract}`;
  return '数据异常：缺适用对象';
}

// 适用对象恰一项时才画链接；两项都在或都缺是数据异常，那一格照旧显异常说法，不挑一项去链。
function serviceRuleRefs(record: CustomerServiceRuleRecord, names: NameDirectory): RowRefs {
  return { ...serviceRuleTargetRef(record), ...responsiblePartyRef(record.content?.responsibleParty, names) };
}

// 责任方是一个单位的标识，哪本册认得就链到哪本册；都不认得时链过去也筛不到，只显标识。
function responsiblePartyRef(id: string | undefined, names: NameDirectory): RowRefs {
  if (id === undefined) return {};
  if (names.legalEntities.has(id)) return { responsibleParty: { kind: 'legal-entity', id } };
  if (names.parties.has(id)) return { responsibleParty: { kind: 'party', id } };
  return {};
}

function serviceRuleTargetRef(record: CustomerServiceRuleRecord): RowRefs {
  const serviceProduct = record.content?.serviceProduct;
  const customerContract = record.content?.customerContract;
  if (serviceProduct !== undefined && customerContract === undefined) {
    return { appliesTo: { kind: 'service-product', id: serviceProduct } };
  }
  if (customerContract !== undefined && serviceProduct === undefined) {
    return { appliesTo: { kind: 'contract', id: customerContract } };
  }
  return {};
}

// 几张子表各自三态:未登记正文 / 已登记且有行 / 已登记而空数组。第三态与控制项那一栏相反,**不是坏
// 数据**:0023 子表可各自为空(几项合起来至少一项由写入把守,那一条在这里判不出、也不该判)。空数组
// 读作什么看正文挂在哪(ADR-0176 决定二):挂服务产品的那一版无行,索赔那一维答未登记;挂客户合同的那一版
// 无行即继承同范围产品版的那一行。两句分开写,同一个空数组在两种版本上恢复动作不同。期限种类用表单那一张
// 词表,与表单、预览同词;起算事件、日历、索赔类型与材料都是引用,原词直显。
export function serviceRuleClaimDeadlinesCell(record: CustomerServiceRuleRecord, titles: ReferenceTitles = noReferenceTitles): string {
  if (!record.contentRegistered) return '未登记正文';
  if (!record.content) return '数据异常：缺正文';
  if (record.content.claimDeadlines.length === 0) return serviceRuleEmptyTableCell(record);
  return inClaimOrder(record.content.claimDeadlines).map((item) => claimDeadlineText({ ...item, days: item.durationDays }, titles)).join(' | ');
}

function serviceRuleEmptyTableCell(record: CustomerServiceRuleRecord): string {
  if (record.content?.customerContract !== undefined) return '沿用产品上的规定';
  return '未登记';
}

export function serviceRuleMinimumMaterialsCell(record: CustomerServiceRuleRecord, titles: ReferenceTitles = noReferenceTitles): string {
  if (!record.contentRegistered) return '未登记正文';
  if (!record.content) return '数据异常：缺正文';
  if (record.content.minimumMaterials.length === 0) return serviceRuleEmptyTableCell(record);
  return record.content.minimumMaterials.map((item) => minimumMaterialsText(item, titles)).join(' | ');
}

export function serviceRuleClaimCompensationsCell(record: CustomerServiceRuleRecord, titles: ReferenceTitles = noReferenceTitles): string {
  if (!record.contentRegistered) return '未登记正文';
  if (!record.content) return '数据异常：缺正文';
  if (record.content.claimCompensations.length === 0) return serviceRuleEmptyTableCell(record);
  return record.content.claimCompensations.map((item) => claimCompensationText(item, titles)).join(' | ');
}

// 额度三态:金额(含 0)、比例、两键都缺。零金额是登记方说出的「授予零信用」,与缺席相反;
// 两键都缺按契约不该出现,点名而不是折成「—」——那会让一次坏响应长得像一格正常的空。
// 比例行带基数(ADR-0129):一个比例不说相对什么不是业务判断依据,所以基数与百分比同显一格;存量比例行没有基数,
// 如实示「基数未声明」——那是结算侧折不出额度、停在待判断的那批,不显成空白让人以为没事。词表没收录的码原样示出。
function creditLimitCell(record: CreditPolicyRecord): string {
  if (record.limitMinor !== undefined) return `金额 ${record.limitMinor}（最小货币单位）`;
  if (record.limitRatioBasisPoints !== undefined) {
    const base = record.ratioBase ? `基数 ${labelOf(creditRatioBaseLabels, record.ratioBase)}` : '基数未声明';
    return `比例 ${record.limitRatioBasisPoints / 100}% · ${base}`;
  }
  return '数据异常：缺额度';
}

// 口径三态:未登记(0010 早于 0022,只有正文没有口径的行是合法状态)/ 已登记 / 布尔说已登记而节缺了(响应不合契约,
// 点名而不是折成「—」,判据同 creditLimitCell)。已登记时两段各显自己的真话:分类缺席是「不适用因而没有」、汇率缺席
// 是「未声明(不涉外币)」——都不是空白,不显成「—」让人去补。体积系数是价卡内容、不在口径上(ADR-0260 决定二);
// 0041 之前销售行登下的那一份如实列出并标「不参与计价」,不抹掉也不显成现行口径的一段。
export function pricePolicyCaliberCell(record: PricePolicyRecord, names: NameDirectory = emptyNameDirectory): string {
  if (!record.caliberDeclared) return '未登记';
  const caliber = record.caliber;
  if (!caliber) return '数据异常：缺计价口径';
  const tax = caliber.taxClassification
    ? `${labelOf(taxDispositionLabels, caliber.taxDisposition)}@${caliber.taxClassification}`
    : labelOf(taxDispositionLabels, caliber.taxDisposition);
  const fx = caliber.fx
    ? `用牌价 ${caliber.fx.quoteType}，按「${names.references.get(caliber.fx.asOfSemantics) ?? caliber.fx.asOfSemantics}」的时点取（规则版本 ${caliber.fx.asOfPolicyVersion}）`
    : '未声明';
  const historical = caliber.historicalVolumetricFactor
    ? `；历史体积系数 ${caliber.historicalVolumetricFactor}（不参与计价）`
    : '';
  return `${tax}；汇率：${fx}${historical}`;
}

// 两族阶段内容声明的三栏各有自己的「空」。「未声明」与「声明了但为空」在数组长度上
// 撞成同一签名,靠服务端给的 *Declared 布尔分——两者的恢复动作相反(前者去登记声明,
// 后者无事可做)。
//
// 允许来源与终局结果两栏的「已声明却为空」按领域规矩根本不该出现(两处都要求至少
// 一行),所以那句写成「已声明,正文为空」而不是一句无害的空话:它是一份坏数据的
// 如实呈现,不该读起来像正常态。资格引用那栏不同——显式声明「无硬资格」是合法的。
function declaredList(declared: boolean, values: string[], emptyNote: string): string {
  if (!declared) return '未声明';
  if (values.length === 0) return emptyNote;
  return values.join('、');
}

// 取消授权按请求方逐格作答,三态各有各的说法。中间那态最容易写错:目录在场而这一方
// 没有行,是这份目录说出的真话——该请求方不许取消——不是配置缺件。把它显示成空白或
// 「未声明」会让人去补一份已经写好的目录,而那份目录正是拒绝的依据。
export function cancellationCell(record: AuthorizationRuleRecord, party: string): string {
  if (!record.cancellationAuthorityDeclared) return '未声明';
  const declaration = record.cancellationAuthorities.find((entry) => entry.party === party);
  return declaration ? `允许:${declaration.ruleReference}` : '不许取消';
}

// 授予一格:动作、授给哪个法人名下的哪个等级。范围与区间各在授予自己身上,与这一版的壳不一定相同,一并写出,
// 免得人拿「适用范围」「有效期」两列去对授予。
export function grantCell(record: AuthorizationRuleRecord, names: NameDirectory = emptyNameDirectory): string {
  const grant = record.authorityGrant;
  if (!grant) return '—';
  return (
    `${labelOf(authorizedActionLabels, grant.action)} · ${partyNameOf(names, grant.legalEntity)} / ${labelOf(authorityLevelLabels, grant.level)}` +
    ` · ${nameWithId(names.scopes, grant.scope)} · ${formatRange(grant.effectiveStartsAt, grant.effectiveEndsAt)}`
  );
}

/** 读面带状态才有的两格；不带时两格都不给，页面不摆状态那一列。 */
function standingOf(record: VersionStandingEcho): { fact?: string; word?: string } {
  if (record.status === undefined) return {};
  const fact = versionStanding({ ...record, status: record.status });
  return { fact, word: labelOf(commercialStatusLabels, fact) };
}
const withStanding = (values: Record<string, string>, record: VersionStandingEcho): Record<string, string> => {
  const { word } = standingOf(record);
  return word === undefined ? values : { ...values, status: word };
};

// 响应体按 kind 判别(api.ts 的联合),各分支读各自的行形。`names` 是按标识查名称的目录,查不到照显标识。
export function rowsOf(body: CommercialPolicyListResponseBody, names: NameDirectory = emptyNameDirectory): PolicyRow[] {
  switch (body.kind) {
    case 'ACCEPTANCE_RULE_PACKAGE':
      return body.policies.map((record) => ({
        key: `package:${record.objectId}@${record.version}`,
        source: { kind: 'ACCEPTANCE_RULE_PACKAGE', record },
        version: { objectId: record.objectId, version: record.version, status: standingOf(record).fact, effectiveStartsAt: record.effectiveStartsAt },
        values: withStanding({
          identity: `${record.objectId}@${record.version}`,
          serviceProduct: record.serviceProduct,
          contract: record.contract === '' ? '本产品默认' : record.contract,
          legalEntity: record.legalEntity,
          scope: nameWithId(names.scopes, record.scope),
          rules: record.rules
            .map((rule) => `${labelOf(ruleCategoryLabels, rule.category)}：${names.references.get(rule.reference) ?? rule.reference}`)
            .join('、'),
          allowedIntakeSources: declaredList(
            record.intakeQualificationDeclared,
            record.allowedIntakeSources.map((source) => labelOf(intakeSourceLabels, source)),
            '已声明,正文为空',
          ),
          intakeQualifications: declaredList(
            record.intakeQualificationDeclared,
            record.intakeQualificationRefs,
            '不设收寄资格',
          ),
          finalRules: declaredList(
            record.finalRulesDeclared,
            record.finalRules.map(
              (final) => `${labelOf(finalOutcomeLabels, final.outcome)}：${final.finalKind}`,
            ),
            '已声明,正文为空',
          ),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          declaredAt: formatInstant(record.declaredAt),
        }, record),
        refs: {
          serviceProduct: { kind: 'service-product', id: record.serviceProduct },
          // 本产品默认没有合同可链。
          ...(record.contract === '' ? {} : { contract: { kind: 'contract', id: record.contract } }),
          legalEntity: { kind: 'legal-entity', id: record.legalEntity },
        },
      }));
    case 'PRE_ACCEPTANCE_CONTROL':
      return body.policies.map((record) => ({
        key: `control:${record.contractObjectId}@${record.contractVersion}`,
        version: { objectId: record.contractObjectId, version: record.contractVersion },
        values: {
          contract: `${record.contractObjectId}@${record.contractVersion}`,
          requirement: labelOf(controlRequirementLabels, record.requirement),
          notApplicableBasis: record.notApplicableBasis ?? '—',
          declaredAt: formatInstant(record.declaredAt),
        },
        refs: { contract: { kind: 'contract', id: record.contractObjectId } },
      }));
    case 'PRICE_POLICY':
      return body.policies.map((record) => ({
        key: `price:${record.objectId}@${record.version}`,
        source: { kind: 'PRICE_POLICY', record },
        version: { objectId: record.objectId, version: record.version, status: standingOf(record).fact, effectiveStartsAt: record.effectiveStartsAt },
        values: withStanding({
          identity: `${record.objectId}@${record.version}`,
          direction: labelOf(commercialDirectionLabels, record.direction),
          planRef: record.planRef,
          planDirection: labelOf(commercialDirectionLabels, record.planDirection),
          bindingConversion: labelOf(planBindingConversionLabels, record.bindingConversion),
          policyScope: nameWithId(names.scopes, record.policyScope),
          caliber: pricePolicyCaliberCell(record, names),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          registeredAt: formatInstant(record.registeredAt),
        }, record),
        refs: { planRef: { kind: 'price-card', id: planIdOfReference(record.planRef) } },
      }));
    case 'SETTLEMENT_POLICY':
      return body.policies.map((record) => ({
        key: `settlement:${record.objectId}@${record.version}`,
        source: { kind: 'SETTLEMENT_POLICY', record },
        version: { objectId: record.objectId, version: record.version, status: standingOf(record).fact, effectiveStartsAt: record.effectiveStartsAt },
        values: withStanding({
          identity: `${record.objectId}@${record.version}`,
          method: labelOf(settlementMethodLabels, record.method),
          legalEntity: record.legalEntity,
          counterparty: record.counterparty,
          contractLabel: record.contractLabel,
          chargeScope: record.chargeScope,
          // 币种经基础数据目录译成「人民币（CNY）」，查不到原样显示（ADR-0335 决定七）；搜索仍按码命中，括号里有码。
          currency: currencyLabel(record.currency),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          registeredAt: formatInstant(record.registeredAt),
        }, record),
        refs: {
          legalEntity: { kind: 'legal-entity', id: record.legalEntity },
          counterparty: { kind: 'party', id: record.counterparty },
        },
      }));
    case 'AS_OF_POLICY':
      return body.policies.map((record) => ({
        key: `as-of:${record.rulePackageObjectId}@${record.rulePackageVersion}:${record.judgmentType}`,
        version: { objectId: record.rulePackageObjectId, version: record.rulePackageVersion },
        values: {
          package: `${record.rulePackageObjectId}@${record.rulePackageVersion}`,
          judgmentType: labelOf(judgmentTypeLabels, record.judgmentType),
          semanticsRef: names.references.get(record.semanticsRef) ?? record.semanticsRef,
          policyVersion: record.policyVersion,
          declaredAt: formatInstant(record.declaredAt),
        },
        refs: { package: { kind: 'rule-package', id: record.rulePackageObjectId } },
      }));
    case 'AUTHORIZATION_RULE':
      return body.policies.map((record) => ({
        key: `authz:${record.objectId}@${record.version}`,
        source: { kind: 'AUTHORIZATION_RULE', record },
        version: {
          objectId: record.objectId,
          version: record.version,
          status: versionStanding(record),
          effectiveStartsAt: record.effectiveStartsAt,
        },
        values: {
          identity: `${record.objectId}@${record.version}`,
          scope: nameWithId(names.scopes, record.scope),
          status: labelOf(commercialStatusLabels, versionStanding(record)),
          pricePolicy: record.pricePolicy ?? '不授权',
          grant: grantCell(record, names),
          customerCancellation: cancellationCell(record, 'CUSTOMER'),
          operationsCancellation: cancellationCell(record, 'OPERATIONS'),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          publishedAt: formatInstant(record.publishedAt),
        },
        refs: record.pricePolicy ? { pricePolicy: { kind: 'price-policy', id: record.pricePolicy } } : undefined,
      }));
    case 'CREDIT_POLICY':
      return body.policies.map((record) => ({
        key: `credit:${record.objectId}@${record.version}`,
        source: { kind: 'CREDIT_POLICY', record },
        version: { objectId: record.objectId, version: record.version, status: standingOf(record).fact, effectiveStartsAt: record.effectiveStartsAt },
        values: withStanding({
          identity: `${record.objectId}@${record.version}`,
          legalEntity: record.legalEntity,
          authorityLevel: record.authorityLevel,
          chargeType: record.chargeType,
          limit: creditLimitCell(record),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          registeredAt: formatInstant(record.registeredAt),
        }, record),
        refs: { legalEntity: { kind: 'legal-entity', id: record.legalEntity } },
      }));
    case 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY':
      return body.policies.map((record) => ({
        key: `control-policy:${record.objectId}@${record.version}`,
        source: { kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', record },
        version: {
          objectId: record.objectId,
          version: record.version,
          status: versionStanding(record),
          effectiveStartsAt: record.effectiveStartsAt,
        },
        values: {
          identity: `${record.objectId}@${record.version}`,
          scope: nameWithId(names.scopes, record.scope),
          status: labelOf(commercialStatusLabels, versionStanding(record)),
          contentRegistered: contentRegisteredCell(record),
          jointPassCondition: record.content
            ? labelOf(jointPassConditionLabels, record.content.jointPassCondition)
            : '—',
          controls: controlsCell(record, names),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          publishedAt: formatInstant(record.publishedAt),
        },
      }));
    case 'CUSTOMER_SERVICE_RULE':
      return body.policies.map((record) => ({
        key: `service-rule:${record.objectId}@${record.version}`,
        source: { kind: 'CUSTOMER_SERVICE_RULE', record },
        version: {
          objectId: record.objectId,
          version: record.version,
          status: versionStanding(record),
          effectiveStartsAt: record.effectiveStartsAt,
        },
        values: {
          identity: `${record.objectId}@${record.version}`,
          scope: nameWithId(names.scopes, record.scope),
          status: labelOf(commercialStatusLabels, versionStanding(record)),
          contentRegistered: contentRegisteredCell(record),
          appliesTo: serviceRuleAppliesToCell(record),
          responsibleParty: record.content?.responsibleParty ?? '—',
          ruleScope: record.content ? nameWithId(names.scopes, record.content.scope) : '—',
          claimDeadlines: serviceRuleClaimDeadlinesCell(record, names.references),
          minimumMaterials: serviceRuleMinimumMaterialsCell(record, names.references),
          claimCompensations: serviceRuleClaimCompensationsCell(record, names.references),
          effective: versionPeriodText(record.effectiveStartsAt, record.effectiveEndsAt, record),
          publishedAt: formatInstant(record.publishedAt),
        },
        refs: serviceRuleRefs(record, names),
      }));
  }
}

// 各册按对象号翻页，同一对象的各版才不被页界拆开；随所属版本发布的两本册按所挂靠的合同、规则包对象号（读口各自声明的维名）。
const policyGroupSorts: Record<CommercialPolicyKind, string> = {
  ACCEPTANCE_RULE_PACKAGE: 'objectId',
  PRE_ACCEPTANCE_CONTROL: 'contractObjectId',
  PRICE_POLICY: 'objectId',
  SETTLEMENT_POLICY: 'objectId',
  AS_OF_POLICY: 'rulePackageObjectId',
  AUTHORIZATION_RULE: 'objectId',
  CREDIT_POLICY: 'objectId',
  PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY: 'objectId',
  CUSTOMER_SERVICE_RULE: 'objectId',
};

/**
 * 这本册能不能按状态筛。三本以版本壳为行的一直能；规则包、价格、结算、信用四本看读回来的行上带没带状态——不带的服务端也不认
 * 这一维，送了答 400。`body` 是不带条件读回的那一页：筛空了的一页上没有行，看不出来。
 */
export function policyKindHasVersionStatus(kind: CommercialPolicyKind, body: CommercialPolicyListResponseBody | null = null): boolean {
  if (kind === 'AUTHORIZATION_RULE' || kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' || kind === 'CUSTOMER_SERVICE_RULE') return true;
  return (body?.policies ?? []).some((row) => 'status' in row && row.status !== undefined);
}

/** 读面不带状态时不摆那一列：一列全空，看着像每一条都没有状态。 */
export function policyColumns(kind: CommercialPolicyKind, withStatus: boolean): ListColumn<PolicyRow>[] {
  return withStatus ? kindColumns[kind] : kindColumns[kind].filter((column) => column.id !== 'status');
}

/** 一本政策册一问的条件（册子选择器由 api.ts 的 commercialPolicyConditions 加上）：检索词、「在用 / 其余」（只带状态的册有）与按对象号排。 */
export function policyListConditions(kind: CommercialPolicyKind, keyword: string, filter: VersionStatusFilter, withStatus = policyKindHasVersionStatus(kind)): CatalogueConditions {
  return versionListConditions(keyword, withStatus ? filter : 'all', policyGroupSorts[kind]);
}
