// 「对照」：一行一个渠道，一列一个产品版本，点一格、或按住拖过几格，就改那几个产品能不能走它。改动先标在格子里，底下一条说改了什么，
// 点「保存…」才开表单写来源单据。
import { memo, useId, useLayoutEffect, useMemo, useRef, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { channelPill, linkPill, linkWhy, productPill, shortForm, standingApart, type ChannelCover, type ChannelLine, type ChannelMatrix, type ProductLine, type Tone } from './channel-cover';
import { Logo } from './party-workspace-parts';
import { cellKey, spotIssue, spotOfKey, spotsBetween, wishWords, type ChannelWish, type MatrixSpot, type PaintedCells } from './set-channels';
import { toneText, type NextStep, type TreeStage } from './WorkspaceTree';

const markTone: Record<Tone, string> = { good: 'text-[color:var(--ds-status-success-fg)]', warn: toneText.warn, info: toneText.info, bad: toneText.bad, muted: toneText.muted };

export function ChannelMatrixView({
  cover,
  matrix,
  painted,
  wishes,
  mayWrite,
  locked,
  selected,
  current,
  scroll,
  stageRef,
  providerNext,
  onPaint,
  onPick,
  onMenu,
  onDrop,
  onSave,
}: TreeStage & {
  cover: ChannelCover;
  matrix: ChannelMatrix;
  painted: PaintedCells;
  wishes: readonly ChannelWish[];
  mayWrite: boolean;
  /** 右边开着表单：格子先不让动，免得表单里的和这里的对不上。 */
  locked: boolean;
  selected: string | null;
  current: MatrixSpot | null;
  providerNext: (id: string) => NextStep | null;
  /** 涂成能走（真）还是不能走；光标落在 `at`。 */
  onPaint: (spots: readonly MatrixSpot[], on: boolean, at: MatrixSpot) => void;
  onPick: (of: { product: ProductLine } | { channel: ChannelLine }) => void;
  onMenu: (of: { product: ProductLine } | { channel: ChannelLine }, x: number, y: number) => void;
  onDrop: () => void;
  onSave: () => void;
}) {
  const id = useId();
  const { columns, groups } = matrix;
  const channels = useMemo(() => groups.flatMap((g) => g.channels.map((c) => c.id)), [groups]);
  const products = useMemo(() => columns.map((p) => p.key), [columns]);
  const rowOf = useMemo(() => new Map(channels.map((c, i) => [c, i])), [channels]);
  /** 每个渠道那一行标了哪几格，写成一句：没动过的行这一句不变，就不用重画。 */
  const marks = useMemo(() => {
    const said = new Map<string, string>();
    for (const [key, on] of painted) {
      const { product, channel } = spotOfKey(key);
      said.set(channel, `${said.get(channel) ?? ''}${product}${on ? '+' : '-'}\n`);
    }
    return said;
  }, [painted]);
  const spotId = (spot: MatrixSpot) => `${id}${rowOf.get(spot.channel)}/${products.indexOf(spot.product)}`;
  const stroke = useRef<{ on: boolean; last: MatrixSpot } | null>(null);
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (current) document.getElementById(spotId(current))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);

  /** 手点到的格本来就看得见，不去滚它：一滚，指针底下就换成旁边那一格，按着的就涂错了。 */
  const mark = (spots: readonly MatrixSpot[], on: boolean, at: MatrixSpot) => {
    shown.current = at;
    onPaint(spots, on, at);
  };
  const isOn = (spot: MatrixSpot) => painted.get(cellKey(spot.product, spot.channel)) ?? !!cover.byProduct.get(spot.product)?.links.some((l) => l.channel.id === spot.channel);
  const press = (event: PointerEvent, spot: MatrixSpot) => {
    // 触屏上按住要留给滚动，点一下才改。
    if (event.button !== 0 || event.pointerType === 'touch') return;
    stroke.current = { on: !isOn(spot), last: spot };
    mark([spot], stroke.current.on, spot);
    const end = () => {
      stroke.current = null;
      for (const kind of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(kind, end);
    };
    for (const kind of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(kind, end);
  };
  const pass = (event: PointerEvent, spot: MatrixSpot) => {
    const { current: held } = stroke;
    if (!held || !(event.buttons & 1) || (held.last.product === spot.product && held.last.channel === spot.channel)) return;
    mark(spotsBetween(channels, products, held.last, spot), held.on, spot);
    held.last = spot;
  };
  const acts = useRef<RowActs>(null!);
  acts.current = { press, pass, tap: (spot) => mark([spot], !isOn(spot), spot), pick: (channel) => onPick({ channel }), menu: (channel, x, y) => onMenu({ channel }, x, y) };

  const count = wishes.length;
  return (
    <div className="ch-cover sw-cover flex-col">
      <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-matrix-scroll" data-pane="list">
        <div
          ref={stageRef}
          role="grid"
          aria-label="各渠道能给哪些产品走"
          aria-activedescendant={current && channels.includes(current.channel) && products.includes(current.product) ? spotId(current) : undefined}
          tabIndex={0}
          className="sw-matrix ch-matrix"
          style={{ '--sw-n': columns.length } as CSSProperties}
        >
          <div role="row" className="sw-matrix-row sw-matrix-head">
            <div role="columnheader" className="sw-segment sw-corner flex-col !items-start gap-0.5">
              {mayWrite ? <span className="text-idpxyz-text">点格子加上或去掉，按住能拖过几格</span> : null}
              <span>
                渠道 {channels.length} 个，产品 {products.length} 个
              </span>
            </div>
            {columns.map((p) => {
              const pill = productPill(p);
              return (
                <div key={p.key} role="columnheader" className="sw-column">
                  <button
                    type="button"
                    tabIndex={-1}
                    className="sw-column-button ch-product"
                    aria-pressed={selected === 'product:' + p.key}
                    title={[`${p.name} ${p.version}`, p.why].filter(Boolean).join('\n')}
                    onClick={() => onPick({ product: p })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onMenu({ product: p }, e.clientX, e.clientY);
                    }}
                  >
                    <span className="line-clamp-2 font-semibold leading-4 text-idpxyz-textBright">{p.name}</span>
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{[p.version, p.form ? shortForm(p.form) : ''].filter(Boolean).join(' · ')}</span>
                    {['warn', 'bad'].includes(pill.tone) ? <span className={'block truncate type-caption leading-4 ' + toneText[pill.tone]}>{pill.label}</span> : null}
                  </button>
                </div>
              );
            })}
          </div>
          {groups.map(({ provider, channels: own }) => {
            const next = providerNext(provider.id);
            return (
              <div key={provider.id} role="rowgroup" aria-label={provider.name}>
                <div className="sw-matrix-group ch-provider">
                  <Logo of={provider.unit ?? { short: provider.short }} />
                  <span className="font-semibold text-idpxyz-textBright">{provider.short}</span>
                  {provider.agreement.state === 'none' ? <span className={toneText.warn}>{provider.agreement.text}</span> : null}
                  {next ? (
                    <button type="button" tabIndex={-1} className="bp-next" title={next.title} onClick={next.run}>
                      {next.label}
                    </button>
                  ) : null}
                </div>
                {own.map((channel) => (
                  <MatrixRow
                    key={channel.id}
                    {...{ id, cover, columns, channel, mayWrite, locked, acts }}
                    row={rowOf.get(channel.id)!}
                    marks={marks.get(channel.id) ?? ''}
                    current={current?.channel === channel.id ? current.product : null}
                    selected={selected === 'channel:' + channel.id}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {count && !locked ? (
        <div role="region" aria-label="还没保存的改动" className="flex shrink-0 flex-wrap items-center gap-3 border-t border-idpxyz-border bg-idpxyz-activeItem px-6 py-2 type-body">
          <span className="min-w-0 flex-1 text-idpxyz-text" title={wishes.map((w) => wishWords(cover, w)).join('\n')}>
            改了 {count} 个产品：
            {wishes
              .slice(0, 2)
              .map((w) => wishWords(cover, w))
              .join('；')}
            {count > 2 ? '…' : ''}
          </span>
          <Button size="sm" variant="outline" className="type-body" onClick={onDrop}>
            放弃改动
          </Button>
          <Button size="sm" variant="default" className={primaryActionClass} title="写上来源单据，一起存下（S）" onClick={onSave}>
            保存…
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface RowActs {
  press: (event: PointerEvent, spot: MatrixSpot) => void;
  pass: (event: PointerEvent, spot: MatrixSpot) => void;
  tap: (spot: MatrixSpot) => void;
  pick: (channel: ChannelLine) => void;
  menu: (channel: ChannelLine, x: number, y: number) => void;
}
/** 一个渠道一行。格子多，点一下只重画动到的那一行：动作从 `acts` 里现取，它换新不算这一行变了。 */
const MatrixRow = memo(function MatrixRow({
  id,
  cover,
  columns,
  channel,
  row,
  marks,
  current,
  selected,
  mayWrite,
  locked,
  acts,
}: {
  id: string;
  cover: ChannelCover;
  columns: readonly ProductLine[];
  channel: ChannelLine;
  row: number;
  marks: string;
  /** 光标停在这一行的哪个产品上。 */
  current: string | null;
  selected: boolean;
  mayWrite: boolean;
  locked: boolean;
  acts: RefObject<RowActs>;
}) {
  const standing = standingApart(channel);
  const marked = new Map(marks.split('\n').filter(Boolean).map((m) => [m.slice(0, -1), m.endsWith('+')]));
  return (
    <div role="row" className="sw-matrix-row">
      <div
        role="rowheader"
        className="sw-segment ch-channel"
        data-selected={selected || undefined}
        title={[channel.name, channel.id, standing.why].filter(Boolean).join('\n')}
        onClick={() => acts.current?.pick(channel)}
        onContextMenu={(e) => {
          e.preventDefault();
          acts.current?.menu(channel, e.clientX, e.clientY);
        }}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate leading-[18px] text-idpxyz-textBright">{channel.name}</span>
          <span className={'block truncate type-caption leading-4 ' + (standing.state === 'ready' ? 'text-idpxyz-breadcrumb' : toneText[channelPill(standing).tone] || 'text-idpxyz-breadcrumb')}>{standing.state === 'ready' ? channel.id : standing.why}</span>
        </span>
      </div>
      {columns.map((p, column) => {
        const spot = { product: p.key, channel: channel.id };
        const link = p.links.find((l) => l.channel.id === channel.id);
        const mark = marked.get(p.key);
        // 已经是标成的样子（存过一半、同事刚设好）就不再是改动。
        const change = mark === !!link ? undefined : mark;
        const issue = spotIssue(cover, spot);
        const able = mayWrite && !issue;
        const open = able && !locked;
        const said = change === true ? '要加上，还没保存' : change === false ? '要去掉，还没保存' : link ? ['能走', linkWhy(link)].filter(Boolean).join('，') : issue || '还不能走';
        return (
          <div
            key={p.key}
            role="gridcell"
            id={`${id}${row}/${column}`}
            className="sw-cell ch-cell"
            aria-label={`${channel.name}，${p.name} ${p.version}：${said}`}
            title={`${p.name} ${p.version}\n${channel.name}\n${said}${able && locked ? '\n先办完右边那张表单再改' : ''}`}
            data-product={p.key}
            data-channel={channel.id}
            data-on={link ? '' : undefined}
            data-change={change === undefined ? undefined : change ? 'add' : 'drop'}
            data-able={open || undefined}
            data-current={current === p.key || undefined}
            onPointerDown={open ? (e) => acts.current?.press(e, spot) : undefined}
            // 不用 onPointerEnter：按下时格里的内容换了，浏览器不再报离开这一格，React 会漏掉紧接着进的那一格。
            onPointerOver={open ? (e) => acts.current?.pass(e, spot) : undefined}
            onClick={
              open
                ? (e) => {
                    if ((e.nativeEvent as globalThis.PointerEvent).pointerType === 'touch') acts.current?.tap(spot);
                  }
                : undefined
            }
          >
            {change === true ? (
              <>
                <Plus aria-hidden className="h-3.5 w-3.5" />
                加上
              </>
            ) : change === false ? (
              <>
                <Minus aria-hidden className="h-3.5 w-3.5" />
                去掉
              </>
            ) : link ? (
              <Check aria-hidden className={'h-4 w-4 ' + markTone[linkPill(link).tone]} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
});
