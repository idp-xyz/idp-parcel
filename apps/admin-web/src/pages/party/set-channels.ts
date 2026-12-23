// 「设渠道」：一个或几个产品版本最后要走哪些渠道，变成产品渠道设置那本册上要登的几笔。只算，不写，node:test 直接跑。
//
// 择优按一条设置去选，不把同一版本的几条并起来，所以一个产品版本只认一条主要的：加的都进它，减的从每一条写着它的设置里减。登记册
// 只认最新一笔，开始时间往后挪了，中间那一段就没有渠道可走——挪到哪天、会不会断都在这里算好，交给表单说。
import type { ProductChannelMappingRecord } from './api';
import { settable, type ChannelCover, type ProductLine } from './channel-cover';
import { dayText } from './party-network';
import { mappingCovers, mappingsOfProduct, newMappingId, type ProductChannelMappingSnapshot } from './product-channel-coverage';

export interface PlanOptions {
  basis: string;
  /** 人改过的起止，RFC 3339；没动过不给，照原来的来。`endsAt` 是空串就是长期有效。 */
  startsAt?: string;
  endsAt?: string;
  /** 只改这一条设置，同一版本的别的几条不动。 */
  only?: string;
}
export interface ChannelPlan {
  /** 要登的几笔，一次送一笔。一笔都没有就是没有改动。 */
  snapshots: readonly ProductChannelMappingSnapshot[];
  added: readonly string[];
  dropped: readonly string[];
  /** 主要的那一条从哪一刻起。 */
  startsAt: string;
  endsAt?: string;
  /** 存下以后会断一段时说的话。 */
  caution: string;
  /** 留着就存不下的渠道。 */
  problems: readonly { channelId: string; text: string }[];
}

const time = (at: string | undefined) => (at ? Date.parse(at) : Infinity);
const iso = (at: number) => new Date(at).toISOString();

/** 改之前这一版能走的渠道，和要接着改的那一条。 */
export function heldBy(line: ProductLine, cover: ChannelCover, only?: string): { main?: ProductChannelMappingRecord; others: ProductChannelMappingRecord[]; channels: string[] } {
  const own = mappingsOfProduct(cover.records.mappings ?? [], { productId: line.objectId, version: line.version }, new Date(cover.now));
  const open = (m: ProductChannelMappingRecord) => time(m.effectiveEndsAt) > cover.now;
  const main = only ? own.find((m) => m.mappingId === only) : (own.find((m) => mappingCovers(m, cover.now)) ?? own.find(open) ?? own[0]);
  const others = only ? [] : own.filter((m) => m !== main && open(m));
  return { main, others, channels: [...new Set([...(main && (only || open(main)) ? main.channels : []), ...others.flatMap((m) => m.channels)])] };
}

export function planChannels(line: ProductLine, want: readonly string[], cover: ChannelCover, { basis, startsAt, endsAt, only }: PlanOptions): ChannelPlan {
  const { now, byChannel } = cover;
  const { main, others, channels: held } = heldBy(line, cover, only);
  const added = want.filter((id) => !held.includes(id));
  const dropped = held.filter((id) => !want.includes(id));
  // 原来那条已经结束的重新用起来：渠道照这次选的，过去的结束时间不照搬。
  const reopened = !!main && time(main.effectiveEndsAt) <= now;
  const mine = main && !reopened ? main.channels.filter((id) => want.includes(id)) : [];
  const channels = [...mine, ...want.filter((id) => (reopened && main!.channels.includes(id)) || added.includes(id))].filter((id, i, list) => list.indexOf(id) === i);
  const opens = Math.max(now, line.startsAt);
  const asked = startsAt ? Date.parse(startsAt) : main ? Date.parse(main.effectiveStartsAt) : opens;
  // 设置开始那一刻，写着的渠道都要已经在用，服务端才收：有开始得更晚的，跟着它往后挪。
  const starts = Math.max(asked, ...channels.map((id) => byChannel.get(id)?.startsAt ?? -Infinity));
  const ends = endsAt === undefined ? (reopened ? undefined : main?.effectiveEndsAt) : endsAt || undefined;
  const problems = channels.flatMap((id) => {
    const channel = byChannel.get(id);
    if (!channel) return [{ channelId: id, text: `${id} 在渠道产品册上查不到，去掉它才能保存` }];
    return channel.endsAt <= starts ? [{ channelId: id, text: `「${channel.name}」已经停用，去掉它才能保存` }] : [];
  });

  const base = { productId: line.objectId, productVersion: line.version, basis: basis.trim() };
  const snapshot = (mapping: Omit<ProductChannelMappingSnapshot['mappings'][0], 'productId' | 'productVersion' | 'basis'>): ProductChannelMappingSnapshot => ({ scope: line.scope, mappings: [{ ...base, ...mapping }] });
  const until = (end: string | undefined) => (end ? { effectiveEndsAt: end } : {});
  const snapshots: ProductChannelMappingSnapshot[] = [];
  const changed = !main || reopened || added.length > 0 || channels.length !== main.channels.length || starts !== Date.parse(main.effectiveStartsAt) || time(ends) !== time(main.effectiveEndsAt);
  // 主要的那一条没有动，只是别的几条里减了一个，就不给它添一笔一模一样的。
  if (changed) {
    snapshots.push(
      snapshot({
        mappingId: main?.mappingId ?? newMappingId({ productId: line.objectId, version: line.version }, cover.records.mappings ?? []),
        revision: (main?.revision ?? 0) + 1,
        channels,
        effectiveStartsAt: main && starts === Date.parse(main.effectiveStartsAt) ? main.effectiveStartsAt : iso(starts),
        ...until(ends),
      }),
    );
  }
  for (const m of others) {
    const rest = m.channels.filter((id) => want.includes(id));
    if (rest.length === m.channels.length) continue;
    // 一个都不剩的那条就此结束，不留一条空的给人挑；还没开始的结束不了，只能写成没有渠道。
    const over = !rest.length && Date.parse(m.effectiveStartsAt) < now;
    snapshots.push(snapshot({ mappingId: m.mappingId, revision: m.revision + 1, channels: over ? m.channels : rest, effectiveStartsAt: m.effectiveStartsAt, ...until(over ? iso(now) : m.effectiveEndsAt) }));
  }

  const walking = line.links.some((l) => !l.from && l.state !== 'past' && want.includes(l.channel.id));
  const late = channels.map((id) => byChannel.get(id)).find((c) => c && c.startsAt === starts && c.startsAt > asked);
  // 现在就走不了的不用提醒会断；可要是里面有渠道今天就能用，是被别的渠道拖到后面的，也要说。
  const heldUp = !!late && channels.some((id) => (byChannel.get(id)?.startsAt ?? Infinity) <= opens);
  const caution = changed && (walking || heldUp) && starts > opens ? `${late ? `「${late.name}」${dayText(iso(starts))} 才开始用，这个产品的渠道都跟着从那天算起` : `改成从 ${dayText(iso(starts))} 算起`}：存下以后到那天之前，它没有渠道可走。` : '';
  return { snapshots, added, dropped, startsAt: iso(starts), endsAt: ends, caution, problems };
}

/**
 * 填着的时候同事先改了同一个产品能走的渠道：把我加的、减的挪到他改完的上面，他改的留着。`added` 与 `dropped` 是他动的。这一版已经不能
 * 再设了答 null。
 */
export function rebaseChannels(before: ChannelCover, after: ChannelCover, key: string, want: readonly string[], only?: string): { channels: string[]; added: string[]; dropped: string[] } | null {
  const [old, line] = [before.byProduct.get(key), after.byProduct.get(key)];
  if (!old || !line || !settable(line)) return null;
  const [base, now] = [heldBy(old, before, only).channels, heldBy(line, after, only).channels];
  return {
    channels: [...now.filter((id) => want.includes(id) || !base.includes(id)), ...want.filter((id) => !base.includes(id) && !now.includes(id))],
    added: now.filter((id) => !base.includes(id)),
    dropped: base.filter((id) => !now.includes(id)),
  };
}

// ── 拖放与对照里的改动 ──────────────────────────────────────

/** 一个产品版本改成最后走哪几个渠道。 */
export interface ChannelWish {
  productKey: string;
  channels: readonly string[];
}
export interface ChannelSource {
  channelId: string;
  /** 从哪个产品底下拿起来的；空着的那一组和「按渠道」里拿起来的没有。 */
  from?: string;
}
export interface ChannelVerdict {
  tone: 'go' | 'no';
  text: string;
  wish?: ChannelWish;
}
export const cannotSet = (line: ProductLine): string => (settable(line) ? '' : !line.record ? '这一版还没发布，发布以后才能设渠道' : line.state === 'double' ? `${line.heir} 已经接替它，给新的那一版设` : '这一版已经结束');
/** 把一个渠道放到一个产品上；`product` 空着是放回「没有产品在走的渠道」，等于从原来的产品上去掉。放回原处是 null。 */
export function channelVerdict(cover: ChannelCover, { channelId, from }: ChannelSource, product: string | null): ChannelVerdict | null {
  const channel = cover.byChannel.get(channelId);
  const name = channel?.name ?? channelId;
  if (product === null) {
    const line = from ? cover.byProduct.get(from) : undefined;
    if (!line) return null;
    const issue = cannotSet(line);
    if (issue) return { tone: 'no', text: issue };
    return { tone: 'go', text: `${line.name} 不再走「${name}」`, wish: { productKey: line.key, channels: heldBy(line, cover).channels.filter((id) => id !== channelId) } };
  }
  const line = cover.byProduct.get(product);
  if (!line || product === from) return null;
  const issue = cannotSet(line) || (!channel ? '渠道产品册上查不到它' : channel.stage === 'past' ? '这个渠道已经停用' : line.links.some((l) => l.channel.id === channelId) ? `${line.name} 已经能走它` : '');
  if (issue) return { tone: 'no', text: issue };
  return { tone: 'go', text: `${line.name} 也走「${name}」`, wish: { productKey: line.key, channels: [...heldBy(line, cover).channels, channelId] } };
}

/** 对照里的一格。 */
export interface MatrixSpot {
  product: string;
  channel: string;
}
/** 对照里涂过的格子，键是产品键加渠道编号；值是涂成能走还是不能走。 */
export type PaintedCells = ReadonlyMap<string, boolean>;
export const cellKey = (productKey: string, channelId: string) => JSON.stringify([productKey, channelId]);
export function spotOfKey(key: string): MatrixSpot {
  const [product, channel] = JSON.parse(key) as [string, string];
  return { product, channel };
}
const walks = (cover: ChannelCover, { product, channel }: MatrixSpot) => !!cover.byProduct.get(product)?.links.some((l) => l.channel.id === channel);
/** 这一格改不了的原因；改得了是空串。停用了的渠道只能去掉、不能再加。 */
export function spotIssue(cover: ChannelCover, spot: MatrixSpot): string {
  const [line, channel] = [cover.byProduct.get(spot.product), cover.byChannel.get(spot.channel)];
  if (!line || !channel) return '册上查不到它';
  return cannotSet(line) || (channel.stage === 'past' && !walks(cover, spot) ? '这个渠道已经停用' : '');
}
/** 涂几格；涂回原来样子的就当没动过。 */
export function paintSpots(cover: ChannelCover, painted: PaintedCells, spots: readonly MatrixSpot[], on: boolean): PaintedCells {
  const next = new Map(painted);
  for (const spot of spots) {
    if (spotIssue(cover, spot)) continue;
    const key = cellKey(spot.product, spot.channel);
    if (walks(cover, spot) === on) next.delete(key);
    else next.set(key, on);
  }
  return next;
}
/** 按住从一格拖到另一格，中间的都算上：手快的时候浏览器只报头尾两格。斜着跳过去的只算落下的那一格。 */
export function spotsBetween(channels: readonly string[], products: readonly string[], from: MatrixSpot, to: MatrixSpot): MatrixSpot[] {
  const span = (list: readonly string[], a: string, b: string) => {
    const [i, j] = [list.indexOf(a), list.indexOf(b)];
    return i < 0 || j < 0 ? [b] : list.slice(Math.min(i, j), Math.max(i, j) + 1);
  };
  if (from.channel === to.channel) return span(products, from.product, to.product).map((product) => ({ product, channel: to.channel }));
  if (from.product === to.product) return span(channels, from.channel, to.channel).map((channel) => ({ product: to.product, channel }));
  return [to];
}
/** 方向键走到哪一格；没有光标时先落在头一格，不是方向键的是 null。 */
export function stepSpot(channels: readonly string[], products: readonly string[], at: MatrixSpot | null, key: string): MatrixSpot | null {
  const move = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Home: [0, -products.length], End: [0, products.length] } as Record<string, [number, number]>)[key];
  if (!move || !channels.length || !products.length) return null;
  const [row, column] = [channels.indexOf(at?.channel ?? ''), products.indexOf(at?.product ?? '')];
  if (row < 0 || column < 0) return { channel: channels[0], product: products[0] };
  const within = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));
  return { channel: channels[within(row + move[0], channels.length)], product: products[within(column + move[1], products.length)] };
}
/** 存下的一个产品：`from` 是表单打开时摆的几个渠道，`channels` 是存下以后能走的。 */
export interface ChannelsSettled extends ChannelWish {
  from: readonly string[];
}
/** 存下了的格子去掉记号。表单里没摆出来过的那几格是在对照里另外涂的，人还不知道没存，留着。 */
export const unpaint = (painted: PaintedCells, saved: readonly ChannelsSettled[]): PaintedCells =>
  new Map(
    [...painted].filter(([key, on]) => {
      const { product, channel } = spotOfKey(key);
      const at = saved.find((s) => s.productKey === product);
      return !at || (at.channels.includes(channel) !== on && at.from.includes(channel) !== on);
    }),
  );
/** 「日本特惠小包 加「星湾标快」、去掉 2 个」：只动一个的写出名字。 */
export function wishWords(cover: ChannelCover, { productKey, channels }: ChannelWish): string {
  const line = cover.byProduct.get(productKey);
  const held = line ? heldBy(line, cover).channels : [];
  const said = (does: string, ids: readonly string[]) => (ids.length ? `${does}${ids.length > 1 ? ` ${ids.length} 个` : `「${cover.byChannel.get(ids[0])?.name ?? ids[0]}」`}` : '');
  return `${line?.name ?? productKey} ${[said('加', channels.filter((id) => !held.includes(id))), said('去掉', held.filter((id) => !channels.includes(id)))].filter(Boolean).join('、')}`;
}
/** 涂过的格子归成一个产品一份；涂了又涂回来的不算。 */
export function wishesOf(cover: ChannelCover, painted: PaintedCells): ChannelWish[] {
  const byProduct = new Map<string, Map<string, boolean>>();
  for (const [key, on] of painted) {
    const { product: productKey, channel: channelId } = spotOfKey(key);
    byProduct.set(productKey, (byProduct.get(productKey) ?? new Map<string, boolean>()).set(channelId, on));
  }
  return [...byProduct].flatMap(([productKey, cells]) => {
    const line = cover.byProduct.get(productKey);
    if (!line) return [];
    const held = heldBy(line, cover).channels;
    const channels = [...held.filter((id) => cells.get(id) !== false), ...[...cells].filter(([id, on]) => on && !held.includes(id)).map(([id]) => id)];
    return channels.length === held.length && channels.every((id) => held.includes(id)) ? [] : [{ productKey, channels }];
  });
}
