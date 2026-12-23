// 「其他登法」：七族逐格填写的原表单和 JSON，给批量迁移、采用参考配置和少见的几种登法（范围调整、写明用到哪天的一版）用。
import { useMemo } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { MultiRegistrationPanel, RegistrationRefreshScope, type RegistrationTarget } from '../../components/registration';
import { networkRegistrationEndpoints, registerNetworkCatalogVersion, registrationOutcomeLabels, registrationRefusalReasonLabels } from './api';
import { familyLabels, networkCatalogFamilies, problemNote, registrationFormHints, registrationSnapshotHints, registrationTitles } from './presentation';
import { networkRegistrationForm, networkSnapshotOf, type NetworkFormChoices } from './registration-forms';
import { useNetworkFormChoices } from './use-network-choices';
import { networkVersionNumbering } from './version-numbering';

const targetsOf = (choices: NetworkFormChoices): RegistrationTarget[] =>
  networkCatalogFamilies.map((family) => ({
    id: family,
    label: familyLabels[family],
    title: registrationTitles[family],
    endpoint: `POST ${networkRegistrationEndpoints[family]}`,
    snapshotHint: registrationFormHints[family],
    form: networkRegistrationForm(family, choices, networkVersionNumbering),
    snapshotFallback: registrationSnapshotHints[family],
    submit: (snapshot) => registerNetworkCatalogVersion(family, networkSnapshotOf(family, snapshot)),
    outcomeLabels: registrationOutcomeLabels,
    refusalReasonLabels: registrationRefusalReasonLabels,
  }));

export function NetworkJsonPanel({ onDirty, onClose }: { onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const choices = useNetworkFormChoices();
  const targets = useMemo(() => targetsOf(choices), [choices]);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <div className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <Button variant="outline" size="sm" onClick={onClose}>
          返回网络与网点
        </Button>
        <h1 className="type-title font-semibold text-idpxyz-textBright">逐册登记</h1>
      </div>
      <RegistrationRefreshScope>
        <MultiRegistrationPanel moduleId="network-catalog" targets={targets} problemNote={problemNote} onUnsavedChange={onDirty} />
      </RegistrationRefreshScope>
    </div>
  );
}
