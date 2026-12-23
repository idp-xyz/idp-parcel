// 扫描设备按「用在哪儿」摆：每个网点、仓库、场外地点下面是登在那里的设备。设备只认登的那一处，编号对不上名册的多半是当初填错了。
import { labelFor } from '../../vocabulary/status';
import type { TreePlace } from '../party/WorkspaceTree';
import { validityOf } from '../network/network-rows';
import type { WorkDeviceRecord } from './api';

export type PlaceKind = 'NODE' | 'WAREHOUSE' | 'OFFSITE';
export const placeKinds: readonly PlaceKind[] = ['NODE', 'WAREHOUSE', 'OFFSITE'];

export interface Place {
  key: string;
  kind: string;
  reference: string;
  name: string;
  /** 现在用不用得上。`stray` 是名册里没有这个编号；`unknown` 是名册没读到，说不准。 */
  standing: 'open' | 'early' | 'closed' | 'stray' | 'unknown';
}
export interface DeviceEntry {
  key: string;
  id: string;
  place: Place;
  inUse: boolean;
  /** 停用的时刻；还没到的，现在照样能用。 */
  off?: string;
}
export interface DeviceBook {
  places: Place[];
  devices: DeviceEntry[];
}

export interface NodeVersion {
  code?: string;
  displayName?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
}
export interface Registers {
  /** 没读到给 null。 */
  nodes: readonly NodeVersion[] | null;
  /** 没读到给 null；没启用仓配给空的。 */
  warehouses: readonly { warehouseCode: string; name: string; deactivated: boolean }[] | null;
  /** 场外地点没有名册，只有登过显示名的。 */
  offsites: ReadonlyMap<string, string>;
}

/** 这一刻在不在用。读口把定了停用的一律答成停用，连还没到日子的也是；收作业的那头按那一刻判，这里和它一样。 */
export const inUseAt = ({ deactivatedAt }: Pick<WorkDeviceRecord, 'deactivatedAt'>, now: number) => !deactivatedAt || Date.parse(deactivatedAt) > now;

export const placeKey = (kind: string, reference: string) => `place ${kind} ${reference}`;
export const deviceKey = (id: string) => `device ${id}`;
export const placeTitle = (place: Pick<Place, 'name' | 'reference'>) => (place.name === place.reference ? place.reference : `${place.name}（${place.reference}）`);

const order = (kind: string) => (placeKinds as readonly string[]).indexOf(kind);
const byText = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });

function nodePlaces(versions: readonly NodeVersion[], now: number): Place[] {
  const codes = new Map<string, NodeVersion[]>();
  for (const version of versions) if (version.code) codes.set(version.code, [...(codes.get(version.code) ?? []), version]);
  return [...codes].map(([reference, own]): Place => {
    const at = (code: string) => own.find((v) => validityOf(v.effectiveFrom, v.effectiveTo, new Date(now)) === code);
    const current = at('IN_FORCE') ?? at('NOT_YET_EFFECTIVE');
    // 过期的按最近那一版叫：早先的名称后来可能改过。
    const last = [...own].sort((a, b) => Date.parse(b.effectiveFrom ?? '') - Date.parse(a.effectiveFrom ?? ''))[0];
    return { key: placeKey('NODE', reference), kind: 'NODE', reference, name: (current ?? last).displayName || reference, standing: at('IN_FORCE') ? 'open' : current ? 'early' : 'closed' };
  });
}

export function deviceBook(rows: readonly WorkDeviceRecord[], { nodes, warehouses, offsites }: Registers, now: number): DeviceBook {
  const places = new Map<string, Place>();
  for (const place of nodes ? nodePlaces(nodes, now) : []) places.set(place.key, place);
  for (const w of warehouses ?? []) places.set(placeKey('WAREHOUSE', w.warehouseCode), { key: placeKey('WAREHOUSE', w.warehouseCode), kind: 'WAREHOUSE', reference: w.warehouseCode, name: w.name || w.warehouseCode, standing: w.deactivated ? 'closed' : 'open' });
  for (const [reference, name] of offsites) places.set(placeKey('OFFSITE', reference), { key: placeKey('OFFSITE', reference), kind: 'OFFSITE', reference, name: name || reference, standing: 'open' });
  const devices = rows.map((row): DeviceEntry => {
    const key = placeKey(row.workScopeKind, row.workScopeRef);
    let place = places.get(key);
    if (!place) {
      const read = row.workScopeKind === 'NODE' ? nodes !== null : row.workScopeKind === 'WAREHOUSE' ? !!warehouses?.length : false;
      place = { key, kind: row.workScopeKind, reference: row.workScopeRef, name: row.workScopeRef, standing: row.workScopeKind === 'OFFSITE' ? 'open' : read ? 'stray' : 'unknown' };
      places.set(key, place);
    }
    return { key: deviceKey(row.deviceId), id: row.deviceId, place, inUse: inUseAt(row, now), ...(row.deactivatedAt ? { off: row.deactivatedAt } : {}) };
  });
  return { places: [...places.values()], devices };
}

/** 还登着在用、地点却用不上了的：编号不在册，或者那个地点已经停用。 */
export const misplaced = ({ inUse, off, place }: DeviceEntry) => inUse && !off && (place.standing === 'stray' || place.standing === 'closed');
export const misplacedWhy = (place: Place) => (place.standing === 'stray' ? `${labelFor(place.kind)}里没有这个编号` : place.standing === 'closed' ? `${labelFor(place.kind)}已经停用` : '');

// ── 树 ──
export type DeviceRow = ({ kind: 'place'; place: Place; inUse: number } | { kind: 'device'; device: DeviceEntry }) & TreePlace;

export function deviceRows({ places, devices }: DeviceBook, { phrase, task, ended }: { phrase: string; task: boolean; ended: boolean }, turned: ReadonlySet<string>): DeviceRow[] {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const byPlace = new Map<string, DeviceEntry[]>();
  for (const device of devices) byPlace.set(device.place.key, [...(byPlace.get(device.place.key) ?? []), device]);
  const groups = places.flatMap((place) => {
    const all = byPlace.get(place.key) ?? [];
    const own = `${place.name}\n${place.reference}\n${labelFor(place.kind)}`;
    // 找得到停用过的号：换机时先看这个号还能不能用。
    const mine = all.filter((device) => (task ? misplaced(device) && hit(`${device.id}\n${own}`) : words.length ? hit(`${device.id}\n${own}`) : ended || device.inUse));
    const shown = task ? mine.length > 0 : words.length ? mine.length > 0 || hit(own) : mine.length > 0 || place.standing === 'open' || place.standing === 'early';
    return shown ? [{ place, mine: mine.sort((a, b) => Number(b.inUse) - Number(a.inUse) || byText(a.id, b.id)), inUse: all.filter((device) => device.inUse).length, wrong: all.some(misplaced) }] : [];
  });
  groups.sort((a, b) => Number(b.wrong) - Number(a.wrong) || Number(b.mine.length > 0) - Number(a.mine.length > 0) || order(a.place.kind) - order(b.place.kind) || byText(a.place.name, b.place.name));
  return groups.flatMap(({ place, mine, inUse }, i): DeviceRow[] => {
    const open = mine.length ? !!words.length || task || !turned.has(place.key) : undefined;
    return [
      { kind: 'place', place, inUse, key: place.key, level: 0, position: i + 1, siblings: groups.length, last: i === groups.length - 1, guides: [], ...(open === undefined ? {} : { open }) },
      ...(open ? mine.map((device, j): DeviceRow => ({ kind: 'device', device, key: device.key, level: 1, position: j + 1, siblings: mine.length, last: j === mine.length - 1, guides: [] })) : []),
    ];
  });
}

// ── 登 ──
/** 一行一个号，也认逗号、分号隔开的；扫重了的只算一个。号里头的空格留着。 */
export const idsIn = (text: string) => [...new Set(text.split(/[\n\r\t,，;；、]+/).map((id) => id.trim()).filter(Boolean))];
export const withoutIds = (text: string, drop: ReadonlySet<string>) => idsIn(text).filter((id) => !drop.has(id)).join('\n');

/** 登不上的号和原因。`asked` 是上一次交过没等到答复的，正好在册就是自己登上的那一台。 */
export function takenIds(ids: readonly string[], place: string, devices: readonly DeviceEntry[] | null, asked: ReadonlySet<string>): { id: string; why: string }[] {
  return ids.flatMap((id) => {
    const there = devices?.find((device) => device.id === id);
    if (!there || (asked.has(id) && there.place.key === place && !there.off)) return [];
    if (there.off) return [{ id, why: '停用过，这个号不能再用' }];
    return [{ id, why: there.place.key === place ? '已经登在这里' : `已经登在${placeTitle(there.place)}` }];
  });
}
/** 没有扫描枪、拿电脑当工位的，号替人起。 */
export function stationId(reference: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n += 1) {
    const id = `WEB-${reference}-${String(n).padStart(2, '0')}`;
    if (!taken.has(id)) return id;
  }
}

/** 停用的那一批照册上实际的时刻说：中途换过时间的，前后几台可能不是同一刻。 */
export function stoppedWords(moments: readonly string[], now: number, momentText: (at: string) => string): string {
  const later = new Map<string, number>();
  let already = 0;
  for (const at of moments) {
    if (Date.parse(at) <= now) already += 1;
    else later.set(momentText(at), (later.get(momentText(at)) ?? 0) + 1);
  }
  return [...(already ? [`停用了 ${already} 台`] : []), ...[...later].map(([at, count]) => `${count} 台定在 ${at} 停用`)].join('，');
}
/** 上一次没等到答复、其实停上了的那一台，和这一次要的是不是一回事：都是当场停的算，定在将来的要同一刻。 */
export const sameStop = (there: string, wanted: string, now: number) => (Date.parse(there) <= now && Date.parse(wanted) <= now) || Math.abs(Date.parse(there) - Date.parse(wanted)) < 1000;

/** 一台一台交上去，断在哪台说哪台。交上去没等到答复的那一台单独说出来：它也许已经登上了。 */
export async function sendEach(ids: readonly string[], send: (id: string) => Promise<{ issue: string; unsure?: boolean }>): Promise<{ done: string[]; issue: string; unsure?: string }> {
  const done: string[] = [];
  for (const id of ids) {
    const { issue, unsure } = await send(id);
    if (issue) return { done, issue, ...(unsure ? { unsure: id } : {}) };
    done.push(id);
  }
  return { done, issue: '' };
}
