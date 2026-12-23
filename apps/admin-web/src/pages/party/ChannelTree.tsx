// 「产品与渠道」的两种层级：按产品（产品 → 它能走的渠道），按渠道（服务方 → 渠道 → 用谁的账号）。
import type { ReactNode } from 'react';
import { CircleDashed, KeyRound, Package, Truck, type LucideIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import {
  accountPill,
  channelPill,
  idleKey,
  linkPill,
  linkWhy,
  partyShort,
  productPill,
  productWhy,
  scopeWords,
  shortForm,
  spareStanding,
  type ChannelCover,
  type ChannelLine,
  type ChannelRow,
  type Pill,
  type ProductLine,
  type Side,
  type UseLine,
} from './channel-cover';
import { dayText, untilText } from './party-network';
import { Logo, Two } from './party-workspace-parts';
import type { ChannelDrag } from './use-channel-drag';
import { Pair, Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from './WorkspaceTree';

type ColumnKey = 'about' | 'more' | 'state' | 'period';
/** 左栏多宽摆几列：能不能出单永远在。 */
const columnsAt = (side: Side, width: number): (TreeColumn & { key: ColumnKey })[] => {
  const about = { key: 'about' as const, header: side === 'products' ? '服务形态 / 服务方' : '标称承运商 / 谁用', width: width >= 1080 ? 164 : 146 };
  const more = { key: 'more' as const, header: side === 'products' ? '账号 / 谁用' : '在走的产品 / 业务范围', width: side === 'products' ? 144 : 176 };
  return [
    ...(width >= 790 ? [about] : []),
    ...(width >= (side === 'products' ? 1200 : 1120) ? [more] : []),
    { key: 'state', header: side === 'products' ? '能不能出单' : '状态', width: width >= 1040 ? 256 : 196 },
    ...(width >= 940 ? [{ key: 'period' as const, header: '有效期', width: 148 }] : []),
  ];
};

const Tile = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
    <Icon className="h-3.5 w-3.5" />
  </span>
);
const State = ({ pill, why }: { pill: Pill; why: string }) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5" title={why || undefined}>
    <StatusPill label={pill.label} tone={pill.tone} />
    {why ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{why}</span> : null}
  </span>
);
const Period = ({ startsAt, endsAt }: { startsAt: number; endsAt: number }) =>
  Number.isFinite(startsAt) ? <Pair first={untilText(Number.isFinite(endsAt) ? new Date(endsAt).toISOString() : undefined)} second={`${dayText(new Date(startsAt).toISOString())} 起`} /> : <Quiet>—</Quiet>;
/** 一串里头一个写全，别的报个数，悬停看全。 */
const Several = ({ all, none }: { all: readonly string[]; none: string }) =>
  all.length ? (
    <span className="block truncate" title={all.join('\n')}>
      {all[0]}
      {all.length > 1 ? <span className="text-idpxyz-breadcrumb"> 等 {all.length} 个</span> : null}
    </span>
  ) : (
    <Quiet>{none}</Quiet>
  );

function ProductCell({ cover, line, column }: { cover: ChannelCover; line: ProductLine; column: ColumnKey }) {
  if (column === 'about') return <Pair first={line.form ? shortForm(line.form) : <span className="text-idpxyz-breadcrumb">还没登</span>} second={scopeWords(cover, line.scope, line.record?.scopeName)} />;
  if (column === 'state') return <State pill={productPill(line)} why={productWhy(line)} />;
  return column === 'period' ? <Period startsAt={line.startsAt} endsAt={line.endsAt} /> : null;
}
/** 「按产品」里的渠道：设在某个产品底下的，或者还没有产品在走的。 */
function RoadCell({ cover: { book }, channel, column, pill, why }: { cover: ChannelCover; channel: ChannelLine; column: ColumnKey; pill: Pill; why: string }) {
  if (column === 'about') return channel.providerId ? <Pair first={partyShort(book, channel.providerId)} second={channel.carrierId ? `标称承运 ${partyShort(book, channel.carrierId)}` : ''} /> : <Quiet>—</Quiet>;
  if (column === 'more') {
    const live = channel.uses.filter((u) => u.stage === 'now').map((u) => ({ account: u.record.account, who: partyShort(book, u.record.grantee) }));
    if (!live.length) return <Quiet>{channel.uses.length ? '登过的都用不了' : '还没登账号'}</Quiet>;
    return <Pair first={live[0].account + (live.length > 1 ? ` 等 ${live.length} 个` : '')} second={[...new Set(live.map((u) => u.who))].join('、')} title={live.map((u) => `${u.account} · ${u.who}`).join('\n')} />;
  }
  return column === 'state' ? <State pill={pill} why={why} /> : <Period startsAt={channel.startsAt} endsAt={channel.endsAt} />;
}
function ChannelCells({ cover: { book }, channel, column }: { cover: ChannelCover; channel: ChannelLine; column: ColumnKey }) {
  if (column === 'about') return channel.carrierId ? <Quiet title="最后送货的那家">{partyShort(book, channel.carrierId)}</Quiet> : <Quiet title="没有另记标称承运商">—</Quiet>;
  if (column === 'more') return <Several all={channel.products.filter((p) => p.stage !== 'past').map((p) => `${p.name} ${p.version}`)} none="还没有产品走它" />;
  return column === 'state' ? <State pill={channelPill(channel)} why={channel.why} /> : <Period startsAt={channel.startsAt} endsAt={channel.endsAt} />;
}
function UseCell({ cover, use, column }: { cover: ChannelCover; use: UseLine; column: ColumnKey }) {
  const { record } = use;
  if (column === 'about') return <Pair first={partyShort(cover.book, record.grantee)} />;
  if (column === 'more') return <Quiet title={record.scope}>{scopeWords(cover, record.scope)}</Quiet>;
  return column === 'state' ? <State pill={accountPill(use)} why="" /> : <Period startsAt={Date.parse(record.effectiveStartsAt)} endsAt={use.endsAt} />;
}

function Name({ cover, row }: { cover: ChannelCover; row: ChannelRow }) {
  switch (row.kind) {
    case 'product':
      return (
        <>
          <Tile icon={Package} />
          <Two
            first={
              <>
                <b className="font-semibold">{row.line.name}</b> <span className="text-idpxyz-breadcrumb">{row.line.version}</span>
              </>
            }
            second={row.line.name === row.line.objectId ? '还没登名称' : row.line.objectId}
            title={`${row.line.name} ${row.line.version}\n${row.line.objectId}`}
          />
        </>
      );
    case 'idle':
      return (
        <>
          <Tile icon={CircleDashed} />
          <Two first={<b className="font-semibold">没有产品在走的渠道</b>} second={`${row.count} 个`} />
        </>
      );
    case 'provider': {
      const { id, name, short, unit } = row.provider;
      return (
        <>
          <Logo of={unit ?? { short }} />
          <Two first={<b className="font-semibold">{name}</b>} second={[id, short === name ? '' : short, `${row.channels} 个渠道`].filter(Boolean).join(' · ')} title={name} />
        </>
      );
    }
    case 'use': {
      const { record } = row.use;
      return (
        <>
          <KeyRound aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
          <Two first={<span className="font-mono">{record.account}</span>} second={record.grantor === row.channel.providerId ? '' : `${partyShort(cover.book, record.grantor)} 的账号`} title={`${record.account}\n授权编号 ${record.authorizationId}`} />
        </>
      );
    }
    default: {
      const channel = row.kind === 'link' ? row.link.channel : row.channel;
      return (
        <>
          <Truck aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
          <Two first={channel.name} second={channel.name === channel.id ? '' : channel.id} title={`${channel.name}\n${channel.id}`} />
        </>
      );
    }
  }
}

/** 服务方与空着的那一组不分列，一句话说到哪了。 */
function wordsOf(row: ChannelRow, drags: boolean): ReactNode {
  if (row.kind === 'idle') return <Quiet>{drags ? '拖到上面的产品上，那个产品就能走它' : '设给产品以后才会被选到'}</Quiet>;
  if (row.kind !== 'provider') return undefined;
  const { agreement } = row.provider;
  return (
    <span className={'block truncate ' + (agreement.state === 'none' || agreement.due ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb')} title={agreement.text}>
      {agreement.text}
    </span>
  );
}

export function ChannelTree({
  cover,
  side,
  rows,
  count,
  width,
  drag,
  nextOf,
  ...rest
}: TreeStage & {
  cover: ChannelCover;
  side: Side;
  rows: readonly ChannelRow[];
  /** 列出几个产品、几家服务方，收着的也算。 */
  count: number;
  width: number;
  current: string | null;
  selected: string | null;
  drag: ChannelDrag;
  nextOf: (row: ChannelRow) => NextStep | null;
  onPick: (row: ChannelRow) => void;
  onToggle: (row: ChannelRow) => void;
  onMenu: (row: ChannelRow, x: number, y: number) => void;
}) {
  const columns = columnsAt(side, width);
  const cellOf = (row: ChannelRow, column: ColumnKey): ReactNode => {
    if (row.kind === 'product') return <ProductCell {...{ cover, column }} line={row.line} />;
    if (row.kind === 'link') return <RoadCell {...{ cover, column }} channel={row.link.channel} pill={linkPill(row.link)} why={linkWhy(row.link)} />;
    if (row.kind === 'spare') {
      const { why, ...pill } = spareStanding(row.channel);
      return <RoadCell {...{ cover, column, pill, why }} channel={row.channel} />;
    }
    if (row.kind === 'channel') return <ChannelCells {...{ cover, column }} channel={row.channel} />;
    return row.kind === 'use' ? <UseCell {...{ cover, column }} use={row.use} /> : null;
  };
  const look = (row: ChannelRow): LineLook => {
    const source = drag.sourceOf(row);
    const held = drag.view?.source;
    const place = row.kind === 'product' || row.kind === 'link' ? row.line.key : row.kind === 'idle' || row.kind === 'spare' ? idleKey : undefined;
    const verdict = drag.view && place !== undefined ? drag.verdictAt(place) : null;
    const over = row.kind === 'product' ? row.line.stage === 'past' : row.kind === 'link' ? row.link.state === 'past' : row.kind === 'use' ? ['past', 'revoked'].includes(row.use.stage) : 'channel' in row && row.channel.stage === 'past';
    const words = wordsOf(row, drag.enabled);
    return {
      kind: row.level === 0 ? 'group' : row.kind,
      marks: { 'data-place': place, 'data-past': over ? 'true' : undefined },
      selectable: row.kind !== 'provider' && row.kind !== 'idle',
      folds: row.kind === 'product' || row.kind === 'channel',
      lift: source ? { start: (e) => drag.start(e, source, source.label), held: held?.channelId === source.channelId && held.from === source.from } : undefined,
      drop: verdict ? verdict.tone + (drag.view!.over === place ? ' over' : '') : undefined,
      name: <Name {...{ cover, row }} />,
      ...(words === undefined ? { cell: (column: string) => cellOf(row, column as ColumnKey) } : { words }),
      next: nextOf(row),
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      {...{ rows, columns, look }}
      label={side === 'products' ? '各产品能走哪些渠道' : '各服务方的渠道与账号'}
      className="ch-tree"
      nameWidth={244}
      endWidth={128}
      heading={
        <>
          {side === 'products' ? '产品与能走的渠道' : '服务方、渠道与账号'}
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count + (side === 'products' ? ' 个' : ' 家')}</span> : null}
        </>
      }
    />
  );
}
