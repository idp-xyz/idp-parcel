import { versionWord } from './network-rows';

/** 「编码@版本」说成「编码（第 N 版）」；版本不是一串数字的不是这个拼法，原样交回。 */
export function versionedCodeText(reference: string): string {
  const at = reference.lastIndexOf('@');
  if (at <= 0 || !/^\d+$/.test(reference.slice(at + 1))) return reference;
  return `${reference.slice(0, at)}（${versionWord(reference.slice(at + 1))}）`;
}
