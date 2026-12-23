// 「税费与扣货」的「其他登法」：四本册逐格填写的原表单和 JSON，给批量迁移和少见的几种登法用。
import { useMemo } from 'react';
import type { RegistrationTarget } from '../../components/registration';
import { dutyRegistrationEndpoints, dutyRegistrationOutcomeLabels, dutyUndecidedReasonLabels, registerDutyReconciliation, type DutyRegistrationKind } from './api';
import { JsonFrame } from './CustomsJsonPanel';
import { restrictionDecisionTargets } from './decisions';
import { dutyRegistrationFormHints, dutyRegistrationSnapshotHints, dutyRegistrationTitles } from './presentation';
import { customsRegistrationForm, type CustomsFormChoices } from './registration-forms';
import { useCustomsFormChoices } from './use-customs-choices';

const target = (kind: DutyRegistrationKind, choices: CustomsFormChoices): RegistrationTarget => ({
  id: kind,
  label: dutyRegistrationTitles[kind],
  title: dutyRegistrationTitles[kind],
  endpoint: `POST ${dutyRegistrationEndpoints[kind]}`,
  snapshotHint: dutyRegistrationFormHints[kind],
  form: customsRegistrationForm(kind, choices),
  snapshotFallback: dutyRegistrationSnapshotHints[kind],
  submit: (snapshot) => registerDutyReconciliation(kind, snapshot),
  outcomeLabels: dutyRegistrationOutcomeLabels,
  undecidedReasonLabels: dutyUndecidedReasonLabels,
});

export function DutyJsonPanel({ duties, holds, ...rest }: { duties: boolean; holds: boolean; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const choices = useCustomsFormChoices();
  const targets = useMemo(() => [...(duties ? [target('duty-collaboration', choices), target('duty-payment-verification', choices)] : []), ...(holds ? restrictionDecisionTargets : [])], [choices, duties, holds]);
  return <JsonFrame back="返回税费与扣货" moduleId="customs-restrictions" targets={targets} {...rest} />;
}
