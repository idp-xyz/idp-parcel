import { entryLinkHash } from '../../templates/entry-link';
import type { InitialRouteRecord } from '../network/api';
import { transportPage } from '../operations/transport-address';
import { currentRouteOf } from './parcel-journey';
import { parcelNoOf } from './ref-no';

// 运单详情「派送还没形成」那一块上的「手工建派送任务」：把这一票已经定下的东西带到运输页「建派送任务」那张表单——
// 货是还在走的各件，收件地点是接受时固定的那份引用（`DPR-1:…`），窗口取各件现行成计划路线最后一段的窗口，交付条件取受理时
// 固定的商业解析回指（`CLO-…`）。任务标识与建任务时间不带，由那张表单自己起。
// 带不上的格如实留空并说一句为什么，不拿别的值顶上。

export const DISPATCH_TASK_TARGET_ID = 'dispatch-task';

export interface ManualDispatchSource {
  deliveryPlace?: string;
  commercialResolution?: string;
  /** 还在走的各件，按申报顺序。 */
  liveParcelIds: readonly string[];
  /** 路线读回之前是 null。 */
  routes: readonly InitialRouteRecord[] | null;
}

export interface ManualDispatchPrefill {
  values: Record<string, string | string[]>;
  /** 带不上的格，各一句话。 */
  gaps: string[];
}

function earliestOf(moments: string[]): string {
  return moments.reduce((best, at) => (Date.parse(at) < Date.parse(best) ? at : best));
}

function latestOf(moments: string[]): string {
  return moments.reduce((best, at) => (Date.parse(at) > Date.parse(best) ? at : best));
}

/**
 * 派送窗口：每一件现行成计划路线的最后一段各有一个窗口，几件合成一项任务时取最早的起与最晚的止。有一件没有成计划的路线
 * （还没选路、无路可走、路线没读回）就整格不带——拿别几件的窗口代它，等于替它定了一个没人定过的时间。
 */
function finalLegWindowOf(parcelIds: readonly string[], routes: readonly InitialRouteRecord[] | null): { from: string; to: string } | null {
  if (routes === null || parcelIds.length === 0) return null;
  const legs = parcelIds.map((parcelId) => {
    const route = currentRouteOf(parcelId, routes);
    const planned = route?.conclusion === 'ROUTE_FORMED' ? (route.legs ?? []) : [];
    return planned[planned.length - 1];
  });
  if (legs.some((leg) => leg === undefined || leg.earliest === '' || leg.latest === '')) return null;
  const present = legs.filter((leg) => leg !== undefined);
  return { from: earliestOf(present.map((leg) => leg.earliest)), to: latestOf(present.map((leg) => leg.latest)) };
}

export function manualDispatchTaskPrefillOf(source: ManualDispatchSource): ManualDispatchPrefill {
  const window = finalLegWindowOf(source.liveParcelIds, source.routes);
  const gaps: string[] = [];
  if (source.deliveryPlace === undefined || source.deliveryPlace === '') gaps.push('收件地点带不过去：这一票还没有接受时固定的收件地点，照派送单填');
  if (window === null) gaps.push('派送窗口带不过去：有的件还没有成计划的路线，照派送单填');
  if (source.commercialResolution === undefined || source.commercialResolution === '') {
    gaps.push('交付条件带不过去：这一票受理时没有固定商业解析，照合同上的交付条件填');
  }
  return {
    values: {
      kind: 'DELIVERY',
      objects: [...source.liveParcelIds],
      place: source.deliveryPlace ?? '',
      windowFrom: window?.from ?? '',
      windowTo: window?.to ?? '',
      conditions: source.commercialResolution ?? '',
    },
    gaps,
  };
}

/** 到运输页开「建派送任务」那张表单、各格预填好的地址。 */
export function manualDispatchTaskHash(prefill: ManualDispatchPrefill): string {
  return entryLinkHash(transportPage, { targetId: DISPATCH_TASK_TARGET_ID, values: prefill.values });
}

const deliveryPlacePrefix = 'DPR-1:';

/**
 * 收件地点引用在屏上的说法。规范串是 `DPR-1:<租户>/<委托>/<资料组[;包裹]>/<baseline | version;版本>`，各段按路径段转义
 * （parcelshipment 领域包里 DeliveryPlaceReference 的 String）；认不出的串答 undefined，由调用方只示原串。
 */
export function deliveryPlaceReferenceWords(reference: string): string | undefined {
  if (!reference.startsWith(deliveryPlacePrefix)) return undefined;
  const segments = reference.slice(deliveryPlacePrefix.length).split('/');
  if (segments.length !== 4) return undefined;
  const decode = (piece: string) => {
    try {
      return decodeURIComponent(piece);
    } catch {
      return undefined;
    }
  };
  const [, parcel] = segments[2].split(';').map(decode);
  const anchor = segments[3].split(';').map(decode);
  const version = anchor[0] === 'baseline' && anchor.length === 1 ? '接受时那一版' : anchor[0] === 'version' && anchor[1] ? `修订版本 ${anchor[1]}` : undefined;
  if (version === undefined) return undefined;
  return `${parcel ? `包裹 ${parcelNoOf(parcel)} 的` : ''}收件地点（${version}）`;
}

/** 「手工建派送任务」旁边那一句：带过去哪些、哪些带不上。 */
export function manualDispatchGuideOf(prefill: ManualDispatchPrefill, deliveryPlace: string | undefined): string {
  const objects = prefill.values.objects;
  const count = Array.isArray(objects) ? objects.length : 0;
  const carried = [`这一票还在走的 ${count} 件货`];
  if (deliveryPlace) carried.push(deliveryPlaceReferenceWords(deliveryPlace) ?? '收件地点');
  if (prefill.values.windowFrom !== '') carried.push('路线最后一段的派送窗口');
  if (prefill.values.conditions !== '') carried.push('受理时固定的商业解析');
  const lead = `等不及系统自己形成派送，可以照派送单手工建一项末端派送任务：会把${carried.join('、')}带过去，核对之后再交。`;
  return prefill.gaps.length === 0 ? lead : `${lead}${prefill.gaps.join('；')}。`;
}
