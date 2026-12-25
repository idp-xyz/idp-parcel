import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeft, CircleHelp, Copy, Eye, FileSpreadsheet, Layers, Pencil } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import { mayMakeDecision, voucherPostingDecision, voucherPreparationDecision } from '../operator-grants';
import { Only, type BookMenuRow } from '../operations/book';
import { useNameDirectory } from '../party/RefLink';
import { filterSelectClass } from '../party/detail-primitives';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { KeyTable, useCopy } from '../party/party-workspace-parts';
import { useRegisterList } from '../party/register-list';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { useChargeCodeCatalogue } from '../pricing/use-charge-code-catalogue';
import { formatMoney } from '../settlement/money';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { listLedgerBooks, listVouchers, previewVouchers, type VoucherBatchMove, type VoucherBatchRecord } from '../settlement/voucher-api';
import type { Settled } from '../shipment-request/shipment-draft';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useHeldGrants } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { GenerateForm, MoveForm } from './VoucherForms';
import { isPeriod, showOfTask, voucherPlaceHash, voucherPlaceOf, vouchersPage, voucherTasks, type VoucherPlace, type VoucherShow, type VoucherTask } from './vouchers-address';
import { loadBatches, loadCompanies, type Company } from './vouchers-books';
import { batchName, batchPill, gapKey, holdOf, monthName, pickedNumbers, taskWords, thisMonth, vouchersTotal } from './vouchers-words';
import { BatchSheet, GapSheet, VoucherSheet } from './VoucherSheets';
import { BatchesTable, BatchVouchersTable, CompaniesTable, DraftTable, GapsTable, voucherHints } from './VoucherTables';

const info = moduleInfoById[vouchersPage];
const views: readonly WorkspaceView<VoucherShow>[] = [
  { id: 'draft', label: '出凭证', icon: FileSpreadsheet, title: '这个月确认了的费用、赔付、应付、追偿和收付款，编成凭证看一遍再生成' },
  { id: 'batches', label: '出过的批次', icon: Layers, title: '生成过的每一批：下载导入文件，登记财务系统里入了账没有' },
];
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = ({ show, task, entity, period, only, batch }: VoucherPlace, search: string) => JSON.stringify([show, task, entity, period, only, batch, search]);
/** 哪个月。年份要敲四下、月份要敲两下：敲到一半的先留在格子里，成了一个月才换过去。 */
function MonthPick({ value, onPick }: { value: string; onPick: (month: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input type="month" aria-label="哪个月" title="凭证记进哪个会计期间" className={filterSelectClass} value={text} onChange={(event) => (setText(event.target.value), isPeriod(event.target.value) && event.target.value !== value ? onPick(event.target.value) : undefined)} onBlur={() => setText(value)} />;
}
type OpenForm = { kind: 'generate' } | { kind: 'move'; move: VoucherBatchMove; batch: VoucherBatchRecord };
const nothingPicked: ReadonlySet<number> = new Set();

/** 记账凭证：一家公司一个月的结算结果编成凭证，看过、补齐、生成一批，下载去财务系统导入，入了账回来登记。总账还在财务系统里。 */
export function VouchersPage() {
  const held = useHeldGrants();
  // 金额照币种目录的小数位写，缺口里的费用代码与费用项目照目录上的名称写：读回来时重画一次。
  useRefdataNames();
  useChargeCodeCatalogue();
  useFeeItemNames();
  const { legalEntities } = useNameDirectory();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<VoucherPlace>(() => voucherPlaceOf(ownHash()));
  const { show, task } = place;
  const [opened, setOpened] = useTabViewState<string | null>('vouchers.picked', null, false);
  const lastLook = useTabViewRef('vouchers.look', '');
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [ticks, setTicks] = useState({ digest: '', numbers: nothingPicked });
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  // 从别处点进来的看的是整队：每进来一次换一张新表，不带着上回翻到第几页。
  const [landing, setLanding] = useState(0);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const hands = { mayPost: mayMakeDecision(held, voucherPostingDecision), mayPrepare: mayMakeDecision(held, voucherPreparationDecision) };

  // ── 哪家公司、哪个月 ──
  const register = useRegisterList(loadCompanies);
  const books = useAnswer(['settlement', 'ledger-books'], listLedgerBooks);
  const standing = useAnswer(['settlement', 'voucher-standing'], () => loadBatches({ pageSize: 20 }));
  const batches = standing.answer?.kind === 'outcome' ? standing.answer.body : undefined;
  const ledgers = books.answer?.kind === 'outcome' ? books.answer.body.books : [];
  const companies: Company[] = (register.answer?.kind === 'outcome' ? register.answer.body : []).map((each) => ({ ...each, book: ledgers.find(({ legalEntity }) => legalEntity === each.id), standing: batches?.standings.find(({ legalEntity }) => legalEntity === each.id) }));
  // 还没读到的（正在读的不算）与没有的分开说。
  const missed = { books: !!books.answer && books.answer.kind !== 'outcome', standings: !!standing.answer && standing.answer.kind !== 'outcome' };
  const alone = companies.length === 1 ? companies[0] : undefined;
  // 停用了的公司出过的批次也在册上：那时一行要写是哪家的。
  const mixed = !!batches?.standings.some(({ legalEntity }) => legalEntity !== alone?.id);
  const company = companies.find(({ id }) => id === place.entity) ?? alone;
  const nameOf = (id: string) => companies.find((each) => each.id === id)?.name ?? legalEntities.get(id) ?? id;
  const period = place.period || thisMonth(serverNow());
  const drafting = show === 'draft' && !!company;
  const draft = useAnswer(['settlement', 'voucher-preview', company?.id ?? '', period], () => previewVouchers(company?.id ?? '', period), { enabled: drafting, fresh: true });
  const body = drafting && draft.answer?.kind === 'outcome' ? draft.answer.body : undefined;
  const ready = body && !holdOf(body.outcome, period) ? body : undefined;
  const all = ready?.vouchers ?? [];
  // 勾的是那一份上的号：重新编过就不再指着原来那几张。
  const picked = ready && ticks.digest === ready.digest ? ticks.numbers : nothingPicked;
  const inside = useAnswer(['settlement', 'vouchers', place.batch], () => listVouchers(place.batch), { enabled: show === 'batches' && !!place.batch });
  const batch = inside.answer?.kind === 'outcome' ? inside.answer.body : undefined;
  const waiting = company && !alone ? (company.standing?.waiting ?? 0) : (batches?.standings.reduce((sum, each) => sum + each.waiting, 0) ?? 0);
  const countOf = (each: VoucherTask) => (each === 'post' ? waiting : (ready?.blocked ?? 0));

  // ── 地址 ──
  const write = (next: VoucherPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', voucherPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (change: Partial<VoucherPlace>, open: string | null = null, /** 往里走一层：搜的是哪家、哪一批，进去看凭证就不合用了。 */ inward = false) =>
    leave(() => {
      if (inward) setSearch('');
      const to = { ...place, task: '' as const, only: '', batch: '', ...change };
      setPlace(to);
      setOpened(open);
      write(to);
    });
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = voucherPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setLanding((now) => now + 1);
      setPlace(to);
      write(to);
      setOpened(open || null);
    });
  };
  const noted = useRef<() => void>(() => undefined);
  noted.current = useAddressArrival(arrive);
  useEffect(() => {
    const open = hashQueryValue(ownHash(), 'open');
    // 回到原来那一份的接着看；从别处点进来的，上回开着的那一张不一定在这一份里。
    if (open || lastLook.current !== lookAt(place, search)) setOpened(open || null);
    write(place);
  }, []);
  useEffect(() => {
    lastLook.current = lookAt(place, search);
  }, [place, search]);

  // ── 右栏 ──
  const openForm = (next: OpenForm, beside: string | null = opened) =>
    leave(() => {
      setOpened(beside);
      setForm({ ...next, key: (serial.current += 1) });
    });
  // 开着表单时点别处先问一句；点的就是手上这一行，只收起表单、回到它的详情。
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => invalidateAnswers(['settlement']);
  const onMove = (move: VoucherBatchMove, row: VoucherBatchRecord) => openForm({ kind: 'move', move, batch: row }, row.batch);
  const onLook = (id: string) => goTo({ show: 'batches', batch: id }, null, true);
  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const { key } = open;
    const sheet = {
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onDone: (message: string, results: readonly Settled[]) => {
        guard.settle();
        refreshed();
        addToast({ type: 'success', title: open.kind === 'generate' ? '凭证生成好了' : '办好了', message, duration: message.length > 40 ? 6_000 : undefined });
        // 下一步是下载去导入：直接打开刚生成的那一批。
        if (open.kind === 'generate') goTo({ show: 'batches' }, results[0]?.opens ?? null);
      },
    };
    if (open.kind === 'move') return <MoveForm key={key} {...sheet} move={open.move} batch={open.batch} company={nameOf(open.batch.legalEntity)} />;
    return company ? <GenerateForm key={key} {...sheet} company={company} period={period} now={ready} picked={picked} /> : null;
  };
  const sheetOf = (id: string): ReactNode => {
    const onClose = () => setOpened(null);
    if (show === 'batches' && !place.batch) return <BatchSheet key={id} id={id} nameOf={nameOf} books={ledgers} hands={hands} onMove={onMove} onLook={onLook} onClose={onClose} />;
    if (show === 'batches') {
      const voucher = batch?.vouchers.find(({ number }) => String(number) === id);
      return voucher && batch ? <VoucherSheet key={id} voucher={voucher} number={voucher.number} book={batch.batch.bookCurrency} batch={place.batch} onClose={onClose} /> : null;
    }
    if (task === 'gaps') {
      const gap = ready?.gaps.find((each) => gapKey(each) === id);
      return gap && company ? <GapSheet key={id} gap={gap} entity={company.id} onClose={onClose} /> : null;
    }
    const voucher = all.find(({ number }) => String(number) === id);
    return voucher ? <VoucherSheet key={id} voucher={voucher} number={picked.size ? pickedNumbers(all, picked, ready?.firstNumber ?? 1).get(voucher.number) : voucher.number} book={ready?.bookCurrency ?? ''} onClose={onClose} /> : null;
  };
  const side = form ? formOf(form) : opened ? sheetOf(opened) : null;
  const pane = useSidePane('vouchers.split.layout', { open: !!side, min: 460 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : setOpened(null)), onHelp: () => setHelping(true) });
  const onMenu = (event: MouseEvent, { id, copies, steps }: BookMenuRow) => {
    event.preventDefault();
    const entries: SupplyMenuEntry[] = [
      ...steps.map((step) => ({ icon: Pencil, label: step.label, run: step.run })),
      ...(steps.length ? (['separator'] as const) : []),
      ...(show === 'draft' && !company ? [] : [{ icon: Eye, label: '看详情', hint: 'Enter', run: () => pick(id) }]),
      ...copies.map(({ label, value }) => ({ icon: Copy, label: `复制${label}`, run: () => copy(label, value) })),
    ];
    setMenu({ x: event.clientX, y: event.clientY, label: '可以做的事', entries });
  };

  // ── 列表 ──
  const choosing = show === 'draft' && !company;
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {place.batch ? (
        <>
          <Button type="button" size="sm" variant="ghost" onClick={() => goTo({}, place.batch)}>
            <ArrowLeft aria-hidden className="mr-1 h-3.5 w-3.5" />
            回到各批
          </Button>
          {batch ? (
            <span className="flex items-center gap-2 type-body text-idpxyz-textBright">
              {`${batchName(batch.batch)}${alone ? '' : `，${nameOf(batch.batch.legalEntity)}`}`}
              <StatusPill {...batchPill(batch.batch)} />
            </span>
          ) : null}
        </>
      ) : choosing ? (
        <span className="type-body text-idpxyz-breadcrumb">凭证按公司各出各的，先选一家</span>
      ) : companies.length > 1 ? (
        show === 'batches' ? (
          <Only label="哪家公司" all="各家公司" options={companies.map(({ id, name }) => ({ value: id, label: name }))} value={company?.id ?? ''} onChange={(entity) => goTo({ entity, task, only: place.only })} />
        ) : (
          <select aria-label="哪家公司" className={filterSelectClass} value={company?.id ?? ''} onChange={(event) => goTo({ entity: event.target.value })}>
            {companies.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            <option value="">看各家公司</option>
          </select>
        )
      ) : null}
      {drafting ? <MonthPick value={period} onPick={(month) => goTo({ period: month })} /> : null}
      {task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null}
      {extra}
      {drafting && !task && all.length ? (
        hands.mayPrepare ? (
          <span role="group" aria-label="生成" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
            {picked.size ? `勾了 ${picked.size} 张，合计 ${formatMoney(vouchersTotal(all.filter(({ number }) => picked.has(number))), ready?.bookCurrency ?? '')}` : null}
            <Button type="button" size="sm" className={primaryActionClass} title={picked.size ? '只生成勾着的几张，没勾的留着' : '看一遍合计与凭证号，生成一批；只想先出几张的，勾上再生成'} onClick={() => openForm({ kind: 'generate' })}>
              {picked.size && picked.size < all.length ? `生成这 ${picked.size} 张` : `生成 ${all.length} 张`}
            </Button>
            {picked.size ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setTicks({ digest: '', numbers: nothingPicked })}>
                不勾了
              </Button>
            ) : null}
          </span>
        ) : (
          <span className="type-body text-idpxyz-breadcrumb" title="要有「生成记账凭证」的权限，请管理员在「操作者与授予」里授予">
            你只能看，不能生成
          </span>
        )
      ) : null}
    </ListBar>
  );
  const table = { search, onSearch: setSearch, picked: opened, onPick: pick, aside: !!side, blind: false, head: bar, onMenu };
  const refused = standing.answer?.kind === 'callerProblem' ? standing.answer : null;
  const list = (): ReactNode => {
    // 看不全客户的人哪一家都出不了、看不了：直接说清，不让人选了公司才知道。
    if (choosing) return <CompaniesTable key={`companies/${landing}`} {...table} picked={null} onPick={(id) => id && goTo({ entity: id }, null, true)} companies={companies} read={{ answer: refused ?? (register.answer?.kind === 'outcome' && (!standing.answer || !books.answer) ? null : register.answer), retry: () => (register.retry(), standing.retry(), books.retry()) }} unread={missed} onBatches={(entity) => goTo({ show: 'batches', entity })} />;
    if (show === 'draft') {
      const read = { answer: draft.answer, retry: draft.retry };
      if (task === 'gaps') return <GapsTable key={`gaps/${landing}`} {...table} gaps={ready?.gaps ?? []} entity={company?.id ?? ''} read={read} onAll={() => goTo({})} />;
      return <DraftTable key={`draft/${company?.id}/${landing}`} {...table} body={body} read={read} period={period} entity={company?.id ?? ''} ticked={picked} onTicks={hands.mayPrepare ? (numbers) => setTicks({ digest: ready?.digest ?? '', numbers }) : undefined} onGaps={() => goTo({ task: 'gaps' })} onMonth={(month) => goTo({ period: month })} />;
    }
    if (place.batch) return <BatchVouchersTable key={`batch/${place.batch}/${landing}`} {...table} vouchers={batch?.vouchers ?? []} book={batch?.batch.bookCurrency ?? ''} read={{ answer: inside.answer, retry: inside.retry }} />;
    return (
      <BatchesTable
        key={`batches/${task}/${landing}`}
        {...table}
        place={{ ...place, entity: alone ? '' : (company?.id ?? '') }}
        nameOf={nameOf}
        several={mixed && (!!alone || !company)}
        hands={hands}
        onOnly={(only) => goTo({ only })}
        onClear={() => goTo({ entity: '' })}
        onAll={() => goTo({})}
        onMove={onMove}
        onDraft={() => goTo({ show: 'draft' })}
        onLook={onLook}
      />
    );
  };
  const hint = choosing ? 'companies' : task === 'gaps' ? 'gaps' : show === 'draft' || place.batch ? 'draft' : 'batches';

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead<VoucherShow>
          title={info.title}
          hint={info.summary}
          views={views}
          view={show}
          onView={(next) => goTo({ show: next })}
          search={{ ref: searchRef, value: search, label: '检索', title: voucherHints[hint], placeholder: voucherHints[hint], onChange: setSearch }}
          onHelp={() => setHelping(true)}
          refresh={{ run: refreshed, busy: standing.fetching || draft.fetching }}
        />
        <TaskBar
          tasks={voucherTasks.filter((each) => task === each || countOf(each)).map((each) => ({ task: each, text: countOf(each) ? `${taskWords[each].text} ${countOf(each)} ${taskWords[each].unit}` : taskWords[each].text, why: taskWords[each].why }))}
          task={task}
          onTask={(next) => goTo(next ? { show: showOfTask(next), task: next } : {})}
        >
          {ready ? (
            <span role="status" className="text-idpxyz-text">
              {all.length ? `${monthName(period)}能出 ${all.length} 张，合计 ${formatMoney(vouchersTotal(all), ready.bookCurrency ?? '')}，来自 ${ready.sources} 条业务；` : ''}
              {`算到 ${ready.closing ?? ''}`}
              {ready.deferred ? `；一批最多收 5 万条业务，还有 ${ready.deferred} 条留给下一批` : ''}
            </span>
          ) : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '办理' : '详情'} refreshing={false} side={side}>
          {list()}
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
