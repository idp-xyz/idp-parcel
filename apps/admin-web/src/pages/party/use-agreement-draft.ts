import { useMemo, useState } from 'react';

import { viewStorage } from '../../templates/view-memory';
import { newProfile } from './agreement-management';
import type { SupplierAgreementDraft } from './supplier-agreement-form';

type Session = { draft: SupplierAgreementDraft; requestId: string; assigned?: string; savedAt: number; origin: string };

export function useAgreementDraft(scope: string | null, initial: SupplierAgreementDraft, origin: string) {
  const sessionKey = 'supplier-agreement:edit:1:' + origin;
  const storage = useMemo(() => viewStorage('sessionStorage', scope ?? null), [scope]);
  const create = (): Session => ({
    origin,
    draft: { ...initial, profile: initial.profile ?? newProfile() },
    requestId: crypto.randomUUID(),
    savedAt: 0,
  });
  const [restored] = useState<Session | null>(() => {
    try {
      const saved = JSON.parse(storage.getItem(sessionKey) ?? 'null') as Session | null;
      if (!saved || saved.origin !== origin || !saved.requestId || Date.now() - saved.savedAt > 7 * 86400000) return null;
      const d = saved.draft;
      return d.profile && Array.isArray(d.profile.services) && Array.isArray(d.additionalPurchasePlans) && d.liability && d.chargeConditions
        ? saved
        : null;
    } catch {
      return null;
    }
  });
  const [session, setSession] = useState<Session>(() => restored ?? create());
  const [notice, setNotice] = useState(restored ? '已恢复本页草稿' : '');
  const save = (next: Session, explicit = false) => {
    const updated = { ...next, savedAt: Date.now() };
    setSession(updated);
    const body = JSON.stringify(updated);
    storage.setItem(sessionKey, body);
    setNotice(storage.getItem(sessionKey) === body ? (explicit ? '已保存到本标签页' : '草稿已自动保存') : '无法保存本地草稿，请勿刷新页面');
  };
  const patch = (change: Partial<SupplierAgreementDraft>) => save({ ...session, draft: { ...session.draft, ...change } });
  const clear = () => {
    storage.removeItem(sessionKey);
    setNotice('');
  };
  return {
    session,
    patch,
    save,
    notice,
    clear,
    discard: () => {
      clear();
      setSession(create());
    },
  };
}
