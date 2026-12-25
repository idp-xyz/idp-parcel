import { useCallback, useState } from 'react';
import { ADDRESS_KEYWORD_PARAM, hashQueryValue, hashWithQueryValue } from './address-query';
import { useTabViewState } from './workspace-view-state';
import { safeViewText } from './view-memory';
import { useBackAsLeft, useOwnAddressChange, useOwnHash } from './use-own-address-change';

/**
 * 列表页的检索词放在地址里（`?q=`，票 admin-web-workspace-form/06）：读自 hash、写回 hash。写用 history.replaceState——每敲一个字
 * 不压一条后退记录，也不触发 hashchange 让壳层空转；壳层离开这张标签时按 oldURL 记下带 `?q=` 的完整地址，回程落回它，页面重新
 * 挂载时从这里读回。地址被别处改了（浏览器前进后退）也跟着读：hash 是位置的唯一权威，页面不另存一份。
 */
export function useAddressKeyword(mode: 'address' | 'private' = 'address'): [string, (keyword: string) => void] {
  const ownHash = useOwnHash();
  const backAsLeft = useBackAsLeft();
  const readAddress = () => hashQueryValue(ownHash(), ADDRESS_KEYWORD_PARAM);
  const [keyword, setKeywordState] = useTabViewState(mode === 'private' ? 'private-keyword' : null, readAddress, false);

  // 离开满新鲜期再回来是重新挂载，这张标签还记着上一次的词：地址带着词就用地址的，否则从别的页带过来的编号会被旧词顶掉。
  // 地址里有词就不会比记着的旧——人自己一打字，地址里那一份就去掉了。
  const [settled, setSettled] = useState(mode === 'address');
  if (!settled) {
    setSettled(true);
    const fromAddress = readAddress();
    if (fromAddress) setKeywordState(fromAddress);
  }

  // 带长号的词不进地址：切走再回来时地址里没有它，不能据此把框清空。
  useOwnAddressChange(() => {
    if (backAsLeft()) return;
    const fromAddress = readAddress();
    if (mode === 'address' || fromAddress) setKeywordState(fromAddress);
  });

  const setKeyword = useCallback((next: string) => {
    setKeywordState(next);
    const hash = window.location.hash;
    // 只改 `#/` 起头的地址：给 replaceState 一个不带 `#` 的相对串，它改的就是 search 而不是 hash 了。
    if (!hash.startsWith('#/')) return;
    window.history.replaceState(window.history.state, '', hashWithQueryValue(hash, ADDRESS_KEYWORD_PARAM, mode === 'address' && safeViewText(next) ? next : ''));
  }, [mode, setKeywordState]);

  return [keyword, setKeyword];
}
