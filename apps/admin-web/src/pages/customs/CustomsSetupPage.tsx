import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Anchor, Ban, Braces, Check, CircleHelp, Copy, Eye, FileCheck2, Globe2, Inbox, List, MoreHorizontal, Package, Pencil, Plus, Warehouse } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import type { WorkbenchHeadParts } from '../../templates';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { treeStep } from '../party/party-network';
import { DragCard, keysTaken, KeyTable, under, useCopy } from '../party/party-workspace-parts';
import { useLoaded } from '../party/PublicationFormFields';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { useDropDrag } from '../party/use-drop-drag';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { listCountryGroups, listUnits } from '../reference-data/api';
import { countryLabel } from '../refdata-names';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { batchAt, type Direction, type GuardedStep, type JurisdictionEntry, type NodeEntry, type PathEntry, type PortEntry, type Problem, type ProcedureEntry, type SideEntry } from './customs-book';
import { customsPlainHash, customsShowOf } from './customs-setup-address';
import { customsRows, customsTasks, homelessNodes, problemAt, rowKey, rowParts, taskCount, type CustomsRow, type CustomsShow, type CustomsTask } from './customs-tree';
import { CaseForm, CoverageForm, PathForm, PortForm, ReadingForm, StepsForm, ZoneForm } from './CustomsForms';
import { CustomsJsonPanel } from './CustomsJsonPanel';
import { BookRegister, type BookRow } from './BookRegister';
import { customsBooks, type CustomsBookId } from './customs-books';
import { AreaSheet, NodeSheet, PortSheet, ProcedureSheet, SideSheet, type SheetAction } from './CustomsSheets';
import { CustomsTree } from './CustomsTree';
import { useCustomsBook } from './use-customs-book';

const views: readonly WorkspaceView<CustomsShow>[] = [
  { id: 'sides', label: '按国家', icon: Globe2, title: '每一国出口、进口过不过得了关，差哪一格' },
  { id: 'nodes', label: '网点', icon: Warehouse, title: '哪个网点归在哪一国' },
  { id: 'list', label: '列表', icon: List, title: '登过的每一条，一册一册翻' },
];
const taskWords: Record<CustomsTask, readonly [string, string]> = {
  blocked: ['处走不通', '有线路经过，却没有能走的口岸和申报路径，运单定不了路线'],
  short: ['处还差一格', '清关规则、放行、回执没定全，货走到那一步会停住'],
  zone: ['个网点没归到国家', '货到了那里认不出在哪国，清关单管不管得到说不准'],
};
const searchWords: Record<CustomsShow, readonly [string, string]> = {
  sides: ['国家、口岸、清关方式或批次', '国家、口岸、申报模式、清关方式、海关、批次都能搜；空格隔开几个词，要同时满足'],
  nodes: ['网点或国家', '网点名称、编码和国家都能搜'],
  list: ['编码或名称', '在这本册里找'],
};

/** 右栏里正填的那一张。 */
type Compose = { key: number } & (
  | { kind: 'port'; port?: PortEntry; code?: string; country?: string; direction?: Direction }
  | { kind: 'path'; path?: PathEntry; port?: string; direction?: Direction }
  | { kind: 'case'; country?: string; direction?: Direction }
  | { kind: 'steps'; procedure: ProcedureEntry; step?: GuardedStep; batch?: string | true; side: string }
  | { kind: 'reading'; area: JurisdictionEntry; side: string }
  | { kind: 'coverage'; area: JurisdictionEntry; side: string }
  | { kind: 'zone'; nodes: readonly string[]; country?: string }
);
type Errand = Compose extends infer Each ? (Each extends Compose ? Omit<Each, 'key'> : never) : never;

/**
 * 清关设置：每一国出口、进口各从哪个口岸过、怎么申报、要不要立清关单、货走到哪几步要等放行、海关回执怎么读，摆在一张表上；
 * 差的那一格点一下就补。
 */
export function CustomsSetupPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const mayWrite = useMayWriteRegistry();
  const names = useRefdataNames();
  const operators = useOperatorNames();
  const data = useCustomsBook();
  const { book } = data;
  const groupAnswer = useLoaded(listCountryGroups, { domain: 'refdata' });
  const unitAnswer = useLoaded(listUnits, { domain: 'refdata' });

  const [show, setShow] = useTabViewState<CustomsShow>('customs.show', 'sides');
  const [bookId, setBookId] = useTabViewState<CustomsBookId>('customs.register.book', 'ports');
  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState<CustomsTask | ''>('customs.task', '', false);
  const [turned, setTurned] = useTabViewState<ReadonlySet<string>>('customs.turned', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('customs.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('customs.selected', null);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [json, setJson] = useState(false);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => {
    setCompose(null);
    setJson(false);
  });
  const serial = useRef(0);

  // ── 候选 ──
  const countries = useMemo(() => [...names.countries.keys()].map((code) => ({ value: code, label: countryLabel(code, names) })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')), [names]);
  // 启用范围没读到时列全部，启用没启用由服务端答。
  const enabled = useMemo(() => (data.enabled ? countries.filter((c) => data.enabled!.includes(c.value)) : countries), [countries, data.enabled]);
  const groups = useMemo(() => (groupAnswer?.kind === 'outcome' ? groupAnswer.body.groups.map((g) => ({ value: g.code, label: `${g.nameZh}（${g.members.length} 国）`, members: g.members })) : []), [groupAnswer]);
  const units = useMemo(() => {
    const read = unitAnswer?.kind === 'outcome' ? unitAnswer.body.units.filter((u) => u.category === 'WEIGHT').map((u) => ({ value: u.code, label: u.nameZh })) : [];
    return read.length ? read : [{ value: 'KG', label: '千克' }];
  }, [unitAnswer]);

  // ── 左边 ──
  const rows = useMemo(() => (book ? customsRows(book, show, { phrase, task }, turned) : []), [book, show, phrase, task, turned]);
  const row = rows.find((r) => r.key === current);
  const batched = useMemo(() => (show === 'sides' && book ? book.sides.flatMap((s) => s.procedures.filter((p) => p.batches.length).map((p) => rowKey('procedure', s.key, p.key))) : []), [show, book]);
  const folds = rows.filter((r) => r.open !== undefined);
  const unfolded = folds.some((r) => r.open);
  const foldAll = (fold: boolean) => {
    setTurned(new Set(fold ? rows.filter((r) => r.level === 0 && r.open !== undefined).map((r) => r.key) : batched));
    if (fold) setCurrent(rows[0]?.key ?? null);
  };
  const open = (key: string | null) => leave(() => setSelected(key));
  const changeShow = (next: CustomsShow) =>
    leave(() => {
      setShow(next);
      setTask('');
      setCurrent(null);
      setSelected(null);
    });
  /** 刚登好的那一行、别处点过来的那一行：收着、筛掉了也要看得见。 */
  const reveal = (key: string) => {
    if (show === 'list') return setSelected(null);
    const { kind, side, id } = rowParts(key);
    if (kind !== 'node' && show === 'sides') {
      setTask('');
      if (phrase) setPhrase('');
      setTurned((before) => {
        const after = new Set(before);
        after.delete(rowKey('side', side));
        if (kind === 'batch') after.add(rowKey('procedure', side, id));
        return after;
      });
    }
    if (kind === 'node' && show === 'nodes') {
      setTask('');
      if (phrase) setPhrase('');
      setTurned((before) => new Set([...before].filter((k) => k !== rowKey('country', book?.nodes.find((n) => n.code === id)?.country ?? ''))));
    }
    setCurrent(key);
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
    settle();
    addToast({ type: 'success', title: said });
    reading.current = false;
    setLanding(key);
    data.refresh();
  };
  const sideAt = (r?: CustomsRow) => (r && 'side' in r ? r.side : undefined);
  const newest = show === 'nodes' ? 'zone' : show === 'list' ? ({ ports: 'port', paths: 'path', zones: 'zone', rules: 'case' } as const)[bookId as string] : 'port';
  const newWord = newest && { port: '登口岸', path: '登申报路径', zone: '网点归国', case: '定清关规则' }[newest];
  const create = () => {
    if (!book || !newest) return;
    const side = sideAt(row);
    const where = { country: side && !side.country.includes(' ') ? side.country : '', direction: side?.direction };
    if (newest === 'zone') return start({ kind: 'zone', nodes: row?.kind === 'node' ? [row.node.code] : homelessNodes(book).map((n) => n.code), country: row?.kind === 'country' ? row.country : '' });
    if (newest === 'path') return start({ kind: 'path' });
    start({ kind: newest, ...where });
  };
  const procedureOf = (key: string) => book?.procedures.get(key);
  const fixOf = (side: SideEntry) => (problem: Problem): { label: string; run: () => void } | null => {
    const { fix } = problem;
    if (!mayWrite || !book || !fix) return null;
    switch (fix.form) {
      case 'port': {
        const port = fix.port ? book.ports.get(fix.port) : undefined;
        if (port?.all.length) return { label: '写国家', run: () => start({ kind: 'port', port }) };
        return { label: '登口岸', run: () => start({ kind: 'port', code: fix.port, country: fix.country.includes(' ') ? '' : fix.country, direction: port?.paths.length ? undefined : fix.direction }) };
      }
      case 'path':
        return { label: '登路径', run: () => start({ kind: 'path', port: fix.port, direction: fix.direction }) };
      case 'case':
        return { label: '定规则', run: () => start({ kind: 'case', country: fix.country, direction: fix.direction }) };
      case 'step': {
        const procedure = procedureOf(fix.procedure);
        return procedure ? { label: '定放行', run: () => start({ kind: 'steps', procedure, step: fix.step, batch: fix.batch, side: side.key }) } : null;
      }
      case 'reading': {
        const area = book.jurisdictions.get(fix.jurisdiction);
        return area ? { label: '定读法', run: () => start({ kind: 'reading', area, side: side.key }) } : null;
      }
      case 'coverage': {
        const area = book.jurisdictions.get(fix.jurisdiction);
        return area ? { label: '写国家', run: () => start({ kind: 'coverage', area, side: side.key }) } : null;
      }
      default:
        return { label: '归国家', run: () => start({ kind: 'zone', nodes: fix.nodes }) };
    }
  };
  const nextOf = (r: CustomsRow): NextStep | null => {
    if (!mayWrite || !book) return null;
    const toStep = (side: SideEntry, problem?: Problem): NextStep | null => {
      const fix = problem && fixOf(side)(problem);
      return fix && problem ? { label: fix.label, title: problem.say, run: () => (setCurrent(r.key), fix.run()) } : null;
    };
    switch (r.kind) {
      case 'side':
        // 没有线路经过的，差了格子也不催。
        return r.side.used || !r.side.country ? toStep(r.side, r.side.problems[0]) : null;
      case 'port':
        return toStep(r.side, problemAt(r.side, 'port:' + r.port.code));
      case 'procedure':
        return toStep(r.side, problemAt(r.side, 'procedure:' + r.procedure.key));
      case 'batch':
        return toStep(r.side, problemAt(r.side, batchAt(r.procedure.key, r.batch.batch)));
      case 'reading':
        return toStep(r.side, problemAt(r.side, 'reading:' + r.area.code));
      case 'country':
        return r.country || !r.nodes.length ? null : { label: '归国家', title: '这几个网点一起归到一国', run: () => start({ kind: 'zone', nodes: r.nodes.map((n) => n.code) }) };
      case 'node':
        return r.node.country ? null : { label: '归国家', title: '写上它在哪一国', run: () => start({ kind: 'zone', nodes: [r.node.code] }) };
      default:
        return null;
    }
  };

  // ── 拖：把一个网点放到一个国家上，就归到那一国 ──
  const scroll = useTabScroll('customs.tree', book !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const countryOfPlace = (place: string) => {
    const { kind, side, id } = rowParts(place);
    return kind === 'country' ? side : (book?.nodes.find((n) => n.code === id)?.country ?? '');
  };
  const drag = useDropDrag<string, string, { tone: 'go' | 'no'; text: string; run?: () => void }>({
    scrollRef: scroll.ref,
    sticky: { top: 32 },
    skip: 'button,a',
    placeOf: (x, y) => {
      const place = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')?.dataset.place;
      return place ? rowKey('country', countryOfPlace(place)) : null;
    },
    keyOf: (place) => place ?? '',
    judge: (code, place) => {
      const node = book?.nodes.find((n) => n.code === code);
      const country = countryOfPlace(place);
      if (!node || !country || node.country === country) return null;
      return { tone: 'go', text: `归到${countryLabel(country)}`, run: () => start({ kind: 'zone', nodes: [code], country }) };
    },
    onDrop: ({ run }) => run?.(),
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
    const next = now ? customsShowOf(now) : null;
    if (!next) return;
    window.history.replaceState(window.history.state, '', customsPlainHash(now));
    if (next !== show) changeShow(next);
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);

  // ── 键盘与菜单 ──
  const toggle = (r: CustomsRow) => {
    setCurrent(r.key);
    if (r.open === undefined) return;
    setTurned((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const pick = (r: CustomsRow) => {
    setCurrent(r.key);
    if (r.kind === 'country') toggle(r);
    else open(r.key);
  };
  const openMenu = (r: CustomsRow, x: number, y: number) => {
    setCurrent(r.key);
    const see: SupplyMenuEntry = { icon: Eye, label: r.kind === 'country' ? (r.open ? '收起' : '展开') : '打开', hint: 'Enter', run: () => pick(r) };
    const step = nextOf(r);
    const next: SupplyMenuEntry[] = step ? [{ icon: Check, label: step.label, run: step.run }] : [];
    const own = ((): SupplyMenuEntry[] => {
      if (!mayWrite) return [];
      switch (r.kind) {
        case 'side': {
          const where = { country: r.side.country.includes(' ') ? '' : r.side.country, direction: r.side.direction };
          return [
            { icon: Anchor, label: '登一个口岸', hint: 'N', run: () => start({ kind: 'port', ...where }) },
            { icon: FileCheck2, label: '定一种清关方式', run: () => start({ kind: 'case', country: r.side.country, direction: r.side.direction }) },
          ];
        }
        case 'port':
          return [
            ...(r.port.all.length ? [{ icon: Pencil, label: '改口岸', run: () => start({ kind: 'port', port: r.port }) }] : []),
            ...(r.path ? [{ icon: Pencil, label: '改申报路径', run: () => start({ kind: 'path', path: r.path! }) }] : []),
            ...(r.port.all.length ? [{ icon: Plus, label: '再登一条申报路径', run: () => start({ kind: 'path', port: r.port.code, direction: r.side.direction }) }] : []),
          ];
        case 'procedure':
          return r.procedure.required ? [{ icon: Package, label: '给某一批另定', run: () => start({ kind: 'steps', procedure: r.procedure, batch: true, side: r.side.key }) }] : [];
        case 'reading':
          return [
            { icon: Inbox, label: '改回执读法', run: () => start({ kind: 'reading', area: r.area, side: r.side.key }) },
            { icon: Globe2, label: '改管哪些国家', run: () => start({ kind: 'coverage', area: r.area, side: r.side.key }) },
          ];
        case 'node':
          return [{ icon: Globe2, label: '换一个国家', hint: '拖到国家上', run: () => start({ kind: 'zone', nodes: [r.node.code] }) }];
        default:
          return [];
      }
    })();
    const code = r.kind === 'port' ? r.port.code : r.kind === 'procedure' ? r.procedure.procedure : r.kind === 'batch' ? r.batch.batch : r.kind === 'reading' ? r.area.code : r.kind === 'node' ? r.node.code : '';
    setMenu({ x, y, label: '可以做的事', entries: [see, ...next, ...own, ...(code ? (['separator', { icon: Copy, label: '复制编码', run: () => copy('编码', code) }] as const) : [])] });
  };
  const moreMenu = (at: Element) => {
    const [x, y] = under(at);
    setMenu({
      x,
      y,
      label: '其他登法',
      entries: [
        { icon: Anchor, label: '登口岸', run: () => start({ kind: 'port' }) },
        { icon: FileCheck2, label: '定清关规则', run: () => start({ kind: 'case' }) },
        { icon: Warehouse, label: '网点归国', run: () => start({ kind: 'zone', nodes: book ? homelessNodes(book).map((n) => n.code) : [] }) },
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
      if (selected && !compose && rowParts(step.focus).kind !== 'country') setSelected(step.focus);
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
  const act = (actions: SheetAction[]) => (mayWrite ? actions : []);
  const sheet = (): ReactNode => {
    if (!book || !selected || show === 'list') return null;
    const { kind, side: at, id, more } = rowParts(selected);
    const side = book.sides.find((s) => s.key === at);
    const onClose = () => (open(null), focusStage());
    if (kind === 'side')
      return side ? (
        <SideSheet
          {...{ side, onClose }}
          fixOf={fixOf(side)}
          onOpen={reveal}
          actions={act([
            { label: '定一种清关方式', run: () => start({ kind: 'case', country: side.country, direction: side.direction }) },
            { label: '登一个口岸', main: true, run: () => start({ kind: 'port', country: side.country.includes(' ') ? '' : side.country, direction: side.direction }) },
          ])}
        />
      ) : null;
    if (kind === 'port') {
      const port = book.ports.get(id);
      return port ? (
        <PortSheet
          {...{ port, onClose }}
          path={more}
          onEditPath={mayWrite ? (path) => start({ kind: 'path', path }) : null}
          actions={act(port.all.length ? [{ label: '再登一条申报路径', run: () => start({ kind: 'path', port: id, direction: side?.direction }) }, { label: '改口岸', main: true, run: () => start({ kind: 'port', port }) }] : [{ label: '登这个口岸', main: true, run: () => start({ kind: 'port', code: id, direction: port.paths.length ? undefined : side?.direction }) }])}
        />
      ) : null;
    }
    if (kind === 'procedure' || kind === 'batch') {
      const entry = procedureOf(id);
      if (!entry) return null;
      const batch = kind === 'batch' ? more : undefined;
      const missing = entry.steps.some((step) => step.due && step.state !== 'open' && step.state !== 'release');
      return (
        <ProcedureSheet
          {...{ entry, batch, onClose }}
          names={operators}
          area={book.jurisdictions.get(entry.jurisdiction)}
          payer={book.records.payers?.find((row) => row.procedure === entry.procedure)?.payerRequired}
          problems={side ? side.problems.filter((p) => p.at === (batch ? batchAt(id, batch) : 'procedure:' + id)) : []}
          fixOf={side ? fixOf(side) : () => null}
          actions={act(
            !entry.required
              ? []
              : [
                  ...(entry.loose ? [] : [{ label: batch ? '补这一批的' : '给某一批另定', run: () => start({ kind: 'steps', procedure: entry, batch: batch ?? true, side: at }) }]),
                  ...(missing && !batch ? [{ label: '定剩下的几步', main: true, run: () => start({ kind: 'steps', procedure: entry, side: at }) }] : []),
                ],
          )}
        />
      );
    }
    if (kind === 'reading') {
      const area = book.jurisdictions.get(id);
      return area ? (
        <AreaSheet
          {...{ area, onClose }}
          names={operators}
          actions={act([
            { label: '改管哪些国家', run: () => start({ kind: 'coverage', area, side: at }) },
            { label: '改回执读法', main: true, run: () => start({ kind: 'reading', area, side: at }) },
          ])}
        />
      ) : null;
    }
    const node: NodeEntry | undefined = book.nodes.find((n) => n.code === id);
    return node ? <NodeSheet {...{ node, onClose }} names={operators} actions={act([{ label: node.country ? '换一个国家' : '归到国家', main: true, run: () => start({ kind: 'zone', nodes: [id] }) }])} /> : null;
  };
  const form = (): ReactNode => {
    if (!compose || !book) return null;
    const shared = { book, enabled, countries, groups, units, onDirty, onClose: close, onDone: done };
    switch (compose.kind) {
      case 'port':
        return <PortForm {...shared} {...{ port: compose.port, code: compose.code, country: compose.country, direction: compose.direction }} />;
      case 'path':
        return <PathForm {...shared} {...{ path: compose.path, port: compose.port, direction: compose.direction }} />;
      case 'case':
        return <CaseForm {...shared} {...{ country: compose.country, direction: compose.direction }} />;
      case 'steps':
        return <StepsForm {...shared} {...{ procedure: compose.procedure, step: compose.step, batch: compose.batch, side: compose.side }} />;
      case 'reading':
        return <ReadingForm {...shared} area={compose.area} side={compose.side} />;
      case 'coverage':
        return <CoverageForm {...shared} area={compose.area} side={compose.side} />;
      case 'zone':
        return <ZoneForm {...shared} nodes={compose.nodes} country={compose.country} />;
    }
  };
  const inner = compose ? form() : sheet();
  const side = inner ? (
    <div key={compose ? `form ${compose.key}` : selected} className="flex min-h-0 flex-1 flex-col">
      {inner}
    </div>
  ) : null;
  const pane = useSidePane('customs.split.layout', { open: !!side, min: 440 });

  // ── 列表里的一条改起来开哪张；登了不能改的不给 ──
  const editOf = (id: CustomsBookId, { subject }: BookRow) => {
    if (!mayWrite || !book) return undefined;
    const port = id === 'ports' ? book.ports.get(subject) : undefined;
    const path = id === 'paths' ? [...book.ports.values()].flatMap((p) => p.paths).find((p) => p.code === subject) : undefined;
    const area = id === 'readings' || id === 'coverages' ? book.jurisdictions.get(subject) : undefined;
    if (port) return { label: '改口岸', run: () => start({ kind: 'port', port }) };
    if (path) return { label: '改申报路径', run: () => start({ kind: 'path', path }) };
    if (id === 'zones') return { label: '换一个国家', run: () => start({ kind: 'zone', nodes: [subject] }) };
    if (area) return { label: id === 'readings' ? '改回执读法' : '改管哪些国家', run: () => start({ kind: id === 'readings' ? 'reading' : 'coverage', area, side: '' }) };
    return undefined;
  };

  // ── 摆出来 ──
  const info = moduleInfoById['compliance-rules'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, data.refresh, { module: info, endpoint: 'GET /customs-ports-paths', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked ? stateOf(data.blocked) : null;
  const failed = data.failed ? stateOf(data.failed) : null;
  const tasks = book
    ? customsTasks.flatMap((t) => {
        const n = taskCount(book, t);
        return n ? [{ task: t, text: `${n} ${taskWords[t][0]}`, why: taskWords[t][1] }] : [];
      })
    : [];
  const toTask = (next: CustomsTask | '') => {
    const to = next === 'zone' ? 'nodes' : next ? 'sides' : show;
    if (to === show) return setTask(next);
    leave(() => {
      setShow(to);
      setTask(next);
      setCurrent(null);
      setSelected(null);
    });
  };
  const head = (
    <WorkspaceHead
      title="清关设置"
      hint="每一国出口、进口从哪个口岸过、怎么申报、哪几步要等放行；差哪一格直接补"
      {...{ views }}
      view={show}
      onView={changeShow}
      search={{
        ref: searchRef,
        value: phrase,
        label: '检索清关设置',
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
          <Button variant="outline" size="icon" aria-label="其他登法" title="定清关规则、网点归国、逐册登记" onClick={(e) => moreMenu(e.currentTarget)}>
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </>
      ) : null}
    </WorkspaceHead>
  );
  const note =
    data.stale || data.blind ? (
      <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
        <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
        {data.stale ? '没能刷新，显示的是上一次读到的内容' : '线路和网点没有读到，哪几国用得着说不准'}
      </span>
    ) : null;
  const blank = book && (show === 'sides' ? !book.sides.length : !book.nodes.length);
  const body =
    show === 'list' ? (
      // 换一本册整个重摆：上一本的答复形状不同，不能拿来画这一本的行。
      <BookRegister<CustomsBookId>
        key={bookId}
        books={customsBooks}
        title="清关设置"
        moduleId="compliance-rules"
        viewKey="customs-setup"
        whole={['coverages']}
        undated={['rules', 'gates', 'duty', 'weight', 'payers']}
        id={bookId}
        onBook={(next) => leave(() => setBookId(next))}
        search={phrase}
        onSearch={setPhrase}
        aside={!!side}
        frame={(parts: WorkbenchHeadParts, filters?: ReactNode) => (
          <>
            {head}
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
      show === 'sides' ? (
        <EmptyState
          title="还没有要过关的国家"
          description="在「网络与网点」里登了跨国的线路以后，要过关的国家自己列到这里。也可以先把口岸登上。"
          action={
            mayWrite ? (
              <Button variant="default" className={primaryActionClass} onClick={() => start({ kind: 'port' })}>
                登口岸
              </Button>
            ) : undefined
          }
        />
      ) : (
        <EmptyState title="还没有网点" description="先到「网络与网点」登网点，再回来写它们各在哪一国。" />
      )
    ) : !rows.length ? (
      <NoResults
        message={phrase ? '没有匹配的' : '这一类已经办完了'}
        search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
        onClear={() => {
          setPhrase('');
          setTask('');
        }}
      />
    ) : (
      <CustomsTree
        {...{ show, rows, current, nextOf, verdictAt, stageRef, scroll }}
        selected={compose ? null : selected}
        lift={mayWrite ? (code) => ({ start: (e) => drag.start(e, code, book.nodes.find((n) => n.code === code)?.name ?? code), held: drag.view?.source === code }) : null}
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
              <TaskBar {...{ tasks, task }} onTask={toTask} fold={folds.length ? { unfolded, titles: ['只留最上面一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}>
                {note}
              </TaskBar>
            ) : null}
          </>
        )}
        <WorkspaceBody pane={pane} label={compose ? '登记' : '详情'} refreshing={data.refreshing && !!book} side={side}>
          {body}
        </WorkspaceBody>
      </div>
      {json ? <CustomsJsonPanel onDirty={onDirty} onClose={() => leave(() => (setJson(false), data.refresh()))} /> : null}
      <DragCard drag={drag} hint="放到一个国家上，就归到那一国" />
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
                <p className="type-body text-idpxyz-text">在「网点」里把一个网点拖到国家上，它就归到那一国。</p>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}
