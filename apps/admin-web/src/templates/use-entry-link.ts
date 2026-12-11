import { useEffect, useState } from 'react';
import { entryLinkOf, hashWithoutEntryLink, type EntryLink } from './entry-link';
import { useOwnAddressChange } from './use-own-address-change';

export interface EntryLinkState {
  link: EntryLink | null;
  /** 每来一条新链接加一；首帧读到的那一条是 0。 */
  nonce: number;
}

/**
 * 本页地址上带来的表单链接（见 entryLinkOf）。首帧读一次，之后本标签名下的地址每变一次再读一次；读到就把地址换成去掉链接的那一份
 * （replaceState，不触发 hashchange），免得切回来时旧链接再填一遍。
 */
export function useEntryLink(): EntryLinkState {
  const [state, setState] = useState<EntryLinkState>(() => ({ link: entryLinkOf(window.location.hash), nonce: 0 }));
  useOwnAddressChange(() => {
    const link = entryLinkOf(window.location.hash);
    if (link) setState((current) => ({ link, nonce: current.nonce + 1 }));
  });
  useEffect(() => {
    const hash = window.location.hash;
    if (state.link === null || !hash.startsWith('#/')) return;
    const clean = hashWithoutEntryLink(hash);
    if (clean !== hash) window.history.replaceState(window.history.state, '', clean);
  }, [state.nonce]);
  return state;
}
