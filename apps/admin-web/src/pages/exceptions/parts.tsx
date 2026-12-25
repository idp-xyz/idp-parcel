import type { ReactNode } from 'react';
import type { ApiResult } from '../catalogue-api';
import type { SheetAction } from '../customs/CustomsSheets';
import type { NumberOf } from '../operations/node-ops-parts';
import { linkClass } from '../party/party-workspace-parts';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf, parcelOfTyped } from '../shipment-request/ref-no';
import { Reading } from '../shipment-request/sheet-parts';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import type { NextAct, Turn } from './exception-acts';

// 异常页与索赔追偿页共用的几样：小字、行内的键、右栏底下那一排键、照运单号搜、点了名的几条重新读过再办。

export const Small = ({ children }: { children: ReactNode }) => <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{children}</span>;
export const Do = ({ label, title, run }: { label: string; title?: string; run: () => void }) => (
  <button type="button" className={linkClass + ' shrink-0 whitespace-nowrap'} title={title} onClick={run}>
    {label}
  </button>
);
export const actionsOf = <Act extends string>(turn: Turn<Act>, also: readonly NextAct<Act>[], run: (act: Act) => void): SheetAction[] => [
  ...also.map(({ act, label, title }) => ({ label, title, run: () => run(act) })),
  ...(turn && 'act' in turn ? [{ label: turn.label, title: turn.title, main: true, run: () => run(turn.act) }] : []),
];
export const Waits = ({ turn }: { turn: Turn<string> }) => (turn && 'waits' in turn ? <p className="text-idpxyz-breadcrumb">{turn.title}。</p> : null);

// ── 表 ──

export const useFound = ({ search, round }: { search: string; /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */ round: number }) => useParcelSearch(useSettledKeyword(search), round);
type Found = ReturnType<typeof useFound>;
export const unfound = (found: Found, text: string) => (found.unread ? '运单号这次没有认成，刷新再搜' : text);
/** 照号认到的几件，和照词搜的取或。屏上的包裹号不是整串标识：打的是一整个包裹号时，那一件也算上。 */
export function searched({ term, parcels }: Found): { q: { q?: string }; parcel: Readonly<Record<string, readonly string[]>> } {
  const typed = parcelOfTyped(term);
  const parcel = [...new Set([...(parcels ?? []), ...(typed ? [typed] : [])])];
  return { q: term ? { q: term } : {}, parcel: parcel.length ? { parcel } : {} };
}
export const goodsMenu = (parcel: string, numberOf: NumberOf) => {
  const { documentNumber, shipmentRequestId } = numberOf(parcel);
  return { shipment: shipmentRequestId, copies: [...(documentNumber ? [{ label: '运单号', value: documentNumber }] : []), { label: '包裹号', value: parcelNoOf(parcel) }] };
};

// ── 表单 ──

/** 点了名的几条重新读过再办；没读到、找不到的说一声。 */
export function useRows<Row>(ids: readonly string[], load: (ids: readonly string[]) => Promise<ApiResult<Row[]>>, what: string) {
  const { body: rows, failed, retry } = useOnce(() => load(ids));
  return { rows, wait: failed ? <ReadAgain what={what} retry={retry} /> : !rows ? <Reading /> : !rows.length ? <p className="type-body text-idpxyz-breadcrumb">没有找到，或者这几件货不在你能看到的范围里。</p> : null };
}
