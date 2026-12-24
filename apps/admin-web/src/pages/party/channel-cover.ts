// 「产品与渠道」的模型：每个产品版本能走哪些渠道，每个渠道出不出得了单、差哪一样，接下来该办什么。只算，不取数、不写，node:test
// 直接跑。
//
// 出一张面单要对起来的东西登在几本册上。够不够、断在哪里的判法都引 channel-readiness.ts 与 product-channel-coverage.ts，这里只把
// 它们按产品、按渠道、按矩阵各排一遍，不另立一套。
import { agreementDue, agreementEnd } from './agreement-management';
import type { ChannelAccountUseRecord, ChannelProductRecord, ProductChannelMappingRecord, ServiceProductRecord } from './api';
import { agreementInForce, channelStepsOf, type ChannelRegisters, type ChannelStep, type ChannelStepKey } from './channel-readiness';
import { byName, dayText, shorten, unitOf, untilText, type Book, type Unit } from './party-network';
import { labelOf, serviceFormLabels } from './presentation';
import { latestMappings, versionsWithoutChannels } from './product-channel-coverage';
import type { DeliveryConditionPayload, PublicationDraftRecord } from './publication-draft-api';
import { draftPill, readyToPublish, type DecisionDigests } from './publication-draft-flow';
import { predecessorNameOf } from './service-product-succession';
import { versionInUse } from './version-in-use';

/** 服务产品的一份审批稿。列表只给版本信息，名称与形态要逐份读正文；正文读不出来的 `readable` 是假，那两格不知道、不是没有。 */
export interface ProductDraft {
  objectId: string;
  version: string;
  scope: string;
  status: string;
  startsAt: string;
  endsAt?: string;
  returnReason?: string;
  references: readonly { kind: string; objectId: string }[];
  /** 发布时要报的就是批过的这一份，对不上服务端不发。 */
  digests: DecisionDigests;
  readable: boolean;
  name: string;
  form: string;
  deliveryConditions?: DeliveryConditionPayload;
}
export function productDraftOf(record: PublicationDraftRecord, content: unknown): ProductDraft {
  const readable = typeof content === 'object' && content !== null;
  const body = readable ? (content as { serviceProduct?: { name?: string; form?: string; deliveryConditions?: DeliveryConditionPayload } }).serviceProduct : undefined;
  const { objectId, version, scope, status, returnReason, references } = record;
  return {
    objectId,
    version,
    scope,
    status,
    startsAt: record.effectiveStartsAt,
    endsAt: record.effectiveEndsAt,
    returnReason,
    references: references ?? [],
    digests: { content: record.contentDigest, shell: record.shellDigest },
    readable,
    name: body?.name ?? '',
    form: body?.form ?? '',
    deliveryConditions: body?.deliveryConditions,
  };
}

export type Stage = 'now' | 'later' | 'past';
export interface UseLine {
  id: string;
  record: ChannelAccountUseRecord;
  stage: Stage | 'revoked';
  endsAt: number;
  /** 快到期了，又没有另一笔接得上。 */
  ending: boolean;
}
/** ready 能出单，missing 还差几样，unread 有册没读到说不准，unlisted 渠道产品册上查不到它。 */
type ChannelState = 'ready' | 'missing' | 'unread' | 'later' | 'past' | 'unlisted';
export interface ChannelLine {
  id: string;
  record?: ChannelProductRecord;
  name: string;
  providerId: string;
  carrierId: string;
  stage: Stage;
  startsAt: number;
  endsAt: number;
  ending: boolean;
  steps: readonly ChannelStep[];
  uses: readonly UseLine[];
  /** 没结束的设置里写着它的产品版本。 */
  products: ProductLine[];
  state: ChannelState;
  why: string;
}
/** 一个产品版本能走的一个渠道。 */
export interface ChannelLink {
  key: string;
  channel: ChannelLine;
  /** 设置还没开始的，从哪天起能走。 */
  from?: string;
  /** 只看这个产品走不走得通，所以不含「有没有产品能走它」那一样。 */
  state: ChannelState;
  why: string;
}
/**
 * waiting 只有审批稿；double 新版已经在用、它还没让位；formless 没登服务形态；bare 要靠渠道却一个都没设；stuck 设了的都出不了单；
 * partly 有的出得了；own 走自营网络，不靠渠道。
 */
type ProductState = 'waiting' | 'double' | 'formless' | 'bare' | 'stuck' | 'partly' | 'ready' | 'own' | 'later' | 'past' | 'unread';
export interface ProductLine {
  /** 编号加版本。 */
  key: string;
  objectId: string;
  version: string;
  scope: string;
  record?: ServiceProductRecord;
  /** 只有审批稿时是它自己；在用的那一版旁边另有一份稿时，是那一份。 */
  draft?: ProductDraft;
  /** 同一个产品另外的审批稿。 */
  rivals: readonly ProductDraft[];
  name: string;
  /** 这一版自己登了名称；没登的 `name` 借上一版的，再没有就是编号。 */
  named: boolean;
  form: string;
  stage: Stage;
  startsAt: number;
  endsAt: number;
  links: readonly ChannelLink[];
  /** 这一版没结束的产品渠道设置。 */
  entries: readonly ProductChannelMappingRecord[];
  /** 接在它前面的一版。 */
  previous?: ServiceProductRecord;
  /** 前面某一版设过渠道、这一版还没设：照它设。 */
  carry?: { version: string; channels: readonly string[] };
  /** 已经在用、要接替它的那一版。 */
  heir?: string;
  /** 快到期的一句话；不快到期是空串。 */
  ending: string;
  state: ProductState;
  why: string;
}
export interface ProviderLine {
  id: string;
  name: string;
  short: string;
  unit?: Unit;
  channels: readonly ChannelLine[];
  agreement: { state: 'live' | 'none' | 'unread'; text: string; due: boolean };
}
export interface ChannelCover {
  now: number;
  book: Book;
  products: readonly ProductLine[];
  channels: readonly ChannelLine[];
  providers: readonly ProviderLine[];
  byProduct: ReadonlyMap<string, ProductLine>;
  byChannel: ReadonlyMap<string, ChannelLine>;
  records: ChannelRegisters;
  scopes: ReadonlyMap<string, string>;
}

const soon = 30 * 86400000;
const time = (at: string | undefined) => (at ? Date.parse(at) : Infinity);
const until = (at: number) => untilText(new Date(at).toISOString());
const natural = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const stageAt = (startsAt: number, endsAt: number, now: number): Stage => (endsAt <= now ? 'past' : startsAt > now ? 'later' : 'now');
export const versionKey = (r: { objectId: string; version: string }) => r.objectId + '@' + r.version;
/** 树上、格子里与表单里的简写；详情与列表写全称。 */
const shortForms: Record<string, string> = { NETWORK_SERVICE: '网络服务', LABEL_CHANNEL_SERVICE: '面单渠道' };
export const shortForm = (form: string) => shortForms[form] ?? labelOf(serviceFormLabels, form);
export const partyShort = (book: Book, id: string) => unitOf(book, id)?.short ?? id;
export const scopeWords = (cover: Pick<ChannelCover, 'scopes'>, scope: string, known?: string) => known || cover.scopes.get(scope) || scope;

function useLines(channel: string, uses: readonly ChannelAccountUseRecord[], now: number): UseLine[] {
  const own = uses.filter((u) => u.channel === channel);
  const endOf = (u: ChannelAccountUseRecord) => Math.min(time(u.effectiveEndsAt), u.status === 'REVOKED' ? time(u.revokedAt ?? u.registeredAt) : Infinity);
  const order: Record<UseLine['stage'], number> = { now: 0, later: 1, past: 2, revoked: 3 };
  return own
    .map((record): UseLine => {
      const endsAt = endOf(record);
      const revoked = record.status === 'REVOKED' && endsAt <= now;
      const stage = revoked ? 'revoked' : stageAt(Date.parse(record.effectiveStartsAt), endsAt, now);
      // 同一家公司在同一片业务上另有一笔接得上，这一笔到期就不碍事。
      const followed = own.some((u) => u !== record && u.scope === record.scope && u.grantee === record.grantee && Date.parse(u.effectiveStartsAt) <= endsAt && endOf(u) > endsAt);
      return { id: record.authorizationId, record, stage, endsAt, ending: stage === 'now' && endsAt - now <= soon && !followed };
    })
    .sort((a, b) => order[a.stage] - order[b.stage] || natural(a.record.account, b.record.account));
}

const missingOf = (steps: readonly ChannelStep[]) => steps.filter((s) => s.state === 'missing');
function standingOf(channel: Pick<ChannelLine, 'stage' | 'startsAt' | 'endsAt'>, steps: readonly ChannelStep[]): { state: ChannelState; why: string } {
  if (channel.stage === 'past') return { state: 'past', why: `${dayText(new Date(channel.endsAt).toISOString())} 停用，不参加比价` };
  const missing = missingOf(steps);
  // 还没开始的渠道，那天之前先把差的补齐，所以先说差什么。
  if (missing.length) return { state: 'missing', why: '还差' + missing.map((s) => s.label).join('、') };
  if (channel.stage === 'later') return { state: 'later', why: `${dayText(new Date(channel.startsAt).toISOString())} 起能用` };
  const unread = steps.find((s) => s.state === 'unread');
  return unread ? { state: 'unread', why: unread.text } : { state: 'ready', why: '' };
}

/** 有产品走它的话，出不出得了单：不看「有没有产品能走它」那一样。 */
export const standingApart = (channel: ChannelLine): { state: ChannelState; why: string } => (channel.record ? standingOf(channel, channel.steps.filter((s) => s.key !== 'mapping')) : channel);

export interface ChannelSources {
  registers: ChannelRegisters & { products: readonly ServiceProductRecord[]; channels: readonly ChannelProductRecord[] };
  drafts: readonly ProductDraft[];
  book: Book;
  scopes: ReadonlyMap<string, string>;
}

export function channelCoverOf({ registers, drafts, book, scopes }: ChannelSources): ChannelCover {
  const { now } = book;
  const { products: versions } = registers;
  const mappings = latestMappings(registers.mappings ?? []);
  const named = new Map<string, string>();
  for (const v of [...versions].sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt))) if (v.displayName) named.set(v.objectId, v.displayName);
  const names = { serviceProducts: named, scopes };

  const channels = new Map<string, ChannelLine>();
  for (const record of registers.channels) {
    const startsAt = Date.parse(record.effectiveStartsAt);
    const endsAt = time(record.effectiveEndsAt);
    const shell = { stage: stageAt(startsAt, endsAt, now), startsAt, endsAt };
    const steps = channelStepsOf(record, registers, names, new Date(now));
    const uses = useLines(record.channelProductId, registers.uses ?? [], now);
    channels.set(record.channelProductId, {
      id: record.channelProductId,
      record,
      name: record.name,
      providerId: record.providerPartyId,
      carrierId: record.carrierPartyId ?? '',
      ...shell,
      ending: shell.stage === 'now' && endsAt - now <= soon,
      steps,
      uses,
      products: [],
      ...standingOf(shell, steps),
    });
  }
  const channelOf = (id: string): ChannelLine =>
    channels.get(id) ?? { id, name: id, providerId: '', carrierId: '', stage: 'past', startsAt: NaN, endsAt: NaN, ending: false, steps: [], uses: [], products: [], state: 'unlisted', why: '渠道产品册上查不到它' };

  const entriesOf = (objectId: string, version: string) => mappings.filter((m) => m.productObjectId === objectId && m.productVersionLabel === version && time(m.effectiveEndsAt) > now);
  /** 几条设置里写着的渠道合在一起；此刻走得了的那几条在前，次序照登记时的。 */
  const linksOf = (key: string, entries: readonly ProductChannelMappingRecord[], at: number): ChannelLink[] => {
    const found = new Map<string, number>();
    for (const m of [...entries].sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt))) for (const id of m.channels) if (!found.has(id)) found.set(id, Date.parse(m.effectiveStartsAt));
    return [...found].map(([id, from]): ChannelLink => {
      const channel = channelOf(id);
      const others = (at > now && channel.record ? channelStepsOf(channel.record, registers, names, new Date(at)) : channel.steps).filter((s) => s.key !== 'mapping');
      const standing = channel.record ? standingOf(channel, others) : { state: channel.state, why: channel.why };
      return { key: `link:${key}/${id}`, channel, from: from > at ? new Date(from).toISOString() : undefined, ...standing };
    });
  };

  const inUse = versions.filter((v) => versionInUse(v, new Date(now)));
  const bare = new Set(registers.mappings ? versionsWithoutChannels(inUse, mappings, new Date(now)).map(versionKey) : []);
  const byObject = new Map<string, ServiceProductRecord[]>();
  for (const v of versions) byObject.set(v.objectId, [...(byObject.get(v.objectId) ?? []), v]);
  for (const own of byObject.values()) own.sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt) || natural(b.version, a.version));
  const pending = new Map<string, ProductDraft[]>();
  const ahead = (d: ProductDraft) => Number(d.status !== 'APPROVED');
  for (const d of [...drafts].sort((a, b) => ahead(a) - ahead(b) || natural(b.version, a.version))) {
    if (!byObject.get(d.objectId)?.some((v) => v.version === d.version)) pending.set(d.objectId, [...(pending.get(d.objectId) ?? []), d]);
  }
  /** 前面最近设过渠道的那一版；渠道都停用了的不算，照着设也走不通。 */
  const carryFor = (objectId: string, version: string) => {
    const usable = (m: ProductChannelMappingRecord) => m.channels.filter((id) => ['now', 'later'].includes(channels.get(id)?.stage ?? 'past'));
    const [from] = mappings
      .filter((m) => m.productObjectId === objectId && m.productVersionLabel !== version && usable(m).length)
      .sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt) || Date.parse(b.registeredAt) - Date.parse(a.registeredAt));
    return from && { version: from.productVersionLabel, channels: usable(from) };
  };

  const products: ProductLine[] = [];
  const draftLine = (draft: ProductDraft, rivals: readonly ProductDraft[], previous: ServiceProductRecord | undefined): ProductLine => {
    const wait = readyToPublish(draft, now) === false ? `${dayText(draft.startsAt)} 才能发布` : '';
    return {
      key: versionKey(draft),
      objectId: draft.objectId,
      version: draft.version,
      scope: draft.scope,
      draft,
      rivals,
      name: draft.name || named.get(draft.objectId) || draft.objectId,
      named: !!draft.name,
      form: draft.form,
      stage: 'later',
      startsAt: Date.parse(draft.startsAt),
      endsAt: time(draft.endsAt),
      links: [],
      entries: [],
      previous,
      ending: '',
      state: 'waiting',
      why: draft.returnReason ? `退回：${draft.returnReason}` : rivals.length ? `${rivals.map((d) => d.version).join('、')} 也在审批` : wait || '发布以后才能卖',
    };
  };
  for (const objectId of new Set([...byObject.keys(), ...pending.keys()])) {
    const own = byObject.get(objectId) ?? [];
    const live = own.filter((v) => inUse.includes(v));
    const started = live.filter((v) => Date.parse(v.effectiveStartsAt) <= now);
    const [draft, ...rivals] = pending.get(objectId) ?? [];
    own.forEach((record, i) => {
      const { version, form = '' } = record;
      const key = versionKey(record);
      const startsAt = Date.parse(record.effectiveStartsAt);
      const endsAt = Math.min(time(record.effectiveEndsAt), time(record.selectionEndsAt), time(record.retiredAt));
      const isLive = live.includes(record);
      const stage: Stage = !isLive ? 'past' : startsAt > now ? 'later' : 'now';
      const at = Math.max(now, startsAt);
      const entries = entriesOf(objectId, version);
      const links = isLive ? linksOf(key, entries, at) : [];
      // 审批稿挂在眼下算数的那一版上；一版都不算数了，稿自己成一行。
      const beside = draft && record === (started[0] ?? live[live.length - 1]) ? { draft, rivals } : { rivals: [] };
      // 各业务范围各卖各的：只看同一范围里最晚开始的那一版。
      const latest = started.find((v) => v.scope === record.scope);
      const heir = stage === 'now' && latest && latest !== record ? latest.version : undefined;
      // 设是设好了，渠道还没开始：不算没设，说清楚哪天起能走。
      const coming = links.filter((l) => l.from && !['past', 'unlisted'].includes(l.state));
      const unset = bare.has(key) && !coming.length;
      const carry = isLive && unset ? carryFor(objectId, version) : undefined;
      const say = (state: ProductState, why: string): ProductLine => {
        // 旁边已经有接得上的一版，或者有一份新的在办，这一版到期就不碍事。
        const followed = live.some((v) => v !== record && Date.parse(v.effectiveStartsAt) <= endsAt && Math.min(time(v.effectiveEndsAt), time(v.selectionEndsAt), time(v.retiredAt)) > endsAt);
        const lasts = Math.max(0, ...entries.filter((m) => m.channels.length).map((m) => time(m.effectiveEndsAt)));
        const ending = stage !== 'now' || heir ? '' : endsAt - now <= soon && !followed && !beside.draft ? `只卖${until(endsAt)}` : links.length && lasts - now <= soon && lasts < endsAt ? `渠道只设${until(lasts)}` : '';
        return {
          key,
          objectId,
          version,
          scope: record.scope,
          record,
          ...beside,
          name: record.displayName || predecessorNameOf(record, own)?.name || named.get(objectId) || objectId,
          named: !!record.displayName,
          form,
          stage,
          startsAt,
          endsAt,
          links,
          entries,
          previous: own[i + 1],
          carry,
          heir,
          ending,
          state,
          why,
        };
      };
      products.push(standing());
      function standing(): ProductLine {
        if (!isLive) return say('past', record.retiredAt ? '已退役' : record.selectionEndsAt ? '已由后一版接替' : '已到期');
        if (heir) return say('double', `${heir} 已经在用，这一版还没让位`);
        if (!form.trim() && stage === 'now') return say('formless', record.displayName ? '还没登服务形态，接单时选不了它' : '名称和服务形态都还没登，接单时选不了它');
        if (!registers.mappings) return say('unread', '没能读到产品渠道设置');
        if (unset) return say('bare', carry ? `${carry.version} 设过 ${carry.channels.length} 个渠道，这一版还没设` : entries.length ? '登的是「暂时没有可走的渠道」' : '还没设能走的渠道，出不了面单');
        const opens = coming.length ? dayText(coming.map((l) => l.from!).sort()[0]) : '';
        if (stage === 'later') return say('later', `${dayText(record.effectiveStartsAt)} 起${bare.has(key) ? `，渠道要 ${opens} 才能走` : ''}`);
        if (!links.length) return say('own', '不靠渠道出面单');
        const usable = links.filter((l) => l.state === 'ready' && !l.from).length;
        if (usable === links.length) return say('ready', usable > 1 ? `${usable} 个渠道都能走` : '1 个渠道能走');
        if (usable) return say('partly', `${links.length} 个渠道里 ${usable} 个能走`);
        if (links.some((l) => l.state === 'unread')) return say('unread', '有几册没读到，说不准');
        if (links.length > 1 && coming.length === links.length) return say('stuck', links.every((l) => l.state === 'ready') ? `${links.length} 个渠道 ${opens} 起能走` : `${links.length} 个渠道 ${opens} 才开始，有的还差几样`);
        return say('stuck', links.length === 1 ? `${links[0].channel.name}：${links[0].why || dayText(links[0].from ?? '') + ' 起能走'}` : `${links.length} 个渠道都还出不了单`);
      }
    });
    if (draft && !live.length) products.push(draftLine(draft, rivals, own[0]));
  }
  // 同一个产品的几版挨着，新的在上；要办的稿先于已经结束的几版。
  const place = (p: ProductLine) => (p.stage === 'past' ? 1 : 0);
  const title = new Map<string, string>();
  for (const p of products) if (!title.has(p.objectId) || place(p) === 0) title.set(p.objectId, p.name);
  const idle = (objectId: string) => Number(!products.some((p) => p.objectId === objectId && p.stage !== 'past'));
  products.sort((a, b) => idle(a.objectId) - idle(b.objectId) || natural(title.get(a.objectId)!, title.get(b.objectId)!) || natural(a.objectId, b.objectId) || place(a) - place(b) || b.startsAt - a.startsAt || natural(b.version, a.version));
  for (const p of products) for (const l of p.links) if (l.channel.record) channels.get(l.channel.id)!.products.push(p);

  const channelList = [...channels.values()].sort((a, b) => Number(a.stage === 'past') - Number(b.stage === 'past') || natural(a.name, b.name) || natural(a.id, b.id));
  const byProvider = new Map<string, ChannelLine[]>();
  for (const c of channelList) byProvider.set(c.providerId, [...(byProvider.get(c.providerId) ?? []), c]);
  const providers = [...byProvider].map(([id, own]): ProviderLine => {
    const unit = unitOf(book, id);
    return { id, name: unit?.name ?? id, short: unit?.short ?? shorten(id), unit, channels: own, agreement: agreementWith(id, registers.agreements, now) };
  });
  providers.sort((a, b) => Number(a.channels.every((c) => c.stage === 'past')) - Number(b.channels.every((c) => c.stage === 'past')) || (a.unit && b.unit ? byName(a.unit, b.unit) : natural(a.name, b.name)));
  return {
    now,
    book,
    products,
    channels: channelList,
    providers,
    byProduct: new Map(products.map((p) => [p.key, p])),
    byChannel: new Map(channelList.map((c) => [c.id, c])),
    records: registers,
    scopes,
  };
}

/** 这个产品版本摆在哪一行：没发布的稿挂在眼下算数的那一版上，自己没有一行。 */
export const lineHolding = (cover: ChannelCover, key: string): ProductLine | undefined => cover.byProduct.get(key) ?? cover.products.find((p) => [p.draft, ...p.rivals].some((d) => d && versionKey(d) === key));

function agreementWith(provider: string, agreements: ChannelRegisters['agreements'], now: number): ProviderLine['agreement'] {
  if (!agreements) return { state: 'unread', text: '没能读到供应商协议', due: false };
  const own = agreements.filter((a) => a.supplier === provider);
  const live = own.filter((a) => agreementInForce(a, new Date(now))).sort((a, b) => time(agreementEnd(a)) - time(agreementEnd(b)));
  if (!live.length) return { state: 'none', text: own.length ? '协议都结束了' : '还没签协议', due: false };
  const due = agreementDue(live[0], now);
  const ends = untilText(agreementEnd(live[0]));
  return { state: 'live', text: live.length === 1 ? `协议${ends}` : `${live.length} 份协议在用${due ? '，最近一份' + ends : ''}`, due };
}

// ── 状态怎么说 ──────────────────────────────────────────────

export type Tone = 'good' | 'warn' | 'info' | 'bad' | 'muted';
export interface Pill {
  label: string;
  tone: Tone;
}
const productPills: Record<Exclude<ProductState, 'waiting'>, Pill> = {
  double: { label: '等着让位', tone: 'warn' },
  formless: { label: '没登形态', tone: 'warn' },
  bare: { label: '没有渠道', tone: 'bad' },
  stuck: { label: '出不了单', tone: 'bad' },
  partly: { label: '可以出单', tone: 'good' },
  ready: { label: '可以出单', tone: 'good' },
  own: { label: '走自己的网络', tone: 'good' },
  later: { label: '待生效', tone: 'info' },
  past: { label: '已结束', tone: 'muted' },
  unread: { label: '没核全', tone: 'muted' },
};
export const productPill = (p: ProductLine): Pill => (p.state === 'waiting' ? draftPill(p.draft!) : productPills[p.state]);
const channelPills: Record<ChannelState, Pill> = {
  ready: { label: '可以出单', tone: 'good' },
  missing: { label: '出不了单', tone: 'warn' },
  unread: { label: '没核全', tone: 'muted' },
  later: { label: '还没开始', tone: 'info' },
  past: { label: '已停用', tone: 'muted' },
  unlisted: { label: '查不到', tone: 'bad' },
};
export const channelPill = (of: Pick<ChannelLine, 'state'>): Pill => channelPills[of.state];
/** 停用了的渠道还挂在产品上，那一行要显眼。 */
export const linkPill = (l: ChannelLink): Pill => (l.state === 'past' ? { label: '已停用', tone: 'bad' } : l.from && l.state === 'ready' ? { label: '还没开始', tone: 'info' } : channelPill(l));
export const linkWhy = (l: ChannelLink) => (l.from && l.state === 'ready' ? `${dayText(l.from)} 起能走` : l.why);
/** 没有产品在走的渠道：别的几样都齐了，就差设给哪个产品。 */
export function spareStanding(channel: ChannelLine): Pill & { why: string } {
  const { state, why } = standingApart(channel);
  return state === 'ready' ? { label: '等着设产品', tone: 'info', why: '别的都齐了，设给产品就能出单' } : { ...channelPill({ state }), why };
}
const usePills: Record<UseLine['stage'], Pill> = {
  now: { label: '有效', tone: 'good' },
  later: { label: '未生效', tone: 'info' },
  past: { label: '已到期', tone: 'bad' },
  revoked: { label: '已撤销', tone: 'muted' },
};
export const accountPill = (u: UseLine): Pill => (u.ending ? { label: '快到期', tone: 'warn' } : usePills[u.stage]);
/** 在用的那一版旁边另有一份稿。 */
export const besideWords = ({ draft, state, rivals }: ProductLine) => (draft && state !== 'waiting' ? `另有 ${[draft, ...rivals].map((d) => `${d.version} ${draftPill(d).label}`).join('、')}` : '');
/** 列表里那一句为什么：快到期的先说到期。 */
export const productWhy = (p: ProductLine) => p.ending || (p.draft?.status !== undefined && p.state !== 'waiting' && ['ready', 'own', 'partly'].includes(p.state) ? besideWords(p) : p.why);

// ── 接下来该办的一件 ────────────────────────────────────────

/**
 * approve 去审批，publish 发布批过的稿，yield 让旧版让位，form 登服务形态（没有名称的一并补），channels 设渠道（有上一版就照上一版），drop 从产品上去掉
 * 停用的渠道，grant 登账号授权，agreement 和服务方签协议，products 设哪些产品走它，sourcing 列进比价，renew 给授权续期。
 */
export type WorkKind = 'approve' | 'publish' | 'yield' | 'form' | 'channels' | 'drop' | 'grant' | 'agreement' | 'products' | 'sourcing' | 'renew';
export interface Work {
  kind: WorkKind;
  label: string;
  title: string;
}
export function productWork(p: ProductLine, now: number): Work | null {
  if (p.state === 'double') return { kind: 'yield', label: '旧版让位', title: `${p.version} 收尾以后只剩 ${p.heir}` };
  if (p.state === 'formless') return { kind: 'form', label: p.named ? '登形态' : '补名称和形态', title: p.why };
  if (p.state === 'bare') return p.carry ? { kind: 'channels', label: `照 ${p.carry.version} 设`, title: `${p.why}：照着设` } : { kind: 'channels', label: '设渠道', title: p.why };
  return p.draft ? draftWork(p.draft, now) : null;
}
export function draftWork(draft: ProductDraft, now: number): Work | null {
  if (draft.status !== 'APPROVED') return { kind: 'approve', label: '去审批', title: `${draft.objectId} ${draft.version}，批准并发布以后才能卖` };
  return readyToPublish(draft, now) ? { kind: 'publish', label: '发布', title: `${draft.version} 批过了，发布以后才能卖` } : null;
}
const stepWork: readonly [ChannelStepKey, Omit<Work, 'title'>][] = [
  ['authorization', { kind: 'grant', label: '登账号' }],
  ['agreement', { kind: 'agreement', label: '签协议' }],
  ['mapping', { kind: 'products', label: '设产品' }],
  ['sourcing', { kind: 'sourcing', label: '加进比价' }],
];
/** 渠道差的几样各怎么补，按办得了的先后来：参加比价要指着授权与协议，放最后。 */
export function channelWorks(channel: ChannelLine): (Work & { step: ChannelStepKey })[] {
  if (channel.stage === 'past') return [];
  return stepWork.flatMap(([key, work]) => {
    const step = channel.steps.find((s) => s.key === key);
    if (step?.state !== 'missing') return [];
    // 登过的账号都到期了，续一笔比另登一笔省事。
    const lapsed = key === 'authorization' ? channel.uses.find((u) => u.stage === 'past') : undefined;
    return [lapsed ? { step: key, kind: 'renew' as const, label: '续账号', title: `账号 ${lapsed.record.account} 的授权到期了` } : { step: key, ...work, title: step.text }];
  });
}
/** 接下来办哪一样。`through` 是从某个产品那边看的：停用了的从它上面去掉，也不提「设产品」。 */
export function channelWork(channel: ChannelLine, through?: ChannelLink): Work | null {
  if (channel.stage === 'past') return through ? { kind: 'drop', label: '去掉它', title: through.why } : null;
  return channelWorks(channel).find((w) => !through || w.step !== 'mapping') ?? null;
}
export const accountWork = (u: UseLine): Work | null => (u.ending || u.stage === 'past' ? { kind: 'renew', label: '续期', title: u.stage === 'past' ? '到期了，续了才能接着用这个账号' : `${until(u.endsAt)}，到期以后这个渠道出不了单` } : null);
export const providerWork = (p: ProviderLine): Work | null =>
  p.channels.every((c) => c.stage === 'past') ? null : p.agreement.state === 'none' ? { kind: 'agreement', label: '签协议', title: `${p.agreement.text}，比价时算不出成本` } : null;

// ── 要办的 ──────────────────────────────────────────────────

export type ChannelTask = 'double' | 'formless' | 'bare' | 'stuck' | 'release' | 'approve' | 'ending';
export type Side = 'products' | 'providers';
const linkStuck = (l: ChannelLink) => ['missing', 'past', 'unlisted'].includes(l.state);
const productHas = (task: ChannelTask, p: ProductLine, now: number) =>
  task === 'release' ? !!p.draft && readyToPublish(p.draft, now) === true : task === 'approve' ? !!p.draft && p.draft.status !== 'APPROVED' : task === 'ending' ? !!p.ending : p.state === task;
const channelHas = (task: ChannelTask, c: ChannelLine) => (task === 'stuck' ? c.state === 'missing' : task === 'ending' && c.ending);
const linkHas = (task: ChannelTask, l: ChannelLink) => (task === 'stuck' ? linkStuck(l) : task === 'ending' && (l.channel.ending || l.channel.uses.some((u) => u.ending)));
const taskWords: Record<ChannelTask, [(n: number) => string, string]> = {
  double: [(n) => `${n} 个旧版还没让位`, '新版已经在用，旧版不收尾，两版会同时算数'],
  formless: [(n) => `${n} 个产品没登服务形态`, '接单时要看是网络服务还是面单渠道，没登的选不了'],
  bare: [(n) => `${n} 个产品没有渠道`, '一个能走的渠道都没设，出不了面单'],
  stuck: [(n) => `${n} 个渠道还出不了单`, '缺账号授权、供应商协议，或还没参加比价，也可能已经停用'],
  release: [(n) => `${n} 个产品待发布`, '同事批过了，发布以后才能卖'],
  approve: [(n) => `${n} 个产品待审批`, '等同事批准'],
  ending: [(n) => `${n} 项 30 天内到期`, '产品、渠道或账号授权快到期，又没有接得上的'],
};
export function channelTasks(cover: ChannelCover, side: Side): { task: ChannelTask; text: string; why: string }[] {
  const live = cover.products.filter((p) => p.stage !== 'past');
  const linked = [...new Map(live.flatMap((p) => p.links.map((l) => [l.channel.id, l] as const))).values()];
  const count = (task: ChannelTask): number => {
    if (side === 'providers') return cover.channels.reduce((n, c) => n + Number(channelHas(task, c)) + (task === 'ending' && c.stage !== 'past' ? c.uses.filter((u) => u.ending).length : 0), 0);
    const own = task === 'stuck' ? 0 : live.filter((p) => productHas(task, p, cover.now)).length;
    if (task === 'stuck') return linked.filter(linkStuck).length;
    return task === 'ending' ? own + linked.reduce((n, l) => n + Number(l.channel.ending) + l.channel.uses.filter((u) => u.ending).length, 0) : own;
  };
  return (Object.keys(taskWords) as ChannelTask[]).flatMap((task) => {
    const n = side === 'providers' && !['stuck', 'ending'].includes(task) ? 0 : count(task);
    return n ? [{ task, text: taskWords[task][0](n), why: taskWords[task][1] }] : [];
  });
}

// ── 筛选与排成层级 ──────────────────────────────────────────

export interface CoverFilter {
  phrase: string;
  task: ChannelTask | '';
  /** 连同停用的渠道、让位了的旧版、到期与撤销的授权一起列。 */
  ended: boolean;
}
const matcher = (phrase: string) => {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (texts: readonly string[]) => {
    const text = texts.join('\n').toLowerCase();
    return words.every((w) => text.includes(w));
  };
};
const partyWords = (book: Book, id: string) => (id ? [id, unitOf(book, id)?.name ?? '', unitOf(book, id)?.short ?? ''] : []);
const productTexts = (cover: ChannelCover, p: ProductLine) => [p.name, p.objectId, p.version, p.scope, scopeWords(cover, p.scope, p.record?.scopeName), labelOf(serviceFormLabels, p.form), shortForm(p.form)];
const channelWords = (cover: ChannelCover, c: ChannelLine) => [c.name, c.id, ...partyWords(cover.book, c.providerId), ...partyWords(cover.book, c.carrierId)];
const channelTexts = (cover: ChannelCover, c: ChannelLine) => [...channelWords(cover, c), ...c.uses.map((u) => u.record.account)];
const useTexts = (cover: ChannelCover, { record: u }: UseLine) => [u.account, u.authorizationId, u.scope, scopeWords(cover, u.scope), ...partyWords(cover.book, u.grantor), ...partyWords(cover.book, u.grantee)];

export interface ShownProducts {
  lines: { line: ProductLine; links: readonly ChannelLink[] }[];
  /** 没有产品在走的渠道；按「要办的」筛时不列。 */
  idle: readonly ChannelLine[];
}
export function shownProducts(cover: ChannelCover, { phrase, task, ended }: CoverFilter): ShownProducts {
  const holds = matcher(phrase);
  // 搜的时候，产品自己就对得上的在前，只因为底下的渠道才对上的跟在后面。
  const [direct, through]: [ShownProducts['lines'], ShownProducts['lines']] = [[], []];
  for (const line of cover.products) {
    if (line.stage === 'past' && (task || !ended)) continue;
    const about = productTexts(cover, line);
    const whole = holds(about);
    const links = line.links.filter((l) => whole || holds([...about, ...channelTexts(cover, l.channel)]));
    if (!whole && !links.length) continue;
    const found = task ? links.filter((l) => linkHas(task, l)) : links;
    const own = !task || (task !== 'stuck' && productHas(task, line, cover.now));
    if (own || found.length) (whole ? direct : through).push({ line, links: own ? links : found });
  }
  const idle = task ? [] : cover.channels.filter((c) => (ended || c.stage !== 'past') && !c.products.some((p) => p.stage !== 'past') && holds(channelTexts(cover, c)));
  return { lines: [...direct, ...through], idle };
}
export type ShownProviders = { provider: ProviderLine; channels: { channel: ChannelLine; uses: readonly UseLine[] }[] }[];
export function shownProviders(cover: ChannelCover, { phrase, task, ended }: CoverFilter): ShownProviders {
  const holds = matcher(phrase);
  return cover.providers.flatMap((provider) => {
    const about = partyWords(cover.book, provider.id);
    const channels = provider.channels.flatMap((channel) => {
      if (channel.stage === 'past' && !ended) return [];
      const own = [...about, ...channelTexts(cover, channel), ...channel.products.flatMap((p) => [p.name, p.objectId])];
      const listed = channel.uses.filter((u) => ended || ['now', 'later'].includes(u.stage) || (u.stage === 'past' && missingOf(channel.steps).some((s) => s.key === 'authorization')));
      const whole = holds(own);
      const uses = listed.filter((u) => whole || holds([...own, ...useTexts(cover, u)]));
      if (!whole && !uses.length) return [];
      if (!task) return [{ channel, uses }];
      const ending = task === 'ending' ? uses.filter((u) => u.ending) : [];
      return channelHas(task, channel) ? [{ channel, uses }] : ending.length ? [{ channel, uses: ending }] : [];
    });
    return channels.length ? [{ provider, channels }] : [];
  });
}

// 「列表」四本册的行。与另外三种看法同一份记录、同一套检索、同一个先后：树里搜得到的名字，换到列表照样搜得到。没读到的那本是 null。
export function versionRows(cover: ChannelCover, phrase: string): ServiceProductRecord[] {
  const holds = matcher(phrase);
  return cover.products.flatMap((p) => (p.record && holds(productTexts(cover, p)) ? [p.record] : []));
}
export function channelProductRows(cover: ChannelCover, phrase: string): ChannelProductRecord[] {
  const holds = matcher(phrase);
  return cover.channels.flatMap((c) => (c.record && holds(channelTexts(cover, c)) ? [c.record] : []));
}
export function mappingRows(cover: ChannelCover, phrase: string): ProductChannelMappingRecord[] | null {
  if (!cover.records.mappings) return null;
  const holds = matcher(phrase);
  const place = new Map(cover.products.map((p, i): [string, number] => [p.key, i]));
  const keyOf = (m: ProductChannelMappingRecord) => versionKey({ objectId: m.productObjectId, version: m.productVersionLabel });
  const at = (m: ProductChannelMappingRecord) => place.get(keyOf(m)) ?? place.size;
  const texts = (m: ProductChannelMappingRecord) => {
    const line = cover.byProduct.get(keyOf(m));
    return [m.mappingId, ...(line ? productTexts(cover, line) : [m.productObjectId, m.productVersionLabel]), ...m.channels.flatMap((id) => (cover.byChannel.has(id) ? channelWords(cover, cover.byChannel.get(id)!) : [id]))];
  };
  return latestMappings(cover.records.mappings)
    .filter((m) => holds(texts(m)))
    .sort((a, b) => at(a) - at(b) || Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt));
}
export function accountUseRows(cover: ChannelCover, phrase: string): ChannelAccountUseRecord[] | null {
  if (!cover.records.uses) return null;
  const holds = matcher(phrase);
  return cover.channels.flatMap((c) => c.uses.flatMap((u) => (holds([...channelWords(cover, c), ...useTexts(cover, u)]) ? [u.record] : [])));
}

interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  /** 上面各层在这一行还要不要接着往下画竖线。 */
  guides: boolean[];
  /** 下面还有东西的才有。 */
  open?: boolean;
}
type ProductSubject = { kind: 'product'; line: ProductLine } | { kind: 'link'; line: ProductLine; link: ChannelLink } | { kind: 'idle'; count: number } | { kind: 'spare'; channel: ChannelLine };
type ProviderSubject = { kind: 'provider'; provider: ProviderLine; channels: number } | { kind: 'channel'; provider: ProviderLine; channel: ChannelLine } | { kind: 'use'; channel: ChannelLine; use: UseLine };
/** 一行说的是谁：树上的一行、对照的行头与列头都是它，办的事也照它给。 */
export type ChannelSubject = ProductSubject | ProviderSubject;
export type ProductRow = Place & ProductSubject;
export type ProviderRow = Place & ProviderSubject;
export type ChannelRow = ProductRow | ProviderRow;
export const idleKey = 'idle:';

export function productRows({ lines, idle }: ShownProducts, closed: ReadonlySet<string>): ProductRow[] {
  const rows: ProductRow[] = [];
  const siblings = lines.length + (idle.length ? 1 : 0);
  const top = (key: string, i: number, children: number) => ({ key, level: 0, position: i + 1, siblings, last: i === siblings - 1, guides: [], open: children ? !closed.has(key) : undefined });
  lines.forEach(({ line, links }, i) => {
    const place = top('product:' + line.key, i, links.length);
    rows.push({ ...place, kind: 'product', line });
    if (place.open) links.forEach((link, j) => rows.push({ kind: 'link', key: link.key, level: 1, position: j + 1, siblings: links.length, last: j === links.length - 1, guides: [], line, link }));
  });
  if (idle.length) {
    const place = top(idleKey, lines.length, idle.length);
    rows.push({ ...place, kind: 'idle', count: idle.length });
    if (place.open) idle.forEach((channel, j) => rows.push({ kind: 'spare', key: 'spare:' + channel.id, level: 1, position: j + 1, siblings: idle.length, last: j === idle.length - 1, guides: [], channel }));
  }
  return rows;
}
export function providerRows(shown: ShownProviders, closed: ReadonlySet<string>): ProviderRow[] {
  const rows: ProviderRow[] = [];
  shown.forEach(({ provider, channels }, i) => {
    const key = 'provider:' + provider.id;
    const open = !closed.has(key);
    rows.push({ kind: 'provider', key, level: 0, position: i + 1, siblings: shown.length, last: i === shown.length - 1, guides: [], open, provider, channels: channels.length });
    if (!open) return;
    channels.forEach(({ channel, uses }, j) => {
      const at = 'channel:' + channel.id;
      const last = j === channels.length - 1;
      const unfolded = uses.length ? !closed.has(at) : undefined;
      rows.push({ kind: 'channel', key: at, level: 1, position: j + 1, siblings: channels.length, last, guides: [], open: unfolded, provider, channel });
      if (unfolded) uses.forEach((use, k) => rows.push({ kind: 'use', key: 'use:' + use.id, level: 2, position: k + 1, siblings: uses.length, last: k === uses.length - 1, guides: [!last], channel, use }));
    });
  });
  return rows;
}
/** 一个产品、一个渠道，或者产品底下的那个渠道，在这一种层级里是哪一行，上面是哪一行收着它。换视图、办完事以后光标照它落。 */
export function placeIn(cover: ChannelCover, side: Side, of: { product?: string; channel?: string }): { key: string; above: string } | null {
  const line = of.product ? cover.byProduct.get(of.product) : undefined;
  const channel = of.channel ? cover.byChannel.get(of.channel) : side === 'providers' ? line?.links.find((l) => l.channel.record)?.channel : undefined;
  if (side === 'providers') return channel ? { key: 'channel:' + channel.id, above: 'provider:' + channel.providerId } : null;
  if (!channel) return line ? { key: 'product:' + line.key, above: '' } : null;
  const own = channel.products.filter((p) => p.stage !== 'past');
  const through = own.find((p) => p === line) ?? own[0];
  return through ? { key: `link:${through.key}/${channel.id}`, above: 'product:' + through.key } : { key: 'spare:' + channel.id, above: idleKey };
}
export const productFolds = ({ lines, idle }: ShownProducts) => ({ top: [...lines.filter((l) => l.links.length).map((l) => 'product:' + l.line.key), ...(idle.length ? [idleKey] : [])], below: [] as string[] });
export const providerFolds = (shown: ShownProviders) => ({ top: shown.map((s) => 'provider:' + s.provider.id), below: shown.flatMap((s) => s.channels.filter((c) => c.uses.length).map((c) => 'channel:' + c.channel.id)) });

// ── 对照 ────────────────────────────────────────────────────

export interface ChannelMatrix {
  columns: readonly ProductLine[];
  groups: readonly { provider: ProviderLine; channels: readonly ChannelLine[] }[];
}
/** 设得了渠道的产品版本：发布了、还算数、不是等着让位的旧版。 */
export const settable = (p: ProductLine) => !!p.record && p.stage !== 'past' && p.state !== 'double';
/** 行是渠道、列是产品版本。检索词落在哪一边就筛哪一边，两边都对得上的都留。 */
export function matrixOf(cover: ChannelCover, { phrase, ended }: Pick<CoverFilter, 'phrase' | 'ended'>): ChannelMatrix {
  const holds = matcher(phrase);
  const all = cover.products.filter(settable);
  const order = (p: ProductLine) => (p.form === 'LABEL_CHANNEL_SERVICE' ? 0 : p.links.length ? 1 : 2);
  const linked = new Set(all.flatMap((p) => p.links.map((l) => l.channel.id)));
  const listed = cover.providers.map((provider) => ({ provider, channels: provider.channels.filter((c) => c.stage !== 'past' || ended || linked.has(c.id)) }));
  const named = all.filter((p) => holds(productTexts(cover, p)));
  const found = listed.map((g) => ({ ...g, channels: g.channels.filter((c) => holds(channelTexts(cover, c))) })).filter((g) => g.channels.length);
  const columns = named.length || !phrase.trim() ? named : found.length ? all : [];
  const groups = found.length || !phrase.trim() ? found : named.length ? listed.filter((g) => g.channels.length) : [];
  return { columns: [...columns].sort((a, b) => order(a) - order(b)), groups };
}
/** 这个看法里一共列得出几样。「已结束」旁边的数，是连同结束了的一起数，再减去平时列着的。 */
export function channelCount(cover: ChannelCover, view: Side | 'matrix', { phrase, ended }: Pick<CoverFilter, 'phrase' | 'ended'>): number {
  if (view === 'matrix') return matrixOf(cover, { phrase, ended }).groups.reduce((n, g) => n + g.channels.length, 0);
  if (view === 'providers') return shownProviders(cover, { phrase, ended, task: '' }).reduce((n, s) => n + s.channels.reduce((m, c) => m + 1 + c.uses.length, 0), 0);
  const { lines, idle } = shownProducts(cover, { phrase, ended, task: '' });
  return lines.length + idle.length;
}
