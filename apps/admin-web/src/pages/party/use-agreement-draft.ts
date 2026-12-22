import { useEffect, useMemo, useRef, useState } from 'react';

import { viewStorage } from '../../templates/view-memory';
import { newProfile } from './agreement-management';
import type { SupplierAgreementDraft } from './supplier-agreement-form';

type Session = { draft: SupplierAgreementDraft; requestId: string; assigned?: string; savedAt: number; origin: string };

/** 进来之前在别处定下的几格，和定下的时刻。 */
export interface AskedTerms {
  at: number;
  change: Partial<SupplierAgreementDraft>;
}

/**
 * asked 与草稿谁后说的算谁的：草稿存下之后才定的盖在草稿上，不然人刚拖到哪天、表单里却还是上回的日子；定下之后又改过草稿的不盖，
 * 刷新一次不该把人改过的又改回去。
 */
export function useAgreementDraft(scope: string | null, initial: SupplierAgreementDraft, origin: string, asked?: AskedTerms) {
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
      if (!d.profile || !Array.isArray(d.profile.services) || !Array.isArray(d.additionalPurchasePlans) || !d.liability || !d.chargeConditions) return null;
      return asked && asked.at > saved.savedAt ? { ...saved, draft: { ...d, ...asked.change } } : saved;
    } catch {
      return null;
    }
  });
  const [session, setSession] = useState<Session>(() => restored ?? create());
  const [notice, setNotice] = useState(restored ? '已恢复本页草稿' : '');
  // 范围登记、附件校验和取号都可能晚于后续输入。清空或离开编辑器后旧请求不能复活草稿。
  const latest = useRef<Session | null>(session);
  useEffect(() => {
    latest.current = session;
    return () => {
      latest.current = null;
    };
  }, []);
  const save = (next: Session, explicit = false) => {
    if (latest.current?.requestId !== next.requestId) return;
    const updated = { ...next, savedAt: Date.now() };
    latest.current = updated;
    setSession(updated);
    const body = JSON.stringify(updated);
    storage.setItem(sessionKey, body);
    setNotice(storage.getItem(sessionKey) === body ? (explicit ? '已保存到本标签页' : '草稿已自动保存') : '无法保存本地草稿，请勿刷新页面');
  };
  const patch = (change: Partial<SupplierAgreementDraft>) => {
    const current = latest.current;
    if (current?.requestId === session.requestId) save({ ...current, draft: { ...current.draft, ...change } });
  };
  const updateDocuments = (documents: NonNullable<SupplierAgreementDraft['profile']>['documents']) => {
    const current = latest.current;
    if (current?.requestId === session.requestId) patch({ profile: { ...(current.draft.profile ?? newProfile()), documents } });
  };
  const clear = () => {
    latest.current = null;
    storage.removeItem(sessionKey);
    setNotice('');
  };
  return {
    session,
    patch,
    updateDocuments,
    save,
    notice,
    clear,
    discard: () => {
      clear();
      const fresh = create();
      latest.current = fresh;
      setSession(fresh);
    },
  };
}
