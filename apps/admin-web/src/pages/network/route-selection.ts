import type { InitialRouteRecord } from './api';
import { versionWord } from './network-rows';

/** 「编码@版本」说成「编码（第 N 版）」；版本不是一串数字的不是这个拼法，原样交回。 */
export function versionedCodeText(reference: string): string {
  const at = reference.lastIndexOf('@');
  if (at <= 0 || !/^\d+$/.test(reference.slice(at + 1))) return reference;
  return `${reference.slice(0, at)}（${versionWord(reference.slice(at + 1))}）`;
}

/**
 * 一次定路线是按哪个服务产品圈的线路、选中了哪一条、按哪份策略排的——说的是定路线那一刻，路线后来被替代或失效也不改，
 * 所以叫「选中的」不叫「走的」。三格各自在场才出：委托没带产品的不出产品，没定出路线的
 * 不出线路与策略——不拿「无」占一格，免得把「没带产品」读成「产品没有线路」。
 */
export function routeSelectionFacts(
  row: Pick<InitialRouteRecord, 'serviceProduct' | 'selectedLine' | 'routeStrategy'>,
): { label: string; value: string }[] {
  return [
    ...(row.serviceProduct ? [{ label: '服务产品', value: row.serviceProduct }] : []),
    ...(row.selectedLine ? [{ label: '选中的线路', value: versionedCodeText(row.selectedLine) }] : []),
    ...(row.routeStrategy ? [{ label: '排序策略', value: versionedCodeText(row.routeStrategy) }] : []),
  ];
}
