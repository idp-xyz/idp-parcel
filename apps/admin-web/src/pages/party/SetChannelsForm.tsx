// 「设渠道」：给一个产品版本勾能走的渠道，给一个渠道勾哪些产品能走它，或者把对照里涂过的几个产品一起存下。三种样子填的是同一件
// 事——每个产品最后走哪几个渠道；怎么变成册上要登的几笔，算在 set-channels.ts。
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Check, CircleAlert, LoaderCircle, Minus, Plus, Search, Waypoints, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { currentDisplayTimeZone } from '../moment';
import { dayEnd, dayStart, finalDay, firstDay } from './agreement-period';
import { registerCommercial } from './api';
import { channelPill, partyShort, scopeWords, settable, shortForm, standingApart, type ChannelCover, type ChannelLine, type ProductLine } from './channel-cover';
import { DayPair } from './DayPair';
import { dayText, untilText } from './party-network';
import { inputClass, linkClass, Logo, outline, Sheet } from './party-workspace-parts';
import { registrationIssue } from './publication-run';
import { Footer, Slot, Wrong } from './PublicationRun';
import { cannotSet, heldBy, planChannels, rebaseChannels, type ChannelPlan, type ChannelsSettled, type ChannelWish } from './set-channels';
import { registrationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

export type ChannelsStart =
  /** `channels` 是预先勾好的（拖进来的、照上一版的）；`only` 是只改册上那一条设置。 */
  | { kind: 'product'; key: string; channels?: readonly string[]; only?: string }
  | { kind: 'channel'; channel: string }
  | { kind: 'wishes'; wishes: readonly ChannelWish[] };
/** 办成的几个产品，和说给人听的两句。 */
export interface ChannelsSaved {
  keys: readonly string[];
  /** 各产品打开时摆的、存下以后能走的渠道：对照里还没存的记号照它去掉。 */
  settled: readonly ChannelsSettled[];
  said: string;
  next: string;
}
type Want = ReadonlyMap<string, readonly string[]>;
interface Edit {
  key: string;
  line: ProductLine;
  plan: ChannelPlan;
}
/** 一个产品的几笔登到哪了。没改过内容再试的照原样接着登，不重新算：服务端靠它认出是同一次；改过的重新算。 */
interface Sent extends Edit {
  step: number;
  busy: boolean;
  done: boolean;
  issue: string;
}

const conflict = '同事刚改过它的渠道，等最新的读回来再保存';
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));
const titleOf = (line: ProductLine) => `${line.name} ${line.version}`;
/** 打开时各产品走哪几个渠道：照上一版的、拖进来的已经加上。 */
function opening(cover: ChannelCover, start: ChannelsStart): Want {
  if (start.kind === 'wishes') return new Map(start.wishes.map((w) => [w.productKey, w.channels]));
  if (start.kind === 'channel') return new Map(cover.products.filter(settable).map((p) => [p.key, heldBy(p, cover).channels]));
  const line = cover.byProduct.get(start.key);
  if (!line) return new Map();
  const held = heldBy(line, cover, start.only).channels;
  return new Map([[start.key, start.channels ?? (held.length || !line.carry ? held : line.carry.channels)]]);
}

export function SetChannelsForm({
  cover: latest,
  start,
  onDirty,
  onClose,
  onDone,
}: {
  cover: ChannelCover;
  start: ChannelsStart;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 都存下了。存到一半表单被关掉时另给 `closed`，`left` 是还有几个产品没存。 */
  onDone: (saved: ChannelsSaved, closed?: { left: number }) => void;
}) {
  // 照打开那一刻的册来算：填着的时候同事改过同一条的，服务端认得出来不收，不会把人家的改动盖掉；那时才换成最新的。
  const [cover, setCover] = useState(latest);
  const zone = currentDisplayTimeZone();
  const [first] = useState(() => opening(cover, start));
  const [want, setWant] = useState(first);
  const [none, setNone] = useState(false);
  const [basis, setBasis] = useState('');
  const [period, setPeriod] = useState<{ startsAt?: string; endsAt?: string }>({});
  const [timing, setTiming] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [tried, setTried] = useState(false);
  const [sent, setSent] = useState<readonly Sent[]>([]);
  const [busy, setBusy] = useState(false);
  /** 登记口说有一条刚被同事改过，等最新的读回来。 */
  const [moved, setMoved] = useState(false);
  /** 换成最新的以后，各产品上同事动了什么；`` 是已经收了尾、从这次改动里拿掉的那几个。 */
  const [theirs, setTheirs] = useState<ReadonlyMap<string, string>>(new Map());

  const single = start.kind === 'product' ? cover.byProduct.get(start.key) : undefined;
  const only = start.kind === 'product' ? start.only : undefined;
  const timed = period.startsAt !== undefined || period.endsAt !== undefined;
  const edits = useMemo(
    () =>
      [...want].flatMap(([key, channels]): Edit[] => {
        const line = cover.byProduct.get(key);
        const plan = line && planChannels(line, channels, cover, { basis, only, startsAt: period.startsAt || undefined, endsAt: period.endsAt });
        // 没设过渠道、也没勾的那些产品不是改动；只有明说「暂时没有可走的渠道」才登一笔空的。
        return line && plan?.snapshots.length && (plan.added.length || plan.dropped.length || timed || none) ? [{ key, line, plan }] : [];
      }),
    [want, cover, basis, only, period, timed, none],
  );
  const plan = single && planChannels(single, want.get(single.key) ?? [], cover, { basis, only, startsAt: period.startsAt || undefined, endsAt: period.endsAt });
  const doneKeys = new Set(sent.filter((s) => s.done).map((s) => s.key));
  const left = edits.filter((e) => !doneKeys.has(e.key));

  const unsaved = busy || none || !!basis.trim() || timed || [...want].some(([key, channels]) => !same(channels, first.get(key) ?? []));
  const { form, live, point, finish } = useSheetForm(registrationGroup('product-channel-mapping'), { unsaved, running: busy, onDirty });

  useEffect(() => {
    if (!moved || busy || latest.records.mappings === cover.records.mappings) return;
    const name = (id: string) => `「${latest.byChannel.get(id)?.name ?? id}」`;
    const [next, words, gone] = [new Map(want), new Map<string, string>(), [] as string[]];
    for (const [key, channels] of want) {
      if (doneKeys.has(key)) continue;
      const found = rebaseChannels(cover, latest, key, channels, only);
      const conflicted = sent.some((s) => s.key === key && s.issue);
      if (found) next.set(key, found.channels);
      else if (!single) {
        next.delete(key);
        if (edits.some((e) => e.key === key)) gone.push(titleOf(cover.byProduct.get(key)!));
      }
      const did = found && [found.added.length && `加了${found.added.map(name).join('')}`, found.dropped.length && `去掉了${found.dropped.map(name).join('')}`].filter(Boolean).join('，');
      if (did || (found && conflicted)) words.set(key, `同事刚改过：${did || '换了有效期'}。已经照最新的摆好，你的改动还在，核对后再保存。`);
    }
    if (gone.length) words.set('', `${gone.join('、')} 刚被同事收了尾，不用再设，已经从这次改动里拿掉。`);
    setMoved(false);
    setCover(latest);
    setWant(next);
    setTheirs(words);
    setSent((all) => all.filter((s) => s.done));
  }, [moved, busy, latest]);

  const redo = () => setSent((all) => all.filter((s) => s.done));
  const put = (key: string, channels: readonly string[]) => {
    redo();
    setNone(false);
    setWant((before) => new Map(before).set(key, channels));
  };
  const toggle = (key: string, id: string) => {
    const now = want.get(key) ?? [];
    put(key, now.includes(id) ? now.filter((c) => c !== id) : [...now, id]);
  };

  const issues = {
    channels: single && !want.get(single.key)?.length && !none ? '勾至少一个；确实还没有，就勾「暂时没有可走的渠道」' : '',
    startsAt: period.startsAt === '' ? '写从哪天起' : '',
    endsAt: plan?.endsAt && Date.parse(plan.endsAt) <= Date.parse(plan.startsAt) ? '最后一天要在开始那天以后' : '',
    basis: basis.trim() ? '' : '写明凭什么这样设',
    blocked: left.some((e) => e.plan.problems.length) ? '有渠道存不下，去掉它再保存' : '',
    nothing: left.length || issuesFirst(single, want, none) ? '' : '渠道没有变，不用保存',
  };
  const wrong = Object.values(issues).some(Boolean);
  /** 只改一条设置时，同一版本别的几条写着的渠道照旧能走。 */
  const settledOf = (saved: readonly Sent[]) =>
    saved.map(({ key, line }): ChannelsSettled => {
      const rest = only ? line.entries.filter((m) => m.mappingId !== only).flatMap((m) => m.channels) : [];
      return { productKey: key, from: [...rest, ...(first.get(key) ?? [])], channels: [...rest, ...(want.get(key) ?? [])] };
    });
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setTried(true);
    if (wrong) return point();
    let all: Sent[] = left.map((edit) => ({ ...(sent.find((s) => s.key === edit.key) ?? { ...edit, step: 0, done: false }), busy: false, issue: '' }));
    const before = sent.filter((s) => s.done);
    const show = (next: Sent) => {
      all = all.map((s) => (s.key === next.key ? next : s));
      if (live.current) setSent([...before, ...all]);
    };
    setBusy(true);
    for (const one of all) {
      if (!live.current) break;
      let now: Sent = { ...one, busy: true };
      show(now);
      while (now.step < now.plan.snapshots.length) {
        const issue = registrationIssue(await registerCommercial('product-channel-mapping', now.plan.snapshots[now.step]), '保存', conflict);
        now = issue ? { ...now, issue } : { ...now, step: now.step + 1 };
        if (issue === conflict) setMoved(true);
        if (issue) break;
      }
      show({ ...now, busy: false, done: !now.issue });
    }
    const saved = [...before, ...all.filter((s) => s.done)];
    const rest = all.length - all.filter((s) => s.done).length;
    const done = { ...savedWords(cover, saved), settled: settledOf(saved) };
    if (!live.current) return onDone(done, { left: rest });
    setBusy(false);
    if (rest) return;
    finish();
    onDone(done);
  };

  const failed = sent.filter((s) => s.issue);
  const head =
    start.kind === 'product'
      ? { title: '设渠道', intro: single ? `${titleOf(single)}：下单比价只在勾上的渠道里选` : '' }
      : start.kind === 'channel'
        ? { title: '哪些产品能走它', intro: `${cover.byChannel.get(start.channel)?.name ?? start.channel}：勾上的产品，下单比价时会把它算进来` }
        : { title: '保存改动', intro: `对照里改了 ${start.wishes.length} 个产品能走的渠道` };
  const closed = start.kind === 'product' && (single ? cannotSet(single) : '这个产品版本刚被改过');
  if (closed)
    return (
      <Sheet icon={Waypoints} title={head.title} intro={single ? titleOf(single) : ''} onClose={onClose}>
        <p className="type-body text-idpxyz-text">{closed}，关掉以后在左边重新选。</p>
      </Sheet>
    );
  const note = (key: string) => {
    const at = sent.find((s) => s.key === key);
    const edit = edits.find((e) => e.key === key);
    return (
      <>
        {theirs.has(key) ? <span className="mt-1 block type-body text-[color:var(--ds-status-warning-fg)]">{theirs.get(key)}</span> : null}
        {edit?.plan.caution ? <span className="mt-0.5 block type-body text-[color:var(--ds-status-warning-fg)]">{edit.plan.caution}</span> : null}
        {edit && !at?.done ? <Problems edit={edit} onDrop={(id) => put(key, (want.get(key) ?? []).filter((c) => c !== id))} /> : null}
        {at ? <Progress sent={at} /> : null}
      </>
    );
  };
  return (
    <Sheet icon={Waypoints} {...head} onClose={onClose}>
      <form ref={form} className="space-y-4" noValidate onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {start.kind === 'product' && single && plan ? (
            <>
              <CarryNote cover={cover} line={single} start={start} channels={want.get(single.key) ?? []} />
              <section data-wrong={tried && issues.channels ? '' : undefined}>
                <ChannelOptions {...{ cover, phrase }} line={single} lead={first.get(single.key) ?? []} chosen={want.get(single.key) ?? []} held={heldBy(single, cover, only).channels} onPhrase={setPhrase} onToggle={(id) => toggle(single.key, id)} />
                {want.get(single.key)?.length ? null : (
                  <label className="mt-2 flex items-center gap-2 type-value text-idpxyz-text">
                    <input type="checkbox" className="h-3.5 w-3.5" checked={none} onChange={(e) => { redo(); setNone(e.target.checked); }} />
                    暂时没有可走的渠道
                  </label>
                )}
                {tried && issues.channels ? <Wrong>{issues.channels}</Wrong> : null}
              </section>
              <Period {...{ single, plan, zone, timing, period }} issues={tried ? issues : { startsAt: '', endsAt: issues.endsAt }} onTiming={() => setTiming(true)} onChange={(change) => { redo(); setPeriod({ ...period, ...change }); }} />
              {note(single.key)}
            </>
          ) : start.kind === 'channel' ? (
            <ProductOptions {...{ cover, want, first, phrase, note }} channel={start.channel} onPhrase={setPhrase} onToggle={(key) => toggle(key, start.channel)} />
          ) : (
            <ul className="rounded-lg border border-idpxyz-border">
              {[...want].flatMap(([key]) => {
                const line = cover.byProduct.get(key);
                const edit = edits.find((e) => e.key === key) ?? sent.find((s) => s.key === key && s.done);
                if (!line || (!edit && !theirs.has(key))) return [];
                const name = (id: string) => cover.byChannel.get(id)?.name ?? id;
                return [
                  <li key={key} className="sw-list-item !items-start !px-3 !py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block type-value font-medium text-idpxyz-textBright">{titleOf(line)}</span>
                      {(edit?.plan.added ?? []).map((id) => (
                        <span key={id} className="flex items-center gap-1 type-body text-idpxyz-text">
                          <Plus aria-label="加" className="h-3 w-3 shrink-0 text-[color:var(--ds-status-success-fg)]" />
                          {name(id)}
                        </span>
                      ))}
                      {(edit?.plan.dropped ?? []).map((id) => (
                        <span key={id} className="flex items-center gap-1 type-body text-idpxyz-text">
                          <Minus aria-label="减" className="h-3 w-3 shrink-0 text-idpxyz-danger" />
                          {name(id)}
                        </span>
                      ))}
                      {note(key)}
                    </span>
                    {doneKeys.has(key) ? null : (
                      <button
                        type="button"
                        className="sw-icon !h-6 !w-6"
                        aria-label={`不改 ${titleOf(line)}`}
                        title="这一个不改了"
                        onClick={() => {
                          redo();
                          setWant((before) => {
                            const after = new Map(before);
                            after.delete(key);
                            return after;
                          });
                        }}
                      >
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>,
                ];
              })}
            </ul>
          )}
          {theirs.has('') ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">{theirs.get('')}</p> : null}
          <Slot label="来源单据" must issue={tried ? issues.basis : ''}>
            <input className={inputClass} placeholder="凭什么这样设，如渠道合作确认单编号" value={basis} data-wrong={tried && issues.basis ? '' : undefined} onChange={(e) => { redo(); setBasis(e.target.value); }} />
          </Slot>
        </fieldset>
        <Footer>
          {(tried && (issues.nothing || issues.blocked)) || failed.length ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {(tried && (issues.nothing || issues.blocked)) || (single ? '没存上，看上面写的原因' : `${failed.length} 个没存上，看各自写的原因`)}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            {busy ? '停下' : doneKeys.size ? '先这样' : '取消'}
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy}>
            {busy ? '正在保存…' : failed.length ? '再试一次' : left.length > 1 ? `保存这 ${left.length} 个产品` : '保存'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}

/** 单个产品还空着时，先说的是「勾至少一个」，不说「没有变」。 */
const issuesFirst = (single: ProductLine | undefined, want: Want, none: boolean) => !!single && !want.get(single.key)?.length && !none;

function savedWords(cover: ChannelCover, saved: readonly Sent[]): Omit<ChannelsSaved, 'settled'> {
  const name = (id: string) => cover.byChannel.get(id)?.name ?? id;
  const keys = saved.map((s) => s.key);
  if (saved.length !== 1) return { keys, said: saved.length ? `改好了 ${saved.length} 个产品的渠道` : '', next: saved.map((s) => titleOf(s.line)).join('、') };
  const [{ line, plan }] = saved;
  const held = heldBy(line, cover).channels;
  const count = held.length - plan.dropped.length + plan.added.length;
  return {
    keys,
    said: count ? `${titleOf(line)} 能走 ${count} 个渠道` : `${titleOf(line)} 暂时没有可走的渠道`,
    next: [plan.added.length && `加了 ${plan.added.map(name).join('、')}`, plan.dropped.length && `去掉了 ${plan.dropped.map(name).join('、')}`].filter(Boolean).join('；'),
  };
}

const Progress = ({ sent }: { sent: Sent }) => (
  <span role="status" className={'mt-1 flex items-start gap-1.5 type-body ' + (sent.issue ? 'text-idpxyz-danger' : 'text-idpxyz-text')}>
    {sent.busy ? (
      <LoaderCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-idpxyz-breadcrumb" />
    ) : sent.issue ? (
      <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    ) : sent.done ? (
      <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-success-fg)]" />
    ) : null}
    {sent.busy ? '正在保存…' : sent.issue || (sent.done ? '已保存' : '等着保存')}
  </span>
);
const Problems = ({ edit, onDrop }: { edit: Edit; onDrop: (channel: string) => void }) =>
  edit.plan.problems.map((p) => (
    <span key={p.channelId} className="mt-1 flex items-start gap-2 type-body text-idpxyz-danger">
      <span className="min-w-0 flex-1">{p.text}</span>
      <button type="button" className={linkClass} onClick={() => onDrop(p.channelId)}>
        去掉它
      </button>
    </span>
  ));

/** 勾好的渠道是哪来的，说一声：照上一版带的、拖进来的。 */
function CarryNote({ cover, line, start, channels }: { cover: ChannelCover; line: ProductLine; start: ChannelsStart & { kind: 'product' }; channels: readonly string[] }) {
  const { carry } = line;
  if (!start.channels && carry && !line.links.length && same(channels, carry.channels)) return <p className="type-body text-idpxyz-text">照 {carry.version} 的 {carry.channels.length} 个渠道勾好了，核对以后保存。</p>;
  const brought = (start.channels ?? []).filter((id) => channels.includes(id) && !heldBy(line, cover).channels.includes(id));
  return brought.length ? <p className="type-body text-idpxyz-text">「{brought.map((id) => cover.byChannel.get(id)?.name ?? id).join('」「')}」已经勾上，核对以后保存。</p> : null;
}

const findable = 8;
function Finder({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  return (
    <label className="mb-2 flex h-8 items-center gap-2 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body focus-within:border-idpxyz-accent">
      <Search aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
      <input value={value} aria-label={label} placeholder={label} className="min-w-0 flex-1 bg-transparent text-idpxyz-text outline-none" onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
const finds = (phrase: string, texts: readonly (string | undefined)[]) => {
  const all = texts.filter(Boolean).join('\n').toLowerCase();
  return phrase.trim().toLowerCase().split(/\s+/).every((word) => all.includes(word));
};
function Option({ on, first, second, pill, children, onToggle }: { on: boolean; first: ReactNode; second: string; pill?: { label: string; tone: 'good' | 'warn' | 'info' | 'bad' | 'muted' }; children?: ReactNode; onToggle: () => void }) {
  return (
    <li className="border-t border-idpxyz-border first:border-t-0">
      <label className={'flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-idpxyz-hover ' + (on ? 'bg-idpxyz-activeItem' : '')}>
        <input type="checkbox" className="mt-[3px] h-3.5 w-3.5 shrink-0" checked={on} onChange={onToggle} />
        <span className="min-w-0 flex-1">
          <span className="block type-value leading-5 text-idpxyz-textBright">{first}</span>
          {second ? <span className="block type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
        </span>
        {pill ? <StatusPill label={pill.label} tone={pill.tone} /> : null}
      </label>
      {children ? <div className="px-3 pb-2 pl-[2.1rem] empty:hidden">{children}</div> : null}
    </li>
  );
}

/** `lead` 是打开时就勾着的：它们的服务方排在前面，不用往下找；边勾边换位置会点错，所以不照此刻勾着的排。 */
function ChannelOptions({ cover, line, phrase, lead, chosen, held, onPhrase, onToggle }: { cover: ChannelCover; line: ProductLine; phrase: string; lead: readonly string[]; chosen: readonly string[]; held: readonly string[]; onPhrase: (phrase: string) => void; onToggle: (id: string) => void }) {
  const listed = (c: ChannelLine) => c.stage !== 'past' || held.includes(c.id) || chosen.includes(c.id);
  const leads = (g: { channels: readonly ChannelLine[] }) => (g.channels.some((c) => lead.includes(c.id)) ? 0 : 1);
  const all = cover.providers
    .map((p) => ({ provider: p, channels: p.channels.filter(listed) }))
    .filter((g) => g.channels.length)
    .sort((a, b) => leads(a) - leads(b));
  const total = all.reduce((n, g) => n + g.channels.length, 0);
  // 册上查不到的渠道没有服务方，单独列出来好去掉它。
  const strangers = [...new Set([...held, ...chosen])].filter((id) => !cover.byChannel.has(id));
  const groups = all.map((g) => ({ ...g, channels: g.channels.filter((c) => finds(phrase, [c.name, c.id, g.provider.name, g.provider.short, c.carrierId && partyShort(cover.book, c.carrierId), ...c.uses.map((u) => u.record.account)])) })).filter((g) => g.channels.length);
  if (!total && !strangers.length)
    return (
      <p className="type-body text-idpxyz-text">
        还没有能用的渠道。先到「按渠道」登记一个，再回来给 {line.name} 设。
      </p>
    );
  return (
    <>
      {total > findable ? <Finder value={phrase} label="找渠道、服务方或账号" onChange={onPhrase} /> : null}
      <div role="group" aria-label="能走的渠道" className="space-y-2">
        {groups.map(({ provider, channels }) => (
          <section key={provider.id} className="overflow-hidden rounded-lg border border-idpxyz-border">
            <h3 className="flex items-center gap-2 border-b border-idpxyz-border bg-idpxyz-panelBg px-3 py-1.5 type-body text-idpxyz-text">
              <Logo of={provider.unit ?? { short: provider.short }} />
              <span className="min-w-0 flex-1 truncate font-medium">{provider.short}</span>
              {provider.agreement.state === 'none' ? <span className="text-[color:var(--ds-status-warning-fg)]">{provider.agreement.text}</span> : null}
            </h3>
            <ul>
              {channels.map((c) => {
                const at = standingApart(c);
                const live = c.uses.filter((u) => u.stage === 'now').map((u) => u.record.account);
                return (
                  <Option
                    key={c.id}
                    on={chosen.includes(c.id)}
                    first={c.name}
                    second={[c.carrierId && `标称承运 ${partyShort(cover.book, c.carrierId)}`, at.why || (live.length ? `账号 ${live.join('、')}` : '')].filter(Boolean).join(' · ')}
                    pill={channelPill(at)}
                    onToggle={() => onToggle(c.id)}
                  />
                );
              })}
            </ul>
          </section>
        ))}
        {strangers.length ? (
          <ul className="overflow-hidden rounded-lg border border-idpxyz-border">
            {strangers.map((id) => (
              <Option key={id} on={chosen.includes(id)} first={<span className="font-mono">{id}</span>} second="渠道产品册上查不到它" onToggle={() => onToggle(id)} />
            ))}
          </ul>
        ) : null}
        {groups.length ? null : <p className="type-body text-idpxyz-breadcrumb">没有匹配的渠道</p>}
      </div>
    </>
  );
}

function ProductOptions({
  cover,
  channel,
  want,
  first,
  phrase,
  note,
  onPhrase,
  onToggle,
}: {
  cover: ChannelCover;
  channel: string;
  want: Want;
  first: Want;
  phrase: string;
  note: (key: string) => ReactNode;
  onPhrase: (phrase: string) => void;
  onToggle: (key: string) => void;
}) {
  // 打开时就在走它的排最前，再是要靠渠道出面单的；走自营网络的末端也可以交给渠道，排在后面。
  const rank = (p: ProductLine) => (first.get(p.key)?.includes(channel) ? 0 : p.form === 'LABEL_CHANNEL_SERVICE' ? 1 : p.links.length ? 2 : 3);
  const all = [...want.keys()].flatMap((key) => cover.byProduct.get(key) ?? []).sort((a, b) => rank(a) - rank(b));
  const shown = all.filter((p) => finds(phrase, [p.name, p.objectId, p.version, p.scope, scopeWords(cover, p.scope, p.record?.scopeName)]));
  if (!all.length) return <p className="type-body text-idpxyz-text">还没有发布了的产品。先到「按产品」新增一个，再回来设。</p>;
  return (
    <section>
      {all.length > findable ? <Finder value={phrase} label="找产品" onChange={onPhrase} /> : null}
      <ul className="overflow-hidden rounded-lg border border-idpxyz-border" aria-label="产品">
        {shown.map((p) => {
          const channels = want.get(p.key) ?? [];
          const others = channels.filter((id) => id !== channel).length;
          return (
            <Option
              key={p.key}
              on={channels.includes(channel)}
              first={titleOf(p)}
              second={[p.form ? shortForm(p.form) : '服务形态还没登', scopeWords(cover, p.scope, p.record?.scopeName), others ? `另外能走 ${others} 个渠道` : '没有别的渠道'].join(' · ')}
              onToggle={() => onToggle(p.key)}
            >
              {note(p.key)}
            </Option>
          );
        })}
      </ul>
      {shown.length ? null : <p className="mt-2 type-body text-idpxyz-breadcrumb">没有匹配的产品</p>}
    </section>
  );
}

/** 从哪天起、到哪天：平时一句话，要改才摊开。 */
function Period({
  single,
  plan,
  period,
  zone,
  timing,
  issues,
  onTiming,
  onChange,
}: {
  single: ProductLine;
  plan: ChannelPlan;
  period: { startsAt?: string; endsAt?: string };
  zone: string;
  timing: boolean;
  issues: { startsAt: string; endsAt: string };
  onTiming: () => void;
  onChange: (change: { startsAt?: string; endsAt?: string }) => void;
}) {
  if (!timing) {
    const before = single.entries.length > 0;
    const from = Date.parse(plan.startsAt) > Date.now() || before ? `${dayText(plan.startsAt)} 起` : '存下就生效';
    return (
      <p className="flex flex-wrap items-center gap-x-3 type-value text-idpxyz-text">
        <span>
          {from}，{untilText(plan.endsAt)}
        </span>
        <button type="button" className={linkClass} onClick={onTiming}>
          改时间
        </button>
      </p>
    );
  }
  return (
    <DayPair
      from={firstDay(period.startsAt ?? plan.startsAt, zone)}
      to={finalDay(period.endsAt ?? plan.endsAt ?? '', zone)}
      issues={{ from: issues.startsAt, to: issues.endsAt }}
      onFrom={(day) => onChange({ startsAt: dayStart(day, zone) })}
      onTo={(day) => onChange({ endsAt: dayEnd(day, zone) })}
    />
  );
}
