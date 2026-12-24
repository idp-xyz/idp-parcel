// 「其他登法」：出面单、交接清单与定渠道各口逐格填写的原表单和 JSON，给补录旧账和批量迁移用。带文件的两样（面单文件、清单结果）
// 只在页上那两张表单里办：文件不是一格能贴的。
import { useMemo } from 'react';
import type { RegistrationTarget } from '../../components/registration';
import { channelSelectionSourcingTarget } from '../channel-selection/sourcing-entry';
import { JsonFrame } from '../customs/CustomsJsonPanel';
import { labelPage } from './label-address';
import { labelManifestTargets } from './label-manifest-entry';
import { labelTransactionEntryProblemNote, labelTransactionEntryTargets } from './label-transaction-entry';

export function LabelJsonPanel(props: { onDirty: (dirty: boolean) => void; onClose: () => void }) {
  const targets = useMemo<RegistrationTarget[]>(() => [...labelTransactionEntryTargets, ...labelManifestTargets.map((target) => ({ ...target, id: `manifest-${target.id}` })), channelSelectionSourcingTarget], []);
  return <JsonFrame back="返回面单" moduleId={labelPage} targets={targets} note={labelTransactionEntryProblemNote} {...props} />;
}
