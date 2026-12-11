import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useRetryWhenChanged } from '../../query/answers';

// 登记刷新范围：一页把登记签与读签包在同一个范围里，范围里的登记面板一登成（registration-landed.ts 的判法），范围里的目录读
// （useCatalogueCursor）就悄悄重读一遍——重读期间照旧摆着手上那一页，登记面板不卸载，刚答回来的那句留在原处。读不经
// useCatalogueCursor 的（自己 useState 的详情、按 reloadKey 重问的整册）用 useReloadOnRegistration 接上同一个信号。
//
// 范围外的登记面板照旧只答自己那句，不叫谁重读；范围外的读不受影响。

interface RegistrationRefresh {
  /** 范围里落了几笔登记；读挂在它上面，变了就重读。 */
  signal: number;
  /** 登记面板登成一笔时调。 */
  landed: () => void;
}

const RegistrationRefreshContext = createContext<RegistrationRefresh>({ signal: 0, landed: () => {} });

/** 把同一页的登记签与读签包起来。 */
export function RegistrationRefreshScope({ children }: { children: ReactNode }) {
  const [signal, setSignal] = useState(0);
  const landed = useCallback(() => setSignal((count) => count + 1), []);
  const value = useMemo(() => ({ signal, landed }), [signal, landed]);
  return <RegistrationRefreshContext.Provider value={value}>{children}</RegistrationRefreshContext.Provider>;
}

/** 范围里落了几笔登记；不在范围里恒为 0。 */
export function useRegistrationSignal(): number {
  return useContext(RegistrationRefreshContext).signal;
}

/** 登记面板用：登成一笔就告诉所在的范围。 */
export function useRegistrationLanded(): () => void {
  return useContext(RegistrationRefreshContext).landed;
}

/** 不经 useCatalogueCursor 的读：所在范围里登成一笔就调一次 reload；挂载时那一次不算。 */
export function useReloadOnRegistration(reload: () => void): void {
  useRetryWhenChanged(useRegistrationSignal(), reload);
}
