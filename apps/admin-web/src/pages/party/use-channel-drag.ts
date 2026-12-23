import { useCallback, useMemo, type RefObject } from 'react';
import { idleKey, settable, type ChannelCover, type ChannelRow } from './channel-cover';
import { channelVerdict, type ChannelSource, type ChannelVerdict, type ChannelWish } from './set-channels';
import { useDropDrag } from './use-drop-drag';

/** 落点认 DOM 上的 data-place：压着产品那一行、它下面的任一渠道，都算放到这个产品上；空着的那一组是「不再走它」。 */
const placeOf = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')?.dataset.place ?? null;
const keyOf = (place: string | null) => place ?? '';

/** 把一个渠道拖到产品上，那个产品就能走它；从产品底下拖回空着的那一组，就不再走。`cover` 是 null 时拖不了。 */
export function useChannelDrag({ cover, scrollRef, onSet, onRefuse }: { cover: ChannelCover | null; scrollRef: RefObject<HTMLElement | null>; onSet: (wish: ChannelWish) => void; onRefuse: (text: string) => void }) {
  const drag = useDropDrag<ChannelSource, string, ChannelVerdict>({
    scrollRef,
    sticky: { top: 36 },
    skip: 'button,a',
    placeOf,
    keyOf,
    judge: useCallback((source: ChannelSource, place: string) => cover && channelVerdict(cover, source, place === idleKey ? null : place), [cover]),
    onDrop: ({ wish, text }) => (wish ? onSet(wish) : onRefuse(text)),
  });
  const enabled = useMemo(() => !!cover?.products.some(settable), [cover]);
  const sourceOf = (row: ChannelRow): (ChannelSource & { label: string }) | null => {
    if (!enabled || (row.kind !== 'link' && row.kind !== 'spare')) return null;
    const channel = row.kind === 'link' ? row.link.channel : row.channel;
    return { channelId: channel.id, from: row.kind === 'link' ? row.line.key : undefined, label: channel.name };
  };
  return { ...drag, enabled, sourceOf };
}
export type ChannelDrag = ReturnType<typeof useChannelDrag>;
