import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Ban, BookPlus, CircleHelp, Copy, Eye, FilePlus2, LibraryBig, PencilLine, RotateCcw, Shuffle, type LucideIcon } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { ledgerAccountCategoryLabels, type LedgerAccountCategory } from '../../vocabulary/ledger-account-templates';
import type { SheetAction } from '../customs/CustomsSheets';
import { Only, type BookMenuRow } from '../operations/book';
import { useNameDirectory } from '../party/RefLink';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { listSettlementParameters } from '../settlement/api';
import { feeItemWithCode } from '../settlement/fee-item-names';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { listLedgerBooks } from '../settlement/voucher-api';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { AddForm, RenameForm, RepickForm, StandForm, TemplateForm } from './AccountForms';
import { accountCategories, accountPlaceHash, accountPlaceOf, accountsPage, type AccountPlace } from './accounts-address';
import { accountsOf, shownAccounts, toRepick, type Account, type BooksRead } from './accounts-words';
import { AccountSheet } from './AccountSheet';
import { AccountTable, accountsHint } from './AccountTable';

const info = moduleInfoById[accountsPage];
const everything: AccountPlace = { repick: false, kind: '', stopped: false };
const nothingFolded: readonly string[] = [];
type OpenForm = { kind: 'top' | 'template' } | { kind: 'detail' | 'rename' | 'stand' | 'repick'; row: Account };
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ repick, kind, stopped }: AccountPlace, search: string) => JSON.stringify([repick, kind, stopped, search]);

/** 会计科目：照财务系统登的科目表，按上下级摆，看谁记在哪一个上。过账与余额在财务系统里。 */
export function LedgerAccountsPage() {
  const { mayWrite, settled } = useRegistryWriteGrant();
  // 费用代码与费用项目照目录上的名称写：读回来时重画一次。
  useChargeCodeCatalogue();
  useFeeItemNames();
  const { legalEntities } = useNameDirectory();
  const nameOf = (entity: string) => legalEntities.get(entity) ?? entity;
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<AccountPlace>(() => accountPlaceOf(ownHash()));
  const [opened, setOpened] = useTabViewState<string | null>('ledger-accounts.picked', null, false);
  const [folds, setFolds] = useTabViewState<readonly string[]>('ledger-accounts.folded', nothingFolded, false);
  const lastLook = useTabViewRef('ledger-accounts.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  // ── 册 ──
  const parameters = useAnswer(['settlement', 'ledger-accounts'], () => listSettlementParameters());
  const books = useAnswer(['settlement', 'ledger-books'], listLedgerBooks);
  const booksRead: BooksRead = books.answer?.kind === 'outcome' ? 'read' : books.answer ? 'missed' : 'reading';
  const rows = accountsOf(parameters.answer?.kind === 'outcome' ? parameters.answer.body.rows : [], books.answer?.kind === 'outcome' ? books.answer.body.books : [], feeItemWithCode);
  // 填着的时候册有一次没读到，表单照上一次读到的接着办，不能收走。
  const lastRead = useRef(rows);
  if (parameters.answer?.kind === 'outcome') lastRead.current = rows;
  const known = lastRead.current;
  const active = rows.filter((row) => row.active);
  const stoppedCount = rows.length - active.length;
  const repicks = rows.filter(toRepick).length;
  const folded = new Set(folds);
  const shown = shownAccounts(rows, place, search, folded);
  const above = rows.filter(({ childCount }) => childCount).map(({ code }) => code);
  const allFolded = above.length > 0 && above.every((code) => folded.has(code));

  // ── 地址 ──
  const write = (next: AccountPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', accountPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (change: Partial<AccountPlace>) =>
    leave(() => {
      const to = { ...place, ...change };
      setPlace(to);
      setOpened(null);
      write(to);
    });
  /** 打开一个：它在收着的、不在眼前这一份里的，先让它露出来。 */
  const reveal = (code: string, from: AccountPlace): AccountPlace => {
    const row = rows.find((each) => each.code === code);
    if (!row) return from;
    const ups: string[] = [];
    for (let up = row.parent; up; up = rows.find((each) => each.code === up)?.parent) ups.push(up);
    setFolds((now) => now.filter((each) => !ups.includes(each)));
    return { repick: from.repick && toRepick(row), kind: from.kind === row.category ? from.kind : '', stopped: from.stopped || !row.active };
  };
  const openAccount = (code: string) =>
    leave(() => {
      const to = reveal(code, place);
      setSearch('');
      setPlace(to);
      setOpened(code);
      write(to);
    });
  // 点名的那一个要等册读回来才知道在哪一类、停没停。
  const [wanted, setWanted] = useState('');
  useEffect(() => {
    if (!wanted || !rows.length) return;
    setWanted('');
    if (!rows.some(({ code }) => code === wanted)) {
      setOpened(null);
      return addToast({ type: 'warning', title: '没找到', message: `册上没有科目 ${wanted}` });
    }
    const to = reveal(wanted, place);
    setPlace(to);
    write(to);
  }, [wanted, rows.length]);
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = accountPlaceOf(hash);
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
      setOpened('row' in next ? next.row.code : null);
      setForm({ ...next, key: (serial.current += 1) });
    });
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => invalidateAnswers(['settlement']);
  const actsOf = (row: Account): (SheetAction & { icon: LucideIcon })[] => {
    if (!mayWrite) return [];
    const repick = toRepick(row);
    const rename = { icon: PencilLine, label: '改名', title: '照财务系统里的新名称改', run: () => openForm({ kind: 'rename', row }) };
    if (!row.active) return [...(repick ? [{ icon: Shuffle, label: '给它们改选', title: '记在它上面的改选一个在用的末级科目', main: true, run: () => openForm({ kind: 'repick', row }) }] : []), rename, { icon: RotateCcw, label: '重新启用', title: '费用代码和账套又可以选它', main: !repick, run: () => openForm({ kind: 'stand', row }) }];
    return [
      { icon: Ban, label: '停用', title: '以后不再选它', run: () => openForm({ kind: 'stand', row }) },
      rename,
      { icon: BookPlus, label: '加明细', title: `在 ${row.code} 下面加一个明细科目`, main: !repick, run: () => openForm({ kind: 'detail', row }) },
      ...(repick ? [{ icon: Shuffle, label: '给它们改选', title: '记在它上面的改选一个在用的末级科目', main: true, run: () => openForm({ kind: 'repick', row }) }] : []),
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
        addToast({ type: 'success', title: '登记好了', message, duration: message.length > 40 ? 6_000 : undefined });
        setForm(null);
      },
    };
    if (open.kind === 'template') return <TemplateForm key={key} {...sheet} rows={known} />;
    if (!('row' in open)) return <AddForm key={key} {...sheet} rows={known} booksRead={booksRead} />;
    const { row } = open;
    const now = known.find(({ code }) => code === row.code) ?? row;
    if (open.kind === 'detail') return <AddForm key={key} {...sheet} parent={row} rows={known} booksRead={booksRead} />;
    if (open.kind === 'rename') return <RenameForm key={key} {...sheet} row={row} />;
    if (open.kind === 'repick') return <RepickForm key={key} {...sheet} row={row} now={now} rows={known} booksRead={booksRead} nameOf={nameOf} />;
    return <StandForm key={key} {...sheet} row={row} now={now} above={known.find(({ code }) => code === row.parent)} booksRead={booksRead} onRepick={() => openForm({ kind: 'repick', row: now })} />;
  };
  const row = rows.find(({ code }) => code === opened);
  const side = form ? formOf(form) : row ? <AccountSheet key={row.code} row={row} rows={rows} booksRead={booksRead} nameOf={nameOf} actions={actsOf(row)} onOpen={openAccount} onClose={() => setOpened(null)} /> : null;
  const pane = useSidePane('ledger-accounts.split.layout', { open: !!side, min: 440 });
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
  const inKind = (kind: LedgerAccountCategory) => (place.stopped ? rows : active).filter(({ category }) => category === kind).length;
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {place.repick ? <span className="type-body text-idpxyz-breadcrumb">记在它们上面的改选到在用的末级科目，凭证才出得来</span> : null}
      {!place.repick && rows.length ? (
        <Only label="哪一类" all={`各类 ${place.stopped ? rows.length : active.length}`} options={accountCategories.filter((kind) => kind === place.kind || inKind(kind)).map((kind) => ({ value: kind, label: `${ledgerAccountCategoryLabels[kind]} ${inKind(kind)}` }))} value={place.kind} onChange={(kind) => goTo({ kind: kind as AccountPlace['kind'] })} />
      ) : null}
      {!place.repick && above.length && !search.trim() ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => setFolds(allFolded ? [] : above)}>
          {allFolded ? '全部展开' : '只看一级'}
        </Button>
      ) : null}
      {!place.repick && (stoppedCount || place.stopped) ? (
        <Button type="button" size="sm" variant="ghost" aria-pressed={place.stopped} onClick={() => goTo({ stopped: !place.stopped })}>
          {place.stopped ? '不看停用的' : `连停用的 ${stoppedCount} 个一起看`}
        </Button>
      ) : null}
      {extra}
      {mayWrite && parameters.answer?.kind === 'outcome' ? (
        <span role="group" aria-label="登记科目" className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" title="会计准则附录上的一级科目，加物流企业常见的明细，勾着登" onClick={() => openForm({ kind: 'template' })}>
            <LibraryBig aria-hidden className="mr-1 h-3.5 w-3.5" />
            从准则模板采用
          </Button>
          <Button type="button" size="sm" className={primaryActionClass} title="照财务系统里的登一个一级科目；明细在各科目上加" onClick={() => openForm({ kind: 'top' })}>
            <FilePlus2 aria-hidden className="mr-1 h-3.5 w-3.5" />
            加一级科目
          </Button>
        </span>
      ) : settled && !mayWrite && parameters.answer?.kind === 'outcome' ? (
        <span className="type-body text-idpxyz-breadcrumb" title="要有「登记册配置写」的权限，请管理员在「操作者与授予」里授予">
          你只能看，不能登记
        </span>
      ) : null}
    </ListBar>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead
          title={info.title}
          hint={info.summary}
          search={{ ref: searchRef, value: search, label: '检索', title: accountsHint, placeholder: accountsHint, onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: refreshed, busy: parameters.fetching || books.fetching }}
        />
        <TaskBar tasks={repicks || place.repick ? [{ task: 'repick' as const, text: repicks ? `要改选 ${repicks} 个` : '要改选', why: '有费用代码或账套记着，却停用了、或者下面有了明细的科目：凭证记不到它们上面' }] : []} task={place.repick ? 'repick' : ''} onTask={(next) => goTo(next ? { ...everything, repick: true } : { repick: false })}>
          {rows.length ? <span className="text-idpxyz-text">{`在用 ${active.length} 个，其中末级 ${active.filter(({ childCount }) => !childCount).length} 个；凭证只记在末级科目上，过账和余额在财务系统里`}</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          <AccountTable
            search={search}
            onSearch={setSearch}
            picked={opened}
            onPick={pick}
            aside={!!side}
            blind={false}
            head={bar}
            onMenu={onMenu}
            rows={shown}
            read={{ answer: parameters.answer, retry: parameters.retry }}
            books={booksRead}
            onBooks={books.retry}
            folded={folded}
            onFold={(code) => setFolds((now) => (now.includes(code) ? now.filter((each) => each !== code) : [...now, code]))}
            place={place}
            narrowed={!!place.kind || (!place.repick && !place.stopped && rows.length > 0)}
            nameOf={nameOf}
            hands={mayWrite}
            onRepick={mayWrite ? (row) => openForm({ kind: 'repick', row }) : undefined}
            onAll={() => goTo(everything)}
            onClear={() => goTo({ kind: '', stopped: place.stopped || !active.length })}
            onTemplate={() => openForm({ kind: 'template' })}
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
