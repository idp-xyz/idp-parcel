import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { BookOpenCheck, CircleHelp, Copy, Eye, FilePlus2, FolderInput, LibraryBig, PencilLine, type LucideIcon } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import type { ChargeCodeListResponseBody } from '../../vocabulary/charge-code-catalogue';
import { exchangeMasterData } from '../catalogue-api';
import type { SheetAction } from '../customs/CustomsSheets';
import { Only, type BookMenuRow } from '../operations/book';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { chargeCodeListPath, useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { listSettlementParameters } from '../settlement/api';
import { feeItemLabel, feeItemWithCode } from '../settlement/fee-item-names';
import { ledgerAccountRows, ledgerSideLabels } from '../settlement/ledger-accounts';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { chargeCodesPage, codePlaceHash, codePlaceOf, everyCode, unsorted, type CodePlace, type CodeTask, type LackingSide } from './charge-codes-address';
import { basesUsed, codesOf, itemChoices, kindChoices, shownCodes, sides, usedCount, type Code } from './charge-codes-words';
import { AccountsForm, AddForm, RenameForm, SortForm, type Choices } from './CodeForms';
import { CodeSheet } from './CodeSheet';
import { codesHint, CodeTable, type TermsRead } from './CodeTable';
import { LibraryForm } from './LibraryForm';

const info = moduleInfoById[chargeCodesPage];
type OpenForm = { kind: 'add' | 'library' } | { kind: 'rename'; row: Code } | { kind: 'sort' | 'accounts'; rows: readonly Code[] };
const taskWords: Readonly<Record<CodeTask, { word: (count: number) => string; idle: string; why: string }>> = {
  sort: { word: (count) => `要归类 ${count} 个`, idle: '要归类', why: '在用着却没归进费用项目，它们的费用一算出来就停住' },
  repick: { word: (count) => `要改选科目 ${count} 个`, idle: '要改选科目', why: '选着的科目停用了或下面有了明细，用到它们的业务出不了凭证' },
  accounts: { word: (count) => `没选科目 ${count} 个`, idle: '没选科目', why: '在用着却没选这一头的科目，用到它们的业务出不了凭证' },
};
const noTicks: ReadonlyMap<string, Code> = new Map();
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = (place: CodePlace, search: string) => JSON.stringify([place, search]);

/** 费用代码：全公司收付费用叫什么、归在哪项、收付各记哪个科目，价格表、仓储方案和结算都只从这里选。 */
export function ChargeCodesPage() {
  const { mayWrite, settled } = useRegistryWriteGrant();
  // 费用项目照目录上的名称写：读回来时重画一次。
  useChargeCodeCatalogue();
  useFeeItemNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<CodePlace>(() => codePlaceOf(ownHash()));
  const [opened, setOpened] = useTabViewState<string | null>('charge-codes.picked', null, false);
  const lastLook = useTabViewRef('charge-codes.look', '');
  const [ticked, setTicked] = useState(noTicks);
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  // ── 册 ──
  // 哪些代码在用随价格表的发布与截止变：进来就重读一次。
  const catalogue = useAnswer(['pricing', 'charge-codes'], () => exchangeMasterData<ChargeCodeListResponseBody>(chargeCodeListPath), { fresh: true });
  const parameters = useAnswer(['settlement', 'charge-code-terms'], () => listSettlementParameters());
  const registers = parameters.answer?.kind === 'outcome' ? parameters.answer.body.rows : null;
  const terms: TermsRead = registers ? 'read' : parameters.answer ? 'missed' : 'reading';
  const read = catalogue.answer?.kind === 'outcome';
  const listed = catalogue.answer?.kind === 'outcome' ? catalogue.answer.body.items : null;
  const rows = codesOf(listed ?? [], registers);
  const accounts = ledgerAccountRows(registers ?? []);
  // 填着的时候册有一次没读到，表单照上一次读到的接着办，不能收走。
  // 两本册各记各的上一次：代码刚登上、归类那一册却没读到时，登没登过要照新的说。
  const last = useRef({ listed, registers });
  last.current = { listed: listed ?? last.current.listed, registers: registers ?? last.current.registers };
  const lastChoices = useRef<Choices | null>(null);
  if (registers) lastChoices.current = { items: itemChoices(registers, feeItemWithCode), bases: basesUsed(registers), accounts };
  const known = listed && registers ? rows : codesOf(last.current.listed ?? [], last.current.registers);
  // 照归类、科目筛的，那一册没读到就筛不出来：不当成没有，也不把全部摆出来。
  const unknown = !registers && !!(place.item || place.lacks);
  const shown = unknown ? [] : shownCodes(rows, place, search, feeItemLabel);
  const counts = (Object.keys(taskWords) as CodeTask[]).map((task) => ({ task, count: rows.filter(({ gaps }) => gaps.includes(task)).length }));

  // ── 地址 ──
  const write = (next: CodePlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', codePlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: CodePlace) =>
    leave(() => {
      setPlace(to);
      setOpened(null);
      write(to);
    });
  // 点名的那一个要等册读回来才知道在不在。
  const [wanted, setWanted] = useState('');
  useEffect(() => {
    if (!wanted || !read) return;
    const row = rows.find(({ code }) => code === wanted);
    // 眼前这一队里有没有它，要等归类读回来才知道。
    if (row && place.task && terms === 'reading') return;
    setWanted('');
    if (!row) {
      setOpened(null);
      return addToast({ type: 'warning', title: '没找到', message: `册上没有费用代码 ${wanted}` });
    }
    if (!shownCodes([row], place, '').length) {
      setPlace(everyCode);
      write(everyCode);
    }
  }, [wanted, catalogue.answer, parameters.answer]);
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = codePlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setPlace(to);
      write(to);
      setOpened(open || null);
      setWanted(open);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    if (open || lastLook.current !== lookAt(place, search)) setOpened(open || null);
    setWanted(open);
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  // ── 右栏 ──
  const openForm = (next: OpenForm) =>
    leave(() => {
      setOpened('row' in next ? next.row.code : 'rows' in next && next.rows.length === 1 ? next.rows[0].code : null);
      setForm({ ...next, key: (serial.current += 1) });
    });
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => {
    invalidateAnswers(['settlement']);
    invalidateAnswers(['pricing', 'charge-codes']);
  };
  /** 勾着的照册上此刻的办：勾了以后别人可能已经归过、改过。 */
  const chosen = [...ticked.keys()].flatMap((code) => rows.find((row) => row.code === code) ?? []);
  const actsOf = (row: Code): (SheetAction & { icon: LucideIcon })[] => {
    if (!mayWrite) return [];
    const [gap] = row.gaps;
    return [
      { icon: PencilLine, label: row.name ? '改名' : '起名', title: row.name ? '以后的账单和报价跟着变，发布过的不变' : '各页现在只能显示代码', main: !row.name && !gap, run: () => openForm({ kind: 'rename', row }) },
      ...(terms === 'read'
        ? [
            { icon: BookOpenCheck, label: sides.some((side) => row.accounts[side]) ? '改选科目' : '选科目', title: '收付各记哪个会计科目', main: gap === 'repick' || gap === 'accounts', run: () => openForm({ kind: 'accounts', rows: [row] }) },
            ...(row.item ? [] : [{ icon: FolderInput, label: '归类', title: '归进一个费用项目，归了就不能改', main: gap === 'sort', run: () => openForm({ kind: 'sort', rows: [row] }) }]),
          ]
        : []),
    ];
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    const sheet = {
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onDone: (message: string) => {
        guard.settle();
        refreshed();
        addToast({ type: 'success', title: open.kind === 'sort' ? '归好了' : open.kind === 'accounts' ? '选好了' : '登记好了', message, duration: message.length > 40 ? 6_000 : undefined });
        if ('rows' in open) setTicked((now) => new Map([...now].filter(([code]) => !open.rows.some((row) => row.code === code))));
        setForm(null);
      },
    };
    const choices = lastChoices.current;
    if (open.kind === 'add') return <AddForm key={key} {...sheet} rows={known} choices={choices} />;
    if (open.kind === 'library') {
      // 刚登上的替人勾好：接着多半是一起归类。
      const onDone: typeof sheet.onDone = (message) => (sheet.onDone(message), setPlace(everyCode), write(everyCode));
      return <LibraryForm key={key} {...sheet} rows={known} onDone={(message, results) => (onDone(message), setTicked(new Map(results.map(({ key: at }) => [at.slice('code/'.length), {} as Code] as const))))} />;
    }
    if (open.kind === 'rename') return <RenameForm key={key} {...sheet} row={open.row} rows={known} />;
    if (!('rows' in open) || !choices) return null;
    if (open.kind === 'sort') return <SortForm key={key} {...sheet} rows={open.rows} held={known} choices={choices} />;
    return <AccountsForm key={key} {...sheet} rows={open.rows} accounts={choices.accounts} />;
  };
  const row = rows.find(({ code }) => code === opened);
  const side = form ? formOf(form) : row ? <CodeSheet key={row.code} row={row} terms={terms} actions={actsOf(row)} onClose={() => setOpened(null)} /> : null;
  const pane = useSidePane('charge-codes.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setOpened(null)), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, copies }: BookMenuRow) => {
    event.preventDefault();
    const on = rows.find(({ code }) => code === id);
    const acts = on ? actsOf(on) : [];
    const entries: SupplyMenuEntry[] = [
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) },
      ...(acts.length ? (['separator'] as const) : []),
      ...[...acts].reverse().map(({ icon, label, run }) => ({ icon, label, run })),
      'separator' as const,
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const items = registers ? itemChoices(registers, feeItemLabel) : [];
  const narrowed = !place.task && !unknown && !!(place.item || place.kind || place.lacks);
  const hands = mayWrite && read;
  const loose = chosen.filter(({ item }) => !item).length;
  const waits = terms === 'read' ? '' : terms === 'reading' ? '归类和科目还在读' : '归类和科目没有读到，再读一次才能一起办';
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {ticked.size ? (
        <span role="group" aria-label="勾着的" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
          {`勾了 ${ticked.size} 个`}
          <Button type="button" size="sm" className={primaryActionClass} disabled={!!waits || !loose} title={waits || (loose ? '归进同一个费用项目' : '勾着的都归过了，归了不能改')} onClick={() => openForm({ kind: 'sort', rows: chosen })}>
            一起归类
          </Button>
          <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" disabled={!!waits || !chosen.length} title={waits || '收付各选一个会计科目，几个代码记到一起'} onClick={() => openForm({ kind: 'accounts', rows: chosen })}>
            一起选科目
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setTicked(noTicks)}>
            不勾了
          </Button>
        </span>
      ) : place.task ? (
        <span className="type-body text-idpxyz-breadcrumb">{taskWords[place.task].why}</span>
      ) : rows.length ? (
        <>
          {registers || place.item ? <Only label="归在哪项" all="全部费用项目" options={[{ value: unsorted, label: '没归类的' }, ...items, ...(place.item && place.item !== unsorted && !items.some(({ value }) => value === place.item) ? [{ value: place.item, label: feeItemLabel(place.item) }] : [])]} value={place.item} onChange={(item) => goTo({ ...place, item })} /> : null}
          <Only label="哪一类" all="全部类别" options={kindChoices(rows)} value={place.kind} onChange={(kind) => goTo({ ...place, kind })} />
          {accounts.length || place.lacks ? <Only label="科目" all="科目不限" options={sides.map((value) => ({ value, label: `没选${ledgerSideLabels[value]}的` }))} value={place.lacks} onChange={(lacks) => goTo({ ...place, lacks: lacks as LackingSide | '' })} /> : null}
        </>
      ) : null}
      {extra}
      {hands && !ticked.size ? (
        <>
          <Button type="button" size="sm" className={primaryActionClass} title="行业里常见的收费与成本，勾着登" onClick={() => openForm({ kind: 'library' })}>
            <LibraryBig aria-hidden className="mr-1 h-3.5 w-3.5" />
            从参考库加
          </Button>
          <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" title="参考库里没有的自己登" onClick={() => openForm({ kind: 'add' })}>
            <FilePlus2 aria-hidden className="mr-1 h-3.5 w-3.5" />
            登一个
          </Button>
        </>
      ) : settled && !mayWrite && read ? (
        <span className="type-body text-idpxyz-breadcrumb" title="要有「登记册配置写」的权限，请管理员在「操作者与授予」里授予">
          你只能看，不能登记
        </span>
      ) : null}
    </ListBar>
  );
  const onTick = (each: readonly (readonly [string, Code])[], on: boolean) =>
    setTicked((now) => {
      const next = new Map(now);
      for (const [key, value] of each) if (on) next.set(key, value);
      else next.delete(key);
      return next;
    });

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead title={info.title} hint={info.summary} search={{ ref: searchRef, value: search, label: '检索', title: codesHint, placeholder: codesHint, onChange: setSearch }} onHelp={() => setHelping(true)} refresh={{ run: refreshed, busy: catalogue.fetching || parameters.fetching }} />
        <TaskBar tasks={counts.flatMap(({ task, count }) => (count || place.task === task ? [{ task, text: count ? taskWords[task].word(count) : taskWords[task].idle, why: taskWords[task].why }] : []))} task={place.task} onTask={(task) => goTo({ ...everyCode, task })}>
          {rows.length ? rows.every(({ builtIn }) => builtIn) ? <span className="text-idpxyz-text">{mayWrite ? '本公司还没有登过费用代码，先从参考库勾要收、要付的' : '本公司还没有登过费用代码'}</span> : <span className="text-idpxyz-text">{`${rows.length} 个代码，${rows.filter(usedCount).length} 个在用`}</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          <CodeTable
            search={search}
            onSearch={setSearch}
            picked={opened}
            onPick={pick}
            aside={!!side}
            blind={false}
            head={bar}
            onMenu={onMenu}
            rows={shown}
            read={{ answer: catalogue.answer, retry: catalogue.retry }}
            terms={terms}
            onTerms={parameters.retry}
            place={place}
            narrowed={narrowed}
            unknown={unknown}
            hands={hands}
            ticks={mayWrite && terms === 'read' ? { ticked, onTick } : undefined}
            onAct={mayWrite ? (kind, on) => openForm(kind === 'rename' ? { kind, row: on } : { kind, rows: [on] }) : undefined}
            onAll={() => goTo(everyCode)}
            onClear={() => goTo(place.task ? place : everyCode)}
            onLibrary={() => openForm({ kind: 'library' })}
          />
        </WorkspaceBody>
      </div>
      {menu ? <SupplyMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {guard.dialog}
      <Dialog open={helping} onOpenChange={setHelping}>
        <DialogContent className="max-h-[85vh] overflow-y-auto p-6" aria-label="快捷键">
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 type-title font-semibold text-idpxyz-textBright">
              <CircleHelp aria-hidden className="h-4 w-4 text-idpxyz-accent" />
              快捷键
            </h2>
            <KeyTable
              title="看"
              lines={[
                ['换上一行、下一行', '↑ ↓'],
                ['检索', '/'],
                ['更多操作', '右键'],
                ['关闭右栏', 'Esc'],
              ]}
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
