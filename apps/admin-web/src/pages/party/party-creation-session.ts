import type { PartyOnboardingDraft } from './business-party-onboarding';
import { emptyPartyOnboardingDraft, onboardingRoleCodes } from './business-party-onboarding';
import { emptyFirstProfile, type FirstProfile } from './party-create';
import type { MasterRule } from '../document-numbering/master-codes';
import { partyServiceCategoryCodes } from './presentation';

export interface Progress {
  requestId: string;
  kind: MasterRule['kind'];
  revision: number;
  auto: boolean;
  code: string;
  at: string;
  zone: string;
  step: string;
  uncertain: boolean;
}

export interface CreationSession {
  draft: PartyOnboardingDraft;
  profile: FirstProfile;
  progress: Progress | null;
}

export function newSession(confirmed = false): CreationSession {
  return { draft: { ...emptyPartyOnboardingDraft(''), pendingApproval: !confirmed }, profile: emptyFirstProfile(), progress: null };
}

// 只存本次浏览器标签内、已确认身份的建档输入和续办位置。目录答复、查询结果及授权信息都不进入草稿。
export const creationDraftKey = 'party:create:v1';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function storeCreation(store: Store, session: CreationSession | null, now = Date.now()) {
  if (!session) {
    store.removeItem(creationDraftKey);
    return true;
  }
  const raw = JSON.stringify({ at: now, session });
  store.setItem(creationDraftKey, raw);
  const stored = store.getItem(creationDraftKey) === raw;
  if (!stored) store.removeItem(creationDraftKey);
  return stored;
}

const string = (v: unknown): v is string => typeof v === 'string';
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(string);
export function restoredCreation(store: Store, now = Date.now()): CreationSession | null {
  try {
    const raw = store.getItem(creationDraftKey);
    if (!raw) return null;
    const { at, session } = JSON.parse(raw);
    if (!Number.isFinite(at) || at > now || now - at >= 86400000) throw Error();
    const { draft: d, profile: p, progress: job } = session as CreationSession;
    if (
      ![
        d.partyId,
        d.name,
        d.basis,
        d.registrationCountry,
        d.effectiveFrom,
        d.registeredPartyId,
        d.approvalReference,
        d.approvedAt,
        p.commonName,
        p.english,
      ].every(string) ||
      typeof d.specified !== 'boolean' ||
      d.revision !== '1' ||
      d.identityCorrectionBasis !== '' ||
      typeof d.pendingApproval !== 'boolean' ||
      typeof d.profileSaved !== 'boolean' ||
      !strings(d.roles) ||
      !d.roles.every((r) => onboardingRoleCodes.includes(r)) ||
      !(d.ourCompanies === null || strings(d.ourCompanies)) ||
      !strings(d.registeredRelationshipIds) ||
      !d.lifetimeNumbers.every((n) => string(n.typeCode) && string(n.number)) ||
      !d.externalReferences.every((e) => [e.system, e.code, e.purpose].every(string)) ||
      !d.choices.every((c) => string(c.company) && string(c.role) && Object.values(c).every((v) => string(v) || typeof v === 'boolean')) ||
      !p.names.every((n) => string(n.language) && string(n.name)) ||
      !strings(p.services) ||
      !p.services.every((s) => partyServiceCategoryCodes.some((k) => s === k)) ||
      (p.logo && (!['image/png', 'image/jpeg'].includes(p.logo.mediaType) || !string(p.logo.data))) ||
      (job &&
        (![job.code, job.requestId, job.kind, job.step, job.at, job.zone].every(string) ||
          !['BUSINESS_PARTY', 'SUPPLIER', 'CUSTOMER'].includes(job.kind) ||
          !Number.isInteger(job.revision) ||
          typeof job.auto !== 'boolean' ||
          typeof job.uncertain !== 'boolean')) ||
      ((d.registeredPartyId || d.profileSaved || d.registeredRelationshipIds.length) && !job)
    )
      throw Error();
    if (job) new Intl.DateTimeFormat('zh-CN', { timeZone: job.zone });
    return session;
  } catch {
    store.removeItem(creationDraftKey);
    return null;
  }
}
