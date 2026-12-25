// 别的上下文的页面上出现的包裹怎么显运单号(纯逻辑,无 React,node:test 钉着;取数的 hook 在 use-parcel-numbers.ts)。
//
// 包裹、它属于哪张运单与运单号归 parcel-shipment;经营核算这类只认包裹标识的页面不复制运单号,把页上出现的那几件经照号认包裹的
// 读口(`/shipment-parcel-numbers`,包裹号本身就是一种号)一次取回。包裹号认到的那一条带着运单与运单号;读口没答的只让号这一格
// 降级成包裹号,不拖垮引用它的那一页;认不到的(作用域外、未受理或不是包裹,例如集运单元)照旧显包裹号,不替它说什么。

import { parcelNumbersPerRequest, type ApiResult, type ParcelNumberMatch } from './api';

/** 包裹标识 → 包裹号认到的那一条;null 是读口没答。 */
export type ParcelNumberIndex = ReadonlyMap<string, ParcelNumberMatch> | null;

/** 引到包裹处的一格:有运单号时的运单号与运单(打开详情用)、这件取消了没有、关于这个号的那一句(没有可说的为空串)。 */
export interface ParcelNumberCell {
  documentNumber?: string;
  shipmentRequestId?: string;
  customerAccountId?: string;
  cancelled: boolean;
  note: string;
  /** 还在读，或者读口没答：有没有取消说不准。 */
  unread?: true;
}

/** 去重后按读口一次收的上限分批;保留首次出现的次序,空标识不问。 */
export function parcelIdBatches(ids: Iterable<string>, size: number = parcelNumbersPerRequest): string[][] {
  const unique = [...new Set([...ids].filter((id) => id.trim() !== ''))];
  const batches: string[][] = [];
  for (let start = 0; start < unique.length; start += size) batches.push(unique.slice(start, start + size));
  return batches;
}

/**
 * 各批答复合成一份索引,只收按包裹标识或运单标识认到的:同一批里别的号(运单号、客户包裹号)不会出现,因为问的只是标识。任一批
 * 没形成答案就整份当读不到:缺一批的索引会把那一批的包裹说成认不到,而它们只是没问到。
 */
export function parcelNumberIndexOf(answers: readonly ApiResult<{ matches: ParcelNumberMatch[] }>[]): ParcelNumberIndex {
  const index = new Map<string, ParcelNumberMatch>();
  for (const answer of answers) {
    if (answer.kind !== 'outcome') return null;
    for (const match of answer.body.matches) {
      if (match.kind === 'PARCEL_ID' && match.number === match.parcel) index.set(match.parcel, match);
      // 问的是运单标识：几件各答一条，取头一条说运单号；一件取消了不等于整票取消。
      else if (match.kind === 'SHIPMENT_REQUEST_ID' && match.number === match.shipmentRequestId && !index.has(match.number)) index.set(match.number, { ...match, cancelled: undefined });
    }
  }
  return index;
}

const unreadableNote = '运单号读不到(照号认包裹这次没有答复),暂显包裹号';

/** 按索引给出一件包裹的那一格。index 为 undefined 是还在读:不注明。 */
export function parcelNumberReader(index: ParcelNumberIndex | undefined): (parcel: string) => ParcelNumberCell {
  return (parcel) => {
    if (index === undefined) return { cancelled: false, note: '', unread: true };
    if (index === null) return { cancelled: false, note: unreadableNote, unread: true };
    const match = index.get(parcel);
    if (match === undefined) return { cancelled: false, note: '' };
    return {
      documentNumber: match.documentNumber,
      shipmentRequestId: match.shipmentRequestId,
      ...(match.customerAccountId ? { customerAccountId: match.customerAccountId } : {}),
      cancelled: match.cancelled === true,
      note: match.documentNumber === undefined ? '这张运单没有运单号' : '',
    };
  };
}

/** 一个检索词经照号认包裹认成的几件包裹。parcels 为 null 是读口没答或一件都没认到，页面退回按包裹标识字面检索。 */
export interface ParcelSearch {
  term: string;
  parcels: string[] | null;
  /** 认到的那几件所在的运单：整票收的那一笔记在运单上，不在包裹上。 */
  shipments?: string[];
  /** 照号认包裹那一口没答：不是没有这个号，是没认成。 */
  unread?: boolean;
}

/** 一次检索最多按几件包裹筛：认到的包裹逐件进请求地址，再多地址会长过开发与代理服务器收的请求头上限。 */
export const parcelSearchLimit = 200;

/**
 * 照号认包裹对一个检索词的答复 → 认到的包裹，按首次出现去重。号可以是运单号（整票货每件各一条）、客户包裹号、渠道包裹号或包裹号
 * 本身；读口逐字比，只输一部分的号认不到，由页面退回字面检索。
 */
export function parcelsMatchedBy(answer: ApiResult<{ matches: ParcelNumberMatch[] }>): string[] | null {
  if (answer.kind !== 'outcome') return null;
  const parcels = [...new Set(answer.body.matches.map((match) => match.parcel))];
  return parcels.length > 0 ? parcels : null;
}

/** 同一份答复里认到的运单，按首次出现去重。 */
export const shipmentsMatchedBy = (answer: ApiResult<{ matches: ParcelNumberMatch[] }>): string[] => (answer.kind === 'outcome' ? [...new Set(answer.body.matches.map((match) => match.shipmentRequestId))] : []);
