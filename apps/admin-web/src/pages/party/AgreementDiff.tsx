import { agreementFacts } from './agreement-management';
import type { SupplierAgreementRecord } from './api';
import { supplierLiabilityLines } from './supplier-liability-terms';
import { formatInstant } from '../moment';

export function AgreementDiff({ previous, current }: { previous: SupplierAgreementRecord; current: SupplierAgreementRecord }) {
  const a = agreementFacts(previous),
    b = agreementFacts(current);
  const changes = (Object.keys(b) as (keyof typeof b)[]).filter((key) => a[key] !== b[key]);
  const display = (key: keyof typeof b, r: SupplierAgreementRecord, value?: string) => {
    if (key === '责任与索赔条款') return supplierLiabilityLines(r.liability).join('、') || '未约定';
    if ((key === '生效时间' || key === '截止时间') && value && Number.isFinite(Date.parse(value))) return formatInstant(value);
    return value || '—';
  };
  return (
    <section className="flex flex-col gap-2 type-body">
      <h3 className="font-medium">
        对比 {previous.objectId} · {previous.version}（{changes.length} 项变化）
      </h3>
      {changes.map((key) => (
        <div key={key} className="grid gap-1 break-all border-b border-idpxyz-border py-2 sm:grid-cols-[6rem_1fr_1fr]">
          <span>{key}</span>
          <del className="text-idpxyz-textMuted">{display(key, previous, a[key])}</del>
          <span>{display(key, current, b[key])}</span>
        </div>
      ))}
    </section>
  );
}
