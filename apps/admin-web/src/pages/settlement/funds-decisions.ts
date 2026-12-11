// 收付款核销页的三张决定表单：资金映射、核销、撤销核销（dox/decisions.md「结算与经营核算」）。纯 TypeScript，node:test 直接测。
// 形状以 internal/settlementaccounting/adapters/registrationjson 的 funds_mapping.go 与 funds_application.go 为准；租户取登录
// 操作者，提交人由服务端记下。金额在页面上按主单位填，提交前按币种目录的小数位换成最小单位——财务照回单读的是元，不是分。

import type { GuidedFormDefinition, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { RegistrationResponseBody, RegistrationTarget } from '../../components/registration';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { currencyMinorScale, currentRefdataNames, type RefdataNames } from '../refdata-names';
import type { CustomerStatementRecord, ExternalFundsFactRecord } from './api';
import { formatMoney, minorOfMajor } from './money';

export const fundsMappingEndpoint = '/settlement-funds-mapping-registrations';
export const fundsApplicationEndpoint = '/settlement-funds-application-registrations';
export const fundsReversalEndpoint = '/settlement-funds-application-reversal-registrations';

/** 三步各一种授予，原词取自 accessidentity.DecisionFundsMapping 那一组。 */
export const fundsMappingDecision = 'FUNDS_MAPPING';
export const fundsApplicationDecision = 'FUNDS_APPLICATION';
export const fundsReversalDecision = 'FUNDS_APPLICATION_REVERSAL';

/** 核销目标的封闭集，词与 registrationjson.settlementTargetKindFrom 同字。 */
export const fundsTargetKindLabels: Record<string, string> = {
  STATEMENT: '客户对账单',
  ACCOUNT: '结算账户（预收、未指定对账单的收款）',
  PAYABLE: '供应商审核应付',
  CREDIT_NOTE: '供应商费用贷项',
  CUSTOMER_COMPENSATION: '客户赔付',
  RECOVERY_ACKNOWLEDGEMENT: '追偿认可',
  COLLECTED_PRINCIPAL: '代收本金（整笔替客户保管）',
};

const targetKindOptions = Object.entries(fundsTargetKindLabels).map(([value, label]) => ({ value, label }));

/**
 * 主单位的金额串换成最小单位的整数。小数位取币种目录；目录没读到或位数超了答 undefined，由调用方拦下，不猜。
 * 「182」「182.0」「182.00」在两位小数的币种上都是 18200。
 */
export function minorAmountOf(major: string, currency: string, names: RefdataNames = currentRefdataNames()): number | undefined {
  const scale = currencyMinorScale(currency, names);
  const minor = scale === undefined ? null : minorOfMajor(major, scale);
  if (minor === null) return undefined;
  const value = Number(minor);
  return Number.isSafeInteger(value) ? value : undefined;
}

function factLabel(fact: ExternalFundsFactRecord): string {
  return `${fact.fact} · ${formatMoney(fact.amount, fact.currency)} · 未核 ${formatMoney(fact.unappliedAmount, fact.currency)}`;
}

function factField(facts: readonly ExternalFundsFactRecord[]) {
  const open = facts.filter((fact) => fact.kind !== 'PAYMENT_FAILED');
  return open.length > 0
    ? { path: 'factRef', label: '收付款', kind: 'select' as const, required: true, options: open.map((fact) => ({ value: fact.fact, label: factLabel(fact) })) }
    : { path: 'factRef', label: '收付款', kind: 'text' as const, required: true, hint: '银行流水号；先在「登记收付款」里登记' };
}

/** 此刻还能收钱的对账单：已发布、没作废。列进提示里，核到对账单时照抄单号。 */
export function openStatementsHint(statements: readonly CustomerStatementRecord[]): string {
  const open = statements.filter((statement) => !statement.voidedAt).slice(0, 6);
  if (open.length === 0) return '对账单写对账单号，账户写结算账户号；其余目标写它在册上的编号';
  return `对账单写对账单号（${open.map((statement) => `${statement.statementNumber} ${statement.account} ${formatMoney(statement.totalAmount, statement.currency)}`).join('；')}）；账户写结算账户号`;
}

export function fundsMappingForm(facts: readonly ExternalFundsFactRecord[], statements: readonly CustomerStatementRecord[]): GuidedFormDefinition {
  return {
    fields: [
      factField(facts),
      { path: 'mappingRef', label: '映射编号', kind: 'text', required: true, autoIdPrefix: 'FM' },
      { path: 'targetKind', label: '核到哪类', kind: 'select', required: true, options: targetKindOptions },
      { path: 'targetRef', label: '目标编号', kind: 'text', required: true, hint: openStatementsHint(statements) },
      { path: 'basis', label: '映射依据', kind: 'text', required: true, hint: '凭什么认定这笔钱是付这张单的：回单附言、客户来函或对账确认的编号' },
      { path: 'mappedAt', label: '映射时间', kind: 'datetime', required: true },
    ],
  };
}

/** 分配凭哪条映射：列出已登的映射，标上它是哪笔钱、核到哪里；一条都没有时手填。 */
function mappingField(facts: readonly ExternalFundsFactRecord[]) {
  const mappings = facts.flatMap((fact) => fact.mappings.map((mapping) => ({ fact, mapping })));
  return mappings.length > 0
    ? {
        path: 'mappingRef',
        label: '凭哪条映射',
        kind: 'select' as const,
        required: true,
        options: mappings.map(({ fact, mapping }) => ({
          value: mapping.mapping,
          label: `${mapping.mapping} · ${fact.fact} → ${fundsTargetKindLabels[mapping.targetKind] ?? mapping.targetKind} ${mapping.target}`,
        })),
      }
    : { path: 'mappingRef', label: '凭哪条映射', kind: 'text' as const, required: true, hint: '还没有映射：先在「映射」里登' };
}

/**
 * 一条分配的目标类别与目标编号：有已登的映射时随所凭的那条映射带出、只读——领域要求分配的目标等于映射的目标，换一个服务端
 * 只会拒（映射不支撑这条分配）。一条映射都没有时照旧手填。
 */
function allocationTargetFields(facts: readonly ExternalFundsFactRecord[]): GuidedFormDefinition['fields'] {
  const mappings = new Map(facts.flatMap((fact) => fact.mappings.map((mapping) => [mapping.mapping, mapping] as const)));
  if (mappings.size === 0) {
    return [
      { path: 'targetKind', label: '目标类别', kind: 'select', required: true, options: targetKindOptions },
      { path: 'targetRef', label: '目标编号', kind: 'text', required: true },
    ];
  }
  const picked = (row: GuidedFormValues) => mappings.get(String(row.mappingRef ?? ''));
  const carried = { required: true, hint: '随所凭的映射带出；核销的目标就是映射的目标', placeholder: '选了映射之后带出' };
  return [
    { path: 'targetKind', label: '目标类别', kind: 'select', options: targetKindOptions, derive: (row) => picked(row)?.targetKind ?? '', ...carried },
    { path: 'targetRef', label: '目标编号', kind: 'text', derive: (row) => picked(row)?.target ?? '', ...carried },
  ];
}

export function fundsApplicationForm(facts: readonly ExternalFundsFactRecord[]): GuidedFormDefinition {
  return {
    fields: [
      factField(facts),
      { path: 'applicationRef', label: '核销编号', kind: 'text', required: true, autoIdPrefix: 'FA' },
      { path: 'targetCurrency', label: '核销币种', kind: 'text', required: true, hint: '与收付款同一币种；跨币种没有换算依据，核不了' },
      {
        path: 'allocations',
        label: '分配',
        kind: 'rows',
        required: true,
        rowLabel: '一条分配',
        rowFields: [
          mappingField(facts),
          ...allocationTargetFields(facts),
          {
            path: 'direction',
            label: '方向',
            kind: 'select',
            required: true,
            options: [
              { value: 'DEBIT', label: '冲减（这笔钱付掉了目标的多少）' },
              { value: 'CREDIT', label: '加回（退回、反向）' },
            ],
          },
          { path: 'amount', label: '金额', kind: 'decimal', required: true, hint: '按核销币种的主单位填，如 182.00' },
        ],
      },
      { path: 'basis', label: '核销依据', kind: 'text', required: true, hint: '凭什么这样分：对账确认、客户付款通知的编号' },
      { path: 'appliedAt', label: '核销时间', kind: 'datetime', required: true },
    ],
  };
}

export function fundsReversalForm(facts: readonly ExternalFundsFactRecord[]): GuidedFormDefinition {
  const standing = facts.flatMap((fact) =>
    fact.applications.filter((application) => !application.reversedAt).map((application) => ({ fact, application })),
  );
  return {
    fields: [
      standing.length > 0
        ? {
            path: 'applicationRef',
            label: '撤哪一笔核销',
            kind: 'select',
            required: true,
            options: standing.map(({ fact, application }) => ({
              value: application.application,
              label: `${application.application} · ${fact.fact} · ${formatMoney(application.appliedAmount, fact.currency)}`,
            })),
          }
        : { path: 'applicationRef', label: '撤哪一笔核销', kind: 'text', required: true, hint: '此刻没有未撤销的核销' },
      { path: 'basis', label: '撤销依据', kind: 'text', required: true, hint: '为什么撤：核错了对象、金额错了，写更正说明或客户来函的编号' },
      { path: 'reversedAt', label: '撤销时间', kind: 'datetime', required: true },
    ],
  };
}

interface AllocationRow {
  mappingRef: string;
  targetKind: string;
  targetRef: string;
  direction: string;
  amount: string;
}

export class FundsAmountError extends Error {}

/**
 * 核销表单的值译成登记输入：分配金额换成最小单位，映射清单取分配里点到的那几条（去重、按出现顺序）。
 * 分配仍由人逐条写全——这里只是不让人把同一个映射编号再抄一遍。换不出最小单位的抛 FundsAmountError，整份不发。
 */
export function fundsApplicationPayload(values: GuidedFormValues, names: RefdataNames = currentRefdataNames()): Record<string, unknown> {
  const currency = String(values.targetCurrency ?? '').trim();
  const rows = (Array.isArray(values.allocations) ? values.allocations : []) as AllocationRow[];
  const allocations = rows.map((row, index) => {
    const amountMinor = minorAmountOf(String(row.amount ?? ''), currency, names);
    if (amountMinor === undefined) {
      throw new FundsAmountError(`第 ${index + 1} 条分配的金额换不成 ${currency || '核销币种'} 的最小单位：核对币种与小数位`);
    }
    return { mappingRef: row.mappingRef, targetKind: row.targetKind, targetRef: row.targetRef, direction: row.direction, amountMinor };
  });
  const mappingRefs = [...new Set(allocations.map((allocation) => allocation.mappingRef))];
  return { ...values, targetCurrency: currency, mappingRefs, allocations };
}

/** 映射、核销、撤销三格共一张表：同一个 application.FundsOutcome 枚举。`未受理`另带 cause，由面板接着摆。 */
export const fundsDecisionOutcomeLabels: Record<string, string> = {
  FUNDS_MAPPED: '已映射：这笔钱认定是付这个目标的；接着在「核销」里按金额核掉',
  EXISTING_MAPPING: '这条映射先前已经登过，内容一样',
  MAPPING_CONFLICT: '没有映射：同一映射编号已登过内容不同的一条，或这笔钱已整笔认作代收本金、已有别的映射；先核对既有登记',
  UNFUNDABLE_FACT: '付款失败的那笔没有钱可分，映射与核销都谈不上',
  SETTLEMENT_APPLIED: '已核销：目标的未结与这笔钱的未核销都减掉了',
  EXISTING_APPLICATION: '这笔核销先前已经登过，内容一样',
  APPLICATION_CONFLICT: '同一核销编号已登过内容不同的一笔；没有覆盖，换一个编号',
  APPLICATION_IMBALANCE: '没有核销：金额对不上——分配合计为零、超过这笔钱，或超过它还没核的部分',
  CROSS_CURRENCY: '没有核销：核销币种与这笔钱不同，没有换算依据',
  APPLICATION_REVERSED: '已撤销：原核销留在历史里，金额回到未结与未核销',
  ALREADY_REVERSED: '这笔核销先前已经撤销过',
  SOURCE_NOT_ACCEPTED: '没有受理',
};

export function fundsDecisionProblemNote(code: string, fallback: (code: string) => string): string {
  if (code === 'OPERATOR_NOT_GRANTED') {
    return '你没有这一项授予：映射要「资金映射」，核销要「核销」，撤销要「撤销核销」，三项分开授。请管理员在「操作者与授予」里授。';
  }
  return fallback(code);
}

// 换不出最小单位时不发请求，就地答一格调用方问题，理由散文由面板照常摆出。
const post = (endpoint: string, shape: (snapshot: unknown) => unknown = (snapshot) => snapshot) =>
  (snapshot: unknown): Promise<ApiResult<RegistrationResponseBody>> => {
    let body: unknown;
    try {
      body = shape(snapshot);
    } catch (error) {
      if (!(error instanceof FundsAmountError)) throw error;
      return Promise.resolve({ kind: 'callerProblem', status: 400, code: 'MALFORMED_REQUEST', detail: error.message });
    }
    return postMasterData<RegistrationResponseBody>(endpoint, body) as Promise<ApiResult<RegistrationResponseBody>>;
  };

export function fundsDecisionTargets(
  facts: readonly ExternalFundsFactRecord[],
  statements: readonly CustomerStatementRecord[],
  may: { mapping: boolean; application: boolean; reversal: boolean },
): RegistrationTarget[] {
  const targets: RegistrationTarget[] = [];
  if (may.mapping) {
    targets.push({
      id: 'funds-mapping',
      label: '映射',
      title: '认定一笔钱是付哪个目标的',
      endpoint: `POST ${fundsMappingEndpoint}`,
      form: fundsMappingForm(facts, statements),
      snapshotHint: '映射只是认定去处，不动金额；金额在「核销」里按分配核掉。一笔钱可以映射到几个目标。',
      submit: post(fundsMappingEndpoint),
      outcomeLabels: fundsDecisionOutcomeLabels,
    });
  }
  if (may.application) {
    targets.push({
      id: 'funds-application',
      label: '核销',
      title: '按分配把一笔钱核到目标上',
      endpoint: `POST ${fundsApplicationEndpoint}`,
      form: fundsApplicationForm(facts),
      snapshotHint: '每条分配都要凭一条已登的映射，目标与映射一致。没分完的部分留作未核销，不会被吞掉。',
      submit: post(fundsApplicationEndpoint, (snapshot) => fundsApplicationPayload(snapshot as GuidedFormValues)),
      outcomeLabels: fundsDecisionOutcomeLabels,
    });
  }
  if (may.reversal) {
    targets.push({
      id: 'funds-reversal',
      label: '撤销核销',
      title: '撤回一笔核错的核销',
      endpoint: `POST ${fundsReversalEndpoint}`,
      form: fundsReversalForm(facts),
      snapshotHint: '撤销只登记核销失效，原分配留在历史里；一笔核销只能撤一次。',
      submit: post(fundsReversalEndpoint),
      outcomeLabels: fundsDecisionOutcomeLabels,
    });
  }
  return targets;
}

/** 点中一笔收付款时三张表单带进去的格。 */
export function fundsDecisionPrefill(fact: ExternalFundsFactRecord | undefined): Record<string, GuidedFormValues | undefined> {
  if (!fact) return {};
  return {
    'funds-mapping': { factRef: fact.fact },
    'funds-application': { factRef: fact.fact, targetCurrency: fact.currency },
  };
}
