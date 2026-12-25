import { minuteOfDayText, type GuidedFieldSpec, type GuidedFormDefinition } from '../../components/guided-form/guided-forms';
import { formatMoney, minorOfMajor } from './money';
import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';
import { feeItemWithCode } from './fee-item-names';
import { knownChargeCodeName } from '../../vocabulary/status';

/**
 * 结算参数页（GET /settlement-parameters 读、POST /settlement-parameter-registrations 登）的册表与词表。
 *
 * 册名取受控批量口 parcel-settlement-register 的命令名，读口、登记口与这里同一个词。各格的取值都是租户取值：表单不预填任何
 * 账户、费用项目或时点，只给封闭词的下拉。纯 TypeScript，node:test 直接测。
 */

export type ParameterGroup = 'accounts' | 'billing' | 'confirmation' | 'payable-audit' | 'operating';

export const parameterGroupLabels: Record<ParameterGroup, string> = {
  accounts: '账户',
  billing: '计费',
  confirmation: '确认与对账',
  'payable-audit': '应付审核',
  operating: '经营口径',
};

export interface ParameterColumn {
  /** 读口交回的列名（库表列名）。 */
  field: string;
  label: string;
}

export interface ParameterRegister {
  id: string;
  label: string;
  group: ParameterGroup;
  /** 这本册管什么、登了之后哪一步才走得动——给财务看的一句。 */
  purpose: string;
  columns: readonly ParameterColumn[];
  form: GuidedFormDefinition;
  /** 同一个键换内容是追加一版、不答冲突的册，照实说怎么改；没有就是「答冲突」那句。 */
  revisedBy?: string;
  /** 表单交的与登记口收的不同形时，提交前换一道（金额按元填、口上收最小单位）；没有就原样交。 */
  toSnapshot?: (snapshot: unknown) => unknown;
  /**
   * 在别的页维护的册：这里只摆登了什么、给去那一页的路，登记入口不在这里摆。同一件事两处都能登，就有两套口径。
   * form 仍留着：它写明登记口收的那一份长什么样。
   */
  maintainedOn?: { href: string; label: string; what: string };
}

/** 上限这一格的本地检查：照元写，小数位不多于币种的；0 也是一份登记（每一行都要升级），不拦。 */
function ceilingProblem(raw: string, currency: string, names: RefdataNames): string | null {
  const scale = currencyMinorScale(currency, names);
  if (scale === undefined) return '先填币种；币种的小数位还没读到时稍后再填';
  return minorOfMajor(raw, scale) === null ? (scale === 0 ? '上限照元写，这个币种没有小数' : `上限照元写，例如 1000.00；小数至多 ${scale} 位`) : null;
}

/** 升级上限：表单里的 `ceiling` 是元，登记口收 `ceilingMinor`（最小单位的整数）。换不成的原样交，由服务端答格式不对。 */
export function ceilingSnapshot(snapshot: unknown, names: RefdataNames = currentRefdataNames()): unknown {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot) || !('ceiling' in snapshot)) return snapshot;
  const { ceiling, ...rest } = snapshot as Record<string, unknown>;
  const scale = currencyMinorScale(String(rest.currency ?? ''), names);
  const minor = scale === undefined ? null : minorOfMajor(String(ceiling ?? ''), scale);
  return { ...rest, ceilingMinor: minor === null ? ceiling : Number(minor) };
}

/** 封闭词的中文。集外取值原样回显：坏数据该露出来。 */
export const parameterValueLabels: Record<string, string> = {
  RECEIVABLE: '应收',
  PAYABLE: '应付',
  NETWORK_INTAKE_ADOPTED: '收寄采用时',
  EFFECTIVE_DELIVERY_FINALIZED: '妥投定案时',
  SHIPMENT_MEMBERS_INTAKE_ADOPTED: '委托各件收寄齐时',
  PER_PARCEL_SELL_TRIAL_SUM: '逐件试算求和',
  OCCURRENCE_FORMED: '发生项形成时',
  ACTUAL_FULFILLMENT: '实际履约',
  CUSTOMS_CLEARANCE: '报关（海关全部放行）',
  BOOKING: '订舱',
  CANCELLATION: '取消',
  FAILED_ATTEMPT: '派送未成',
  WAREHOUSE_WORK_OCCURRED: '仓内作业发生',
  RETURN_COMPLETED: '退件完成',
  SERVICE_TERMINATED: '服务终止',
  PARCEL_LOST: '包裹丢失',
  REGULATORY_DISPOSITION_EXECUTED: '监管处置已执行',
  SOURCE_OCCURRED: '按发生日',
  CHARGE_CONFIRMED: '按确认日',
  CONFIRM: '确认费用',
  CUT_OFF: '截单出账',
  DAILY: '按日',
  WEEKLY: '按周',
  MONTHLY: '按月',
  BY_WEIGHT: '按重',
  BY_PIECE: '按件',
  BY_REVENUE: '按收入',
  NOT_APPLICABLE: '不分摊',
  true: '采用',
  false: '不采用',
};

const options = (...values: string[]) => values.map((value) => ({ value, label: `${parameterValueLabels[value]}（${value}）` }));

const text = (path: string, label: string, extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'text',
  required: true,
  ...extra,
});

const select = (path: string, label: string, values: string[], extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec => ({
  path,
  label,
  kind: 'select',
  required: true,
  options: options(...values),
  ...extra,
});

const account = text('accountId', '结算账户', { hint: '账户册上已登记的结算账户编号' });
const pricingScope = text('pricingScopeId', '计价范围', { required: false, hint: '只对这一个计价范围生效时填；不填即这一户全部计价范围' });
const feeItem = text('feeItem', '费用项目', { hint: '从费用项目目录里选；目录里没有的，先到「账务 › 费用项目」登记' });
const supplier = text('supplierId', '供应商');
const legalEntity = text('legalEntityId', '本公司主体');
const currency = text('currency', '币种', { placeholder: 'CNY' });

const weekdayWords = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export const parameterRegisters: readonly ParameterRegister[] = [
  {
    id: 'settlement-account',
    label: '结算账户',
    group: 'accounts',
    purpose: '和谁、以哪个主体、用什么币种结算。费用要落到账户上才算得出来。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'direction', label: '方向' },
      { field: 'legal_entity_id', label: '本公司主体' },
      { field: 'counterparty_id', label: '对方' },
      { field: 'currency', label: '币种' },
      { field: 'settlement_policy_id', label: '结算政策' },
      { field: 'responsibility_basis', label: '依据' },
    ],
    form: {
      fields: [
        text('accountId', '账户编号'),
        select('direction', '方向', ['RECEIVABLE', 'PAYABLE']),
        legalEntity,
        // 计费按采用的结算政策上写的主体、对方、币种与政策编号拼账户键来找账户，
        // 对方是那份政策上的客户或供应商（参与方），不是客户账户；照客户账户填会找不到账户而停在待处理。
        text('counterpartyId', '对方', { hint: '与结算政策上写的对方一致：应收填客户、应付填供应商的参与方编号，不是客户账户编号' }),
        currency,
        text('settlementPolicyId', '结算政策', { hint: '从已发布的结算政策里挑；选中后本公司主体、对方、币种照这份政策带上，改得有一格不同，计费就找不到这个账户' }),
        text('payerId', '付款方', { required: false, hint: '付款方与对方不同时填' }),
        text('responsibilityBasis', '依据', { hint: '合同或协议编号' }),
      ],
    },
  },
  {
    id: 'supplier-payable-account',
    label: '供应商应付账户',
    group: 'accounts',
    purpose: '供应商账单审核通过后，应付记到哪个账户上。',
    columns: [
      { field: 'supplier_id', label: '供应商' },
      { field: 'legal_entity_id', label: '本公司主体' },
      { field: 'currency', label: '币种' },
      { field: 'account_id', label: '应付账户' },
    ],
    form: { fields: [supplier, legalEntity, currency, text('accountId', '应付账户', { hint: '账户册上方向为应付的结算账户' })] },
  },
  {
    id: 'pre-acceptance-estimate-adoption',
    label: '受理前估价',
    group: 'accounts',
    purpose: '预付或授信的客户，下单受理前按什么口径估一笔金额来冻结或占用。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'form', label: '口径' },
      { field: 'pricing_scope_id', label: '计价范围' },
    ],
    form: { fields: [account, select('form', '口径', ['PER_PARCEL_SELL_TRIAL_SUM']), pricingScope] },
  },
  {
    id: 'sell-billing-moment-adoption',
    label: '计费时点',
    group: 'billing',
    purpose: '一户的运单在哪个时点形成客户费用。没登，运单走完了也不出费用。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'billing_moment', label: '计费时点' },
      { field: 'pricing_scope_id', label: '计价范围' },
    ],
    form: { fields: [account, select('billingMoment', '计费时点', ['NETWORK_INTAKE_ADOPTED', 'EFFECTIVE_DELIVERY_FINALIZED']), pricingScope] },
  },
  {
    id: 'shipment-billing-moment-adoption',
    label: '委托计费时点',
    group: 'billing',
    purpose: '按整票委托计费的户：委托下各件都收寄齐时形成一笔费用。和逐件计费的户二选一。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'billing_moment', label: '计费时点' },
      { field: 'pricing_scope_id', label: '计价范围' },
    ],
    form: { fields: [account, select('billingMoment', '计费时点', ['SHIPMENT_MEMBERS_INTAKE_ADOPTED']), pricingScope] },
  },
  {
    id: 'fee-item',
    label: '费用项目',
    group: 'billing',
    purpose:
      '费用代码的归类：每个费用代码在「账务 › 费用代码」页归入这里的一项。确认条件、归属日、分摊规则、成本触发和人工登记的成本都按费用项目登，' +
      '只认这里登过的编码；各页按名称显示。编码登了就不改。在「账务 › 费用项目」页登记与改名。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    revisedBy: '改名照同一个编码再登一次，追加一版，旧名称留在记录里；同一编码、同一名称再登读回原样。',
    columns: [
      { field: 'fee_item', label: '编码' },
      { field: 'name', label: '名称' },
      { field: 'revision', label: '版次' },
    ],
    form: {
      fields: [
        text('feeItem', '编码', { placeholder: 'IDP-FEE-FREIGHT', hint: '大写字母、数字、点、横线或下划线；给已有的编码改名就选它' }),
        text('name', '名称', { placeholder: '运费', hint: '各页显示的名字，至多 40 字' }),
      ],
    },
  },
  {
    id: 'fee-item-mapping',
    label: '费用项目映射',
    group: 'billing',
    purpose: '价卡算出的每个费用代码，记成本公司的哪个费用项目。缺一个代码，那一笔就停在映射不全。在「账务 › 费用代码」页逐码归入。',
    maintainedOn: { href: '#/charge-codes', label: '账务 › 费用代码', what: '去归类' },
    columns: [
      { field: 'pricing_charge_code', label: '计价费用代码' },
      { field: 'fee_item', label: '费用项目' },
      { field: 'basis_ref', label: '依据' },
    ],
    form: {
      fields: [
        text('pricingChargeCode', '计价费用代码', { placeholder: 'BASE_FREIGHT', hint: '只能选「账务 › 费用代码」里登过的代码' }),
        feeItem,
        text('basisRef', '依据'),
      ],
    },
  },
  {
    id: 'buy-evaluation-trigger',
    label: '供应商成本触发',
    group: 'billing',
    purpose: '发生哪种事时，按供应商协议估一笔预期成本：运输环节的几种，以及海关全部放行（报关费）。',
    columns: [
      { field: 'occurrence_reason', label: '发生原因' },
      { field: 'moment', label: '时点' },
      { field: 'fee_item_ref', label: '费用项目' },
      { field: 'revision', label: '版次' },
    ],
    form: {
      fields: [
        select('occurrenceReason', '发生原因', ['ACTUAL_FULFILLMENT', 'BOOKING', 'CANCELLATION', 'FAILED_ATTEMPT', 'CUSTOMS_CLEARANCE']),
        select('moment', '时点', ['OCCURRENCE_FORMED']),
        { ...feeItem, required: false },
      ],
    },
  },
  {
    id: 'reweigh-adjustment-adoption',
    label: '实测差异调整',
    group: 'billing',
    purpose: '收寄实测重量与下单申报不一致时，自动按实测补收或退还差额。不登就不自动调。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'basis', label: '依据' },
    ],
    form: { fields: [account, text('basis', '依据', { hint: '合同条款或客户确认的编号' })] },
  },
  {
    id: 'charge-confirmation-condition',
    label: '确认条件',
    group: 'confirmation',
    purpose: '一个费用项目要等到哪件事发生才能确认。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    columns: [
      { field: 'fee_item', label: '费用项目' },
      { field: 'required_basis_kind', label: '要等的事' },
    ],
    form: { fields: [feeItem, select('basisKind', '要等的事', ['EFFECTIVE_DELIVERY_FINALIZED', 'WAREHOUSE_WORK_OCCURRED'])] },
  },
  {
    id: 'final-outcome-charge-rate',
    label: '未签收收费比例',
    group: 'confirmation',
    purpose:
      '包裹没签收就结束了（退件、终止、丢失、监管处置），这个费用项目按原费用收几成。没登的停着等登记，不会默认收或不收；改比例追加一版，只管之后结束的包裹。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    columns: [
      { field: 'fee_item', label: '费用项目' },
      { field: 'outcome_kind', label: '怎么结束的' },
      { field: 'revision', label: '第几版' },
      { field: 'rate_bps', label: '收几成' },
      { field: 'basis', label: '依据' },
    ],
    form: {
      fields: [
        feeItem,
        select('outcome', '怎么结束的', ['RETURN_COMPLETED', 'SERVICE_TERMINATED', 'PARCEL_LOST', 'REGULATORY_DISPOSITION_EXECUTED']),
        { path: 'rateBps', label: '收费比例（万分比）', kind: 'integer', required: true, allowZero: true, hint: '0 是不收，10000 是全收，15000 是另加五成' },
        text('basis', '依据', { hint: '合同条款或价目说明的编号' }),
      ],
    },
  },
  {
    id: 'charge-attribution',
    label: '归属日',
    group: 'confirmation',
    purpose: '一个费用项目按哪一天归进账期。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    columns: [
      { field: 'fee_item', label: '费用项目' },
      { field: 'form', label: '归属日' },
    ],
    form: { fields: [feeItem, select('form', '归属日', ['SOURCE_OCCURRED', 'CHARGE_CONFIRMED'])] },
  },
  {
    id: 'settlement-moment',
    label: '结算时点',
    group: 'confirmation',
    purpose: '放行哪几步结算动作：确认费用、截单出账。没登的那一步在费用页、对账页上会被拦下。',
    columns: [{ field: 'moment', label: '放行的一步' }],
    form: { fields: [select('moment', '放行的一步', ['CONFIRM', 'CUT_OFF'])] },
  },
  {
    id: 'statement-arrangement',
    label: '对账安排',
    group: 'confirmation',
    purpose: '一户按哪个时区、每天几点截单。改了只作用于此后的归属日。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'timezone_name', label: '时区' },
      { field: 'cutoff_minute', label: '截单时刻' },
      { field: 'revision', label: '版次' },
    ],
    form: {
      fields: [
        account,
        text('timeZone', '时区', { placeholder: 'Asia/Shanghai' }),
        // 登记口收当天第几分钟；人照钟点填，换算在表单那一格里做。
        { path: 'cutoffMinute', label: '截单时刻', kind: 'minute-of-day', required: true, hint: '按上面那个时区的钟点，几点几分截单（如 18:00）' },
      ],
    },
  },
  {
    id: 'statement-cycle',
    label: '对账周期',
    group: 'confirmation',
    purpose: '一户每一期截到哪一天：按日、按周几、按每月几号。',
    columns: [
      { field: 'account_id', label: '账户' },
      { field: 'cycle_kind', label: '周期' },
      { field: 'closing_weekday', label: '周截日' },
      { field: 'closing_month_day', label: '月截日' },
      { field: 'since_date', label: '起算日' },
    ],
    form: {
      fields: [
        account,
        select('kind', '周期', ['DAILY', 'WEEKLY', 'MONTHLY']),
        { path: 'closingWeekday', label: '周截日', kind: 'integer', allowZero: true, hint: '按周时填：0 星期日，1 星期一……6 星期六' },
        { path: 'closingMonthDay', label: '月截日', kind: 'integer', allowZero: true, hint: '按月时填：1 到 28 号，0 为月末' },
        { path: 'since', label: '起算日', kind: 'date', required: true },
      ],
      validate: (_values, payload) => {
        if (payload.kind === 'WEEKLY' && payload.closingWeekday === undefined) return '按周要填周截日';
        if (payload.kind === 'MONTHLY' && payload.closingMonthDay === undefined) return '按月要填月截日';
        if (payload.kind !== 'WEEKLY' && payload.closingWeekday !== undefined) return '不是按周，请把周截日清空';
        if (payload.kind !== 'MONTHLY' && payload.closingMonthDay !== undefined) return '不是按月，请把月截日清空';
        return null;
      },
    },
  },
  {
    id: 'supplier-audit-authority',
    label: '审核授权',
    group: 'payable-audit',
    purpose: '一家供应商的账单由哪一位操作者审核：通过与拒绝只由他提交，别人点了会答不是审核人。',
    columns: [
      { field: 'supplier_id', label: '供应商' },
      { field: 'legal_entity_id', label: '本公司主体' },
      { field: 'auditor_id', label: '审核人' },
    ],
    form: { fields: [supplier, legalEntity, text('auditorId', '审核人')] },
  },
  {
    id: 'audit-escalation-ceiling',
    label: '升级上限',
    group: 'payable-audit',
    // 比的是整行的已匹配金额，不是差额（dox/contexts/settlement-accounting.md「供应商账单与审核」）。
    purpose: '账单一行的已匹配金额超过这个数，审核人不能自己放行，要升级；上限 0 也是一份登记，每一行都要升级。',
    columns: [
      { field: 'supplier_id', label: '供应商' },
      { field: 'legal_entity_id', label: '本公司主体' },
      { field: 'currency', label: '币种' },
      { field: 'ceiling_minor', label: '上限' },
    ],
    form: {
      fields: [
        supplier,
        legalEntity,
        currency,
        { path: 'ceiling', label: '上限', kind: 'decimal', required: true, hint: '照元写，例如 1000.00' },
      ],
      validate: (_values, payload) => ceilingProblem(String(payload.ceiling ?? ''), String(payload.currency ?? ''), currentRefdataNames()),
    },
    toSnapshot: ceilingSnapshot,
  },
  {
    id: 'operating-basis-adoption',
    label: '经营口径',
    group: 'operating',
    purpose: '经营核算按哪几种口径出数：按预估、按已确认。',
    columns: [
      { field: 'adopt_estimated', label: '预估口径' },
      { field: 'adopt_confirmed', label: '已确认口径' },
    ],
    form: {
      fields: [
        { path: 'estimated', label: '采用预估口径', kind: 'boolean' },
        { path: 'confirmed', label: '采用已确认口径', kind: 'boolean' },
      ],
    },
  },
  {
    id: 'operating-conversion',
    label: '本位币换算',
    group: 'operating',
    // 汇率序列本身不写是哪两种币，「这种外币用哪条」由租户登，页面不从序列编号猜。
    purpose:
      '客户费用与各段成本币种不同时，各笔照它那一刻的在用汇率折成本位币再算毛利。一户一种本位币；每种外币登一行，指一条计价里已复核的汇率序列（1 单位外币折多少本位币）。',
    columns: [
      { field: 'from_currency', label: '外币' },
      { field: 'reporting_currency', label: '本位币' },
      { field: 'series_id', label: '汇率序列' },
    ],
    form: {
      fields: [
        text('fromCurrency', '外币', { placeholder: 'SGD' }),
        text('reportingCurrency', '本位币', { placeholder: 'CNY', hint: '一户只能有一种；登过之后再登别的算冲突' }),
        text('seriesId', '汇率序列', { hint: '计价「参考序列」里汇率那一种的序列编号，取值须是 1 单位外币折多少本位币' }),
      ],
    },
  },
  {
    id: 'allocation-fee-item-rule',
    label: '共享金额分摊规则',
    group: 'operating',
    // 挂在费用项目上而不是逐条来源：同一种钱该怎么摊是租户对这项费用的口径（dox/decisions.md「包裹的直接成本经营结果」）。
    purpose:
      '一车拉多票的干线、集运单元、订舱上的供应商成本，与按票计的客户费用，按它的费用项目找这里登的分摊规则版本，再按那一版的分法分到各件包裹。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    columns: [
      { field: 'fee_item', label: '费用项目' },
      { field: 'rule_version', label: '分摊规则版本' },
    ],
    form: {
      fields: [
        feeItem,
        text('ruleVersion', '分摊规则版本', { hint: '本公司给这条规则起的编号与版本，例如 RULE-FREIGHT/v1；分法在「分摊分法」里登' }),
      ],
    },
  },
  {
    id: 'allocation-form',
    label: '分摊分法',
    group: 'operating',
    purpose: '一版分摊规则按什么分：按重取各件计费评价上的计价重量，按件每件一份，按收入取各件直接记在它上面的客户费用。不分摊也要登一行。',
    maintainedOn: { href: '#/fee-items', label: '账务 › 费用项目', what: '去维护' },
    columns: [
      { field: 'rule_version', label: '分摊规则版本' },
      { field: 'form', label: '分法' },
    ],
    form: {
      fields: [
        text('ruleVersion', '分摊规则版本'),
        select('form', '分法', ['BY_WEIGHT', 'BY_PIECE', 'BY_REVENUE', 'NOT_APPLICABLE']),
      ],
    },
  },
];

/** 登记口答复的中文。 */
export const parameterOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  ALREADY_REGISTERED: '此前已登记过同样的内容',
  CONFLICT: '同一格已登过不同的内容，不覆盖；要改请联系实施核对',
  TARGET_MISSING: '指向的对象还没登记：照原因先登它，再交这一行',
  CURRENCY_NOT_ENABLED: '这个币种本公司还没启用',
  INPUT_NOT_ACCEPTED: '有一格不成立，没有登记：照原因改了再交',
};

/** 停着的计费：停在哪里、为什么。停因的中文说到「去补哪一格」为止。 */
export const stallCauseLabels: Record<string, string> = {
  SELL_BILLING_MOMENT_NOT_ADOPTED: '这一户还没登计费时点',
  SELL_BILLING_MOMENT_SCOPE_ABSENT: '计费时点没登到这个计价范围',
  SETTLEMENT_ACCOUNT_NOT_REGISTERED: '结算账户还没登记',
  SETTLEMENT_POLICY_NOT_ADOPTED: '结算政策还没采用',
  PARCEL_HAS_NO_COMMERCIAL_RESOLUTION: '运单没有归到客户账户',
  OCCURRENCE_REASON_NOT_REGISTERED: '这种发生原因还没登供应商成本触发',
  FEE_ITEM_NOT_REGISTERED: '费用项目还没登',
  FEE_ITEM_MAPPING_INCOMPLETE: '有计价费用代码还没映射到费用项目，或折扣单独归了一个项目',
  REWEIGH_ADJUSTMENT_NOT_ADOPTED: '实测差异调整还没采用',
  REWEIGH_ADJUSTMENT_EXCEEDS_CHARGE: '实测差异退还超过了费用本身',
  PRICE_CARD_NOT_CONFIGURED: '没有可用的价卡',
  PRICE_CARD_APPLICABILITY_CONFLICT: '同时有两张价卡适用',
  PRICING_INPUT_UNAVAILABLE: '计价要用的重量或地址还没有',
  EVALUATION_PENDING_JUDGMENT: '计价待人工判断',
  EVALUATION_UNRATABLE: '价卡算不出这一件',
  EVALUATION_CONFLICT: '计价结果冲突',
  EVALUATION_FAILED: '计价失败',
  AMOUNT_ROUNDING_UNDECLARED: '价卡这一版没声明金额取整，按它算出的费用进不了账：到「价格表」点「改出新版」补上并发布，再把这一版收尾（后继截止或退役）',
  CONVERSION_STEP_MISSING: '缺币种折算',
};

export const stallSourceLabels: Record<string, string> = {
  SELL_INITIATION: '客户费用 · 还没发起计价',
  SELL_REQUEST: '客户费用 · 计价停下',
  BUY_INITIATION: '供应商成本 · 还没发起计价',
  BUY_REQUEST: '供应商成本 · 计价停下',
};

export interface SettlementParameterRow {
  register: string;
  fields: Record<string, string>;
}

/** 一格的显示文字：封闭词译中文，周截日译星期几，时刻截到分钟，上限按同一行的币种写成主单位。 */
export function parameterCellText(field: string, value: string | undefined, row: Record<string, string> = {}, register = ''): string {
  const catalogue = register === 'fee-item';
  // 费用项目目录上迁移收进来的编码没有名称：说清是还没起名，不是一格空着。
  if (catalogue && field === 'name' && (value === undefined || value === '')) return '还没起名';
  if (value === undefined || value === '') return '—';
  // 别的册上的费用项目按目录上的名称显示；目录册自己名称另占一列，编码列只摆编码。
  if ((field === 'fee_item' || field === 'fee_item_ref') && !catalogue) return feeItemWithCode(value);
  if (field === 'pricing_charge_code') return pricingChargeCodeText(value);
  if (field === 'ceiling_minor') return formatMoney(value, row.currency ?? '');
  if (field === 'closing_weekday') return weekdayWords[Number(value)] ?? value;
  if (field === 'closing_month_day') return value === '0' ? '月末' : `${value} 号`;
  if (field === 'rate_bps') return Number(value) === 0 ? '不收' : `${Number(value) / 100}%`;
  if (field === 'cutoff_minute') return minuteOfDayText(value);
  return parameterValueLabels[value] ?? value;
}

/**
 * 计价费用代码按计价「费用代码」目录上的名称显示（目录没读回或没起名落参考译法），带上代码本身：映射是代码对费用项目，财务核的
 * 时候两样都要看得见。名称归计价，映射不另起一个名称，免得同一个码在两处叫法不同。都查不到的码照码显示。
 */
export function pricingChargeCodeText(code: string): string {
  const label = knownChargeCodeName(code);
  return label ? `${label}（${code}）` : code;
}

export function rowsOfRegister(rows: readonly SettlementParameterRow[], register: string): SettlementParameterRow[] {
  return rows.filter((row) => row.register === register);
}

export function registersOfGroup(group: ParameterGroup): ParameterRegister[] {
  return parameterRegisters.filter((register) => register.group === group);
}

export function stallCauseText(cause: string | undefined): string {
  if (!cause) return '—';
  return stallCauseLabels[cause] ?? cause;
}
