// 「其他登法」：登记、更正、映射、核销、撤销几张逐格填写的原表单和 JSON。映射和核销分给两个人办的、核到供应商费用贷项的，在这里登。
import { useMemo } from 'react';
import { JsonFrame } from '../customs/CustomsJsonPanel';
import { useKept } from '../party/use-party-network';
import { loaderKey } from '../../query/answers';
import { claimsRecoveryConditions, listClaimsRecoveryRecords } from '../visibility/case-api';
import { visibilityAnswersDomain } from '../visibility/claim-api';
import { progressAwaitingPayment } from '../visibility/claims-address';
import { listAuditedPayables, listSettlementFundsApplications, listSettlementStatements, registryConditions, type ExternalFundsFactRecord } from './api';
import { listClaimCompensations } from './claim-compensation-api';
import { fundsDecisionPrefill, fundsDecisionProblemNote, fundsDecisionTargets, recoveryOptions } from './funds-decisions';
import { fundsCorrectionPrefill, fundsRegistrationTargets } from './funds-registrations';
import { usePartyNames } from './party-names';
import { problemNote } from './presentation';

const readFacts = () => listSettlementFundsApplications({ sort: '-occurredAt' });
const readStatements = () => listSettlementStatements(registryConditions('customer-statement'));
const readCompensations = () => listClaimCompensations({ sort: 'decidedAt', filters: { progress: progressAwaitingPayment } });
const readPayables = () => listAuditedPayables();
const readRecoveries = () => listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', { sort: 'stageSince', filters: { stage: ['AWAITING_PAYMENT'] } }));

export function FundsJsonPanel({ held, picked, may, onDirty, onClose }: { /** 树上已经读到的那些。 */ held: readonly ExternalFundsFactRecord[]; picked?: ExternalFundsFactRecord; may: { register: boolean; mapping: boolean; application: boolean; reversal: boolean }; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const facts = useKept(readFacts, { key: loaderKey('settlement', readFacts) }).body?.facts;
  const statements = useKept(readStatements, { key: loaderKey('settlement', readStatements) }).body?.statements;
  const compensations = useKept(readCompensations, { key: loaderKey('settlement', readCompensations), enabled: may.mapping }).body?.compensations;
  const payables = useKept(readPayables, { key: loaderKey('settlement', readPayables), enabled: may.mapping }).body?.payables;
  const recoveries = useKept(readRecoveries, { key: loaderKey(visibilityAnswersDomain, readRecoveries), enabled: may.mapping }).body?.matters;
  const names = usePartyNames();
  const targets = useMemo(() => {
    const merged = new Map<string, ExternalFundsFactRecord>();
    for (const fact of [...(picked ? [picked] : []), ...(facts ?? []), ...held]) if (!merged.has(fact.fact)) merged.set(fact.fact, fact);
    const all = [...merged.values()];
    return [...(may.register ? fundsRegistrationTargets(all) : []), ...fundsDecisionTargets(all, statements ?? [], may, { compensations, payables, recoveries: recoveryOptions(recoveries ?? [], names.party) })];
  }, [facts, held, picked, statements, compensations, payables, recoveries, names, may.register, may.mapping, may.application, may.reversal]);
  return <JsonFrame back="返回收付款核销" moduleId="settlement-application" targets={targets} note={(code) => fundsDecisionProblemNote(code, problemNote)} prefill={{ ...fundsCorrectionPrefill(picked), ...fundsDecisionPrefill(picked) }} {...{ onDirty, onClose }} />;
}
