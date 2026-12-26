import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { BookCopy, BookOpenCheck, CalendarRange, CircleHelp, Coins, Copy, Eye, FileOutput, PencilLine, TableProperties, type LucideIcon } from 'lucide-react';
import { Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { itemChoices } from '../charge-codes/charge-codes-words';
import type { SheetAction } from '../customs/CustomsSheets';
import { Only, type BookMenuRow } from '../operations/book';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { useRegisterList } from '../party/register-list';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { listSettlementParameters } from '../settlement/api';
import { feeItemLabel, feeItemWithCode } from '../settlement/fee-item-names';
import { ledgerAccountRows } from '../settlement/ledger-accounts';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { listLedgerBooks } from '../settlement/voucher-api';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useRefdataNames } from '../use-refdata-names';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { vouchersHash } from '../vouchers/vouchers-address';
import { loadBatches, loadCompanies } from '../vouchers/vouchers-books';
import { AccountsForm, BasicsForm, KindsForm, RatesForm, SetupForm } from './BookForms';
import { BookSheet, type BookPart } from './BookSheet';
import { booksHint, BookTable, type AccountsRead } from './BookTable';
import { DropLayoutForm, LayoutForm } from './LayoutForm';
import { bookPlaceHash, bookPlaceOf, everyBook, ledgerBooksPage, LEDGER_ENTITY_PARAM, type BookPlace } from './ledger-books-address';
import { companiesOf, shownCompanies, toFix, type Company } from './ledger-books-words';

const info = moduleInfoById[ledgerBooksPage];
type OpenForm = { kind: 'setup' | BookPart; row: Company } | { kind: 'layout'; row: Company; at: number | null } | { kind: 'drop'; row: Company; at: number };
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = (place: BookPlace, search: string) => JSON.stringify([place, search]);
const go = (href: string) => {
  window.location.hash = href;
};

/** 账套设置：一家公司一份，照它在财务系统里的那套账设，设好了记账凭证才编得出来。 */
export function LedgerBooksPage() {
  const { mayWrite, settled } = useRegistryWriteGrant();
  // 币种与费用项目照目录上的名称写：读回来时重画一次。
  useRefdataNames();
  useFeeItemNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<BookPlace>(() => bookPlaceOf(ownHash()));
  const [opened, setOpened] = useTabViewState<string | null>('ledger-books.picked', null, false);
  const lastLook = useTabViewRef('ledger-books.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  // ── 册 ──
  const register = useRegisterList(loadCompanies);
  const books = useAnswer(['settlement', 'ledger-books'], listLedgerBooks);
  const parameters = useAnswer(['settlement', 'ledger-book-terms'], () => listSettlementParameters());
  const standing = useAnswer(['settlement', 'voucher-standing'], () => loadBatches({ pageSize: 20 }));
  const registers = parameters.answer?.kind === 'outcome' ? parameters.answer.body.rows : null;
  const accounts = registers && ledgerAccountRows(registers);
  const accountsRead: AccountsRead = registers ? 'read' : parameters.answer ? 'missed' : 'reading';
  const read = [register, books].find(({ answer }) => answer?.kind !== 'outcome') ?? register;
  const ready = read.answer?.kind === 'outcome';
  const rows = register.answer?.kind === 'outcome' && books.answer?.kind === 'outcome' ? companiesOf(register.answer.body, books.answer.body.books, accounts, feeItemLabel) : [];
  const vouched = (id: string) => standing.answer?.kind === 'outcome' && standing.answer.body.standings.some(({ legalEntity }) => legalEntity === id);
  // 填着的时候册有一次没读到，表单照上一次读到的接着办，不能收走。
  const last = useRef({ rows, registers });
  last.current = { rows: ready ? rows : last.current.rows, registers: registers ?? last.current.registers };
  const count = rows.filter(toFix).length;
  const shown = shownCompanies(rows, place, search);
  const set = rows.filter(({ book }) => book).length;

  // ── 地址 ──
  const write = (next: BookPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', bookPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: BookPlace) =>
    leave(() => {
      setPlace(to);
      setOpened(null);
      write(to);
    });
  // 点名的那一家要等册读回来才知道在不在。
  const [wanted, setWanted] = useState('');
  useEffect(() => {
    if (!wanted || !ready) return;
    const row = rows.find(({ id }) => id === wanted);
    // 眼前这一队里有没有它，要等会计科目读回来才知道。
    if (row && place.task && accountsRead === 'reading') return;
    setWanted('');
    if (!row) {
      setOpened(null);
      return addToast({ type: 'warning', title: '没找到', message: `在用的公司里没有 ${wanted}` });
    }
    if (!shownCompanies([row], place, '').length) {
      setPlace(everyBook);
      write(everyBook);
    }
  }, [wanted, ready, parameters.answer]);
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = bookPlaceOf(hash);
    const open = hashQueryValue(hash, LEDGER_ENTITY_PARAM);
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
    const open = hashQueryValue(ownHash(), LEDGER_ENTITY_PARAM);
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
      setOpened(next.row.id);
      setForm({ ...next, key: (serial.current += 1) });
    });
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => {
    invalidateAnswers(['settlement']);
    register.retry();
  };
  const actsOf = (row: Company): (SheetAction & { icon: LucideIcon })[] => {
    const vouchers = { icon: FileOutput, label: '去出凭证', title: '看这家公司能出哪些凭证', run: () => go(vouchersHash({ entity: row.id })) };
    if (!row.book) return mayWrite ? [{ icon: BookCopy, label: '设账套', title: '设好了才编得出这家公司的凭证', main: true, run: () => openForm({ kind: 'setup', row }) }] : [];
    const fix = mayWrite && accounts && toFix(row);
    return [...(fix ? [{ icon: BookOpenCheck, label: '去选科目', title: '缺着的、用不了的一起选', main: true, run: () => openForm({ kind: 'accounts', row }) }] : []), { ...vouchers, main: !fix }];
  };
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key, row } = open;
    const sheet = {
      row,
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onRepick: () => openForm({ kind: 'accounts', row }),
      onDone: (message: string) => {
        guard.settle();
        refreshed();
        addToast({ type: 'success', title: '存好了', message });
        setForm(null);
      },
    };
    const known = last.current;
    const held = known.registers ?? [];
    switch (open.kind) {
      case 'setup':
        return <SetupForm key={key} {...sheet} others={known.rows.filter(({ id, book }) => book && id !== row.id)} accounts={known.registers && ledgerAccountRows(held)} />;
      case 'basics':
        return <BasicsForm key={key} {...sheet} vouched={vouched(row.id)} />;
      case 'kinds':
        return <KindsForm key={key} {...sheet} />;
      case 'accounts':
        return <AccountsForm key={key} {...sheet} accounts={ledgerAccountRows(held)} feeItems={itemChoices(held, feeItemWithCode)} />;
      case 'rates':
        return <RatesForm key={key} {...sheet} parameters={held} />;
      case 'layout':
        return <LayoutForm key={key} {...sheet} at={open.at} />;
      case 'drop':
        return <DropLayoutForm key={key} {...sheet} at={open.at} />;
    }
  };
  const row = rows.find(({ id }) => id === opened);
  const hands = mayWrite && row?.book ? { onEdit: (part: BookPart) => openForm({ kind: part, row }), onLayout: (at: number | null) => openForm({ kind: 'layout', row, at }), onDrop: (at: number) => openForm({ kind: 'drop', row, at }) } : {};
  const side = form ? formOf(form) : row ? <BookSheet key={row.id} row={row} accounts={accounts ?? []} read={accountsRead} actions={actsOf(row)} {...hands} onClose={() => setOpened(null)} /> : null;
  const pane = useSidePane('ledger-books.split.layout', { open: !!side, min: 520 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setOpened(null)), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, copies }: BookMenuRow) => {
    event.preventDefault();
    const on = rows.find((each) => each.id === id);
    const edits: SupplyMenuEntry[] =
      on?.book && mayWrite
        ? [
            { icon: PencilLine, label: '改记账口径', run: () => openForm({ kind: 'basics', row: on }) },
            { icon: CalendarRange, label: '改出哪几种凭证', run: () => openForm({ kind: 'kinds', row: on }) },
            ...(accounts ? [{ icon: BookOpenCheck, label: '选科目', run: () => openForm({ kind: 'accounts', row: on }) }] : []),
            { icon: Coins, label: '选外币汇率', run: () => openForm({ kind: 'rates', row: on }) },
            ...(on.book.layouts.length < 10 ? [{ icon: TableProperties, label: '加一套版式', run: () => openForm({ kind: 'layout', row: on, at: null }) }] : []),
          ]
        : [];
    const acts = on ? actsOf(on).filter(({ label }) => !edits.length || label === '去出凭证') : [];
    const entries: SupplyMenuEntry[] = [
      { icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) },
      ...(edits.length ? (['separator'] as const) : []),
      ...edits,
      ...(acts.length ? (['separator'] as const) : []),
      ...acts.map(({ icon, label, run }) => ({ icon, label, run })),
      'separator' as const,
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {place.task ? (
        <span className="type-body text-idpxyz-breadcrumb">缺着科目、或选着的科目用不了，用到它们的业务出不了凭证</span>
      ) : rows.length > 1 || place.set ? (
        <Only
          label="设了没有"
          all="全部公司"
          options={[
            { value: 'yes', label: '设好的' },
            { value: 'no', label: '还没设的' },
          ]}
          value={place.set}
          onChange={(value) => goTo({ task: '', set: value as BookPlace['set'] })}
        />
      ) : null}
      {extra}
      {settled && !mayWrite && ready ? (
        <span className="type-body text-idpxyz-breadcrumb" title="要有「登记册配置写」的权限，请管理员在「操作者与授予」里授予">
          你只能看，不能改
        </span>
      ) : null}
    </ListBar>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead title={info.title} hint={info.summary} search={{ ref: searchRef, value: search, label: '检索', title: booksHint, placeholder: booksHint, onChange: setSearch }} onHelp={() => setHelping(true)} refresh={{ run: refreshed, busy: register.fetching || books.fetching || parameters.fetching }} />
        <TaskBar tasks={count || place.task ? [{ task: 'fix' as const, text: count ? `要补 ${count} 家` : '要补', why: '设好了却缺着科目，或选着的科目停用了、下面有了明细' }] : []} task={place.task} onTask={(task) => goTo({ ...everyBook, task })}>
          {rows.length ? <span className="text-idpxyz-text">{set ? `${rows.length} 家公司，${set} 家设好了` : `${rows.length} 家公司，都还没设。要从这里出记账凭证的才用设`}</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          <BookTable
            search={search}
            onSearch={setSearch}
            picked={opened}
            onPick={pick}
            aside={!!side}
            blind={false}
            head={bar}
            onMenu={onMenu}
            rows={shown}
            read={{ answer: read.answer, retry: read.retry }}
            accounts={accountsRead}
            onAccounts={parameters.retry}
            place={place}
            onAct={mayWrite ? (kind, on) => openForm({ kind, row: on }) : undefined}
            onAll={() => goTo(everyBook)}
            onClear={() => goTo({ ...place, set: '' })}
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
            <KeyTable title="改版式" lines={[['挪一列', '拖动，或按 ↑ ↓']]} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
