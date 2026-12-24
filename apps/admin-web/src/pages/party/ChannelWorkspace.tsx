import './supplier-workspace.css';
import './party-workspace.css';
import './channel-workspace.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CalendarClock, CircleHelp, Copy, Eye, FileText, Grid3x3, History, KeyRound, ListTree, Minus, PencilLine, Plus, Power, Rows3, SquareArrowOutUpRight, Truck, Users, Waypoints } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { ADDRESS_KEYWORD_PARAM, hashQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { useTabReturn } from '../../templates/tab-return-context';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { entryHint } from '../operator-grants';
import { useApprovalEntry, useRegistryWriteGrant } from '../use-operator-grants';
import type { ChannelAccountUseRecord, ChannelProductRecord, ServiceProductRecord } from './api';
import { relationshipsOfPartyHash } from './business-parties-address';
import { partyRolesOf } from './business-party-list';
import {
  accountWork,
  channelCount,
  channelTasks,
  channelWork,
  channelWorks,
  draftWork,
  idleKey,
  matrixOf,
  placeIn,
  productFolds,
  productRows,
  productWork,
  providerFolds,
  providerRows,
  providerWork,
  settable,
  shownProducts,
  shownProviders,
  type ChannelCover,
  type ChannelLine,
  type ChannelLink,
  type ChannelRow,
  type ChannelSubject,
  type ChannelTask,
  type ProductDraft,
  type ProductLine,
  type UseLine,
  type Work,
  lineHolding,
} from './channel-cover';
import { channelDeactivationImpact, revocationImpact } from './channel-readiness';
import { channelAskOf, channelPlainHash, channelViewAskOf, type ChannelAsk, type ChannelRegister, type ChannelView } from './channel-workspace-address';
import { ChannelAccountUseForm, type AccountStart } from './ChannelAccountUseForm';
import { AmendDialog, DeactivateDialog, RevokeDialog } from './ChannelDialogs';
import { ChannelMatrixView } from './ChannelMatrixView';
import { AccountPanel, ChannelPanel, MappingPanel, ProductPanel, type ChannelActs } from './ChannelPanels';
import { ChannelProductForm } from './ChannelProductForm';
import { ChannelRegisters } from './ChannelRegisters';
import { ChannelTree } from './ChannelTree';
import { productKnownVersions } from './known-versions';
import { dayText, sellsToUs, treeStep } from './party-network';
import { DragCard, keysTaken, KeyTable, useCopy } from './party-workspace-parts';
import { latestMappings } from './product-channel-coverage';
import type { ProductStart } from './product-form';
import { ProductFixForm } from './ProductFixForm';
import { ProductForm, type ProductJob } from './ProductForm';
import { pendingPublicationsHash } from './publication-draft-flow';
import { stageWords } from './publication-run';
import { useCommercialNameDirectory } from './RefLink';
import type { NameDirectory } from './ref-links';
import { cannotSet, cellKey, heldBy, paintSpots, stepSpot, unpaint, wishesOf, type ChannelWish, type MatrixSpot, type PaintedCells } from './set-channels';
import { SetChannelsForm, type ChannelsSaved, type ChannelsStart } from './SetChannelsForm';
import { supplierAgreementForSupplierHash, supplierWorkspaceHash } from './supplier-agreements-address';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from './SupplyMenu';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';
import { useChannelCover } from './use-channel-cover';
import { useChannelDrag } from './use-channel-drag';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { labelHash } from '../shipment-request/label-address';
import { versionObjectHash } from './version-object-address';
import { TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from './WorkspaceFrame';
import type { NextStep } from './WorkspaceTree';

const views: WorkspaceView<ChannelView>[] = [
  { id: 'products', label: '按产品', icon: ListTree, title: '每个产品能走哪些渠道、出不出得了单（1）' },
  { id: 'providers', label: '按渠道', icon: Truck, title: '每家服务方的渠道，用谁的账号、还差哪一样（2）' },
  { id: 'matrix', label: '对照', icon: Grid3x3, title: '渠道对产品，点格子就能设（3）' },
  { id: 'list', label: '列表', icon: Rows3, title: '四本册一笔一行，能选列、筛状态、保存视图（4）' },
];
const searchWords: Record<ChannelView, { title: string; placeholder: string }> = {
  products: { title: '产品、渠道、服务方、账号、业务范围和各种编号都能搜；空格隔开几个词，要同时满足', placeholder: '产品、渠道、服务方、账号…' },
  providers: { title: '服务方、承运商、渠道、产品、账号、谁用和各种编号都能搜；空格隔开几个词，要同时满足', placeholder: '服务方、渠道、账号…' },
  matrix: { title: '搜产品就只留那几列，搜渠道或服务方就只留那几行', placeholder: '产品，或渠道、服务方…' },
  list: { title: '名称与编号', placeholder: '名称或编号' },
};
const sideMin = 400;
const formMin = 480;
const sourcingHash = labelHash({ show: 'channels' });
const reading = { title: '还没读完', text: '几册还没读完，稍后再试' };

const go = (hash: string) => {
  window.location.hash = hash;
};
/** 换掉地址，不留后退记录。 */
const keep = (hash: string) => {
  if (hash !== window.location.hash) window.history.replaceState(window.history.state, '', hash);
};

/** 右栏里开着的那张表单。 */
type Compose =
  | { kind: 'product'; start: ProductStart }
  | { kind: 'fix'; product: string }
  | { kind: 'channels'; start: ChannelsStart }
  | { kind: 'channel'; record?: ChannelProductRecord; provider?: string }
  /** `back` 是从哪一页过来登的：登完或不登了都回那边去。 */
  | { kind: 'account'; start: AccountStart; back?: string };
type Acting = { kind: 'deactivate'; channel: ChannelProductRecord } | { kind: 'amend' | 'revoke'; use: ChannelAccountUseRecord };
/** 刚办好的一样：等重读完，把光标挪过去、右栏打开它。 */
type Arrived = { product?: string; channel?: string; use?: string; quiet?: boolean };

/** 这张表单、右栏里看着的那一样，在左边是哪一行。 */
function litBy(compose: Compose | undefined, selected: string | null): string | null {
  if (!compose) return selected;
  if (compose.kind === 'product') return compose.start.kind === 'new' ? null : 'product:' + compose.start.key;
  if (compose.kind === 'fix') return 'product:' + compose.product;
  if (compose.kind === 'channels') return compose.start.kind === 'product' ? 'product:' + compose.start.key : compose.start.kind === 'channel' ? 'channel:' + compose.start.channel : null;
  if (compose.kind === 'channel') return compose.record ? 'channel:' + compose.record.channelProductId : null;
  return compose.start.channel ? 'channel:' + compose.start.channel : null;
}
/** 点开这一行右栏看什么；服务方与空着的那一组没有。 */
const sideOf = (row: ChannelSubject): string | null =>
  row.kind === 'product' ? 'product:' + row.line.key : row.kind === 'link' ? (row.link.channel.record ? 'channel:' + row.link.channel.id : 'product:' + row.line.key) : row.kind === 'spare' || row.kind === 'channel' ? 'channel:' + row.channel.id : row.kind === 'use' ? 'use:' + row.use.id : null;
const spotOf = (row: ChannelSubject): { product?: string; channel?: string } =>
  row.kind === 'product' ? { product: row.line.key } : row.kind === 'link' ? { product: row.line.key, channel: row.link.channel.id } : 'channel' in row ? { channel: row.channel.id } : {};

/** 名称目录只取头一页，册上全读回来的单位与产品照着补齐。 */
function useDirectory(base: NameDirectory, cover: ChannelCover | null): NameDirectory {
  return useMemo(() => {
    if (!cover) return base;
    const named = [...cover.products].reverse().flatMap((p): [string, string][] => (p.name === p.objectId ? [] : [[p.objectId, p.name]]));
    return { ...base, parties: new Map([...base.parties, ...[...cover.book.byId].map(([id, unit]): [string, string] => [id, unit.name])]), serviceProducts: new Map([...base.serviceProducts, ...named]) };
  }, [base, cover]);
}

/**
 * 产品与渠道：对外卖的产品能走哪些渠道，每个渠道用谁的账号、出不出得了单。「按产品」从产品往下看它能走的渠道，「按渠道」从服务方往下看
 * 渠道与账号，「对照」是渠道对产品的一张表，点格子就能设，「列表」是四本册的原样。四种看法共用一个检索词、一个右栏、一组表单。
 */
export function ChannelWorkspace() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const tabReturn = useTabReturn();
  const { addToast } = useToast();
  const copy = useCopy();
  const grant = useRegistryWriteGrant();
  const { mayWrite } = grant;
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  const names = useCommercialNameDirectory();
  const data = useChannelCover(names.scopes);
  const { cover } = data;
  const directory = useDirectory(names, cover);

  // ── 看什么 ──
  const [view, setViewOnly] = useTabViewState<ChannelView>('channel.view', 'products');
  const [book, setBook] = useTabViewState<ChannelRegister>('channel.book', 'versions');
  const [phrase, onPhrase] = useAddressKeyword();
  const [task, setTaskOnly] = useTabViewState<ChannelTask | ''>('channel.task', '');
  const [ended, setEnded] = useTabViewState('channel.ended', false);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('channel.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('channel.row', null, false);
  const [spot, setSpot] = useTabViewState<MatrixSpot | null>('channel.spot', null, false);
  const [painted, setPainted] = useTabViewState<PaintedCells>('channel.painted', () => new Map(), false);
  const [selected, setSelected] = useTabViewState<string | null>('channel.selected', null);
  const [compose, setCompose] = useState<(Compose & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const [acting, setActing] = useState<Acting | null>(null);
  const [arrived, setArrived] = useState<(Arrived & { before: ChannelCover | null; since: number }) | null>(null);
  const [errand, setErrand] = useState<ChannelAsk | null>(null);

  const treeSide = view === 'providers' ? 'providers' : 'products';
  const inTree = view === 'products' || view === 'providers';
  const filter = useMemo(() => ({ phrase, task, ended }), [phrase, task, ended]);
  const products = useMemo(() => (cover && view === 'products' ? shownProducts(cover, filter) : null), [cover, view, filter]);
  const providers = useMemo(() => (cover && view === 'providers' ? shownProviders(cover, filter) : null), [cover, view, filter]);
  const rows = useMemo((): readonly ChannelRow[] => (products ? productRows(products, closed) : providers ? providerRows(providers, closed) : []), [products, providers, closed]);
  const folds = useMemo(() => (products ? productFolds(products) : providers ? providerFolds(providers) : { top: [], below: [] }), [products, providers]);
  const matrix = useMemo(() => (cover && view === 'matrix' ? matrixOf(cover, filter) : null), [cover, view, filter]);
  const wishes = useMemo(() => (cover ? wishesOf(cover, painted) : []), [cover, painted]);
  const tasks = useMemo(() => (cover && inTree ? channelTasks(cover, treeSide) : []), [cover, inTree, treeSide]);
  /** 藏着的：停用的渠道、让位了的旧版、到期与撤销的授权。检索时只数对得上的。 */
  const hiddenCount = useMemo(() => (cover && view !== 'list' ? channelCount(cover, view, { phrase, ended: true }) - channelCount(cover, view, { phrase, ended: false }) : 0), [cover, view, phrase]);
  /** 在用的里面一个都对不上，已结束的里面有。按「要办的」筛着时说不准，不说。 */
  const onlyEnded = !task && !ended && hiddenCount > 0;
  const uses = useMemo(() => new Map((cover?.channels ?? []).flatMap((c) => c.uses.map((u): [string, UseLine] => [u.id, u]))), [cover]);
  const row = rows.find((r) => r.key === current);
  useEffect(() => {
    if (cover && inTree && task && !tasks.some((t) => t.task === task)) setTaskOnly('');
  }, [cover, inTree, task, tasks]);
  useUnsavedGuard(registrationGroup('product-channel-mapping'), wishes.length > 0);

  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const serial = useRef(0);
  const show = (next: string | null) =>
    leave(() => {
      setArrived(null);
      setSelected(next);
    });
  const openForm = (next: Compose) => leave(() => setCompose({ ...next, key: (serial.current += 1) }));
  const away = (hash: string) => leave(() => go(hash));
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  const unfold = (key: string) =>
    setClosed((before) => {
      if (!before.has(key)) return before;
      const after = new Set(before);
      after.delete(key);
      return after;
    });
  useEffect(() => {
    if (!arrived || !cover || arrived.before === cover) return;
    const channel = arrived.channel ?? (arrived.use ? uses.get(arrived.use)?.record.channel : undefined);
    const product = arrived.product && lineHolding(cover, arrived.product)?.key;
    // 刚登的那一样还没读到，等下一回；等久了人已经在看别的，不再把他带走。
    if (!(arrived.product ? product : channel && cover.byChannel.has(channel))) return Date.now() - arrived.since > 15_000 ? setArrived(null) : undefined;
    setArrived(null);
    const at = placeIn(cover, treeSide, { product, channel });
    if (at) {
      unfold(at.above);
      setCurrent(at.key);
    }
    if (!arrived.quiet) setSelected(channel ? 'channel:' + channel : 'product:' + product);
  }, [arrived, cover]);

  // ── 要办的事 ──
  const closureOf = useMemo(() => {
    const closable = closableKeys(productKnownVersions({ products: cover?.records.products ?? [] } as unknown as Parameters<typeof productKnownVersions>[0]));
    return (record: ServiceProductRecord): ClosureTarget | null => (closable.has(closureKeyOf(record)) ? closureTargetOf('SERVICE_PRODUCT', '服务产品', record) : null);
  }, [cover]);
  const openProduct = (start: ProductStart) => {
    if (start.kind === 'next') {
      const objectId = cover?.byProduct.get(start.key)?.objectId;
      const pending = cover?.products.find((p) => p.objectId === objectId && p.draft)?.draft;
      if (pending) return tell('已经有一份在审批', `先把 ${pending.version} 批准发布，或者改那一份`);
    }
    openForm({ kind: 'product', start });
  };
  const setChannels = (line: ProductLine, only?: string) => {
    const issue = cannotSet(line);
    if (issue) tell('现在不能设渠道', issue);
    // 对照里已经给它标过改动的，照标的来。
    else openForm({ kind: 'channels', start: { kind: 'product', key: line.key, only, channels: only ? undefined : wishes.find((w) => w.productKey === line.key)?.channels } });
  };
  const setProducts = (channel: ChannelLine) => {
    if (channel.stage === 'past') tell('现在不能设产品', '这个渠道已经停用');
    else if (!cover!.products.some(settable)) tell('现在不能设产品', '还没有发布过产品，先登一个');
    else openForm({ kind: 'channels', start: { kind: 'channel', channel: channel.id } });
  };
  const drop = (line: ProductLine, id: string) => openForm({ kind: 'channels', start: { kind: 'product', key: line.key, channels: heldBy(line, cover!).channels.filter((c) => c !== id) } });
  const newChannel = (provider?: string) => openForm({ kind: 'channel', provider });
  /** 账号的主人是卖服务给我们的，才替人把他选成渠道服务方；客户自带账号的不是。 */
  const providing = (holder?: string) => (data.parties ?? []).find((p) => p.partyId === holder && sellsToUs(partyRolesOf(p)))?.partyId;
  const grantOn = (channel: string) => openForm({ kind: 'account', start: { channel } });
  const act = (next: Acting) => leave(() => setActing(next));

  /** 「接下来」那一枚：办不了的人没有。 */
  const doing = (work: Work | null, of: { line?: ProductLine; draft?: ProductDraft; channel?: ChannelLine; use?: UseLine; provider?: string }): NextStep | null => {
    if (!work) return null;
    const { kind, label, title } = work;
    const step = (run: () => void): NextStep => ({ label, title, run });
    if (kind === 'approve') return mayApprove ? step(() => away(pendingPublicationsHash(of.draft!.objectId))) : null;
    if (!mayWrite) return null;
    switch (kind) {
      case 'publish':
        return step(() => openProduct({ kind: 'publish', key: of.line!.key, version: of.draft!.version }));
      case 'yield': {
        const target = of.line?.record && closureOf(of.line.record);
        return target ? step(() => leave(() => setClosing(target))) : null;
      }
      case 'form':
        return step(() => openForm({ kind: 'fix', product: of.line!.key }));
      case 'channels':
        return step(() => setChannels(of.line!));
      case 'drop':
        return settable(of.line!) ? step(() => drop(of.line!, of.channel!.id)) : null;
      case 'grant':
        return step(() => grantOn(of.channel!.id));
      case 'agreement':
        return step(() => away(supplierAgreementForSupplierHash(of.provider ?? of.channel!.providerId)));
      case 'products':
        return step(() => setProducts(of.channel!));
      case 'sourcing':
        return step(() => away(sourcingHash));
      default: {
        const use = of.use ?? of.channel?.uses.find((u) => u.stage === 'past');
        return use ? step(() => act({ kind: 'amend', use: use.record })) : null;
      }
    }
  };
  const acts: ChannelActs = {
    mayWrite,
    productNext: (line) => doing(productWork(line, cover!.now), { line, draft: line.draft }),
    draftNext: (line, draft) => doing(draftWork(draft, cover!.now), { line, draft }),
    linkNext: (line, link) => doing(channelWork(link.channel, link), { line, channel: link.channel }),
    stepNext: (channel) => new Map(channelWorks(channel).flatMap((work) => { const next = doing(work, { channel }); return next ? [[work.step, next] as const] : []; })),
    accountNext: (use) => doing(accountWork(use), { use }),
    show: (what, id) => show(what + ':' + id),
    openProduct,
    fix: (line) => openForm({ kind: 'fix', product: line.key }),
    setChannels,
    setProducts,
    editChannel: (record) => openForm({ kind: 'channel', record }),
    grant: (channel) => grantOn(channel.id),
    deactivate: (channel) => act({ kind: 'deactivate', channel }),
    amend: (use) => act({ kind: 'amend', use }),
    revoke: (use) => act({ kind: 'revoke', use }),
    closureOf,
    close: (target) => leave(() => setClosing(target)),
  };
  const nextOf = (at: ChannelSubject): NextStep | null => {
    if (at.kind === 'product') return acts.productNext(at.line);
    if (at.kind === 'link') return acts.linkNext(at.line, at.link);
    if (at.kind === 'use') return acts.accountNext(at.use);
    if (at.kind === 'provider') return doing(providerWork(at.provider), { provider: at.provider.id });
    if (at.kind === 'idle') return null;
    const work = channelWork(at.channel);
    // 「签协议」就在它上面服务方那一行，不再摆第二枚。
    return at.kind === 'channel' && work?.kind === 'agreement' ? null : doing(work, { channel: at.channel });
  };

  // ── 办完了 ──
  const landed = (title: string, message: string, at: Arrived) => {
    addToast({ type: 'success', title, message });
    settle();
    setTaskOnly('');
    setSelected(null);
    setArrived({ ...at, before: cover, since: Date.now() });
  };
  const productDone = (job: ProductJob, stopped?: { left: number }) => {
    const { name, form, startsAt } = job.item;
    if (stopped?.left) return addToast({ type: job.stage === 'published' ? 'warning' : 'info', title: '停下了', message: job.stage === 'ready' ? '一步都没有办' : `「${name}」${stageWords({ ...job, busy: false }, Date.now())}` });
    const said = `「${name}」${job.version} ` + (job.stage === 'submitted' ? '提交审批了' : job.stage === 'approved' ? '批准了' : '发布了');
    const bare = form === 'LABEL_CHANNEL_SERVICE' && !job.item.carry;
    const next = job.stage === 'submitted' ? '批准以后回到这里发布，才能卖' : job.stage === 'approved' ? `到 ${dayText(startsAt)} 再回来发布` : bare ? '接着给它设能走的渠道，才出得了面单' : '下单就能选它了';
    if (stopped) addToast({ type: 'success', title: said, message: next });
    else landed(said, next, { product: job.objectId + '@' + job.version });
  };
  const channelsDone = (saved: ChannelsSaved, stopped?: { left: number }) => {
    setPainted((before) => unpaint(before, saved.settled));
    if (stopped?.left) return addToast({ type: 'info', title: '停下了', message: saved.said ? `已经${saved.said}，其余的没有存` : '一项都没有存' });
    if (stopped) addToast({ type: 'success', title: saved.said, message: saved.next });
    else landed(saved.said, saved.next, { product: saved.keys[0], quiet: view === 'matrix' || saved.keys.length !== 1 });
  };

  // ── 从别的页带着要看的、要办的过来 ──
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    if (!now) return;
    const [seen, ask, word] = [channelViewAskOf(now), channelAskOf(now), hashQueryValue(now, ADDRESS_KEYWORD_PARAM)];
    if (seen.view) setViewOnly(seen.view);
    if (seen.book) setBook(seen.book);
    // 带着别的词过来是找一样东西，原来按「要办的」筛着会把它挡在外面。
    if (word && word !== phrase) setTaskOnly('');
    if (ask) setErrand(ask);
    keep(channelPlainHash(now, (seen.view ?? view) === 'list' ? (seen.book ?? book) : null));
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);
  useEffect(() => {
    if (!errand || !cover || !grant.settled) return;
    setErrand(null);
    if (!mayWrite) return tell('当前账号只能查看', '要登记或修改，请权限管理员授予登记权限');
    if (errand.open === 'account') return openForm({ kind: 'account', start: { holder: errand.holder, company: errand.company }, back: errand.from });
    if (errand.open === 'channel') return newChannel(errand.provider || undefined);
    if (errand.open === 'product') return openProduct({ kind: 'new' });
    if (errand.open === 'publish') {
      const at = lineHolding(cover, errand.key);
      if (!at) return tell('没有找到这一份稿', errand.key.replace('@', ' '));
      setCurrent('product:' + at.key);
      return openProduct({ kind: 'publish', key: at.key, version: errand.key.slice(errand.key.lastIndexOf('@') + 1) });
    }
    const line = cover.byProduct.get(errand.key);
    if (!line?.record) return tell('没有找到这一版产品', errand.key.replace('@', ' '));
    setCurrent('product:' + line.key);
    if (errand.open === 'channels') setChannels(line);
    else if (errand.open === 'next') openProduct({ kind: 'next', key: line.key });
    else if (line.named && line.form) show('product:' + line.key);
    else openForm({ kind: 'fix', product: line.key });
  }, [errand, cover, grant.settled, mayWrite]);

  // ── 左边 ──
  const treeScroll = useTabScroll('channel.tree.' + treeSide, !!cover && inTree);
  const matrixScroll = useTabScroll('channel.matrix', !!cover && view === 'matrix');
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const drag = useChannelDrag({
    cover: mayWrite && view === 'products' ? cover : null,
    scrollRef: treeScroll.ref,
    onSet: (wish: ChannelWish) => openForm({ kind: 'channels', start: { kind: 'product', key: wish.productKey, channels: wish.channels } }),
    onRefuse: (text) => tell('放不到这里', text),
  });
  const toggle = (at: ChannelRow) => {
    setCurrent(at.key);
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(at.key)) after.add(at.key);
      return after;
    });
  };
  const unfolded = folds.top.some((key) => !closed.has(key));
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set([...folds.top, ...folds.below]) : new Set());
    if (!fold || !row || row.level === 0) return;
    setCurrent(row.kind === 'link' ? 'product:' + row.line.key : row.kind === 'spare' ? idleKey : 'channel' in row ? 'provider:' + row.channel.providerId : row.key);
  };
  const setPhrase = (next: string) => {
    if (!phrase && next) setClosed(new Set());
    onPhrase(next);
  };
  const setTask = (next: ChannelTask | '') => {
    if (next) setClosed(new Set());
    setTaskOnly(next);
  };
  const clear = () => {
    onPhrase('');
    setTaskOnly('');
  };
  const pick = (at: ChannelRow) => {
    setCurrent(at.key);
    const side = sideOf(at);
    if (side) show(side);
    else if (at.open !== undefined) toggle(at);
  };
  const changeView = (to: ChannelView) => {
    setMenu(null);
    // 换个看法，光标还在同一个产品、同一个渠道上。
    const at = view === 'matrix' ? spot : row ? spotOf(row) : null;
    if (cover && at && to === 'matrix' && at.product && at.channel) setSpot({ product: at.product, channel: at.channel });
    if (cover && at && (to === 'products' || to === 'providers') && to !== view) {
      const found = placeIn(cover, to, at);
      if (found) {
        unfold(found.above);
        setCurrent(found.key);
      }
    }
    setViewOnly(to);
    keep(channelPlainHash(window.location.hash, to === 'list' ? book : null));
  };
  const changeBook = (to: ChannelRegister) => {
    setBook(to);
    keep(channelPlainHash(channelPlainHash(window.location.hash, null), to));
  };
  const paint = (spots: readonly MatrixSpot[], on: boolean, at: MatrixSpot) => {
    setSpot(at);
    setPainted((before) => paintSpots(cover!, before, spots, on));
  };
  const save = () => openForm({ kind: 'channels', start: { kind: 'wishes', wishes } });

  // ── 右栏 ──
  const at = selected?.indexOf(':') ?? -1;
  const [what, id] = selected && at > 0 ? [selected.slice(0, at), selected.slice(at + 1)] : ['', ''];
  const pickedLine = what === 'product' ? cover?.byProduct.get(id) : undefined;
  const pickedChannel = what === 'channel' ? cover?.byChannel.get(id) : undefined;
  const pickedUse = what === 'use' ? uses.get(id) : undefined;
  const pickedMapping = useMemo(() => (what === 'mapping' ? latestMappings(cover?.records.mappings ?? []).find((m) => m.mappingId === id) : undefined), [what, id, cover]);
  const sideOpen = !!cover && (!!compose || !!pickedLine || !!pickedChannel || !!pickedUse || !!pickedMapping);
  const pane = useSidePane('channel.split.layout', { open: sideOpen, min: compose ? formMin : sideMin });
  const closeForm = () => {
    const back = compose?.kind === 'account' && compose.back;
    leave(back ? () => tabReturn.returnTo(back) : focusStage);
  };
  const lit = litBy(compose ?? undefined, selected);

  // ── 主要的那一枚 ──
  const primaries = {
    product: { label: '新增产品', title: '登一个对外卖的产品（N）', run: () => openProduct({ kind: 'new' }) },
    channel: { label: '登记渠道', title: '登一项在服务方那里买的寄递服务（N）', run: () => newChannel(view === 'providers' && row?.kind === 'provider' ? row.provider.id : undefined) },
    account: { label: '登账号', title: '登一个能在渠道上用的账号（N）', run: () => openForm({ kind: 'account', start: {} }) },
    matrix: { label: '到对照里设', title: '渠道对产品的一张表，点格子就能设（N）', run: () => changeView('matrix') },
  };
  const primary = view === 'providers' ? primaries.channel : view === 'list' ? { versions: primaries.product, channels: primaries.channel, mappings: primaries.matrix, uses: primaries.account }[book] : primaries.product;

  // ── 菜单 ──
  const channelEntries = (channel: ChannelLine): SupplyMenuEntry[] => {
    const { record } = channel;
    if (!record || !mayWrite) return [];
    const over = channel.stage === 'past' ? '这个渠道已经停用' : '';
    return [
      { icon: Waypoints, label: '设哪些产品能走它', hint: 'S', issue: over || undefined, run: () => setProducts(channel) },
      { icon: KeyRound, label: '登账号', issue: over || undefined, run: () => grantOn(channel.id) },
      { icon: PencilLine, label: '改这个渠道', run: () => acts.editChannel(record) },
      ...(record.effectiveEndsAt ? [] : [{ icon: Power, label: '停用…', run: () => acts.deactivate(record) }]),
    ];
  };
  const entriesOf = (at: ChannelSubject): SupplyMenuEntry[] => {
    const next = nextOf(at);
    const first: SupplyMenuEntry[] = next ? [{ icon: Eye, label: next.label, run: next.run }, 'separator'] : [];
    const see = (side: string): SupplyMenuEntry => ({ icon: Eye, label: '看详情', run: () => show(side) });
    const without = (entries: SupplyMenuEntry[], labels: readonly string[]) => entries.filter((e) => e === 'separator' || !labels.includes(e.label));
    if (at.kind === 'idle') return mayWrite ? [{ icon: Plus, label: '登记渠道', hint: 'N', run: () => newChannel() }] : [];
    if (at.kind === 'provider') {
      const { id: unit, agreement, unit: known } = at.provider;
      return [
        ...first,
        ...(mayWrite ? [{ icon: Plus, label: '在这家再登一个渠道', hint: 'N', run: () => newChannel(unit) }] : []),
        ...(agreement.state === 'live' ? [{ icon: FileText, label: '看协议', run: () => away(supplierWorkspaceHash(unit)) }] : []),
        ...(known ? [{ icon: Users, label: '看往来单位', run: () => away(relationshipsOfPartyHash(unit)) }] : []),
        { icon: Copy, label: '复制单位编码', run: () => copy('单位编码', unit) },
      ];
    }
    if (at.kind === 'use') {
      const { record } = at.use;
      return [
        ...first,
        ...(mayWrite && record.status !== 'REVOKED'
          ? [
              { icon: CalendarClock, label: '改有效期…', run: () => acts.amend(record) },
              { icon: Ban, label: '撤销…', run: () => acts.revoke(record) },
            ]
          : []),
        see('use:' + at.use.id),
        { icon: Copy, label: '复制账号', run: () => copy('账号', record.account) },
      ];
    }
    if (at.kind === 'product') {
      const { line } = at;
      const { record, draft } = line;
      const target = mayWrite && record ? closureOf(record) : null;
      const own: SupplyMenuEntry[] = !mayWrite
        ? []
        : [
            ...(record && settable(line) ? [{ icon: Waypoints, label: '设渠道', hint: 'S', run: () => setChannels(line) }] : []),
            ...(record && line.stage !== 'past' && !(line.named && line.form) ? [{ icon: PencilLine, label: line.form ? '补名称' : line.named ? '登形态' : '补名称和形态', run: () => acts.fix(line) }] : []),
            ...(record && line.stage !== 'past' ? [{ icon: Plus, label: '出新版', issue: draft ? `先把 ${draft.version} 批准发布，或者改那一份` : undefined, run: () => openProduct({ kind: 'next', key: line.key }) }] : []),
            ...(draft?.readable && draft.status === 'PENDING_APPROVAL' ? [{ icon: PencilLine, label: '改这份审批稿', run: () => openProduct({ kind: 'revise', key: line.key, version: draft.version }) }] : []),
            ...(target ? [{ icon: History, label: '收尾…', run: () => acts.close(target) }] : []),
          ];
      return [
        ...first,
        ...without(own, next ? [next.label, ...(next.label.startsWith('照 ') ? ['设渠道'] : []), ...(next.label === '旧版让位' ? ['收尾…'] : [])] : []),
        ...(own.length ? ['separator' as const] : []),
        see('product:' + line.key),
        ...(record ? [{ icon: SquareArrowOutUpRight, label: '整页打开', run: () => away(versionObjectHash('service-products', line.objectId, line.version)) }] : []),
        { icon: Copy, label: '复制产品编号', run: () => copy('产品编号', line.objectId) },
      ];
    }
    const channel = at.kind === 'link' ? at.link.channel : at.channel;
    const taken = at.kind === 'link' && mayWrite && settable(at.line) && next?.label !== '去掉它' ? [{ icon: Minus, label: `${at.line.name} 不再走它`, run: () => drop(at.line, channel.id) }] : [];
    const own = without(channelEntries(channel), next?.label === '设产品' ? ['设哪些产品能走它'] : next?.label === '登账号' ? ['登账号'] : []);
    return [
      ...first,
      ...taken,
      ...own,
      ...(taken.length || own.length ? ['separator' as const] : []),
      ...(channel.record ? [see('channel:' + channel.id)] : []),
      { icon: Copy, label: '复制渠道编号', run: () => copy('渠道编号', channel.id) },
    ];
  };
  const openMenu = (at: ChannelSubject, x: number, y: number) => {
    const entries = entriesOf(at).filter((entry, i, all) => entry !== 'separator' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'separator'));
    if (entries.length) setMenu({ x, y, label: '可以做的事', entries });
  };

  // ── 键盘 ──
  const onKey = (event: KeyboardEvent) => {
    if (!cover || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking || closing || acting) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // 右栏的输入框里别的键都归输入，只有 Esc 照样是退出。
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]') && !target.closest('[role="listbox"],[role="combobox"],[aria-expanded="true"]'))) return;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    const wanted = views[Number(event.key) - 1];
    if (wanted) return run(() => changeView(wanted.id));
    if (event.key === 'Escape') {
      if (compose) return run(closeForm);
      if (!sideOpen) return;
      return run(() => {
        show(null);
        focusStage();
      });
    }
    const letter = mayWrite && !event.repeat && !event.shiftKey ? event.key.toLowerCase() : '';
    if (letter === 'n') return run(primary.run);
    if (letter === 's') {
      if (view === 'matrix') return wishes.length && !compose ? run(save) : undefined;
      if (row?.kind === 'product' || row?.kind === 'link') return run(() => setChannels(row.line));
      if (row?.kind === 'spare' || row?.kind === 'channel') return run(() => setProducts(row.channel));
      return;
    }
    if (view === 'list') return;
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (matrix) {
      const channelIds = matrix.groups.flatMap((g) => g.channels.map((c) => c.id));
      const next = stepSpot(channelIds, matrix.columns.map((p) => p.key), spot, event.key);
      if (next)
        return run(() => {
          setSpot(next);
          focusStage();
        });
      if (!spot || !channelIds.includes(spot.channel) || !matrix.columns.some((p) => p.key === spot.product)) return;
      if (event.key === 'Enter') return run(() => show('channel:' + spot.channel));
      if (event.key === ' ' && mayWrite && !compose) {
        const link = cover.byProduct.get(spot.product)?.links.some((l) => l.channel.id === spot.channel);
        return run(() => paint([spot], !(painted.get(cellKey(spot.product, spot.channel)) ?? link), spot));
      }
      return;
    }
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const page = Math.max(1, Math.floor((treeScroll.ref.current?.clientHeight ?? 440) / 44) - 2);
    const step = treeStep(rows, current, event.key, page);
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正填着表单时不动它。
      const to = rows.find((r) => r.key === step.focus);
      const side = to && sideOf(to);
      if (sideOpen && !compose && side) setSelected(side);
    });
  };
  const handler = useRef(onKey);
  handler.current = onKey;
  useEffect(() => {
    if (!activeTab) return;
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [activeTab]);

  // ── 摆出来 ──
  const refresh = useCallback(() => {
    data.refresh();
  }, [data.refresh]);
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, refresh, { module: moduleInfoById['service-products'], endpoint: 'GET /commercial-service-products', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked && stateOf(data.blocked);
  const failure = data.failed && stateOf(data.failed);
  const nobody = !!cover && !cover.products.length && !cover.channels.length;
  const nothing = inTree ? !rows.length : view === 'matrix' && !(matrix?.columns.length && matrix.groups.length);
  const litRow = lit && (row && sideOf(row) === lit ? row.key : (rows.find((r) => sideOf(r) === lit)?.key ?? null));
  const words = searchWords[view];
  const actions = (...list: { label: string; run: () => void }[]) =>
    mayWrite ? (
      <span className="flex flex-wrap justify-center gap-2">
        {list.map(({ label, run }) => (
          <Button key={label} variant="outline" onClick={run}>
            {label}
          </Button>
        ))}
      </span>
    ) : undefined;

  const head = (
    <WorkspaceHead
      title="产品与渠道"
      hint="对外卖的产品能走哪些渠道，每个渠道用谁的账号、出不出得了单"
      {...{ views, view }}
      onView={changeView}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索产品与渠道',
        ...words,
        onChange: setPhrase,
        onQuit: view === 'list' ? undefined : focusStage,
        onDown:
          view === 'list' || nothing || !cover
            ? undefined
            : () => {
                if (matrix) setSpot({ channel: matrix.groups[0].channels[0].id, product: matrix.columns[0].key });
                else setCurrent(rows[0].key);
                focusStage();
              },
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: refresh, busy: data.refreshing, failure: failure ? { message: failure.kind === 'error' ? failure.description : undefined } : null }}
    >
      {mayWrite && cover ? (
        <Button variant="default" className={primaryActionClass} title={primary.title} onClick={primary.run}>
          {primary === primaries.matrix ? <Grid3x3 aria-hidden className="mr-1 h-3.5 w-3.5" /> : <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />}
          {primary.label}
        </Button>
      ) : null}
    </WorkspaceHead>
  );
  const bar =
    view !== 'list' && cover && !nobody ? (
      <TaskBar
        tasks={tasks}
        task={inTree ? task : ''}
        onTask={setTask}
        ended={{ on: ended, count: hiddenCount, title: view === 'matrix' ? '把停用的渠道也列出来' : '把停用的渠道、让位了的旧版、到期和撤销的授权也列出来', onChange: setEnded }}
        fold={folds.top.length ? { unfolded, titles: ['只留最上面一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}
      >
        {data.stale || data.unread ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
            <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
            {data.stale ? '没能刷新，显示的是上一次读到的内容' : '有几册没读到，相关的几项暂时说不准'}
          </span>
        ) : null}
      </TaskBar>
    ) : null;

  const form = !cover || !compose ? null : compose.kind === 'product' ? (
    <ProductForm {...{ cover, onDirty }} start={compose.start} onClose={closeForm} onDone={productDone} />
  ) : compose.kind === 'fix' ? (
    <ProductFixForm {...{ cover, onDirty }} productKey={compose.product} onClose={closeForm} onDone={(product, said, next) => landed(said, next, { product })} />
  ) : compose.kind === 'channels' ? (
    <SetChannelsForm {...{ cover, onDirty }} start={compose.start} onClose={closeForm} onDone={channelsDone} />
  ) : compose.kind === 'channel' ? (
    <ChannelProductForm {...{ cover, onDirty }} parties={data.parties} record={compose.record} provider={compose.provider} onClose={closeForm} onDone={(channel, said, next) => landed(said, next, { channel })} />
  ) : (
    <ChannelAccountUseForm
      {...{ cover, onDirty }}
      parties={data.parties}
      entities={data.entities}
      start={compose.start}
      onChannel={() => newChannel(providing(compose.start.holder))}
      onClose={closeForm}
      onDone={(use, said, next) => {
        landed(said, next, { use });
        if (compose.back) tabReturn.returnTo(compose.back);
      }}
    />
  );
  const panel = !cover ? null : pickedLine ? (
    <ProductPanel {...{ cover, acts }} line={pickedLine} onClose={() => show(null)} />
  ) : pickedChannel?.record ? (
    <ChannelPanel key={pickedChannel.id} {...{ cover, directory, acts }} channel={pickedChannel} onClose={() => show(null)} />
  ) : pickedUse ? (
    <AccountPanel key={pickedUse.id} {...{ cover, directory, acts }} use={pickedUse} onClose={() => show(null)} />
  ) : pickedMapping ? (
    <MappingPanel key={pickedMapping.mappingId} {...{ cover, directory, acts }} mapping={pickedMapping} onClose={() => show(null)} />
  ) : null;
  const side = form ? (
    <div key={compose!.key} className="flex min-h-0 flex-1 flex-col">
      {form}
    </div>
  ) : (
    panel
  );
  const bookKind = { versions: 'product', channels: 'channel', mappings: 'mapping', uses: 'use' }[book];

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg" data-busy={(data.refreshing && !!cover) || undefined}>
        {head}
        {bar}
        <WorkspaceBody pane={pane} label={compose ? '表单' : '详情'} refreshing={data.refreshing && !!cover} side={side}>
          {data.blocked || !cover ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : view === 'list' ? (
            <ChannelRegisters
              {...{ book, cover, directory, acts }}
              answers={data.answers}
              onRetry={refresh}
              onBook={changeBook}
              input={searchRef}
              search={phrase}
              onSearch={onPhrase}
              aside={sideOpen}
              selectedKey={!compose && what === bookKind ? id : null}
              onSelect={(key) => show(key === null ? null : bookKind + ':' + key)}
              first={mayWrite ? { label: primary.label, onClick: primary.run } : undefined}
            />
          ) : nobody ? (
            <EmptyState
              title="还没有产品，也没有渠道"
              description={`先登对外卖的产品；要出面单的，再登在服务方那里买的渠道，写明产品能走哪几个、用谁的账号。${entryHint(mayWrite, '')}`}
              action={actions(primaries.product, primaries.channel)}
            />
          ) : nothing ? (
            phrase || task ? (
              <NoResults
                message={onlyEnded ? '在用的里面没有匹配的，已结束的里面有' : '没有匹配的产品或渠道'}
                search={phrase ? { value: phrase, onChange: onPhrase } : undefined}
                elsewhere={onlyEnded ? { label: '看已结束的', onClick: () => setEnded(true) } : undefined}
                onClear={clear}
              />
            ) : view === 'matrix' ? (
              <EmptyState title={cover.channels.length ? '还没有发布过的产品' : '还没有渠道'} description="对照要有发布过的产品和在用的渠道才摆得出来。" action={actions(cover.channels.length ? primaries.product : primaries.channel)} />
            ) : view === 'providers' ? (
              <EmptyState title={cover.channels.length ? '渠道都已经停用' : '还没有渠道'} description={`在哪家服务方那里买了哪几项寄递服务，登了才能给产品设、给它登账号。${entryHint(mayWrite, '')}`} action={actions(primaries.channel)} />
            ) : (
              <EmptyState title="没有在卖的产品" description="产品都已经结束，渠道也都停用了。" action={actions(primaries.product)} />
            )
          ) : matrix ? (
            <ChannelMatrixView
              {...{ cover, matrix, painted, wishes, mayWrite, stageRef }}
              locked={!!compose}
              selected={lit}
              current={spot}
              scroll={matrixScroll}
              providerNext={(provider) => {
                const found = cover.providers.find((p) => p.id === provider);
                return found ? nextOf({ kind: 'provider', provider: found, channels: found.channels.length }) : null;
              }}
              onPaint={paint}
              onPick={(of) => show('product' in of ? 'product:' + of.product.key : 'channel:' + of.channel.id)}
              onMenu={(of, x, y) => openMenu('product' in of ? { kind: 'product', line: of.product } : { kind: 'spare', channel: of.channel }, x, y)}
              onDrop={() => setPainted(new Map())}
              onSave={save}
            />
          ) : (
            <ChannelTree
              key={treeSide}
              {...{ cover, rows, current, drag, stageRef, nextOf }}
              side={treeSide}
              scroll={treeScroll}
              count={products?.lines.length ?? providers?.length ?? 0}
              width={pane.listWidth}
              selected={litRow}
              onPick={pick}
              onToggle={toggle}
              onMenu={(at, x, y) => {
                setCurrent(at.key);
                openMenu(at, x, y);
              }}
            />
          )}
        </WorkspaceBody>
      </div>

      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <DragCard drag={drag} hint="放到产品上，那个产品就能走它" />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
      {cover && acting?.kind === 'deactivate' ? (
        <DeactivateDialog
          channel={cover.byChannel.get(acting.channel.channelProductId)?.record ?? acting.channel}
          impact={channelDeactivationImpact(acting.channel, cover.records, directory, new Date())}
          onClose={() => setActing(null)}
        />
      ) : null}
      {cover && acting && acting.kind !== 'deactivate'
        ? (() => {
            const channelName = cover.byChannel.get(acting.use.channel)?.name ?? acting.use.channel;
            const onClose = () => setActing(null);
            const use = uses.get(acting.use.authorizationId)?.record ?? acting.use;
            return acting.kind === 'amend' ? <AmendDialog use={use} {...{ channelName, onClose }} /> : <RevokeDialog use={use} {...{ channelName, onClose }} impact={revocationImpact(acting.use, cover.records.sourcings, directory)} />;
          })()
        : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto p-6" aria-label="怎么看、快捷键和拖动">
          <Help mayWrite={mayWrite} />
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}

function Help({ mayWrite }: { mayWrite: boolean }) {
  return (
    <div className="space-y-5">
      <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
        <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
        {mayWrite ? '怎么看、快捷键和拖动' : '怎么看、快捷键'}
      </h2>
      <section>
        <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">什么样才出得了面单</h3>
        <ul className="space-y-1.5 type-body text-idpxyz-text">
          <li>「网络服务」的产品走自己的网络，不靠渠道；「面单渠道」的产品，要设能走的渠道</li>
          <li>一个渠道要四样都齐：有产品能走它、有账号能用、和服务方签了供应商协议、列进「面单 › 渠道怎么选」参加比价</li>
          <li>下单时在产品能走、四样都齐的渠道里比价，选一个出面单</li>
        </ul>
      </section>
      <section>
        <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">产品怎么改</h3>
        <ul className="space-y-1.5 type-body text-idpxyz-text">
          <li>发布以后内容不能改，名称和服务形态登了也不能换：要改就出新版，旧版到新版开始那天让位</li>
          <li>渠道设在一版产品上，新版要另设；出新版的表单里可以照上一版带过来</li>
          <li>已经签的合同还按原来那一版；合同里的交付条件只能比产品写的更严</li>
          <li>谁能批准，在「设置 › 审批规则」里定</li>
        </ul>
      </section>
      <KeyTable
        title="在哪个视图都能用"
        lines={[
          ['切换四个视图', '1 2 3 4'],
          ['检索', '/'],
          ...(mayWrite ? ([['新增产品、登记渠道', 'N']] as const) : []),
          ['关闭右栏，取消拖动', 'Esc'],
        ]}
      />
      <KeyTable
        title="在「按产品」「按渠道」里"
        lines={[
          ['上下移动', '↑ ↓'],
          ['展开、收起', '→ ←'],
          ['打开这一行', 'Enter'],
          ['全部展开', 'Shift + →'],
          ['全部收起', 'Shift + ←'],
          ...(mayWrite ? ([['设渠道、设产品', 'S'], ['更多操作', '右键']] as const) : []),
        ]}
      />
      <KeyTable
        title="在「对照」里"
        lines={[
          ['移到旁边一格', '↑ ↓ ← →'],
          ['看这个渠道', 'Enter'],
          ...(mayWrite ? ([['加上、去掉', '空格'], ['保存改动', 'S']] as const) : []),
        ]}
      />
      {mayWrite ? (
        <section>
          <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">拖动</h3>
          <ul className="space-y-1.5 type-body text-idpxyz-text">
            <li>「按产品」里把渠道放到一个产品上：那个产品也能走它，原来的不变</li>
            <li>把产品底下的渠道放回「没有产品在走的渠道」：这个产品不再走它</li>
            <li>「对照」里按住拖过几格：一起加上，或者一起去掉</li>
          </ul>
          <p className="mt-2 type-body text-idpxyz-breadcrumb">松手只打开填好的表单、只标出要改的格子，保存之前不会改动任何内容。</p>
        </section>
      ) : null}
    </div>
  );
}
