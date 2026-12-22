import type { SupplierAgreementRecord } from './api';
import { versionHintOf, type KnownVersion } from './known-versions';
import { periodText } from './agreement-period';

export function AgreementOverlap({
  known,
  payload,
}: {
  known: readonly KnownVersion[] | null;
  payload: Pick<SupplierAgreementRecord, 'objectId' | 'version' | 'effectiveStartsAt' | 'effectiveEndsAt' | 'scope'>;
}) {
  if (!known) return null;
  const overlaps = versionHintOf(known, {
    objectId: payload.objectId,
    version: payload.version,
    startsAt: payload.effectiveStartsAt || null,
    endsAt: payload.effectiveEndsAt || null,
  })?.overlaps.filter((old) => !old.scope || old.scope === payload.scope);
  if (!overlaps?.length) return null;
  return (
    <p role="status" className="type-body text-idpxyz-danger">
      与 {overlaps.map((old) => old.version + '（' + periodText(old.effectiveStartsAt, old.effectiveEndsAt) + '）').join('、')}{' '}
      有效期重叠。请调整日期，或在新版发布后及时结束旧版，以免同一业务同时匹配两个版本。
    </p>
  );
}
