import { agreementFacts } from './agreement-management';
import type { SupplierAgreementRecord } from './api';
import { supplierLiabilityLines } from './supplier-liability-terms';
import { endLabel, startLabel } from './agreement-period';

export function AgreementDiff({
  previous,
  current,
  renewal = false,
}: {
  previous: SupplierAgreementRecord;
  current: SupplierAgreementRecord;
  renewal?: boolean;
}) {
  const a = agreementFacts(previous),
    b = agreementFacts(current);
  type Key = keyof typeof b;
  const changes = (Object.keys(b) as Key[]).filter((k) => a[k] !== b[k] && !(renewal && k === '凭证附件' && !b[k]));
  const show = (key: Key, r: SupplierAgreementRecord, value?: string) => {
    if (key === '责任与索赔条款') return supplierLiabilityLines(r.liability).join('，') || '未约定';
    if (key === '生效时间') return value ? startLabel(value) : '待填写';
    if (key === '截止时间') return endLabel(value);
    if (key === '凭证附件')
      return (
        r.profile?.documents?.map((d) => (
          <details key={d.libraryIndex}>
            <summary className="cursor-pointer">
              {d.fileName} · {d.kind === 'QUOTE' ? '报价单' : d.kind === 'CONTRACT' ? '协议原件' : '补充协议'}
            </summary>
            <span>
              {d.libraryIndex} · SHA-256 {d.sha256}
            </span>
          </details>
        )) || '—'
      );
    return value || '—';
  };
  return (
    <section className="sa-diff type-body" aria-label="条款对比">
      <h3 className="font-medium">
        与 {previous.objectId} · {previous.version} 对比（{changes.length} 项变化）
      </h3>
      {changes.length ? (
        <table className="mt-2 w-full table-fixed text-left">
          <thead>
            <tr>
              <th className="w-1/5">变更项</th>
              <th>原版本 {previous.version}</th>
              <th>{current.version && current.version !== previous.version ? current.version : '本次填写'}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((k) => (
              <tr key={k}>
                <td>{k === '截止时间' ? '有效至（含）' : k}</td>
                <td className="text-idpxyz-textMuted">{show(k, previous, a[k])}</td>
                <td className="text-idpxyz-text">{show(k, current, b[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-2 text-idpxyz-textMuted">协议条款无变化</p>
      )}
      {renewal && previous.profile?.documents?.length && !b.凭证附件 ? (
        <p className="mt-2 text-idpxyz-breadcrumb">原件保留在原版本，新版本凭证需另行登记。</p>
      ) : null}
    </section>
  );
}
