import { useMemo } from 'react';
import { useAnswer } from '../../query/answers';
import { listGroupLegalEntities } from '../party/api';
import { useRegisterList } from '../party/register-list';
import { listComplianceRules, listCredentials, listCustomsCases, registryConditions } from './api';
import type { CaseEstablishmentSources } from './case-establishment-form';
import type { BrokerAgreementChoice } from './declaration-handling';
import { everyPage } from './every-page';

// 带入与候选只看最近这一页：再往前的写法多半已经换过，读完整本册换不来更准的带入。
const recentCasesPage = { sort: '-establishedAt', pageSize: 200 } as const;

/**
 * 「建立清关单」表单的候选来源。`wanted` 为假时不读：清关单页开着别的签时用不上。哪一样读不到（没有查看商业资料的授予、还没答回来）
 * 就是空的，表单照样能手填。`ready` 为真即几样都问过了：待建清关单的一行等它再带，不然先例没读回就会当成没有先例。
 */
export function useCaseEstablishmentSources(
  wanted: boolean,
  brokers: readonly BrokerAgreementChoice[] | null,
): { sources: CaseEstablishmentSources; ready: boolean } {
  const options = { enabled: wanted };
  const recent = useAnswer(['customs', 'recent-cases'], () => listCustomsCases(recentCasesPage), options).answer;
  const rules = useAnswer(
    ['customs', 'case-requirement-rules'],
    () => everyPage((after) => listComplianceRules(registryConditions('case-requirement'), after), (body) => body.rules),
    options,
  ).answer;
  const credentials = useAnswer(
    ['customs', 'credentials'],
    () => everyPage((after) => listCredentials({ pageSize: 200 }, after), (body) => body.credentials),
    options,
  ).answer;
  const entities = useRegisterList(listGroupLegalEntities, options).answer;
  const sources = useMemo(
    () => ({
      recentCases: recent?.kind === 'outcome' ? recent.body.cases : [],
      allCasesRead: recent?.kind === 'outcome' && recent.body.page.next === null,
      requirementRules: rules?.kind === 'outcome' ? rules.body : [],
      credentials: credentials?.kind === 'outcome' ? credentials.body : [],
      legalEntities: entities?.kind === 'outcome' ? entities.body.entities : [],
      brokers: brokers ?? [],
    }),
    [recent, rules, credentials, entities, brokers],
  );
  return { sources, ready: [recent, credentials, entities].every((answer) => answer !== null) };
}
