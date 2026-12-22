import { hashWithQueryValue } from '../../templates/address-query';
import { supplierAgreementsViewHash } from './supplier-agreements-address';
import { versionObjectHash, type VersionObjectAddress } from './version-object-address';

export const agreementSections = ['summary', 'pricing', 'files', 'history', 'related'] as const;
export type AgreementSection = (typeof agreementSections)[number];

export function agreementSection(value: string) {
  return agreementSections.find((section) => section === value);
}

// 视图按协议和版本隔离。只记录固定的页签名、展开状态和滚动坐标。
export function agreementDetailKey({ objectId, version }: VersionObjectAddress) {
  return 'supplier.detail/' + encodeURIComponent(objectId) + '/' + encodeURIComponent(version);
}

export type ReviewOrigin = 'supplier-agreements' | 'pending-publications';
export function reviewOrigin(stage: string): ReviewOrigin | undefined {
  return stage === 'review' ? 'supplier-agreements' : stage === 'inbox' ? 'pending-publications' : undefined;
}
export function agreementDetailHash(
  { objectId, version }: VersionObjectAddress,
  section: AgreementSection,
  review?: ReviewOrigin,
  compare?: string,
) {
  return versionObjectHash(
    'supplier-agreements',
    objectId,
    version,
    review ? { section, stage: review === 'supplier-agreements' ? 'review' : 'inbox' } : compare ? { section, compare } : { section },
  );
}

export type AgreementMode = 'copy' | 'renew' | 'revise' | 'amend';
export function agreementStartHash(mode: AgreementMode, source: { objectId: string; version: string }) {
  const base = supplierAgreementsViewHash('#/supplier-agreements', 'publish');
  return hashWithQueryValue(hashWithQueryValue(hashWithQueryValue(base, 'mode', mode), 'from', source.objectId), 'version', source.version);
}
