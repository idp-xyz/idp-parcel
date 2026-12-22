import { Boxes, Building2, KeyRound, Mailbox, MapPin, PackagePlus, Plane, Route, ShieldCheck, Ship, Split, Stamp, Store, TrainFront, Truck, Users, Warehouse, type LucideIcon } from 'lucide-react';
import type { PartyTileKind } from './business-parties-workbench';
import { labelOf, partyRoleLabels, partyServiceCategoryLabels, type PartyRoleCode, type PartyServiceCategoryCode } from './presentation';

// 往来单位按类型取的图标与颜色（票 business-party-redesign/02）：行首的图标块、类型标签上的色点都从这里取，一种类型只有一套。
// 此前每一行都是同一个记号，占着位置却不帮人认行；现在客户、供应商、代理与我方公司一眼分得出。颜色不是唯一的载体——
// 类型一列照旧写着字。
//
// 色用 Tailwind 调色板的中间档配同色的淡底：浅色与深色主题下都分得出。主题色令牌在 tailwind.config.js 里是裸变量，没有
// 透明度变体，调不出淡底，所以只有我方公司（实底）与「都不是」（中性底）用主题色。
export const partyTileVisuals: Record<PartyTileKind, { icon: LucideIcon; tile: string; dot: string }> = {
  OURS: { icon: Building2, tile: 'bg-idpxyz-accent text-white', dot: 'bg-idpxyz-accent' },
  CUSTOMER: { icon: Users, tile: 'bg-sky-500/15 text-sky-600', dot: 'bg-sky-500' },
  SUPPLIER: { icon: Truck, tile: 'bg-teal-500/15 text-teal-600', dot: 'bg-teal-500' },
  CARRIER_AGENT: { icon: Route, tile: 'bg-violet-500/15 text-violet-500', dot: 'bg-violet-500' },
  RESELLER: { icon: Store, tile: 'bg-amber-500/15 text-amber-600', dot: 'bg-amber-500' },
  ACCOUNT_HOLDER: { icon: KeyRound, tile: 'bg-indigo-500/15 text-indigo-500', dot: 'bg-indigo-500' },
  AUTHORIZED_DELIVERING_PARTY: { icon: ShieldCheck, tile: 'bg-emerald-500/15 text-emerald-600', dot: 'bg-emerald-500' },
  NONE: { icon: Building2, tile: 'bg-idpxyz-hover text-idpxyz-breadcrumb', dot: 'bg-idpxyz-breadcrumb' },
};

/**
 * 行首的图标块；`large` 是右栏头区名称旁的那一枚，`small` 是关系图节点与右栏表格行里的那一枚。只是视觉记号，对读屏隐藏：
 * 这一家是什么类型，类型一列与头区的类型标签有字。
 */
export function PartyTile({ kind, large = false, small = false }: { kind: PartyTileKind; large?: boolean; small?: boolean }) {
  const { icon: Icon, tile } = partyTileVisuals[kind];
  const box = large ? 'h-12 w-12 rounded-[10px]' : small ? 'h-7 w-7 rounded-md' : 'h-8 w-8 rounded-lg';
  return (
    <span className={`grid shrink-0 place-items-center ${box} ${tile}`} aria-hidden="true">
      <Icon className={large ? 'h-6 w-6' : small ? 'h-[15px] w-[15px]' : 'h-4 w-4'} />
    </span>
  );
}

/** 角色码对应哪一种图标块；词表里没有的码（服务端新增的一格）按「都不是」画。 */
export function partyRoleTileKind(role: string): PartyTileKind {
  return role in partyRoleLabels ? (role as PartyRoleCode) : 'NONE';
}

const serviceIcons: Record<string, LucideIcon> = {
  PICKUP_DRAYAGE: PackagePlus,
  WAREHOUSING: Warehouse,
  CUSTOMS_BROKERAGE: Stamp,
  AIR_LINEHAUL: Plane,
  OCEAN_LINEHAUL: Ship,
  ROAD_LINEHAUL: Truck,
  RAIL_LINEHAUL: TrainFront,
  LAST_MILE: MapPin,
  EXPRESS_POSTAL: Mailbox,
  CHANNEL_PROVIDER: Split,
  END_TO_END: Route,
  INSURANCE: ShieldCheck,
} satisfies Partial<Record<PartyServiceCategoryCode, LucideIcon>>;
/** 服务类型的图标；没写明的、归在「其他」的和词表外的都用同一枚。 */
export function PartyServiceIcon({ code, className }: { code: string; className?: string }) {
  const Icon = serviceIcons[code] ?? Boxes;
  return <Icon aria-hidden className={className} />;
}

/** 一枚服务类型标签：只有词，不带色点——色点是角色的，服务类型与角色并排时一眼分得开。词表里没有的码原样显。 */
export function PartyServiceTag({ code }: { code: string }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded border border-idpxyz-border px-1.5 py-0.5 type-body leading-4 text-idpxyz-text">
      {labelOf(partyServiceCategoryLabels, code)}
    </span>
  );
}

/** 一枚角色标签：色点加词，色点与行首图标块同一套颜色。词表里没有的码原样显、不带色点。 */
export function PartyRoleTag({ role }: { role: string }) {
  const kind = partyRoleTileKind(role);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-idpxyz-border bg-idpxyz-editor px-1.5 py-0.5 type-body leading-4 text-idpxyz-text">
      {kind === 'NONE' ? null : <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${partyTileVisuals[kind].dot}`} aria-hidden="true" />}
      {labelOf(partyRoleLabels, role)}
    </span>
  );
}
