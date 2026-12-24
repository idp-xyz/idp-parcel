// 「其他登法」：清关各册逐格填写的原表单和 JSON，给批量迁移和少见的几种登法（税费只认部分付清、写别的关务区域码）用。
import { useMemo } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { MultiRegistrationPanel, RegistrationRefreshScope, type RegistrationTarget } from '../../components/registration';
import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { customsRegistrationEndpoints, registerCustomsConfiguration, registrationOutcomeLabels, type CustomsRegistrationKind } from './api';
import { problemNote, registrationFormHints, registrationSnapshotHints, registrationTitles } from './presentation';
import { customsRegistrationForm, type CustomsFormChoices } from './registration-forms';
import { useCustomsFormChoices, useJurisdictionCoverageChoices } from './use-customs-choices';

const kinds: readonly (readonly [CustomsRegistrationKind, string])[] = [
  ['candidate-port', '口岸'],
  ['declaration-path', '申报路径'],
  ['node-zone', '网点归在哪国'],
  ['case-requirement', '要不要立清关单'],
  ['jurisdiction-coverage', '管哪些国家'],
  ['interpretation-rule', '回执读法'],
  ['gate-catalog', '等不等放行'],
  ['duty-payment-gate-rule', '税费规则'],
  ['weight-discrepancy-gate-rule', '毛重规则'],
  ['payer-requirement', '付款人要不要写明'],
];
const targetsOf = (choices: CustomsFormChoices, coverage: CustomsFormChoices): RegistrationTarget[] =>
  kinds.map(([kind, label]) => ({
    id: kind,
    label,
    title: registrationTitles[kind],
    endpoint: `POST ${customsRegistrationEndpoints[kind]}`,
    snapshotHint: registrationFormHints[kind],
    form: customsRegistrationForm(kind, kind === 'jurisdiction-coverage' ? coverage : choices),
    snapshotFallback: registrationSnapshotHints[kind],
    submit: (snapshot) => registerCustomsConfiguration(kind, snapshot),
    outcomeLabels: registrationOutcomeLabels,
  }));

/** 整页摆着的逐册登记：左上角回到原来那一页。 */
export function JsonFrame({ back, moduleId, targets, note = problemNote, prefill, onDirty, onClose }: { back: string; moduleId: string; targets: RegistrationTarget[]; /** 传输层错误码怎么说。 */ note?: typeof problemNote; /** 各张表单打开时先填上的格。 */ prefill?: Record<string, GuidedFormValues | undefined>; onDirty: (dirty: boolean) => void; onClose: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          {back}
        </Button>
        <h1 className="type-title font-semibold text-idpxyz-textBright">逐册登记</h1>
      </div>
      <RegistrationRefreshScope>
        <MultiRegistrationPanel moduleId={moduleId} targets={targets} problemNote={note} prefillByTarget={prefill} onUnsavedChange={onDirty} />
      </RegistrationRefreshScope>
    </div>
  );
}

export function CustomsJsonPanel(props: { onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const choices = useCustomsFormChoices();
  const coverage = useJurisdictionCoverageChoices();
  const targets = useMemo(() => targetsOf(choices, coverage), [choices, coverage]);
  return <JsonFrame back="返回清关设置" moduleId="compliance-rules" targets={targets} {...props} />;
}
