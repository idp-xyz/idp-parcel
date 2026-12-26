import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CalendarCheck, CircleHelp, Copy, Eye, FilePlus2, PencilLine, Percent, Split, type LucideIcon } from 'lucide-react';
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
import { chargeCodeWithCode } from '../../vocabulary/status';
import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { codeTaskHash } from '../charge-codes/charge-codes-address';
import type { SheetAction } from '../customs/CustomsSheets';
import type { BookMenuRow } from '../operations/book';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, linkClass, useCopy } from '../party/party-workspace-parts';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import { chargeCodeListPath, useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { listSettlementParameters } from '../settlement/api';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { feeItemPlaceHash, feeItemPlaceOf, feeItemsPage, type FeeItemPlace } from './fee-items-address';
import { loadOwing } from './fee-items-owing';
import { feeItemsOf, gapText, maybeOwing, shownItems, splitRulesOf, unsortedCodes, type FeeItem } from './fee-items-words';
import { AddForm, RatesForm, RenameForm, SplitForm, TermsForm } from './FeeItemForms';
import { FeeItemSheet, type Known } from './FeeItemSheet';
import { FeeItemTable, feeItemsHint } from './FeeItemTable';

const info = moduleInfoById[feeItemsPage];
type OpenForm = { kind: 'add' } | { kind: 'rename' | 'terms' | 'rates' | 'split'; row: FeeItem };
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ fix }: FeeItemPlace, search: string) => JSON.stringify([fix, search]);

/** 费用项目：费用代码归成几项，几时算数、归在哪天、没签收收几成、几件一起的怎么分都按项定。 */
export function FeeItemsPage() {
  const { mayWrite, settled } = useRegistryWriteGrant();
  // 费用代码与费用项目照目录上的名称写：读回来时重画一次。
  useChargeCodeCatalogue();
  useFeeItemNames();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<FeeItemPlace>(() => feeItemPlaceOf(ownHash()));
  const [opened, setOpened] = useTabViewState<string | null>('fee-items.picked', null, false);
  const lastLook = useTabViewRef('fee-items.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;

  // ── 册 ──
  const parameters = useAnswer(['settlement', 'fee-item-terms'], () => listSettlementParameters());
  // 哪些代码在用随价格表的发布与截止变：进来就重读一次。
  const usage = useAnswer(['pricing', 'charge-codes'], () => exchangeMasterData<ChargeCodeListResponseBody>(chargeCodeListPath), { fresh: true });
  const registers = parameters.answer?.kind === 'outcome' ? parameters.answer.body.rows : [];
  const codes = usage.answer?.kind === 'outcome' ? usage.answer.body.items : null;
  // 价格表不照它收了的几项，先前算出来的费用或许还在等：只问缺着规矩的那几项。
  const asked = parameters.answer?.kind === 'outcome' ? maybeOwing(feeItemsOf(registers, codes)) : [];
  const owing = useAnswer(['settlement', 'fee-item-owing', ...asked], () => loadOwing(asked), { enabled: asked.length > 0 });
  const rows = feeItemsOf(registers, codes, owing.answer?.kind === 'outcome' ? owing.answer.body : []);
  const knownOf = (answer: ApiResult<unknown> | null): Known => (answer ? (answer.kind === 'outcome' ? 'read' : 'missed') : 'reading');
  const usageKnown = knownOf(usage.answer);
  const owingKnown = usageKnown !== 'read' ? usageKnown : asked.length ? knownOf(owing.answer) : 'read';
  // 填着的时候册有一次没读到，表单照上一次读到的接着办，不能收走。
  const lastRead = useRef({ rows, registers });
  if (parameters.answer?.kind === 'outcome') lastRead.current = { rows, registers };
  const known = lastRead.current;
  const toFix = rows.filter(({ gaps }) => gaps.length).length;
  const unsorted = parameters.answer?.kind === 'outcome' ? unsortedCodes(registers, codes ?? []) : [];
  const shown = shownItems(rows, place, search, chargeCodeWithCode);

  // ── 地址 ──
  const write = (next: FeeItemPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', feeItemPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: FeeItemPlace) =>
    leave(() => {
      setPlace(to);
      setOpened(null);
      write(to);
    });
  // 点名的那一项要等册读回来才知道在不在。
  const [wanted, setWanted] = useState('');
  useEffect(() => {
    if (!wanted || parameters.answer?.kind !== 'outcome') return;
    setWanted('');
    const row = rows.find(({ feeItem }) => feeItem === wanted);
    if (!row) {
      setOpened(null);
      return addToast({ type: 'warning', title: '没找到', message: `册上没有费用项目 ${wanted}` });
    }
    if (place.fix && !row.gaps.length && owingKnown === 'read') {
      setPlace({ fix: false });
      write({ fix: false });
    }
  }, [wanted, parameters.answer]);
  // 「要补」一条都没列出来时，要几样都读到了才算真没有。
  const read = [parameters, ...(place.fix && !toFix ? [usage, ...(asked.length ? [owing] : [])] : [])].find(({ answer }) => answer?.kind !== 'outcome') ?? parameters;
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = feeItemPlaceOf(hash);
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
      setOpened('row' in next ? next.row.feeItem : null);
      setForm({ ...next, key: (serial.current += 1) });
    });
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => {
    invalidateAnswers(['settlement']);
    invalidateAnswers(['pricing', 'charge-codes']);
  };
  const actsOf = (row: FeeItem): (SheetAction & { icon: LucideIcon })[] => {
    if (!mayWrite) return [];
    const { gaps } = row;
    const open = !row.confirmation || !row.attribution;
    return [
      { icon: PencilLine, label: row.name ? '改名' : '起名', title: row.name ? '各页显示的名称跟着变' : '各页现在只能显示编码', main: !row.name && !gaps.length, run: () => openForm({ kind: 'rename', row }) },
      ...(row.split?.form ? [] : [{ icon: Split, label: '定怎么分', title: '几件货一起的金额，照什么分到各件', run: () => openForm({ kind: 'split', row }) }]),
      { icon: Percent, label: '定没签收的收几成', title: '退回、终止、丢了、被监管处置的，各按原费用收几成', run: () => openForm({ kind: 'rates', row }) },
      ...(open ? [{ icon: CalendarCheck, label: !row.confirmation && !row.attribution ? '定几时算数、归在哪天' : row.confirmation ? '定归在哪天' : '定几时算数', title: gaps.length ? `${gapText(gaps)}，它的客户费用会停住` : '收客户的费用要用', main: gaps.length > 0, run: () => openForm({ kind: 'terms', row }) }] : []),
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
        addToast({ type: 'success', title: open.kind === 'add' || open.kind === 'rename' ? '登记好了' : '定好了', message, duration: message.length > 40 ? 6_000 : undefined });
        setForm(null);
      },
    };
    if (!('row' in open)) return <AddForm key={key} {...sheet} rows={known.rows} />;
    const { row } = open;
    if (open.kind === 'rename') return <RenameForm key={key} {...sheet} row={row} rows={known.rows} />;
    if (open.kind === 'terms') return <TermsForm key={key} {...sheet} row={row} />;
    if (open.kind === 'rates') return <RatesForm key={key} {...sheet} row={row} />;
    return <SplitForm key={key} {...sheet} row={row} rules={splitRulesOf(known.registers)} />;
  };
  const row = rows.find(({ feeItem }) => feeItem === opened);
  const side = form ? formOf(form) : row ? <FeeItemSheet key={row.feeItem} row={row} usage={usageKnown} owing={owingKnown} actions={actsOf(row)} onClose={() => setOpened(null)} /> : null;
  const pane = useSidePane('fee-items.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setOpened(null)), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, copies }: BookMenuRow) => {
    event.preventDefault();
    const on = rows.find(({ feeItem }) => feeItem === id);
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
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {place.fix ? <span className="type-body text-idpxyz-breadcrumb">在收客户的费用，缺的这几样定了才算得了数、进得了对账单</span> : null}
      {extra}
      {mayWrite && parameters.answer?.kind === 'outcome' ? (
        <Button type="button" size="sm" className={primaryActionClass} title="加一项归类，费用代码再归进来" onClick={() => openForm({ kind: 'add' })}>
          <FilePlus2 aria-hidden className="mr-1 h-3.5 w-3.5" />
          登一项费用
        </Button>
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
          search={{ ref: searchRef, value: search, label: '检索', title: feeItemsHint, placeholder: feeItemsHint, onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: refreshed, busy: parameters.fetching || usage.fetching || owing.fetching }}
        />
        <TaskBar tasks={toFix || place.fix ? [{ task: 'fix' as const, text: toFix ? `要补 ${toFix} 项` : '要补', why: '在收客户的费用，却没定几时算数或归在哪天：费用会停住' }] : []} task={place.fix ? 'fix' : ''} onTask={(next) => goTo({ fix: next === 'fix' })}>
          {rows.length ? <span className="text-idpxyz-text">{`${rows.length} 项，归了 ${rows.reduce((sum, { codes: mine }) => sum + mine.length, 0)} 个费用代码`}</span> : null}
          {unsorted.length ? (
            <a className={linkClass} href={codeTaskHash('sort')} title={unsorted.map(chargeCodeWithCode).join('、')}>
              {`还有 ${unsorted.length} 个在用的费用代码没归类`}
            </a>
          ) : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          <FeeItemTable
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
            reading={usageKnown === 'reading'}
            missed={parameters.answer?.kind !== 'outcome' ? [] : [...(usageKnown === 'missed' ? [{ what: '费用代码在哪些价格表上用着', retry: usage.retry }] : []), ...(usageKnown === 'read' && owingKnown === 'missed' ? [{ what: '先前算出来的客户费用还有哪些在等', retry: owing.retry }] : [])]}
            fixing={place.fix}
            hands={mayWrite}
            onAct={mayWrite ? (kind, row) => openForm({ kind, row }) : undefined}
            onAll={() => goTo({ fix: false })}
            onClear={() => goTo({ fix: false })}
            onAdd={() => openForm({ kind: 'add' })}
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
