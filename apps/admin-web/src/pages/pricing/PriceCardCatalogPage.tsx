import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent } from 'react';
import { Ban, Braces, Calculator, CircleHelp, Copy, Download, Eye, FilePlus2, FileUp, FolderTree, List, MapPinned, MoreHorizontal, PencilLine, Plus, Send, SquareArrowOutUpRight } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationPanel, RegistrationRefreshScope } from '../../components/registration';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { cardChargeCodes } from '../../vocabulary/charge-code-catalogue';
import { moduleInfoById } from '../../navigation';
import { hashWithQueryValue } from '../../templates/address-query';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useAddressArrival } from '../../templates/use-own-address-change';
import type { WorkbenchHeadParts } from '../../templates';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { dayStart } from '../party/agreement-period';
import { treeStep } from '../party/party-network';
import { DragCard, keysTaken, KeyTable, linkClass, under, useCopy } from '../party/party-workspace-parts';
import { personOf } from '../party/pending-publications';
import { useCommercialNameDirectory } from '../party/RefLink';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { useDropDrag } from '../party/use-drop-drag';
import { useKept } from '../party/use-party-network';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { useApprovalEntry, useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { loaderKey } from '../../query/answers';
import { priceCardTemplateFileName, priceCardTemplateHref, readPriceCardWorkbook, registerPriceCard, registrationOutcomeLabels, type PriceCardDraftRow, type PriceCardRecord } from './api';
import { PriceCardEditorPanel, type PriceCardRevision } from './card-editor/PriceCardEditorPanel';
import { emptyState, type CardFormState } from './card-form/model';
import { NotRepresentable, workbookAsNewVersion } from './card-form/workbook-to-form';
import { problemNote } from './presentation';
import { estimateHash } from './estimate-address';
import { cardRef } from './quote-book';
import { taskOrder, type PlanGroup, type PlanLine, type PlanTask } from './price-book';
import { hashOfLook, priceLookOf, type PriceLook } from './price-card-address';
import { PriceCardDetailPanel } from './PriceCardDetailPanel';
import { PriceCardImportPanel } from './PriceCardImportPanel';
import { revisionPeriod } from './price-card-list';
import { PriceDraftPanel } from './PriceDraftPanel';
import { PriceMissingPanel } from './PriceMissingPanel';
import { PriceRegister } from './PriceRegister';
import { cardKey, draftRowKey, firstOf, goneCount, priceRows, shownSides, type PriceRow } from './price-rows';
import { missingWord, PriceTree } from './PriceTree';
import { pricingAnswersDomain } from './pricing-writes';
import { correctionDraftOf, emptyCatalogueDraft, listReferenceCatalogues, type CatalogueDraft } from './reference-catalogues';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';
import { usePriceBook } from './use-price-book';
import { ZoneTableForm, zoneKey, ZoneTableRegister, ZoneTableSheet } from './ZoneTables';

const views: readonly WorkspaceView<PriceLook>[] = [
  { id: 'tree', label: '层级', icon: FolderTree, title: '给客户的价按业务范围、供应商的价按供应商，看哪张在用、哪张还差一步' },
  { id: 'list', label: '列表', icon: List, title: '发布过的一版一行，能选列、翻页、存视图' },
  { id: 'zones', label: '分区与偏远表', icon: MapPinned, title: '承运商的邮编对照表：登记、复核、更正' },
];
const taskWords: Record<PlanTask, readonly [string, string]> = {
  approve: ['份等批准', '录入时检查通过了，等有审批权限的人核对'],
  publish: ['份待发布', '批准了，发布以后才按它算'],
  problem: ['份草稿要改', '导入时有几处没通过检查'],
  missing: ['张还没登', '协议或合同已经写了要用，价格表里还没有，走它们的单算不出价'],
  broken: ['张协议用不上', '登了，可是和协议写的对不上，成本算不出来'],
  yield: ['张旧版没让位', '新旧两版的日子有重叠，重叠的那几天算价时选不出一版'],
  ending: ['张要续', '三十天内到期，或者合同还要用、已经到期了，还没有新版接上'],
};
const go = (hash: string) => {
  window.location.hash = hash;
};
type Compose = ({ kind: 'import'; file?: File } | { kind: 'zone'; initial: CatalogueDraft; file?: File }) & { key: number };
interface Lifted {
  planId: string;
  planVersion: string;
}

/**
 * 价格表：给客户的价和供应商的价各分一层，合同和协议等着、还没登的也占一行。点开一张看它收哪些费；录入、导入、批准、发布、旧版让位
 * 都在这一页。录入那一张占整幅，填了一半回来看别的，再回去接着填。
 */
export function PriceCardCatalogPage() {
  return (
    <RegistrationRefreshScope>
      <PriceWorkspace />
    </RegistrationRefreshScope>
  );
}

function PriceWorkspace() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const names = useCommercialNameDirectory();
  const operators = useOperatorNames();
  const mayWrite = useMayWriteRegistry();
  const mayApprove = useApprovalEntry('/pricing-price-card-draft-approvals');
  const codes = useChargeCodeCatalogue();
  useRefdataNames();
  const data = usePriceBook();
  const { book } = data;
  const zones = useKept(listReferenceCatalogues, { key: loaderKey(pricingAnswersDomain, listReferenceCatalogues) });

  const [view, setView] = useTabViewState<PriceLook>('price-cards.view', () => priceLookOf(window.location.hash) ?? 'tree');
  const [phrase, setKeyword] = useAddressKeyword();
  const [task, setTask] = useTabViewState<PlanTask | ''>('price-cards.task', '', false);
  const [ended, setEnded] = useTabViewState('price-cards.ended', false);
  const [flipped, setFlipped] = useTabViewState<ReadonlySet<string>>('price-cards.flipped', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('price-cards.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('price-cards.selected', null);
  const [zone, setZone] = useTabViewState<string | null>('price-cards.zone', null);
  const [compose, setCompose] = useState<Compose | null>(null);
  /** 整幅的那一张：逐项录入、贴 JSON。录入那一张打开过就一直挂着，回来接着填。 */
  const [entry, setEntry] = useState<'' | 'editor' | 'json'>('');
  const [opening, setOpening] = useState<PriceCardRevision | null>(null);
  const [unfinished, setUnfinished] = useState(false);
  /** 点「旧版让位」过来的那一张：打开就是让位那一格。 */
  const [yielding, setYielding] = useState('');
  const [closureNote, setClosureNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const [dropping, setDropping] = useState(false);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => setCompose(null));
  const editor = useLeaveGuard(() => undefined);
  const serial = useRef(0);

  // ── 名字 ──
  const scopeName = useCallback((scope: string) => names.scopes.get(scope) ?? scope, [names]);
  const person = useCallback((reference: string) => personOf(reference, operators), [operators]);
  const groupName = useCallback(
    (group: PlanGroup) => (group.kind === 'idle' ? '没有协议用的' : group.kind === 'unclear' ? '导入时没通过检查' : group.ids.map((id) => (group.kind === 'scope' ? scopeName(id) : (names.parties.get(id) ?? id))).join('、')),
    [names, scopeName],
  );
  const said = useMemo(() => ({ group: groupName }), [groupName]);

  // ── 左边 ──
  const sides = useMemo(() => (book ? shownSides(book, { phrase, task, ended }, said) : []), [book, phrase, task, ended, said]);
  const rows = useMemo(() => priceRows(sides, flipped, ended), [sides, flipped, ended]);
  const row = rows.find((r) => r.key === current);
  const lineOf = (planId: string) => book?.lines.get('plan:' + planId);
  const cards = useMemo(() => new Map(data.cards.map((c) => [cardKey(c), c])), [data.cards]);
  const drafts = useMemo(() => new Map(data.drafts.map((d) => [draftRowKey(d), d])), [data.drafts]);
  const waiting = data.drafts.filter((d) => d.status === 'VALIDATED').sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
  const inUse = useMemo(() => (book && data.known.agreements ? new Set([...book.lines.values()].filter((l) => l.users.length).map((l) => l.planId)) : null), [book, data.known.agreements]);
  const folds = sides.flatMap((s) => ['side:' + s.side, ...s.groups.map((g) => g.key)]);
  const unfolded = folds.some((key) => !flipped.has(key));
  const foldAll = (fold: boolean) => {
    setFlipped(fold ? new Set(folds) : new Set(priceRows(sides, new Set(), ended).filter((r) => r.kind === 'plan' && r.open !== undefined).map((r) => r.key)));
    if (fold) setCurrent(folds[0] ?? null);
  };

  // ── 换地方 ──
  const show = (key: string | null, at = '') =>
    leave(() => {
      setClosureNote(null);
      setYielding(at);
      setSelected(key);
    });
  const changeView = (next: PriceLook) =>
    leave(() => {
      setView(next);
      const hash = window.location.hash;
      if (hash.startsWith('#/price-card-catalog')) window.history.replaceState(window.history.state, '', hashOfLook(hash, next));
      noteAddress();
    });
  const noteAddress = useAddressArrival(() => {
    const look = priceLookOf(window.location.hash);
    if (!look) return;
    const arrive = () => {
      setView(look);
      setEntry('');
    };
    if (look !== view || entry === 'json') leave(arrive);
    else arrive();
  });
  const setPhrase = (value: string) => {
    setKeyword(value);
    noteAddress();
  };
  const open = (line: PlanLine, key = firstOf(line)) => {
    setCurrent(line.key);
    show(key ?? line.key);
  };
  // 从协议、报价、合同带着编号过来，只对得上一张的直接打开；都不用了的也列出来，不说找不到。
  const landed = useRef('');
  useEffect(() => {
    if (!book || !phrase || landed.current === phrase || view !== 'tree' || data.refreshing) return;
    landed.current = phrase;
    const line = lineOf(phrase.trim());
    if (!line || compose) return;
    setTask('');
    if (line.state === 'gone') setEnded(true);
    open(line);
  }, [book, phrase, view, data.refreshing]);

  // ── 录入 ──
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });
  const fill = (start: Omit<PriceCardRevision, 'nonce'>) =>
    leave(() =>
      editor.leave(() => {
        setOpening({ ...start, nonce: (serial.current += 1) });
        setEntry('editor');
      }),
    );
  const today = () => {
    const zone = currentDisplayTimeZone();
    return dayStart(wallTimeOf(new Date(), zone).slice(0, 10), zone);
  };
  const blank = (line?: PlanLine): CardFormState => {
    const state = emptyState();
    if (!line) return state;
    // 协议等着它算成本，就从协议开始那天管起。
    const starts = line.users.map((u) => u.agreement.effectiveStartsAt).sort()[0] ?? today();
    return { ...state, basics: { ...state.basics, planId: line.planId, scope: line.scope, direction: line.side, purpose: line.side === 'BUY' ? 'SUPPLIER_COST' : 'CUSTOMER_CHARGE', periodStartsAt: starts } };
  };
  const renewed = (state: CardFormState, from: PriceCardRecord): CardFormState => {
    const { startsAt, endsAt } = revisionPeriod(from, new Date(), today());
    return { ...state, basics: { ...state.basics, periodStartsAt: startsAt, periodEndsAt: endsAt } };
  };
  /** 协议锁定着的那一版，册上还没有的。 */
  const pinOf = (line?: PlanLine) => line?.users.map((u) => u.pin).find((pin) => pin && !line.versions.some((v) => v.planVersion === pin));
  /** 没说录哪一张：有填了一半的就接着填，不另起一张。 */
  const create = (line?: PlanLine) => {
    if (!line && unfinished) return leave(() => setEntry('editor'));
    fill({ planId: line?.planId ?? '', fromVersion: '', version: pinOf(line), state: blank(line) });
  };
  const importing = (file?: File) => leave(() => setCompose({ kind: 'import', file, key: (serial.current += 1) }));
  /** 照一版带出来改：给了 `onto` 就是录另一张，编号、范围和方向换成那一张的。 */
  const copyFrom = async ({ planId, planVersion }: Lifted, { onto, again }: { onto?: PlanLine; again?: boolean } = {}) => {
    const turn = (serial.current += 1);
    const answer = await readPriceCardWorkbook(planId, planVersion);
    if (turn !== serial.current) return;
    const workbook = answer.kind === 'outcome' && answer.body.outcome === 'WORKBOOK' ? answer.body.workbook : undefined;
    if (!workbook) return tell('这一版带不出来', (answer.kind === 'outcome' && answer.body.conclusion) || '收费内容没有读到，刷新以后再试');
    try {
      const from = cards.get(cardKey({ planId, planVersion }));
      let state = workbookAsNewVersion(workbook);
      if (!onto && !again && from) state = renewed(state, from);
      if (onto) {
        const { planId: id, scope, direction, purpose, periodStartsAt } = blank(onto).basics;
        state.basics = { ...state.basics, planId: id, scope, direction, purpose, periodStartsAt, periodEndsAt: '', ...(direction === 'SELL' ? {} : { serviceProducts: [] }), ...(direction === from?.direction ? {} : { authId: '', authVersion: '' }) };
      }
      fill({ planId: state.basics.planId, fromVersion: onto ? '' : planVersion, version: onto ? pinOf(onto) : again ? planVersion : undefined, like: onto ? `${planId} ${planVersion}` : undefined, again, state });
    } catch (error) {
      if (!(error instanceof NotRepresentable)) throw error;
      tell('这张卡要在 Excel 里改', `页面表单填不了它的${error.message}。打开它下载电子表格，改好再导入`);
    }
  };
  const saved = (draft: PriceCardDraftRow) => {
    settle();
    setEntry('');
    setView('tree');
    setTask('');
    if (phrase) {
      landed.current = '';
      setPhrase('');
    }
    setCurrent('plan:' + draft.plan.id);
    setSelected(draftRowKey(draft));
    addToast({ type: draft.status === 'DRAFT' ? 'warning' : 'success', title: `${draft.plan.id} ${draft.plan.version} 存下了`, message: draft.status === 'DRAFT' ? '还有几处要改，改好再导入一次' : mayApprove ? '核对一遍就能批准' : '等有审批权限的同事批准' });
  };

  // ── 拖：把一张价卡放到还没登的那一行，照它录 ──
  const scroll = useTabScroll('price-cards.tree', book !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const missing = !!book && [...book.lines.values()].some((l) => l.state === 'missing');
  const drag = useDropDrag<Lifted, string, { tone: 'go' | 'no'; text: string; run?: () => void }>({
    scrollRef: scroll.ref,
    sticky: { top: 32 },
    skip: 'button,a',
    placeOf: (x, y) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')?.dataset.place ?? null,
    keyOf: (place) => place ?? '',
    judge: (source, place) => {
      const line = book?.lines.get(place);
      if (!line || line.planId === source.planId) return null;
      if (line.state !== 'missing') return { tone: 'no', text: '这张已经登过了，要改就改出新版' };
      return { tone: 'go', text: `照 ${source.planId} ${source.planVersion} 录${line.planId ? ` ${line.planId}` : '一张售价卡'}`, run: () => void copyFrom(source, { onto: line }) };
    },
    onDrop: ({ run, text }) => (run ? run() : tell('放不到这里', text)),
  });
  const liftOf = (r: PriceRow) => {
    const card = r.kind === 'card' ? r.card : r.kind === 'plan' ? r.line.record : undefined;
    return mayWrite && missing && card ? { start: (e: PointerEvent) => drag.start(e, card, `${card.planId} ${card.planVersion}`), held: drag.view?.source === card } : undefined;
  };

  // ── 每一行接下来办什么 ──
  const nextOf = (r: PriceRow): NextStep | null => {
    if (r.kind === 'side' || r.kind === 'group') return null;
    const { line } = r;
    const review = (d: PriceCardDraftRow): NextStep | null => {
      const run = () => {
        setCurrent(r.key);
        show(draftRowKey(d));
      };
      if (d.status === 'VALIDATED' && mayApprove) return { label: '核对', title: `看 ${d.plan.version} 收哪些费、和上一版差在哪，再批准`, run };
      if (d.status === 'APPROVED' && mayWrite) return { label: '发布', title: `${d.plan.version} 批准了，发布以后才按它算`, run };
      if (d.status === 'DRAFT' && mayWrite) return { label: '去改', title: '看哪几处没通过检查', run };
      return null;
    };
    const giveWay = (planVersion: string, to: string): NextStep => ({
      label: '旧版让位',
      title: `让 ${planVersion} 停下，由 ${to} 接着用`,
      run: () => {
        setCurrent(r.key);
        const key = cardKey({ planId: line.planId, planVersion });
        show(key, key);
      },
    });
    if (r.kind === 'draft') return review(r.draft);
    if (r.kind === 'card') return mayWrite && line.clash?.action && line.clash.row === r.card ? giveWay(r.card.planVersion, line.clash.successor.planVersion) : null;
    switch (line.state) {
      case 'missing':
        return mayWrite ? { label: '录入', title: '带着编号和范围开始填', run: () => create(line) } : null;
      case 'approve':
        return review(line.drafts.find((d) => d.status === 'VALIDATED')!);
      case 'publish':
        return review(line.drafts.find((d) => d.status === 'APPROVED')!);
      case 'problem':
        return review(line.drafts[0]);
      case 'yield':
        if (!mayWrite) return null;
        return line.clash!.action
          ? giveWay(line.clash!.row.planVersion, line.clash!.successor.planVersion)
          : { label: '改出新版', title: `照 ${line.clash!.successor.planVersion} 带出来，把到期日往后放`, run: () => void copyFrom(line.clash!.successor) };
      case 'broken': {
        const { agreement } = line.users.find((u) => u.trouble)!;
        return { label: '看协议', title: '到供应商与采购看这份协议写的编号、版本和范围', run: () => leave(() => go(hashWithQueryValue('#/supplier-workspace', 'q', agreement.objectId))) };
      }
      case 'ending':
        return mayWrite ? { label: '改出新版', title: '照现在这一版带出来，改好日期和价格', run: () => void copyFrom(line.record!) } : null;
      default:
        return null;
    }
  };
  const toggle = (r: PriceRow) => {
    setCurrent(r.key);
    setFlipped((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const pick = (r: PriceRow) => {
    if (r.kind === 'side' || r.kind === 'group') return toggle(r);
    if (r.kind === 'plan') return open(r.line);
    setCurrent(r.key);
    show(r.key);
  };
  const openMenu = (r: PriceRow, x: number, y: number) => {
    setCurrent(r.key);
    if (r.kind === 'side' || r.kind === 'group') return;
    const { line } = r;
    const next = nextOf(r);
    const card = r.kind === 'card' ? r.card : r.kind === 'plan' ? line.record : undefined;
    const agreement = r.kind === 'plan' ? line.users[0]?.agreement : undefined;
    const entries: SupplyMenuEntry[] = [
      ...(next && !['核对', '去改', '看协议'].includes(next.label) ? [{ icon: next.label === '发布' ? Send : next.label === '录入' ? FilePlus2 : PencilLine, label: next.label, run: next.run }] : []),
      { icon: Eye, label: line.state === 'missing' ? '看谁在等它' : '看收哪些费', run: () => pick(r) },
      ...(mayWrite && card && next?.label !== '改出新版' ? [{ icon: PencilLine, label: `照 ${card.planVersion} 改出新版`, run: () => void copyFrom(card) }] : []),
      ...(card ? [{ icon: Calculator, label: line.clash ? '拿新旧两版试算' : `拿 ${card.planVersion} 试算`, run: () => leave(() => go(estimateHash(line.clash ? [line.clash.row, line.clash.successor].map(cardRef) : [cardRef(card)]))) }] : []),
      ...(mayWrite && r.kind === 'plan' ? [{ icon: FileUp, label: line.state === 'missing' ? '导入 Excel' : '导入新版 Excel', run: () => importing() }] : []),
      ...(agreement ? [{ icon: SquareArrowOutUpRight, label: '打开用它的协议', run: () => leave(() => go(hashWithQueryValue('#/supplier-workspace', 'q', agreement.objectId))) }] : []),
      ...(line.planId ? [{ icon: Copy, label: '复制编号', run: () => copy('编号', line.planId) }] : []),
    ];
    setMenu({ x, y, label: '可以做的事', entries });
  };
  const moreMenu = (el: Element) => {
    const [x, y] = under(el);
    setMenu({
      x,
      y,
      label: '其他录法',
      entries: [
        { icon: FileUp, label: '导入 Excel', hint: 'I', run: () => importing() },
        {
          icon: Download,
          label: '下载空白模板',
          run: () => {
            const link = document.createElement('a');
            link.href = priceCardTemplateHref;
            link.download = priceCardTemplateFileName;
            link.click();
          },
        },
        'separator',
        { icon: Braces, label: '贴 JSON 登记（跳过审批）', run: () => leave(() => setEntry('json')) },
      ],
    });
  };

  // ── 分区与偏远表 ──
  const zoneRows = zones.body?.catalogues ?? [];
  const zoneShown = useMemo(() => {
    const words = phrase.toLowerCase().split(/\s+/).filter(Boolean);
    return zoneRows.filter((r) => words.every((w) => [r.catalogueId, r.catalogueVersion, r.sourceIdentifier].join('\n').toLowerCase().includes(w)));
  }, [zones.body, phrase]);
  const zoneTable = zoneRows.find((r) => zoneKey(r) === zone);
  const registerZone = (initial: CatalogueDraft = emptyCatalogueDraft, file?: File) => leave(() => setCompose({ kind: 'zone', initial, file, key: (serial.current += 1) }));

  // ── 键盘 ──
  const onKey = (event: KeyboardEvent) => {
    if (entry || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking || editor.asking) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key === 'Escape') {
      if (compose) return run(() => leave(focusStage));
      if (view === 'zones' ? zone : selected)
        return run(() => {
          if (view === 'zones') leave(() => setZone(null));
          else show(null);
          focusStage();
        });
      return;
    }
    if (target && target !== document.body && !stageRef.current?.contains(target)) return;
    if (mayWrite && event.key.toLowerCase() === 'n') return run(() => (view === 'zones' ? registerZone() : create()));
    if (mayWrite && view !== 'zones' && event.key.toLowerCase() === 'i') return run(() => importing());
    if (view !== 'tree' || !book) return;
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
      // 右栏开着时跟着光标换；正在导入时不动它。
      const to = rows.find((r) => r.key === step.focus);
      if (!selected || compose || !to || to.kind === 'side' || to.kind === 'group') return;
      show(to.kind === 'plan' ? (firstOf(to.line) ?? to.line.key) : to.key);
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

  // ── 把文件拖进页面 ──
  const files = (event: DragEvent) => mayWrite && !entry && event.dataTransfer.types.includes('Files');
  const takeFile = (file?: File) => {
    if (!file) return;
    if (view === 'zones' && !/\.xlsx$/i.test(file.name)) return registerZone(compose?.kind === 'zone' ? compose.initial : undefined, file);
    importing(file);
  };

  // ── 右栏 ──
  const card = selected ? cards.get(selected) : undefined;
  const draft = selected ? drafts.get(selected) : undefined;
  const lost = selected && !card && !draft ? book?.lines.get(selected) : undefined;
  const at = draft ? waiting.indexOf(draft) : -1;
  const place = useRef(0);
  if (at >= 0) place.current = at;
  const rest = waiting.filter((d) => d !== draft);
  const following = mayApprove && rest.length ? (rest[at >= 0 ? at : place.current] ?? rest[0]) : undefined;
  const closeSide = () => {
    show(null);
    focusStage();
  };
  const selection = !book ? null : draft && lineOf(draft.plan.id) ? (
    <PriceDraftPanel
      key={selected}
      draft={draft}
      line={lineOf(draft.plan.id)!}
      {...{ scopeName, person, mayApprove, mayWrite, onDirty }}
      following={following ? { count: rest.length, run: () => show(draftRowKey(following)) } : undefined}
      onClose={closeSide}
      onRevise={(state) => fill({ planId: draft.plan.id, fromVersion: draft.plan.version, version: draft.plan.version, again: true, state })}
      onReupload={() => importing()}
      onPublished={() => {
        setCurrent('plan:' + draft.plan.id);
        setSelected(cardKey({ planId: draft.plan.id, planVersion: draft.plan.version }));
      }}
    />
  ) : card ? (
    <PriceCardDetailPanel
      key={selected}
      row={card}
      {...{ mayWrite, scopeName, person, onDirty }}
      handled={data.drafts.find((d) => d.status === 'PUBLISHED' && d.plan.id === card.planId && d.plan.version === card.planVersion)}
      startClosing={yielding === selected}
      onClose={closeSide}
      onClosed={data.refresh}
      onYield={(older) => show(cardKey(older), cardKey(older))}
      closureNote={closureNote}
      onClosureNote={setClosureNote}
      onRevise={(state) => fill({ planId: card.planId, fromVersion: card.planVersion, state: renewed(state, card) })}
    />
  ) : lost?.state === 'missing' ? (
    <PriceMissingPanel
      key={selected}
      line={lost}
      group={sides.flatMap((s) => s.groups).find((g) => g.lines.includes(lost))}
      cards={data.cards}
      {...{ scopeName, mayWrite }}
      seesDrafts={data.known.drafts}
      onFill={() => create(lost)}
      onImport={() => importing()}
      onLike={(like: PriceCardRecord) => void copyFrom(like, { onto: lost })}
      onClose={closeSide}
    />
  ) : selected && data.refreshing ? (
    <p className="px-5 py-4 type-body text-idpxyz-breadcrumb">正在读这一张…</p>
  ) : null;
  const side =
    compose?.kind === 'import' ? (
      <PriceCardImportPanel key={compose.key} file={compose.file} onDirty={onDirty} onClose={() => leave(focusStage)} onSaved={saved} />
    ) : compose ? (
      <ZoneTableForm
        key={compose.key}
        initial={compose.initial}
        file={compose.file}
        onDirty={onDirty}
        onClose={() => leave(focusStage)}
        onDone={(key) => {
          settle();
          setZone(key);
        }}
      />
    ) : view === 'zones' ? (
      zoneTable ? (
        <ZoneTableSheet
          key={zone}
          record={zoneTable}
          prior={zoneRows.find((r) => r.catalogueId === zoneTable.catalogueId && r.catalogueVersion === zoneTable.priorVersion)}
          {...{ person, mayWrite, onDirty }}
          onCorrect={() => registerZone(correctionDraftOf(zoneTable))}
          onClose={() => leave(() => setZone(null))}
        />
      ) : null
    ) : (
      selection
    );
  const pane = useSidePane('price-cards.split.layout', { open: !!side, min: 440 });

  // ── 摆出来 ──
  const reread = () => {
    data.refresh();
    zones.query.retry();
  };
  const info = moduleInfoById['price-card-catalog'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, reread, { module: info, endpoint: 'GET /pricing-price-cards', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked ? stateOf(data.blocked) : null;
  const failed = view === 'zones' ? (zones.query.answer && zones.query.answer.kind !== 'outcome' ? stateOf(zones.query.answer) : null) : data.failed ? stateOf(data.failed) : null;
  const tasks = taskOrder.flatMap((t) => {
    const n = book?.tasks.get(t) ?? 0;
    return n ? [{ task: t, text: `${n} ${t === 'missing' ? `张${missingWord(data.known.drafts)}` : taskWords[t][0]}`, why: taskWords[t][1] }] : [];
  });
  const noCodes = codes.loaded && !cardChargeCodes(codes).length && mayWrite;
  const head = (
    <WorkspaceHead
      title="价格表"
      hint="给客户的价和供应商的价：点开一张，看它收哪些费、怎么收、什么时候收"
      {...{ views, view }}
      onView={changeView}
      search={{
        ref: searchRef,
        value: phrase,
        label: view === 'zones' ? '检索分区与偏远表' : '检索价格表',
        title: view === 'tree' ? '价卡编号、业务范围、供应商、协议和合同编号都能搜；空格隔开几个词，要同时满足' : '在这本册里找',
        placeholder: view === 'zones' ? '表的编号或原表名称' : view === 'list' ? '价卡编号或业务范围' : '价卡、范围、供应商或协议',
        onChange: (value) => {
          landed.current = value;
          setPhrase(value);
        },
        onQuit: view === 'tree' ? focusStage : undefined,
        onDown:
          view === 'tree' && rows.length
            ? () => {
                setCurrent((rows.find((r) => r.kind === 'plan') ?? rows[0]).key);
                focusStage();
              }
            : undefined,
      }}
      onHelp={() => setHelping(true)}
      refresh={{ run: reread, busy: view === 'zones' ? zones.query.fetching : data.refreshing, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
    >
      {!mayWrite ? null : view === 'zones' ? (
        <Button variant="default" className={primaryActionClass} title="登一版承运商的邮编对照表（N）" onClick={() => registerZone()}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          登记对照表
        </Button>
      ) : (
        <>
          <Button variant="default" className={primaryActionClass} title={unfinished ? '接着填没填完的那一张（N）' : '一项一项填（N）；做好的 Excel 直接拖进来'} onClick={() => create()}>
            <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
            {unfinished ? '接着录' : '录入价卡'}
          </Button>
          <Button variant="outline" size="icon" aria-label="其他录法" title="导入 Excel、下载模板" onClick={(e) => moreMenu(e.currentTarget)}>
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </>
      )}
    </WorkspaceHead>
  );
  const notes = (
    <>
      {data.stale || data.unread.length ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
          <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
          {data.stale ? '没能刷新，显示的是上一次读到的内容' : `${data.unread.join('、')}没有读到，相关的几项暂时说不准`}
        </span>
      ) : null}
      {noCodes ? (
        <span role="status" className="text-idpxyz-text">
          还没有登记费用代码，价卡上每一项收费都要用到它。
          <a className={linkClass + ' ml-1'} href="#/charge-codes">
            去登记
          </a>
        </span>
      ) : null}
    </>
  );
  const frame = (parts: WorkbenchHeadParts, filters?: React.ReactNode) => (
    <>
      {head}
      <ListBar parts={parts} input={searchRef}>
        {filters}
      </ListBar>
    </>
  );
  const table =
    view === 'list' ? (
      <PriceRegister {...{ inUse, scopeName, selected, frame }} search={phrase} onSearch={setPhrase} aside={!!side} onOpen={(key) => show(key)} onNew={mayWrite ? () => create() : undefined} />
    ) : view === 'zones' ? (
      <ZoneTableRegister
        rows={zoneShown}
        all={zoneRows.length}
        answer={zones.answer}
        reload={() => zones.query.retry()}
        search={phrase}
        onSearch={setPhrase}
        aside={!!side}
        selected={zone}
        frame={frame}
        onOpen={(key) => leave(() => setZone(key))}
        onNew={mayWrite ? () => registerZone() : undefined}
      />
    ) : !book ? (
      <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
    ) : !book.lines.size ? (
      <EmptyState
        title="还没有价卡"
        description={mayWrite ? '一项一项填，或者把做好的 Excel 拖进来。协议和合同写了要用的价卡，也会自己列在这里。' : '请有价卡维护权限的同事录入；批准并发布以后列在这里。'}
        action={mayWrite ? <Button onClick={() => create()}>录入第一张价卡</Button> : undefined}
      />
    ) : !rows.length ? (
      <NoResults
        message={phrase ? '没有匹配的价卡' : task ? '这一类已经办完了' : '在用的价卡一张也没有'}
        search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
        onClear={() => {
          setPhrase('');
          setTask('');
          if (!phrase && !task) setEnded(true);
        }}
      />
    ) : (
      <PriceTree
        {...{ rows, current, selected, groupName, person, nextOf, stageRef, scroll, liftOf, drag }}
        count={sides.reduce((n, s) => n + s.count, 0)}
        width={pane.listWidth}
        now={data.now}
        known={data.known}
        onPick={pick}
        onToggle={toggle}
        onMenu={openMenu}
      />
    );
  return (
    <>
      <div
        className={'relative min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (entry ? 'hidden' : 'flex')}
        onDragOver={(e) => {
          if (!files(e)) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropping(false);
        }}
        onDropCapture={() => setDropping(false)}
        onDrop={(e) => {
          if (!files(e)) return;
          e.preventDefault();
          takeFile(e.dataTransfer.files[0]);
        }}
      >
        {view === 'tree' ? (
          <>
            {head}
            {book ? (
              <TaskBar
                {...{ tasks, task }}
                onTask={setTask}
                ended={{ on: ended, count: goneCount(book), title: '把不用了的、撤下的也列出来', onChange: setEnded }}
                fold={folds.length ? { unfolded, titles: ['只留最上面一层（Shift + ←）', '每一层都展开（Shift + →）'], onFold: foldAll } : undefined}
              >
                {data.stale || data.unread.length || noCodes ? notes : null}
              </TaskBar>
            ) : null}
          </>
        ) : null}
        <WorkspaceBody pane={pane} label={compose ? '录入' : '详情'} refreshing={(view === 'zones' ? zones.query.fetching && !!zones.body : data.refreshing && !!book)} side={side}>
          {table}
        </WorkspaceBody>
        {dropping ? (
          <div aria-hidden className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-lg border-2 border-dashed border-idpxyz-accent bg-idpxyz-bg opacity-90">
            <span className="type-title font-semibold text-idpxyz-textBright">{view === 'zones' ? '放开就读这份邮编对照表' : '放开就检查这份价卡'}</span>
          </div>
        ) : null}
      </div>
      {opening || entry === 'editor' ? (
        <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (entry === 'editor' ? 'flex' : 'hidden')}>
          <PriceCardEditorPanel
            opening={opening}
            onUnsaved={(unsaved) => {
              setUnfinished(unsaved);
              editor.onDirty(unsaved);
            }}
            onBack={() => setEntry('')}
            onDraftSaved={(d) => {
              if (d.status === 'VALIDATED') saved(d);
            }}
            onOpenDrafts={() => setEntry('')}
          />
        </div>
      ) : null}
      {entry === 'json' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
          <div className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-6 py-3">
            <Button variant="outline" size="sm" onClick={() => leave(() => setEntry(''))}>
              返回价格表
            </Button>
            <h1 className="type-title font-semibold text-idpxyz-textBright">贴 JSON 登记价卡</h1>
          </div>
          {/* 形状与受控登记口 parcel-pricing-register -kind price-card 同一份，由产品定义（ADR-0101）。 */}
          <RegistrationPanel
            moduleId="price-card-catalog"
            title="用 JSON 直接登记价卡"
            endpoint="POST /pricing-price-card-registrations"
            snapshotHint="给系统对接或批量迁移用：贴入整份价卡 JSON 直接登记，跳过检查、批准和发布，格式与命令行导入工具相同。平时录价卡请回上一页点「录入价卡」。"
            submit={registerPriceCard}
            outcomeLabels={registrationOutcomeLabels}
            problemNote={problemNote}
            onUnsavedChange={onDirty}
          />
        </div>
      ) : null}
      <DragCard drag={drag} hint="放到还没登的那一行，照它录" />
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
                ['展开、收起一层', '→ ←'],
                ['打开这一张', 'Enter'],
                ['全部展开', 'Shift + →'],
                ['全部收起', 'Shift + ←'],
                ['更多操作', '右键'],
                ['检索', '/'],
                ['关闭右栏', 'Esc'],
              ]}
            />
            {mayWrite ? (
              <>
                <KeyTable
                  title="录"
                  lines={[
                    ['录入价卡', 'N'],
                    ['导入 Excel', 'I'],
                  ]}
                />
                <ul className="list-disc space-y-1 pl-4 type-body text-idpxyz-text">
                  <li>把做好的 Excel 拖进页面，放开就检查。</li>
                  <li>把一张价卡拖到「还没登」的那一行，照它的收费内容录一张，编号和范围换成那一行的。</li>
                </ul>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
      {editor.dialog}
    </>
  );
}
