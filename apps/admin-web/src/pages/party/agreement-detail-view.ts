import { hashWithQueryValue } from '../../templates/address-query';
import { supplierAgreementFormHash } from './supplier-agreements-address';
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

/** 协议的列表在「供应商与采购」，详情与填表办完都回那里。 */
export const agreementsBackLabel = '返回供应商与采购';

/** 审批稿从哪一页点进来的，看完回那一页。 */
export type ReviewOrigin = 'supplier-workspace' | 'pending-publications';
export const reviewBackLabel = (origin: ReviewOrigin) => (origin === 'supplier-workspace' ? agreementsBackLabel : '返回列表');
export function reviewOrigin(stage: string): ReviewOrigin | undefined {
  return stage === 'review' ? 'supplier-workspace' : stage === 'inbox' ? 'pending-publications' : undefined;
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
    review ? { section, stage: review === 'supplier-workspace' ? 'review' : 'inbox' } : compare ? { section, compare } : { section },
  );
}

export type AgreementMode = 'copy' | 'renew' | 'revise' | 'amend';
export function agreementStartHash(mode: AgreementMode, source: { objectId: string; version: string }) {
  return hashWithQueryValue(hashWithQueryValue(hashWithQueryValue(supplierAgreementFormHash, 'mode', mode), 'from', source.objectId), 'version', source.version);
}
