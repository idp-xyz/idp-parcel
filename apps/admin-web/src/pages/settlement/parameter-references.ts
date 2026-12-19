// 结算参数各表单里「引用他物」的那几格（纯 TypeScript，node:test 直接测）。
//
// 主体、对方、币种、结算政策、供应商、账户、费用项目填的都是别处已登的标识。手打一个哪里都没有的值，账户册照收（它不回查商业
// 侧），计费却按它拼不出账户而停在待处理。这里把已有读口读回的那一页摆成输入框下的候选，选中一份结算政策或一家供应商时把同一份
// 上写定的几格带进来。候选只是提示：照样能手填，在不在册由服务端与下游判；读不到读口时那一格没有候选，退回手填。
//
// 除本目录的 parameters 只做类型导入，好让 run-tests 的 CommonJS 发射直接加载本文件；读函数在页面里。

import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type {
  CustomerAccountRecord,
  CustomerContractRecord,
  GroupLegalEntityRecord,
  SettlementPolicyRecord,
  SupplierAgreementRecord,
} from '../party/api';
import { pricingChargeCodeText, rowsOfRegister, type ParameterRegister, type SettlementParameterRow } from './parameters';
import { scopeLabels } from '../../vocabulary/status';
import { currentChargeCodeCatalogue, mappableChargeCodes } from '../../vocabulary/charge-code-catalogue';

/** 表单候选的来源：商业侧几本册的第一页、此刻启用着的币种，和结算参数读口读回的各本册。 */
export interface ParameterReferences {
  legalEntities: readonly GroupLegalEntityRecord[];
  customerAccounts: readonly CustomerAccountRecord[];
  customerContracts: readonly CustomerContractRecord[];
  /** 已经按「此刻启用着」筛过、写成「人民币（CNY）」的选项。 */
  currencies: readonly GuidedSelectOption[];
  policies: readonly SettlementPolicyRecord[];
  agreements: readonly SupplierAgreementRecord[];
  rows: readonly SettlementParameterRow[];
  /** 结算参数读回了：费用项目目录就在 rows 里，引用费用项目的格只能从中选；没读回时照旧可填，不拿空目录拦人。 */
  feeItemsLoaded: boolean;
}

export const noParameterReferences: ParameterReferences = {
  legalEntities: [],
  customerAccounts: [],
  customerContracts: [],
  currencies: [],
  policies: [],
  agreements: [],
  rows: [],
  feeItemsLoaded: false,
};

const settlementAccountRegister = 'settlement-account';
const supplierPayableAccountRegister = 'supplier-payable-account';

function distinctOptions(options: readonly GuidedSelectOption[]): GuidedSelectOption[] {
  const seen = new Set<string>();
  const kept: GuidedSelectOption[] = [];
  for (const option of options) {
    if (option.value === '' || seen.has(option.value)) continue;
    seen.add(option.value);
    kept.push(option);
  }
  return kept;
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 停用了的公司主体不列：新登记用不上它。 */
export function legalEntityOptions(refs: ParameterReferences): GuidedSelectOption[] {
  return distinctOptions(
    refs.legalEntities
      .filter((entity) => entity.deactivatedAt === undefined)
      .map((entity) => ({ value: entity.legalEntityId, label: entity.partyName ?? entity.legalEntityId })),
  );
}

/** 应收的对方是客户（参与方），不是客户账户：从货主客户账户上取它所属的参与方。 */
export function customerOptions(refs: ParameterReferences): GuidedSelectOption[] {
  return distinctOptions(
    refs.customerAccounts
      .filter((account) => account.deactivatedAt === undefined)
      .map((account) => ({ value: account.customerPartyId, label: account.customerPartyName ?? account.customerPartyId })),
  );
}

function agreementsOf(refs: ParameterReferences, supplier: string): SupplierAgreementRecord[] {
  return refs.agreements.filter((agreement) => agreement.supplier !== undefined && (supplier === '' || agreement.supplier === supplier));
}

/** 应付的对方是签了供应商协议的那几家：没有协议的供应商形成不了成本，也就没有应付。 */
export function supplierOptions(refs: ParameterReferences): GuidedSelectOption[] {
  const bySupplier = new Map<string, Set<string>>();
  for (const agreement of agreementsOf(refs, '')) {
    const supplier = agreement.supplier as string;
    bySupplier.set(supplier, (bySupplier.get(supplier) ?? new Set<string>()).add(agreement.objectId));
  }
  return [...bySupplier].map(([supplier, agreements]) => ({ value: supplier, label: `${supplier}（协议 ${[...agreements].join('、')}）` }));
}

/** 一家供应商名下的协议；不给供应商是全部。 */
export function agreementOptions(refs: ParameterReferences, supplier = ''): GuidedSelectOption[] {
  return distinctOptions(
    agreementsOf(refs, supplier).map((agreement) => ({
      value: agreement.objectId,
      label: `${agreement.objectId}（${agreement.supplier}${agreement.legalEntity ? ` · ${agreement.legalEntity}` : ''}）`,
    })),
  );
}

/** 同一对象换过版的取最后登的那一版：账户键只认对象，主体、对方、币种照它的现行版本写。 */
function latestPolicy(refs: ParameterReferences, objectId: string): SettlementPolicyRecord | undefined {
  let latest: SettlementPolicyRecord | undefined;
  for (const policy of refs.policies) {
    if (policy.objectId === objectId && (latest === undefined || policy.registeredAt > latest.registeredAt)) latest = policy;
  }
  return latest;
}

/** 已发布的结算政策，一个对象一项，括注它的主体、对方与币种。 */
export function policyOptions(refs: ParameterReferences): GuidedSelectOption[] {
  const objects = [...new Set(refs.policies.map((policy) => policy.objectId).filter((objectId) => objectId !== ''))];
  return objects.map((objectId) => {
    const policy = latestPolicy(refs, objectId) as SettlementPolicyRecord;
    return { value: objectId, label: `${objectId}（${policy.legalEntity} · ${policy.counterparty} · ${policy.currency}）` };
  });
}

/** 一位客户名下的合同：合同挂在货主客户账户上，账户再归到参与方。 */
export function contractOptions(refs: ParameterReferences, customer: string): GuidedSelectOption[] {
  const accounts = new Set(
    refs.customerAccounts.filter((account) => customer === '' || account.customerPartyId === customer).map((account) => account.accountId),
  );
  return distinctOptions(
    refs.customerContracts
      .filter((contract) => contract.customerAccountId !== undefined && accounts.has(contract.customerAccountId))
      .map((contract) => ({ value: contract.objectId, label: `${contract.objectId}（${contract.customerAccountId}）` })),
  );
}

function accountRows(refs: ParameterReferences, direction: string, counterparty = ''): SettlementParameterRow[] {
  return rowsOfRegister([...refs.rows], settlementAccountRegister).filter(
    (row) => row.fields.direction === direction && (counterparty === '' || row.fields.counterparty_id === counterparty),
  );
}

/** 账户册上某个方向的账户；给了对方只列这一家的。 */
export function accountOptions(refs: ParameterReferences, direction: 'RECEIVABLE' | 'PAYABLE', counterparty = ''): GuidedSelectOption[] {
  return distinctOptions(
    accountRows(refs, direction, counterparty).map((row) => ({
      value: row.fields.account_id ?? '',
      label: `${row.fields.account_id}（${row.fields.counterparty_id} · ${row.fields.legal_entity_id} · ${row.fields.currency}）`,
    })),
  );
}

/** 费用项目目录上的编码：引用费用项目的各本册只收这些。没起名的照编码列，标明还没起名。 */
export function feeItemOptions(refs: ParameterReferences): GuidedSelectOption[] {
  return distinctOptions(
    rowsOfRegister([...refs.rows], 'fee-item')
      .filter((row) => row.fields.fee_item)
      .map((row) => {
        const code = row.fields.fee_item ?? '';
        return { value: code, label: row.fields.name ? `${row.fields.name}（${code}）` : `${code}（还没起名）` };
      }),
  );
}

/**
 * 计价费用代码的候选：代码只在「账务 › 费用代码」一页定义，目录读回了就只列目录里的码（含内置的最低、最高收费——补出来的
 * 那一行也要映到一个费用项目）。目录没读回（没有计价的查阅授予、依赖故障）时退回映射册上登过的码加参考常用码，只作提示，
 * 登记口照样只收目录里的码。
 */
export function pricingChargeCodeOptions(refs: ParameterReferences): GuidedSelectOption[] {
  const catalogue = currentChargeCodeCatalogue();
  const mapped = rowsOfRegister([...refs.rows], 'fee-item-mapping').map((row) => row.fields.pricing_charge_code ?? '');
  const codes = catalogue.loaded ? mappableChargeCodes(catalogue) : [...mapped, ...Object.keys(scopeLabels('charge-code'))];
  return distinctOptions(codes.map((code) => ({ value: code, label: pricingChargeCodeText(code) })));
}

/** 目录上选中一个已有编码：名称格带上它现在的名称，改名就在这上面改。 */
function feeItemNameFills(refs: ParameterReferences, code: string): GuidedFormValues | undefined {
  const name = rowsOfRegister([...refs.rows], 'fee-item').find((row) => row.fields.fee_item === code)?.fields.name;
  return name ? { name } : undefined;
}

/** 分摊规则册上登过的规则版本：分法按版本登，挑的是那边已有的一版。 */
export function ruleVersionOptions(refs: ParameterReferences): GuidedSelectOption[] {
  return distinctOptions(
    rowsOfRegister([...refs.rows], 'allocation-fee-item-rule').map((row) => ({ value: row.fields.rule_version ?? '', label: row.fields.rule_version ?? '' })),
  );
}

/** 只有一个取值时才带：几份协议写着不同的主体，替人挑一个就是猜。 */
function only(values: readonly (string | undefined)[]): string | undefined {
  const distinct = [...new Set(values.filter((value): value is string => value !== undefined && value !== ''))];
  return distinct.length === 1 ? distinct[0] : undefined;
}

function defined(patch: Record<string, string | undefined>): GuidedFormValues | undefined {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/** 选中一份结算政策：主体、对方、币种照这份政策的现行版本写——有一格不同，计费按政策拼的账户键就找不到这个账户。 */
export function policyFills(refs: ParameterReferences, objectId: string): GuidedFormValues | undefined {
  const policy = latestPolicy(refs, objectId);
  if (policy === undefined) return undefined;
  return { legalEntityId: policy.legalEntity, counterpartyId: policy.counterparty, currency: policy.currency };
}

/** 应付账户上选中一份供应商协议：主体与对方照协议写，依据就是这份协议。 */
export function agreementFills(refs: ParameterReferences, objectId: string): GuidedFormValues | undefined {
  const versions = refs.agreements.filter((agreement) => agreement.objectId === objectId);
  if (versions.length === 0) return undefined;
  return defined({
    legalEntityId: only(versions.map((agreement) => agreement.legalEntity)),
    counterpartyId: only(versions.map((agreement) => agreement.supplier)),
    responsibilityBasis: objectId,
  });
}

/**
 * 应付账户上选中对方（一家供应商）：主体取它协议上写的；名下只有一份协议时，账户的协议格与依据都是这一份。协议上不写币种，
 * 币种不带。
 */
export function payableCounterpartyFills(refs: ParameterReferences, supplier: string): GuidedFormValues | undefined {
  const agreements = agreementsOf(refs, supplier);
  if (supplier === '' || agreements.length === 0) return undefined;
  const agreement = only(agreements.map((candidate) => candidate.objectId));
  return defined({
    legalEntityId: only(agreements.map((candidate) => candidate.legalEntity)),
    settlementPolicyId: agreement,
    responsibilityBasis: agreement,
  });
}

/**
 * 应付一侧几本册（供应商应付账户、审核授权、升级上限）上选中供应商：主体取它协议上写的；账户册上它只有一个应付账户时，主体与
 * 币种照那个账户写，供应商应付账户那一册连账户一起带。
 */
export function payableSupplierFills(refs: ParameterReferences, registerId: string, supplier: string): GuidedFormValues | undefined {
  if (supplier === '') return undefined;
  const agreements = agreementsOf(refs, supplier);
  const accounts = accountRows(refs, 'PAYABLE', supplier);
  const account = accounts.length === 1 ? accounts[0].fields : undefined;
  return defined({
    legalEntityId: account?.legal_entity_id ?? only(agreements.map((candidate) => candidate.legalEntity)),
    currency: account?.currency,
    accountId: registerId === supplierPayableAccountRegister ? account?.account_id : undefined,
  });
}

const payable = (values: GuidedFormValues): boolean => values.direction === 'PAYABLE';

/** 结算账户这一册方向选了应付时，结算政策那一格改问供应商协议，这是那一格的说明。 */
export const payableAgreementHint =
  '应付账户这一格填供应商协议编号。结算政策只管向客户收的一侧：计费按政策拼账户键找应收账户；应付按「供应商应付账户」那本册找，' +
  '不看这一格。选了对方会带上它名下唯一的那份协议。';

function referencedFields(registerId: string, field: GuidedFieldSpec, refs: ParameterReferences): GuidedFieldSpec[] {
  const withSuggestions = (suggestions: GuidedFieldSpec['suggestions'], extra: Partial<GuidedFieldSpec> = {}): GuidedFieldSpec[] => [
    { ...field, suggestions, ...extra },
  ];
  switch (field.path) {
    case 'legalEntityId':
      return withSuggestions(legalEntityOptions(refs));
    case 'currency':
    case 'fromCurrency':
    case 'reportingCurrency':
      return withSuggestions(refs.currencies);
    case 'supplierId':
      return withSuggestions(supplierOptions(refs), { fills: (value) => payableSupplierFills(refs, registerId, value) });
    case 'counterpartyId':
      return withSuggestions((row) => (payable(row) ? supplierOptions(refs) : customerOptions(refs)), {
        fills: (value, values) => (payable(values) ? payableCounterpartyFills(refs, value) : undefined),
      });
    case 'payerId':
      return withSuggestions(customerOptions(refs));
    case 'settlementPolicyId':
      // 同一路径两种写法，按方向只画一种；报文照旧写 settlementPolicyId。应收那一种排在后：答复点名这一格时按格名表取中文，
      // 同名取后一个，而登记口只对应收账户核政策。
      return [
        {
          ...field,
          label: '供应商协议',
          hint: payableAgreementHint,
          shownWhen: payable,
          suggestions: (row) => agreementOptions(refs, stringOf(row.counterpartyId)),
          fills: (value) => agreementFills(refs, value),
        },
        { ...field, shownWhen: (values) => !payable(values), suggestions: policyOptions(refs), fills: (value) => policyFills(refs, value) },
      ];
    case 'responsibilityBasis':
      return withSuggestions((row) =>
        payable(row) ? agreementOptions(refs, stringOf(row.counterpartyId)) : contractOptions(refs, stringOf(row.counterpartyId)),
      );
    case 'accountId':
      if (registerId === settlementAccountRegister) return [field];
      if (registerId === supplierPayableAccountRegister) {
        return withSuggestions((row) => accountOptions(refs, 'PAYABLE', stringOf(row.supplierId)));
      }
      return withSuggestions(accountOptions(refs, 'RECEIVABLE'));
    case 'feeItem':
      // 目录册自己的编码格是在定义编码，照旧可填；别的册只引用，目录读回了就只能选。
      if (registerId === 'fee-item') return withSuggestions(feeItemOptions(refs), { fills: (value) => feeItemNameFills(refs, value) });
      return refs.feeItemsLoaded ? [{ ...field, kind: 'select', options: feeItemOptions(refs) }] : withSuggestions(feeItemOptions(refs));
    case 'ruleVersion':
      return withSuggestions(ruleVersionOptions(refs));
    case 'pricingChargeCode':
      // 目录读回了只能选，读不回照旧可填（不拿空目录拦人）。
      return currentChargeCodeCatalogue().loaded
        ? [{ ...field, kind: 'select', options: pricingChargeCodeOptions(refs) }]
        : withSuggestions(pricingChargeCodeOptions(refs));
    default:
      return [field];
  }
}

/** 一本册的表单挂上候选与带入；册里没有引用格的原样交回。 */
export function parameterFormWith(register: ParameterRegister, refs: ParameterReferences): GuidedFormDefinition {
  return { ...register.form, fields: register.form.fields.flatMap((field) => referencedFields(register.id, field, refs)) };
}
