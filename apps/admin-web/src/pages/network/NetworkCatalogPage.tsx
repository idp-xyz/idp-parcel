import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Ban, Braces, Check, Circle, CircleAlert, CircleHelp, CircleSlash, Copy, Eye, List, MapPinned, MoreHorizontal, Pencil, Plus, Route, Scale, Warehouse, Waypoints } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchHeadParts } from '../../templates';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { dayText, treeStep } from '../party/party-network';
import { DragCard, keysTaken, KeyTable, under, useCopy } from '../party/party-workspace-parts';
import { useCommercialNameDirectory } from '../party/RefLink';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { useDropDrag } from '../party/use-drop-drag';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { priceCardStatus } from '../pricing/price-card-content';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import type { NetworkCatalogFamily, NetworkVersionRecord } from './api';
import { LineForm, type CostChoice, type Renewal } from './LineForm';
import { networkPlainHash, networkShowOf } from './network-address';
import { lineTitle, networkService, nodeName, problemAt, type AreaEntry, type ConnectionEntry, type Halt, type Held, type LineEntry, type NodeEntry, type Problem } from './network-book';
import { costOf, type HaltTarget } from './network-draft';
import type { ServiceChoice } from './network-fields';
import { endedCount, networkRows, networkTasks, taskCount, type NetworkRow, type NetworkShow, type NetworkTask } from './network-tree';
import { NetworkJsonPanel } from './NetworkJsonPanel';
import { NetworkRegister } from './NetworkRegister';
import { AreaSheet, ConnectionSheet, LineSheet, NodeSheet, ServiceSheet, type SheetAction } from './NetworkSheets';
import { NetworkTree } from './NetworkTree';
import { ConnectionForm, NodeForm } from './PlaceForms';
import { AreaForm, HaltForm, LiftForm, StrategyForm, type AreaAddition } from './ServiceForms';
import { cardBehind, cardReference, useNetworkBook } from './use-network-book';

const views: readonly WorkspaceView<NetworkShow>[] = [
  { id: 'lines', label: '线路', icon: Waypoints, title: '一项服务下有哪几条线路，走不走得通' },
  { id: 'nodes', label: '网点', icon: Warehouse, title: '一个网点往哪些网点发货，要多久' },
  { id: 'areas', label: '服务区域', icon: MapPinned, title: '哪些邮编由哪个网点收、哪个网点派' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一版，一册一册翻' },
];
const taskWords: Record<NetworkTask, readonly [string, string]> = {
  blocked: ['条走不通', '网点、运输、时间或服务区域差一格，运单选不到它'],
  strategy: ['项服务没定怎么选线', '几条线路都走得通时，系统不知道挑哪条'],
  cost: ['条算不出成本', '没挂成本价或那张价卡用不了，不参加比价'],
  halt: ['条停运中', '经过的网点或运输停着'],
  stale: ['条要换新价', '价卡已经让位、或定好了哪天让位给新的一版，线路上还挂着旧的'],
};
const searchWords: Record<NetworkShow, readonly [string, string]> = {
  lines: ['网点、国家、价卡或线路编码', '途经网点、派到的国家、服务、价卡、编码都能搜；空格隔开几个词，要同时满足'],
  nodes: ['网点名称或编码', '网点和从它出发的运输都能搜'],
  areas: ['国家、网点，或直接输邮编', '输一个邮编，列出收它的区域'],
  list: ['编码或名称', '在这本册里找'],
};
/** 右栏里正填的那一张；`back` 是办完回到哪一行。 */
type Compose = { key: number; back?: string } & (
  | { kind: 'node'; node?: NodeEntry }
  | { kind: 'connection'; connection?: ConnectionEntry; pair?: { from?: string; to?: string } }
  | { kind: 'line'; line?: LineEntry; copy?: LineEntry; scope?: string; renewed?: Renewal; at?: string }
  | { kind: 'area'; area?: AreaEntry; add?: AreaAddition }
  | { kind: 'halt'; target: HaltTarget; what: string }
  | { kind: 'lift'; halt: Halt; what: string }
  | { kind: 'strategy'; rule?: Held; scope: string }
);
type Errand = Compose extends infer Each ? (Each extends Compose ? Omit<Each, 'key'> : never) : never;
const showOfKey = (key: string): NetworkShow => (/^(node|connection):/.test(key) ? 'nodes' : key.startsWith('area:') ? 'areas' : 'lines');
const lineKeyOf = (line: LineEntry) => `line:${line.scopes[0]}/${line.code}`;

/**
 * 网络与网点：货从哪个网点到哪个网点、走哪条线路、派到哪一片，走不走得通、差在哪一格。差的那一格点一下就补，登过的不覆盖，
 * 改就是接着登一版。
 */
export function NetworkCatalogPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const mayWrite = useMayWriteRegistry();
  const directory = useCommercialNameDirectory();
  useRefdataNames();
  const data = useNetworkBook();
  const { book } = data;
  const tell = (title: string, message = '') => addToast({ type: 'info', title, message });

  const [show, setShow] = useTabViewState<NetworkShow>('network.show', 'lines');
  const [family, setFamily] = useTabViewState<NetworkCatalogFamily>('NetworkCatalogTable.familyId', 'line');
  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState<NetworkTask | ''>('network.task', '', false);
  const [ended, setEnded] = useTabViewState('network.ended', false);
  const [turned, setTurned] = useTabViewState<ReadonlySet<string>>('network.turned', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('network.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('network.selected', null);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => {
    setCompose(null);
    setJson(false);
  });
  const serial = useRef(0);

  // ── 名称与候选 ──
  const products = useMemo<ServiceChoice[]>(() => {
    const found = new Map<string, string>();
    for (const p of data.products ?? []) if (p.form === networkService && !found.has(p.objectId)) found.set(p.objectId, p.displayName ? `${p.displayName}（${p.objectId}）` : p.objectId);
    return [...found].map(([value, label]) => ({ value, label }));
  }, [data.products]);
  const scopeName = useCallback((scope: string) => (scope === networkService ? '全部网络产品' : (directory.serviceProducts.get(scope) ?? scope)), [directory.serviceProducts]);
  const costs = useMemo<CostChoice[]>(() => {
    const at = new Date();
    const cards = (data.cards ?? [])
      .filter((c) => c.direction === 'BUY' && ['IN_FORCE', 'NOT_YET'].includes(priceCardStatus(c, at)))
      .map((c) => {
        const from = [...(data.suppliers.get(c.planId) ?? [])].map((id) => directory.parties.get(id) ?? id);
        return { value: costOf({ kind: 'SUPPLIER_BUY_PLAN', reference: cardReference(c) }), label: [`${c.planId} ${c.planVersion}`, from.join('、'), directory.scopes.get(c.scope) ?? c.scope, Date.parse(c.effectiveFrom) > at.getTime() ? `${dayText(c.effectiveFrom)} 起用` : ''].filter(Boolean).join(' · '), from: c.effectiveFrom };
      });
    const own = (data.policies ?? [])
      .filter((p) => p.direction === 'INTERNAL' && p.status !== 'DRAFT' && !(p.effectiveEndsAt && Date.parse(p.effectiveEndsAt) <= at.getTime()))
      .map((p) => ({ value: costOf({ kind: 'INTERNAL_POLICY', reference: `${p.objectId}/${p.version}` }), label: `${p.objectId} ${p.version} · 内部价格 · ${p.planRef.replace('@', ' ')}`, from: p.effectiveStartsAt }));
    return [...cards, ...own];
  }, [data.cards, data.policies, data.suppliers, directory.parties, directory.scopes]);
  const cardOf = (cost: string) => cardBehind(cost.slice(0, cost.indexOf('|')), cost.slice(cost.indexOf('|') + 1), data.policies);

  // ── 左边 ──
  const rows = useMemo(() => (book ? networkRows(book, show, { phrase, task: show === 'lines' ? task : '', ended }, { scope: scopeName }, turned) : []), [book, show, phrase, task, ended, scopeName, turned]);
  const row = rows.find((r) => r.key === current);
  const lineKeys = useMemo(() => (show === 'lines' && book ? book.services.flatMap((s) => s.lines.map((l) => `line:${s.scope}/${l.code}`)) : []), [show, book]);
  const folds = rows.filter((r) => r.open !== undefined);
  const unfolded = folds.some((r) => r.open);
  const foldAll = (fold: boolean) => {
    setTurned(new Set(fold ? rows.filter((r) => r.level === 0 && r.open !== undefined).map((r) => r.key) : lineKeys));
    if (fold) setCurrent(rows[0]?.key ?? null);
  };
  const open = (key: string | null) => leave(() => setSelected(key));
  const changeShow = (next: NetworkShow) =>
    leave(() => {
      setShow(next);
      setTask('');
      setCurrent(null);
      setSelected(null);
    });
  /** 刚登好的那一行、别处点过来的那一行：收着、筛掉了也要看得见。 */
  const reveal = (key: string) => {
    if (show === 'list') return setSelected(null);
    if (showOfKey(key) === show) {
      setTask('');
      if (phrase) setPhrase('');
      const closed = key.startsWith('line:') ? 'service:' + key.slice(5, key.lastIndexOf('/')) : key.startsWith('connection:') ? 'node:' + (book?.connections.get(key.slice(11))?.from ?? '') : key.startsWith('area:') ? 'country:' + (book?.areas.get(key.slice(5))?.country ?? '') : '';
      setTurned((before) => new Set([...before].filter((k) => k !== closed)));
      setCurrent(key);
    }
    setSelected(key);
  };

  // ── 登 ──
  const start = (next: Errand) => leave(() => setCompose({ ...next, key: (serial.current += 1) } as Compose));
  /** 登好以后，等册子重读到了再落到那一行上。 */
  const [landing, setLanding] = useState<string | null>(null);
  const reading = useRef(false);
  useEffect(() => {
    if (!landing) return;
    if (data.refreshing) reading.current = true;
    else if (reading.current) {
      reading.current = false;
      setLanding(null);
      reveal(landing);
    }
  }, [landing, data.refreshing]);
  const done = (key: string, said: string) => {
    const back = compose?.back;
    settle();
    addToast({ type: 'success', title: said });
    reading.current = false;
    setLanding(back ?? key);
    data.refresh();
  };
  const nodes = book ? [...book.nodes.values()].filter((n) => n.now || n.next) : [];
  /** 眼前这一种看法、这一本册登新的开哪张；停运要从那个网点、那段运输上停，作业时间随网点和运输写，没有单独的一张。 */
  const newest = show === 'list' ? ({ node: 'node', connection: 'connection', line: 'line', 'service-area': 'area', 'route-strategy': 'strategy' } as const)[family as string] : ({ lines: 'line', nodes: 'node', areas: 'area' } as const)[show];
  const newWord = newest && { node: '登网点', connection: '登运输', line: '登线路', area: '登服务区域', strategy: '定选线规则' }[newest];
  const setRule = () => {
    const bare = book?.services.find((s) => !s.rules.length && !s.coming);
    const first = book?.services[0];
    start(bare || !first ? { kind: 'strategy', scope: bare?.scope ?? networkService } : { kind: 'strategy', scope: first.scope, rule: first.rules[0] ?? first.coming });
  };
  const create = () => {
    if (!book || !newest) return;
    if (newest === 'strategy') return setRule();
    if (newest === 'node') return start({ kind: 'node' });
    if (!nodes.length) return (tell('先登网点', '线路、运输和服务区域都要指到网点上'), start({ kind: 'node' }));
    if (newest === 'line') return start({ kind: 'line', scope: row && 'service' in row ? row.service.scope : undefined });
    start({ kind: newest });
  };
  const nameOfTarget = ({ kind, code }: HaltTarget) => {
    if (!book) return code;
    if (kind === 'NODE') return `「${nodeName(book, code)}」`;
    const connection = kind === 'CONNECTION' ? book.connections.get(code) : undefined;
    if (connection) return `「${nodeName(book, connection.from)} → ${nodeName(book, connection.to)}」`;
    const line = book.lines.get(code);
    return line ? `线路「${lineTitle(book, line)}」` : code;
  };
  const stopIt = (target: HaltTarget, back: string) => start({ kind: 'halt', target, what: nameOfTarget(target), back });
  const lift = (halt: Halt, back?: string) => start({ kind: 'lift', halt, what: nameOfTarget({ kind: halt.record.targetKind as HaltTarget['kind'], code: halt.record.targetCode ?? '' }), back });
  /** 挂着的旧价卡各自换成让位给的那一版；`ahead` 是定好了哪天让位、还没到那天的也换，新的线路版本就从新价起用那天接上。 */
  const renewedOf = (line: LineEntry, ahead: boolean): Renewal => {
    const cards = new Map((data.cards ?? []).map((c) => [cardReference(c), c]));
    const swaps = (line.versions[0].costBases ?? []).flatMap((c) => {
      const card = c.kind === 'SUPPLIER_BUY_PLAN' ? cards.get(c.reference) : undefined;
      const next = card?.successorVersion ? cards.get(`${card.planId}/${card.successorVersion}`) : undefined;
      if (!card || !next) return [];
      // 让位那天和新价起用那天不一定是同一天：两样都到了才换，早换一刻这条线路就断一刻。
      const from = [card.selectionEndsAt ?? '', next.effectiveFrom].filter((at) => Date.parse(at) > data.now).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? '';
      return from && !ahead ? [] : [{ old: costOf(c), next: costOf({ ...c, reference: cardReference(next) }), from }];
    });
    // 几段让位的日子不同：先换最早的那几段，其余到时再换。
    const first = swaps.map((s) => s.from).sort((a, b) => (Date.parse(a) || 0) - (Date.parse(b) || 0))[0] ?? '';
    return { costs: new Map(swaps.filter((s) => s.from === first).map((s) => [s.old, s.next])), from: first };
  };
  const editLine = (line: LineEntry, more: { renewed?: Renewal; at?: string } = {}) => start({ kind: 'line', line, ...more });
  const copyLine = (line: LineEntry) => start({ kind: 'line', copy: line, renewed: renewedOf(line, false) });
  const fixOf = (line: LineEntry, back: string) => (problem: Problem): { label: string; run: () => void } | null => {
    if (!mayWrite || !book || !problem.fix) return null;
    const { fix, kind } = problem;
    switch (fix.form) {
      case 'node': {
        const node = book.nodes.get(fix.code);
        return node ? { label: kind === 'broken' ? '重新起用' : '补时间', run: () => start({ kind: 'node', node, back }) } : { label: '改线路', run: () => editLine(line) };
      }
      case 'connection': {
        const connection = book.connections.get(fix.code);
        return connection ? { label: '补时间', run: () => start({ kind: 'connection', connection, back }) } : { label: '改线路', run: () => editLine(line) };
      }
      case 'area':
        return { label: '补区域', run: () => start({ kind: 'area', add: { role: fix.role === 'origin' ? 'origins' : 'destinations', node: fix.node }, back }) };
      case 'resume': {
        const halt = book.halts.find((h) => h.code === fix.halt);
        return halt ? { label: halt.state === 'coming' ? '不停了' : '恢复', run: () => lift(halt, back) } : null;
      }
      case 'strategy':
        return { label: '定规则', run: () => start({ kind: 'strategy', scope: fix.scope, back }) };
      default:
        if (kind === 'dragged') {
          const by = book.lines.get(fix.code);
          return by ? { label: '去看那条', run: () => leave(() => reveal(lineKeyOf(by))) } : null;
        }
        return { label: kind === 'stale' ? '换新版' : kind === 'cost' ? '挂成本价' : kind === 'zone' ? '写分区' : '改线路', run: () => editLine(line, { at: problem.at, ...(kind === 'stale' ? { renewed: renewedOf(line, true) } : {}) }) };
    }
  };

  const nextOf = (r: NetworkRow): NextStep | null => {
    if (!mayWrite || !book) return null;
    const toStep = (problem: Problem | undefined, line: LineEntry): NextStep | null => {
      const fix = problem && fixOf(line, r.key)(problem);
      return fix && problem ? { label: fix.label, title: problem.say, run: () => (setCurrent(r.key), fix.run()) } : null;
    };
    switch (r.kind) {
      case 'service': {
        const { scope, rules, follows, coming, lines } = r.service;
        if (rules.length === 1 && rules[0].now?.freezeRemainingSegments === undefined && !rules[0].next) return { label: '补一格', title: '没定还剩几段路时不再改道，包裹在途中每次复核都判不成', run: () => start({ kind: 'strategy', scope, rule: rules[0], back: r.key }) };
        if (rules.length || follows || coming || !lines.length) return null;
        return { label: '定规则', title: '几条线路都走得通时挑哪条', run: () => start({ kind: 'strategy', scope, back: r.key }) };
      }
      case 'line':
        // 定好了要停的不催人取消。
        return toStep(r.line.problems.find((p) => p.fix && !(p.kind === 'halt' && p.later)), r.line);
      case 'part':
        return toStep(problemAt(r.line, r.part), r.line);
      case 'node':
      case 'connection': {
        const own = r.kind === 'node' ? r.node : r.connection;
        const halt = own.halts.find((h) => h.state === 'on');
        if (halt) return { label: '恢复', title: `${halt.record.source}通知停的`, run: () => lift(halt, r.key) };
        if (own.calendar || (!own.now && !own.next)) return null;
        return { label: '补时间', title: r.kind === 'node' ? '写上货到了多久能发出，经过它的线路才排得出时间' : '写上路上多久，用它的线路才排得出时间', run: () => start(r.kind === 'node' ? { kind: 'node', node: r.node } : { kind: 'connection', connection: r.connection }) };
      }
      default:
        return null;
    }
  };

  // ── 拖：把一个网点放到另一个上，连一条运输 ──
  const scroll = useTabScroll('network.tree', book !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const drag = useDropDrag<string, string, { tone: 'go' | 'no'; text: string; run?: () => void }>({
    scrollRef: scroll.ref,
    sticky: { top: 32 },
    skip: 'button,a',
    placeOf: (x, y) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')?.dataset.place ?? null,
    keyOf: (place) => place ?? '',
    judge: (from, place) => {
      const to = book?.nodes.get(place.slice(5));
      if (!book || !to || to.code === from) return null;
      if (!to.now && !to.next) return { tone: 'no', text: `「${to.name}」已经不用了` };
      return { tone: 'go', text: `登一条到「${to.name}」的运输`, run: () => start({ kind: 'connection', pair: { from, to: to.code } }) };
    },
    onDrop: ({ run, text }) => (run ? run() : tell('连不了', text)),
  });
  const verdictAt = (key: string) => {
    if (!drag.view) return undefined;
    const verdict = drag.verdictAt(key);
    return verdict ? verdict.tone + (drag.view.over === key ? ' over' : '') : undefined;
  };

  // ── 从别的页带着看法过来 ──
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    const next = now ? networkShowOf(now) : null;
    if (!next) return;
    window.history.replaceState(window.history.state, '', networkPlainHash(now));
    if (next !== show) changeShow(next);
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);

  // ── 键盘与菜单 ──
  const toggle = (r: NetworkRow) => {
    setCurrent(r.key);
    if (r.open === undefined) return;
    setTurned((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const sheetKeyOf = (r: NetworkRow) => (r.kind === 'part' ? r.key.slice(0, r.key.lastIndexOf('/')) : r.kind === 'country' ? null : r.key);
  const pick = (r: NetworkRow) => {
    setCurrent(r.key);
    const key = sheetKeyOf(r);
    if (key) open(key);
    else toggle(r);
  };
  const newConnection = (from: string) => start({ kind: 'connection', pair: { from } });
  const openMenu = (r: NetworkRow, x: number, y: number) => {
    setCurrent(r.key);
    const see: SupplyMenuEntry = { icon: Eye, label: r.kind === 'country' ? (r.open ? '收起' : '展开') : '打开', hint: 'Enter', run: () => pick(r) };
    const step = nextOf(r);
    const next: SupplyMenuEntry[] = step ? [{ icon: Check, label: step.label, run: step.run }] : [];
    const own = ((): SupplyMenuEntry[] => {
      if (!mayWrite) return [];
      switch (r.kind) {
        case 'service':
          return [
            { icon: Plus, label: '登一条线路', hint: 'N', run: () => start({ kind: 'line', scope: r.service.scope }) },
            { icon: Scale, label: r.service.rules.length || r.service.coming ? '改选线规则' : '单独定选线规则', run: () => start({ kind: 'strategy', scope: r.service.scope, rule: r.service.rules[0] ?? r.service.coming }) },
          ];
        case 'line':
        case 'part':
          return [
            { icon: Pencil, label: '改线路', run: () => editLine(r.line) },
            { icon: Copy, label: '照这条另登一条', run: () => copyLine(r.line) },
            ...(r.line.standing === 'ended' || r.line.halts.some((h) => h.record.targetKind === 'LINE') ? [] : [{ icon: CircleSlash, label: '整条停运', run: () => stopIt({ kind: 'LINE', code: r.line.code }, lineKeyOf(r.line)) }]),
          ];
        case 'node':
          return [
            { icon: Pencil, label: '改网点', run: () => start({ kind: 'node', node: r.node }) },
            { icon: Route, label: '连一条运输', hint: '拖到另一个网点上', run: () => newConnection(r.node.code) },
            { icon: CircleSlash, label: '停运', run: () => stopIt({ kind: 'NODE', code: r.node.code }, r.key) },
          ];
        case 'connection':
          return [
            { icon: Pencil, label: '改路上多久', run: () => start({ kind: 'connection', connection: r.connection }) },
            { icon: Route, label: '登一条往回走的', run: () => start({ kind: 'connection', pair: { from: r.connection.to, to: r.connection.from } }) },
            { icon: CircleSlash, label: '停运', run: () => stopIt({ kind: 'CONNECTION', code: r.connection.code }, r.key) },
          ];
        case 'area':
          return [{ icon: Pencil, label: '改服务区域', run: () => start({ kind: 'area', area: r.area }) }];
        default:
          return [];
      }
    })();
    const code = r.kind === 'line' || r.kind === 'part' ? r.line.code : r.kind === 'node' ? r.node.code : r.kind === 'connection' ? r.connection.code : r.kind === 'area' ? r.area.code : '';
    setMenu({ x, y, label: '可以做的事', entries: [see, ...next, ...own, ...(code ? (['separator', { icon: Copy, label: '复制编码', run: () => copy('编码', code) }] as const) : [])] });
  };
  const moreMenu = (at: Element) => {
    const [x, y] = under(at);
    setMenu({
      x,
      y,
      label: '其他登法',
      entries: [
        { icon: Warehouse, label: '登网点', run: () => start({ kind: 'node' }) },
        { icon: Route, label: '登运输', run: () => (nodes.length > 1 ? start({ kind: 'connection' }) : tell('先登两个网点', '运输是从一个网点到另一个网点')) },
        { icon: Waypoints, label: '登线路', run: () => (nodes.length ? start({ kind: 'line' }) : tell('先登网点', '线路要排经过哪些网点')) },
        { icon: MapPinned, label: '登服务区域', run: () => (nodes.length ? start({ kind: 'area' }) : tell('先登网点', '服务区域要写由哪个网点收、派')) },
        { icon: Scale, label: '定选线规则', run: setRule },
        'separator',
        { icon: Braces, label: '逐册登记、贴 JSON', run: () => leave(() => setJson(true)) },
      ],
    });
  };
  const onKey = (event: KeyboardEvent) => {
    if (json || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking || drag.view) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key.toLowerCase() === 'n' && mayWrite && !compose) return run(create);
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (selected && show !== 'list') return run(() => (setSelected(null), focusStage()));
      return;
    }
    if (show === 'list' || !book) return;
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (target?.closest('button,a,input') && (event.key === ' ' || event.key === 'Enter')) return;
    if (event.shiftKey && event.key === 'ArrowRight') return run(() => foldAll(false));
    if (event.shiftKey && event.key === 'ArrowLeft') return run(() => foldAll(true));
    if (event.key === 'Enter') return row && run(() => pick(row));
    const step = treeStep(rows, current, event.key, Math.max(1, Math.floor((scroll.ref.current?.clientHeight ?? 440) / 46) - 2));
    if (!step) return;
    run(() => {
      if ('toggle' in step) return toggle(step.toggle);
      setCurrent(step.focus);
      focusStage();
      // 右栏开着时跟着光标换；正在填时不动它。
      const to = rows.find((r) => r.key === step.focus);
      const key = to && sheetKeyOf(to);
      if (selected && !compose && key) setSelected(key);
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

  // ── 右栏 ──
  const close = () => leave(focusStage);
  const formProps = book && { book, onDirty, onClose: close, onDone: done };
  const act = (actions: SheetAction[]) => (mayWrite ? actions : []);
  const sheet = (): ReactNode => {
    if (!book || !selected || show === 'list') return null;
    const [kind, id] = [selected.slice(0, selected.indexOf(':')), selected.slice(selected.indexOf(':') + 1)];
    const shared = { book, onOpen: (key: string) => open(key), onClose: () => (open(null), focusStage()) };
    const onLift = mayWrite ? (halt: Halt) => lift(halt, selected) : null;
    if (kind === 'line') {
      const line = book.lines.get(id.slice(id.lastIndexOf('/') + 1));
      if (!line) return null;
      return (
        <LineSheet
          {...{ line, scopeName, ...shared }}
          fixOf={fixOf(line, selected)}
          actions={act([
            ...(line.standing === 'ended' || line.halts.some((h) => h.record.targetKind === 'LINE') ? [] : [{ label: '整条停运', apart: true, run: () => stopIt({ kind: 'LINE', code: line.code }, selected) }]),
            { label: '照它另登一条', title: '网点和价卡都带过来，改改就能登', run: () => copyLine(line) },
            { label: '改线路', main: true, run: () => editLine(line) },
          ])}
        />
      );
    }
    if (kind === 'node') {
      const node = book.nodes.get(id);
      if (!node) return null;
      return (
        <NodeSheet
          {...{ node, onLift, ...shared }}
          actions={act([
            ...(node.halts.some((h) => h.state !== 'over') ? [] : [{ label: '停运', apart: true, run: () => stopIt({ kind: 'NODE', code: id }, selected) }]),
            { label: '连一条运输', run: () => newConnection(id) },
            { label: '改网点', main: true, run: () => start({ kind: 'node', node }) },
          ])}
        />
      );
    }
    if (kind === 'connection') {
      const connection = book.connections.get(id);
      if (!connection) return null;
      return (
        <ConnectionSheet
          {...{ connection, onLift, ...shared }}
          actions={act([
            ...(connection.halts.some((h) => h.state !== 'over') ? [] : [{ label: '停运', apart: true, run: () => stopIt({ kind: 'CONNECTION', code: id }, selected) }]),
            { label: '登一条往回走的', run: () => start({ kind: 'connection', pair: { from: connection.to, to: connection.from } }) },
            { label: '改路上多久', main: true, run: () => start({ kind: 'connection', connection }) },
          ])}
        />
      );
    }
    if (kind === 'area') {
      const area = book.areas.get(id);
      return area ? <AreaSheet {...{ area, ...shared }} actions={act([{ label: '改服务区域', main: true, run: () => start({ kind: 'area', area }) }])} /> : null;
    }
    const service = book.services.find((s) => s.scope === id);
    if (!service) return null;
    const rule = service.rules[0] ?? service.coming;
    return (
      <ServiceSheet
        {...{ service, scopeName, ...shared }}
        actions={act([
          { label: '登一条线路', run: () => start({ kind: 'line', scope: id }) },
          { label: rule ? '改选线规则' : service.follows ? '单独定一份' : '定选线规则', main: true, run: () => start({ kind: 'strategy', scope: id, rule }) },
        ])}
      />
    );
  };
  const form = (): ReactNode => {
    if (!compose || !formProps) return null;
    switch (compose.kind) {
      case 'node':
        return <NodeForm {...formProps} node={compose.node} />;
      case 'connection':
        return <ConnectionForm {...formProps} connection={compose.connection} pair={compose.pair} />;
      case 'line':
        return <LineForm {...formProps} line={compose.line} copy={compose.copy} scope={compose.scope} renewed={compose.renewed} at={compose.at} {...{ costs, cardOf, products, scopeName }} />;
      case 'area':
        return <AreaForm {...formProps} area={compose.area} add={compose.add} onInstead={(area) => start({ kind: 'area', area, add: compose.add, back: compose.back })} />;
      case 'halt':
        return <HaltForm {...formProps} target={compose.target} what={compose.what} back={compose.back ?? ''} />;
      case 'lift':
        return <LiftForm {...formProps} halt={compose.halt} what={compose.what} back={compose.back ?? ''} />;
      case 'strategy':
        return <StrategyForm {...formProps} rule={compose.rule} scope={compose.scope} {...{ products, scopeName }} />;
    }
  };
  const inner = compose ? form() : sheet();
  const side = inner ? (
    <div key={compose ? `form ${compose.key}` : selected} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;
  const pane = useSidePane('network.split.layout', { open: !!side, min: 440 });

  // ── 列表里的一行改起来开哪张 ──
  const editOf = (family: NetworkCatalogFamily, r: NetworkVersionRecord) => {
    if (!mayWrite || !book) return undefined;
    const code = r.code ?? r.targetCode ?? '';
    const node = family === 'node' || r.targetKind === 'NODE' ? book.nodes.get(code) : undefined;
    const connection = family === 'connection' || r.targetKind === 'CONNECTION' ? book.connections.get(code) : undefined;
    const line = family === 'line' ? book.lines.get(code) : undefined;
    const area = family === 'service-area' ? book.areas.get(code) : undefined;
    const rule = family === 'route-strategy' ? book.rules.get(code) : undefined;
    const halt = family === 'availability-adjustment' ? book.halts.find((h) => h.code === code && h.state !== 'over') : undefined;
    if (family === 'availability-adjustment') return halt && { label: halt.state === 'coming' ? '不停了' : '恢复', run: () => lift(halt) };
    if (node) return { label: '改网点', run: () => start({ kind: 'node', node }) };
    if (connection) return { label: '改路上多久', run: () => start({ kind: 'connection', connection }) };
    if (line) return { label: '改线路', run: () => editLine(line) };
    if (area) return { label: '改服务区域', run: () => start({ kind: 'area', area }) };
    if (rule) return { label: '改选线规则', run: () => start({ kind: 'strategy', rule, scope: rule.versions[0].applicableScopes?.[0] ?? networkService }) };
    return undefined;
  };

  // ── 摆出来 ──
  const info = moduleInfoById['network-catalog'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, data.refresh, { module: info, endpoint: 'GET /network-catalog', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked ? stateOf(data.blocked) : null;
  const failed = data.failed ? stateOf(data.failed) : null;
  const tasks = book
    ? networkTasks.flatMap((t) => {
        const n = taskCount(book, t);
        return n ? [{ task: t, text: `${n} ${taskWords[t][0]}`, why: taskWords[t][1] }] : [];
      })
    : [];
  const head = (
    <WorkspaceHead
      title="网络与网点"
      hint="货从哪个网点到哪个网点、走哪条线路、派到哪一片；走不通的说清差哪一格"
      {...{ views }}
      view={show}
      onView={changeShow}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索网络',
        title: searchWords[show][1],
        placeholder: searchWords[show][0],
        onChange: setPhrase,
        onQuit: show === 'list' ? undefined : focusStage,
        onDown:
          show !== 'list' && rows.length
            ? () => {
                setCurrent((rows.find((r) => r.level === 1) ?? rows[0]).key);
                focusStage();
              }
            : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: data.refresh, busy: data.refreshing, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
    >
      {mayWrite && book ? (
        <>
          {newWord ? (
            <Button variant="default" className={primaryActionClass} title={`${newWord}（N）`} onClick={create}>
              <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
              {newWord}
            </Button>
          ) : null}
          <Button variant="outline" size="icon" aria-label="其他登法" title="登运输、定选线规则、逐册登记" onClick={(e) => moreMenu(e.currentTarget)}>
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </>
      ) : null}
    </WorkspaceHead>
  );
  const note =
    data.stale || (data.unread.length && show === 'lines') ? (
      <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
        <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
        {data.stale ? '没能刷新，显示的是上一次读到的内容' : `${data.unread.join('、')}没有读到，成本算不算得出说不准`}
      </span>
    ) : null;
  /** 有一条接不上，同一项服务的运单就都定不出路线：不管在哪种看法都摆在最上面，两条出路都给。 */
  const jams = book ? [...book.lines.values()].filter((line) => line.jams) : [];
  const alarm = jams.length ? (
    <ul role="alert" className="shrink-0 space-y-1 border-b border-[color:var(--ds-status-danger-border)] bg-[color:var(--ds-status-danger-bg-subtle)] px-6 py-2 type-body text-idpxyz-text">
      {jams.map((line) => (
        <li key={line.code} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <CircleAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-danger-fg)]" />
          <span className="min-w-0">
            {line.scopes.map(scopeName).join('、')}的运单现在都定不出路线：线路「{book ? lineTitle(book, line) : line.code}」{line.problems.find((p) => p.kind === 'broken' && !p.later)?.say}。{mayWrite ? '先把它整条停运，别的线路就能接着走。' : '请有登记权限的同事把它停运或改好。'}
          </span>
          {mayWrite ? (
            <span className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => stopIt({ kind: 'LINE', code: line.code }, lineKeyOf(line))}>
                整条停运
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => editLine(line)}>
                改线路
              </Button>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  ) : null;
  const blank = book && (show === 'lines' ? !book.lines.size && !book.services.length : show === 'nodes' ? !book.nodes.size : !book.areas.size);
  const guide = book ? (
    <Guide
      steps={[
        { label: '登网点', why: '收货、分拣、转运、派送的地方', done: nodes.length ? `${nodes.length} 个` : '', run: () => start({ kind: 'node' }) },
        { label: '排线路', why: '依次经过哪些网点；网点之间路上多久一起登', done: book.lines.size ? `${book.lines.size} 条` : '', run: () => start({ kind: 'line' }) },
        { label: '划服务区域', why: '哪些邮编由哪个网点收、哪个网点派', done: book.areas.size ? `${book.areas.size} 个` : '', run: () => start({ kind: 'area' }) },
        { label: '定选线规则', why: '几条线路都走得通时挑哪条', done: book.rules.size ? '定了' : '', run: () => start({ kind: 'strategy', scope: networkService }) },
      ]}
      mayWrite={mayWrite}
    />
  ) : null;
  const body =
    show === 'list' ? (
      <NetworkRegister
        {...{ family }}
        onFamily={setFamily}
        search={phrase}
        onSearch={setPhrase}
        aside={!!side}
        frame={(parts: WorkbenchHeadParts, filters?: ReactNode) => (
          <>
            {head}
            {alarm}
            <ListBar parts={parts} input={searchRef}>
              {filters}
            </ListBar>
          </>
        )}
        editOf={editOf}
      />
    ) : !book ? (
      <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
    ) : blank ? (
      guide
    ) : !rows.length ? (
      <NoResults
        message={phrase ? `没有匹配的${{ lines: '线路', nodes: '网点', areas: '服务区域' }[show]}` : task ? '这一类已经办完了' : '现在用着的一个也没有'}
        search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
        onClear={() => {
          setPhrase('');
          setTask('');
          if (!phrase && !task) setEnded(true);
        }}
      />
    ) : (
      <NetworkTree
        {...{ book, show, rows, current, scopeName, nextOf, verdictAt, stageRef, scroll }}
        selected={compose ? null : selected}
        heading={{ lines: '服务和线路', nodes: '网点和发往', areas: '国家和区域' }[show]}
        lift={mayWrite ? (code) => ({ start: (e) => drag.start(e, code, nodeName(book, code)), held: drag.view?.source === code }) : null}
        width={pane.listWidth}
        onPick={pick}
        onToggle={toggle}
        onMenu={openMenu}
      />
    );
  return (
    <>
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (json ? 'hidden' : 'flex')}>
        {show === 'list' ? null : (
          <>
            {head}
            {book && !blank ? (
              <TaskBar
                tasks={show === 'lines' ? tasks : []}
                {...{ task }}
                onTask={setTask}
                ended={{ on: ended, count: endedCount(book, show), title: '把到期、不用了的也列出来', onChange: setEnded }}
                fold={folds.length ? { unfolded, titles: ['只留最上面一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}
              >
                {note}
              </TaskBar>
            ) : null}
            {alarm}
          </>
        )}
        <WorkspaceBody pane={pane} label={compose ? '登记' : '详情'} refreshing={data.refreshing && !!book} side={side}>
          {body}
        </WorkspaceBody>
      </div>
      {json ? <NetworkJsonPanel onDirty={onDirty} onClose={() => leave(() => (setJson(false), data.refresh()))} /> : null}
      <DragCard drag={drag} hint="放到另一个网点上，连一条运输" />
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键和拖动">
          <div className="space-y-5">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键和拖动
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['上下移动', '↑ ↓'],
                ['展开、收起', '→ ←'],
                ['打开', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
            {mayWrite ? (
              <>
                <KeyTable title="登" lines={[['登新的', 'N']]} />
                <p className="type-body text-idpxyz-text">在「网点」里把一个网点拖到另一个上，就登一条运输。登线路时，拖着换各站的先后。</p>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}

/** 还空着的时候照这四步来：前一步没有，后一步填不成。 */
function Guide({ steps, mayWrite }: { steps: readonly { label: string; why: string; done: string; run: () => void }[]; mayWrite: boolean }) {
  const now = steps.findIndex((s) => !s.done);
  return (
    <div className="mx-auto w-full max-w-lg px-6 py-12">
      <h2 className="type-title font-semibold text-idpxyz-textBright">{steps.some((s) => s.done) ? '网络还没登齐' : '还没有登网络'}</h2>
      <p className="mb-6 mt-1 type-body text-idpxyz-text">{mayWrite ? '照下面的次序登，登齐了运单才能自动定路线。' : '请有登记权限的同事登好网点、线路和服务区域，运单才能自动定路线。'}</p>
      <ol className="space-y-4">
        {steps.map((step, i) => (
          <li key={step.label} className="flex items-start gap-3">
            {step.done ? <Check aria-hidden className="mt-1 h-4 w-4 shrink-0 text-[color:var(--ds-status-success-fg)]" /> : <Circle aria-hidden className={'mt-1 h-4 w-4 shrink-0 ' + (i === now ? 'text-idpxyz-accent' : 'text-idpxyz-breadcrumb')} />}
            <span className="min-w-0 flex-1">
              <span className="type-value text-idpxyz-textBright">{step.label}</span>
              {step.done ? <span className="ml-2 type-body text-idpxyz-breadcrumb">{step.done}</span> : null}
              <span className="block type-body text-idpxyz-breadcrumb">{step.why}</span>
            </span>
            {mayWrite && (i <= now || step.done || i === steps.length - 1) ? (
              <Button type="button" size="sm" variant={i === now ? 'default' : 'outline'} className={i === now ? primaryActionClass : ''} onClick={step.run}>
                {step.done ? '再登' : '去登'}
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
