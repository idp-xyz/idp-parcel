// 「其他登法」：各册逐格填写的原表单和 JSON，给批量迁移和少见的几种登法（环节或状态写新的词、起止都定死）用。
import { useMemo } from 'react';
import type { RegistrationTarget } from '../../components/registration';
import { JsonFrame } from '../customs/CustomsJsonPanel';
import { claimPrerequisiteFormHints, claimPrerequisiteOutcomeLabels, claimPrerequisiteRefusalLabels, claimPrerequisiteRegistrationTitles, claimPrerequisiteSnapshotHints, exceptionProblemNote } from './case-presentation';
import { registerVisibilityCatalogue, visibilityRegistrationEndpoints } from './catalogue-api';
import { registrationFormHints, registrationOutcomeLabels, registrationProblemNote, registrationRefusalReasonLabels, registrationSnapshotHints, registrationTitles, visibilityCatalogueKindLabels } from './presentation';
import { visibilityRegistrationForm, visibilitySnapshotOf } from './registration-forms';
import type { RuleBookKind } from './rule-books';
import { useVisibilityFormChoices } from './use-visibility-choices';

export function RuleJsonPanel({ back, moduleId, kinds, ...rest }: { back: string; moduleId: string; kinds: readonly RuleBookKind[]; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const choices = useVisibilityFormChoices();
  const targets = useMemo(
    () =>
      kinds.map(
        (kind): RegistrationTarget => ({
          id: kind,
          label: visibilityCatalogueKindLabels[kind],
          title: registrationTitles[kind],
          endpoint: `POST ${visibilityRegistrationEndpoints[kind]}`,
          snapshotHint: registrationFormHints[kind],
          form: visibilityRegistrationForm(kind, choices),
          snapshotFallback: registrationSnapshotHints[kind],
          submit: (snapshot) => registerVisibilityCatalogue(kind, visibilitySnapshotOf(kind, snapshot)),
          outcomeLabels: registrationOutcomeLabels,
          refusalReasonLabels: registrationRefusalReasonLabels,
        }),
      ),
    [kinds, choices],
  );
  return <JsonFrame back={back} note={registrationProblemNote} {...{ moduleId, targets }} {...rest} />;
}

const claimKinds = ['CLAIM_ELIGIBILITY', 'CLAIM_AUTHORIZATION'] as const;
export function ClaimJsonPanel({ back, moduleId, ...rest }: { back: string; moduleId: string; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const choices = useVisibilityFormChoices();
  const targets = useMemo(
    () =>
      claimKinds.map(
        (kind): RegistrationTarget => ({
          id: kind,
          label: visibilityCatalogueKindLabels[kind],
          title: claimPrerequisiteRegistrationTitles[kind],
          endpoint: `POST ${visibilityRegistrationEndpoints[kind]}`,
          snapshotHint: claimPrerequisiteFormHints[kind],
          form: visibilityRegistrationForm(kind, choices),
          snapshotFallback: claimPrerequisiteSnapshotHints[kind],
          submit: (snapshot) => registerVisibilityCatalogue(kind, snapshot),
          outcomeLabels: claimPrerequisiteOutcomeLabels,
          refusalReasonLabels: claimPrerequisiteRefusalLabels,
        }),
      ),
    [choices],
  );
  return <JsonFrame back={back} note={exceptionProblemNote} {...{ moduleId, targets }} {...rest} />;
}
