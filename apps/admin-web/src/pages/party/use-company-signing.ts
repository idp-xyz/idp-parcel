import { useQueries } from '@tanstack/react-query';
import { useTenantKey } from '../use-operator-binding';
import type { ApiResult } from '../catalogue-api';
import {
  commercialPolicyConditions,
  listCommercialPolicyPage,
  listLegalEntityProfileRevisions,
  listLegalEntityRevisions,
  type CreditPolicyRecord,
  type GroupLegalEntityRecord,
  type RulePackageRecord,
  type SettlementPolicyRecord,
} from './api';
import { signingOf, versionsOf, type Reading, type Registers, type Signing, type Versions } from './company-compare';
import { legalEntityReadKey, legalEntityReadVersion } from './legal-entity-reads';
import { useRegisterList } from './register-list';
import { everyRelationship } from './use-agreement-data';
import { everySupplierAgreement, readWholeRegister } from './whole-register';

// 取数层按读函数本身认缓存，所以这三本册各是一个模块级函数；整本读到末页，数出来的几份才不是第一页里的几份。
const everySettlementPolicy = (): Promise<ApiResult<SettlementPolicyRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('SETTLEMENT_POLICY', { pageSize: 200 }), after), (b) => (b.kind === 'SETTLEMENT_POLICY' ? b.policies : []));
const everyCreditPolicy = (): Promise<ApiResult<CreditPolicyRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('CREDIT_POLICY', { pageSize: 200 }), after), (b) => (b.kind === 'CREDIT_POLICY' ? b.policies : []));
const everyRulePackage = (): Promise<ApiResult<RulePackageRecord[]>> =>
  readWholeRegister((after) => listCommercialPolicyPage(commercialPolicyConditions('ACCEPTANCE_RULE_PACKAGE', { pageSize: 200 }), after), (b) => (b.kind === 'ACCEPTANCE_RULE_PACKAGE' ? b.policies : []));

const readingOf = <T,>(answer: ApiResult<T> | null): Reading<T> => (answer === null ? { kind: 'pending' } : answer.kind === 'outcome' ? { kind: 'answered', value: answer.body } : { kind: 'unread' });

/** 对照里「签约情况」要的五本册。只有对照在看时才读；一本读不到只空那一行。 */
export function useCompanySigning(enabled: boolean) {
  const relations = useRegisterList(everyRelationship, { enabled });
  const agreements = useRegisterList(everySupplierAgreement, { enabled });
  const settlement = useRegisterList(everySettlementPolicy, { enabled });
  const credit = useRegisterList(everyCreditPolicy, { enabled });
  const packages = useRegisterList(everyRulePackage, { enabled });
  const registers: Registers = {
    relations: readingOf(relations.answer),
    agreements: readingOf(agreements.answer),
    settlement: readingOf(settlement.answer),
    credit: readingOf(credit.answer),
    packages: readingOf(packages.answer),
  };
  return {
    of: (row: GroupLegalEntityRecord): Signing => signingOf(row, registers, Date.now()),
    retry: () => {
      for (const one of [relations, agreements, settlement, credit, packages]) one.retry();
    },
  };
}

/** 各家的资料版本链与登记记录链，和右栏那两签同键同缓存。`effective` 按次序给各家此刻生效的那一版。 */
export function useCompanyVersions(rows: readonly GroupLegalEntityRecord[], effective: readonly (number | undefined)[], enabled: boolean): Map<string, Reading<Versions>> {
  const tenant = useTenantKey();
  const on = enabled && tenant !== null;
  const profiles = useQueries({
    queries: rows.map((row) => ({ queryKey: [tenant, ...legalEntityReadKey('profileRevisions', row.legalEntityId, legalEntityReadVersion(row))], enabled: on, queryFn: () => listLegalEntityProfileRevisions(row.legalEntityId) })),
  });
  const identities = useQueries({
    queries: rows.map((row) => ({ queryKey: [tenant, ...legalEntityReadKey('identityRevisions', row.legalEntityId, legalEntityReadVersion(row))], enabled: on, queryFn: () => listLegalEntityRevisions(row.legalEntityId) })),
  });
  return new Map(
    rows.map((row, i): [string, Reading<Versions>] => {
      const [profile, identity] = [readingOf(profiles[i].data ?? null), readingOf(identities[i].data ?? null)];
      if (profile.kind === 'answered' && identity.kind === 'answered') return [row.legalEntityId, { kind: 'answered', value: versionsOf(row, effective[i], profile.value.revisions, identity.value.revisions, Date.now()) }];
      return [row.legalEntityId, { kind: profile.kind === 'unread' || identity.kind === 'unread' ? 'unread' : 'pending' }];
    }),
  );
}
