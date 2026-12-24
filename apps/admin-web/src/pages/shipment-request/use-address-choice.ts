import { useState } from 'react';
import { hashQueryValue, hashWithQueryValue } from '../../templates/address-query';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';

/**
 * 地址上的一格选择：保存的视图、从别的页带过来的链接都靠它。换选择只改写地址，不多压一条后退记录。`arrive` 给页面一个先问一句的机会：
 * 带着新地址过来时，右栏里可能正填着一张表单；没答应以前地址写回眼前这一份，不留一个和页面对不上的。
 */
export function useAddressChoice<Value extends string>(param: string, values: readonly Value[], arrive: (apply: () => void) => void = (apply) => apply()): [Value | '', (value: Value | '') => void] {
  const ownHash = useOwnHash();
  const read = () => {
    const value = hashQueryValue(ownHash(), param);
    return (values as readonly string[]).includes(value) ? (value as Value) : '';
  };
  const [value, setValue] = useState<Value | ''>(read);
  const write = (next: Value | '') => {
    if (ownHash()) window.history.replaceState(window.history.state, '', hashWithQueryValue(window.location.hash, param, next));
  };
  const choose = (next: Value | '') => {
    setValue(next);
    write(next);
  };
  useOwnAddressChange(() => {
    const next = read();
    if (next === value) return;
    write(value);
    arrive(() => choose(next));
  });
  return [value, choose];
}
