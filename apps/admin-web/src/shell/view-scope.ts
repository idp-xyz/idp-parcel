import { createContext, useContext, useEffect, useState } from 'react';
import { currentOperatorId } from '../auth/oidc';
import { useOperatorBinding } from '../pages/use-operator-binding';
import { viewStorage } from '../templates/view-memory';

// 先确认服务端绑定，再挂载工作区。显示名不是身份，未确认绑定时只在内存里工作。
export function useViewScope() {
  const binding = useOperatorBinding();
  const [scope, setScope] = useState<string | null>();
  useEffect(() => {
    if (scope !== undefined) return;
    let active = true;
    const finish = (id: string | null) => { if (active) setScope(id); };
    const timer = window.setTimeout(() => finish(null), 6000);
    if (binding !== null) {
      if (binding.kind !== 'bound') finish(null);
      else void currentOperatorId().then(async operator => {
        if (!operator) return null;
        const bytes = new TextEncoder().encode(JSON.stringify([binding.tenantId, operator]));
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
      }).then(finish, () => finish(null));
    }
    return () => { active = false; window.clearTimeout(timer); };
  }, [binding, scope]);
  return scope;
}

// 只在同一浏览器标签内续接刷新。换人登录时不跟随上一位使用者的对象、检索词或页内地址。
export function guardReturnAddress(scope: string | null, hash: string): string {
  const storage = viewStorage('sessionStorage', 'active');
  const key = 'parcel-admin-web:view-owner';
  const prior = storage.getItem(key);
  if (!scope) return prior ? '#/workbench' : hash;
  storage.setItem(key, scope);
  return prior && prior !== scope ? '#/workbench' : hash;
}

export const PersonalStorageContext = createContext(viewStorage('localStorage', null));
export function usePersonalStorage() {
  return useContext(PersonalStorageContext);
}
