import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Building2, CircleHelp, CirclePlay, Clock3, Copy, Eye, PencilLine, Truck, UserRound, UserRoundPlus, type LucideIcon } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers, useAnswer } from '../../query/answers';
import { useAddressKeyword, type WorkbenchHeadParts } from '../../templates';
import { hashQueryValue } from '../../templates/address-query';
import { useAddressArrival, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewRef, useTabViewState } from '../../templates/workspace-view-state';
import type { ApiResult } from '../catalogue-api';
import { itemChoices } from '../charge-codes/charge-codes-words';
import type { SheetAction } from '../customs/CustomsSheets';
import { Only, type BookMenuRow } from '../operations/book';
import { useTransportNames } from '../operations/use-transport-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import '../party/supplier-workspace.css';
import { policiesHash } from '../party/commercial-policies-address';
import { KeyTable, linkClass, useCopy } from '../party/party-workspace-parts';
import { refHash } from '../party/ref-links';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { ListBar, TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead, type WorkspaceView } from '../party/WorkspaceFrame';
import { listSettlementParameters } from '../settlement/api';
import { feeItemWithCode } from '../settlement/fee-item-names';
import type { SettlementParameterRow } from '../settlement/parameters';
import { useFeeItemNames } from '../settlement/use-fee-item-names';
import { ReadAgain } from '../shipment-request/label-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useSheetKeys } from '../shipment-request/use-sheet-keys';
import { useRegistryWriteGrant } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import { auditorText } from './auditors';
import { AdmitForm, BasisForm, ConversionForm, ResumeForm, TriggerForm } from './CompanyForm';
import { CustomerForm, CutoffForm } from './CustomerForms';
import { CompanySheet, CustomerSheet, elsewhere, StallSheet, SupplierSheet } from './ParameterSheets';
import { companyText, CompanyTable, CustomersTable, hints, StallsTable, stallSide, stallTitle, SuppliersTable, type Names } from './ParameterTables';
import { everyCustomer, parameterPlaceHash, parameterPlaceOf, parametersPage, parameterTasks, showOfTask, type ParameterPlace, type ParameterShow, type ParameterTask } from './settlement-parameters-address';
import { customerParts, needsAuditor, rowsFor, type CustomerPart } from './settlement-parameters-draft';
import { loadAgreements, loadContracts, loadPolicies } from './settlement-parameters-run';
import { accountIds, basesOf, causeChoices, companyRowsOf, conversionsOf, customerRowsOf, openingFor, sameCause, stallCause, stallsOf, supplierRowsOf, unsettledContracts, type CompanyRow, type CustomerRow, type Stall, type SupplierRow } from './settlement-parameters-words';
import { SupplierForm } from './SupplierForm';

const info = moduleInfoById[parametersPage];
const views: readonly WorkspaceView<ParameterShow>[] = [
  { id: 'customers', label: '客户', icon: UserRound, title: '每家客户记到哪个账户、几时计费、几点截单、多久出一张对账单' },
  { id: 'suppliers', label: '供应商', icon: Truck, title: '每家供应商的应付记到哪、谁审账单、多少钱以上要升级' },
  { id: 'company', label: '全公司', icon: Building2, title: '费用确认、截单出账放不放行，成本记哪项费用，毛利怎么算' },
];
const taskWords: Readonly<Record<ParameterTask, { text: (count: number) => string; idle: string; why: string }>> = {
  stalled: { text: (count) => `停着的计费 ${count} 笔`, idle: '停着的计费', why: '缺了一样，费用或成本算到一半停住了；补上以后多数会自己接着算' },
  account: { text: (count) => `客户要补 ${count} 户`, idle: '客户要补', why: '还没开户，或几时计费、截单、出账没定齐' },
  supplier: { text: (count) => `供应商要补 ${count} 家`, idle: '供应商要补', why: '应付账户、谁审账单、升级的金额没定齐，账单审不下去' },
  company: { text: (count) => `全公司要补 ${count} 样`, idle: '全公司要补', why: '定一次管全公司，没定的那一步走不动' },
};
type OpenForm =
  | { kind: 'customer'; rows: readonly CustomerRow[]; wanted?: CustomerPart }
  | { kind: 'cutoff'; rows: readonly CustomerRow[] }
  | { kind: 'supplier'; row: SupplierRow }
  | { kind: 'company'; row: CompanyRow; rows: readonly CompanyRow[] }
  | { kind: 'resume'; rows: readonly Stall[] };
const noRows: readonly SettlementParameterRow[] = [];
/** 只记勾了哪几行：办的时候照册上此刻的。 */
const noTicks: ReadonlyMap<string, never> = new Map<string, never>();
/** 眼前看的是哪里、搜着什么；再进来时对得上，才算是回到原处。 */
const lookAt = (place: ParameterPlace, search: string) => JSON.stringify([place, search]);
const bodyOf = <T,>(answer: ApiResult<T> | null): T | null => (answer?.kind === 'outcome' ? answer.body : null);
const holds = (search: string, texts: readonly (string | undefined)[]) => {
  const text = texts.join('\n').toLowerCase();
  return search.trim().toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

/** 结算参数：客户、供应商、全公司各要定哪几样，定了账务才走得动；停着的计费在这里看缺什么、补上、续办。 */
export function SettlementParametersPage() {
  const { mayWrite, settled } = useRegistryWriteGrant();
  const { addToast } = useToast();
  const copy = useCopy();
  const ownHash = useOwnHash();
  const [search, setSearch] = useAddressKeyword();
  const [place, setPlace] = useState<ParameterPlace>(() => parameterPlaceOf(ownHash()));
  const [opened, setOpened] = useTabViewState<string | null>('settlement-parameters.picked', null, false);
  const lastLook = useTabViewRef('settlement-parameters.look', '');
  const [ticked, setTicked] = useState(noTicks);
  const [form, setForm] = useState<(OpenForm & { key: number }) | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const serial = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guard = useLeaveGuard(() => setForm(null));
  const { leave } = guard;
  const { show, task, cause } = place;

  // ── 册 ──
  // 要不要定得对着合同、结算政策与供应商协议看：它们在别的页发布，进来就重读一次。
  const parameters = useAnswer(['settlement', 'parameters'], listSettlementParameters, { fresh: true });
  const policies = useAnswer(['party', 'settling-policies'], loadPolicies, { fresh: true });
  const contracts = useAnswer(['party', 'settling-contracts'], loadContracts, { fresh: true });
  const agreements = useAnswer(['party', 'settling-agreements'], loadAgreements, { fresh: true });
  const read = bodyOf(parameters.answer)?.rows ?? null;
  // 填着的时候册有一次没读到，表单照上一次读到的接着办，不能收走。
  const last = useRef({ rows: read, policies: bodyOf(policies.answer), contracts: bodyOf(contracts.answer), agreements: bodyOf(agreements.answer) });
  last.current = { rows: read ?? last.current.rows, policies: bodyOf(policies.answer), contracts: bodyOf(contracts.answer), agreements: bodyOf(agreements.answer) };
  const known = last.current.rows ?? noRows;
  // 一次都没读到过（读不了的账号也是），就说不出缺什么。
  const blank = !last.current.rows;
  const [now] = useState(() => new Date());
  const stalls = useMemo(() => stallsOf(known), [known]);
  // 续办着的那几件办成以后就不在册上了，名字照样要认得。
  const numbers = useParcelNumbers([...new Set([...stalls, ...(form?.kind === 'resume' ? form.rows : [])].flatMap(({ parcel }) => (parcel ? [parcel] : [])))]);
  // 停在「还没开结算账户」的是哪几家的货：早先的合同到期了，也要给他们开得了。没认出是谁的是空串，还在读的先不算。
  const waiting = [...new Set(stalls.flatMap(({ cause, parcel }) => (stallCause(cause).fix !== 'account' ? [] : (numbers(parcel).customerAccountId ?? (numbers(parcel).unread && !numbers(parcel).note ? [] : '')))))];
  const customers = useMemo(() => customerRowsOf(known, last.current.policies, last.current.contracts, now, waiting), [known, policies.answer, contracts.answer, waiting.join('|')]);
  const unsettled = useMemo(() => unsettledContracts(last.current.policies, last.current.contracts, now), [policies.answer, contracts.answer]);
  const [named, setNamed] = useState('');
  const suppliers = useMemo(() => supplierRowsOf(known, last.current.agreements, now, named), [known, agreements.answer, named]);
  const company = useMemo(() => companyRowsOf(known, last.current.agreements, now), [known, agreements.answer]);
  const bases = basesOf(known);
  const conversions = conversionsOf(known);
  const settledCustomers = !!policies.answer && !!contracts.answer;
  const settledSuppliers = !!agreements.answer;
  const missedCustomers = !blank && settledCustomers && (!last.current.policies || !last.current.contracts);
  const missedSuppliers = !blank && settledSuppliers && !last.current.agreements;

  // ── 名称 ──
  useFeeItemNames();
  useRefdataNames();
  const operators = useOperatorNames();
  const transport = useTransportNames();
  const names: Names = {
    party: (id) => transport.parties.get(id) ?? id,
    entity: (id) => transport.who(id),
    auditor: (id) => auditorText(id, operators),
    parcel: (id) => numbers(id).documentNumber ?? id,
  };

  // ── 眼前的几行 ──
  const customerTexts = (row: CustomerRow) => [names.party(row.customer), row.customer, row.account, names.entity(row.entity), row.entity, row.currency, row.policy, ...row.contracts.map(({ objectId }) => objectId)];
  const supplierTexts = (row: SupplierRow) => [names.party(row.supplier), row.supplier, names.entity(row.entity), row.entity, names.auditor(row.auditor), ...row.payables.flatMap(({ currency, account }) => [currency, account]), ...row.agreements.map(({ objectId }) => objectId)];
  const companyTexts = (row: CompanyRow) => [row.title, row.why, companyText(row, bases, conversions), row.feeItem, ...row.suppliers.flatMap((id) => [id, names.party(id)])];
  const stallTexts = (row: Stall) => [stallTitle(row, names), stallSide(row, names), stallCause(row.cause).short, row.subject, row.parcel, row.account, row.supplier, row.scope, row.agreement];
  const byWait = <Row extends { gaps: readonly unknown[]; idle: boolean }>(rows: readonly Row[], nameOf: (row: Row) => string) => [...rows].sort((a, b) => Number(!a.gaps.length) - Number(!b.gaps.length) || Number(a.idle) - Number(b.idle) || nameOf(a).localeCompare(nameOf(b), 'zh-CN', { numeric: true }));
  const shownCustomers = byWait(customers.filter((row) => (!task || row.gaps.length) && holds(search, customerTexts(row))), ({ customer }) => names.party(customer));
  const shownSuppliers = byWait(suppliers.filter((row) => (!task || row.gaps.length) && holds(search, supplierTexts(row))), ({ supplier }) => names.party(supplier));
  const shownCompany = company.filter((row) => (!task || row.state === 'missing') && holds(search, companyTexts(row)));
  const shownStalls = stalls.filter((row) => (!cause || sameCause(row.cause, cause)) && holds(search, stallTexts(row)));
  const counts: Readonly<Record<ParameterTask, number>> = {
    stalled: stalls.length,
    account: settledCustomers && !blank ? customers.filter(({ gaps }) => gaps.length).length : 0,
    supplier: settledSuppliers && !blank ? suppliers.filter(({ gaps }) => gaps.length).length : 0,
    company: settledSuppliers && !blank ? company.filter(({ state }) => state === 'missing').length : 0,
  };

  // ── 地址 ──
  const write = (next: ParameterPlace) => {
    if (ownHash()) window.history.replaceState(window.history.state, '', parameterPlaceHash(window.location.hash, next));
    noted.current();
  };
  const goTo = (to: ParameterPlace, open: string | null = null) =>
    leave(() => {
      setPlace(to);
      setTicked(noTicks);
      setOpened(open);
      write(to);
    });
  // 点名的那一行要等册读回来才知道在不在。
  const [wanted, setWanted] = useState('');
  const keysOf = (at: ParameterShow): readonly string[] => (at === 'customers' ? customers : at === 'suppliers' ? suppliers : at === 'company' ? company : stalls).map(({ key }) => key);
  useEffect(() => {
    if (!wanted || !read || ((show === 'customers' || show === 'stalls') && !settledCustomers) || (show !== 'customers' && show !== 'stalls' && !settledSuppliers)) return;
    // 从账单点名过来的供应商，协议不在用、什么都没登过，也要给它定得了审核人。
    const [supplier, entity] = wanted.split('|');
    if (show === 'suppliers' && entity && named !== wanted && !keysOf(show).includes(wanted) && (!transport.parties.size || transport.parties.has(supplier))) return setNamed(wanted);
    setWanted('');
    if (!keysOf(show).includes(wanted)) {
      setOpened(null);
      return addToast({ type: 'warning', title: '没找到', message: show === 'stalls' ? '这一笔已经不停着了' : `册上没有 ${wanted}` });
    }
    const shown = { customers: shownCustomers, suppliers: shownSuppliers, company: shownCompany, stalls: shownStalls }[show];
    if (!shown.some(({ key }) => key === wanted)) {
      setSearch('');
      const whole = { ...place, task: show === 'stalls' ? place.task : ('' as const), cause: '' };
      setPlace(whole);
      write(whole);
    }
  }, [wanted, named, parameters.answer, policies.answer, contracts.answer, agreements.answer]);
  const arrive = () => {
    const hash = ownHash();
    if (!hash) return;
    const to = parameterPlaceOf(hash);
    const open = hashQueryValue(hash, 'open');
    // 先把地址写回眼前这一份：正填着的没答应放下，就不留一个和页面对不上的。
    write(place);
    leave(() => {
      setPlace(to);
      setTicked(noTicks);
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

  // ── 要办的 ──
  const openForm = (next: OpenForm) =>
    leave(() => {
      setOpened('row' in next ? next.row.key : next.rows.length === 1 ? next.rows[0].key : null);
      setForm({ ...next, key: (serial.current += 1) });
    });
  const pick = (next: string | null) => leave(() => (form && !next ? undefined : setOpened(next)));
  const refreshed = () => {
    invalidateAnswers(['settlement']);
    for (const register of [policies, contracts, agreements]) register.retry();
  };
  type Action = SheetAction & { icon: LucideIcon };
  const customerActs = (row: CustomerRow): Action[] => {
    if (!mayWrite) return [];
    const rest = customerParts.some((part) => rowsFor(part, [row]).length);
    return [
      ...(row.cutoff && row.account ? [{ icon: Clock3, label: '改截单时间', title: '只管改了以后的费用', run: () => openForm({ kind: 'cutoff', rows: [row] }) }] : []),
      ...(!row.account ? [{ icon: UserRoundPlus, label: '开户', title: '开结算账户，连同几时计费、截单、出账一次定完', main: true, run: () => openForm({ kind: 'customer', rows: [row] }) }] : rest ? [{ icon: PencilLine, label: row.gaps.length ? '接着定' : '再定几样', title: '还没定的几样', main: row.gaps.length > 0, run: () => openForm({ kind: 'customer', rows: [row] }) }] : []),
    ];
  };
  const supplierActs = (row: SupplierRow): Action[] => {
    if (!mayWrite) return [];
    const whole = !row.gaps.length && !needsAuditor(row) && !row.open.length;
    return [{ icon: PencilLine, label: whole ? '加一种币的账户' : '定应付与审核', title: whole ? '这家另有别的币种的账单' : '应付账户、谁审账单、多少钱以上要升级', main: !whole, run: () => openForm({ kind: 'supplier', row }) }];
  };
  const fixCompany = (row: CompanyRow) => openForm({ kind: 'company', row, rows: row.kind === 'trigger' ? [row, ...company.filter((each) => each.kind === 'trigger' && each.state === 'missing' && each.key !== row.key)] : [row] });
  const companyActs = (row: CompanyRow): Action[] => (!mayWrite || (row.state === 'set' && row.kind !== 'conversion') ? [] : [{ icon: PencilLine, label: row.kind === 'confirm' || row.kind === 'cut' ? '放行' : row.state === 'set' ? '再加一种外币' : '去定', title: row.title, main: row.state === 'missing', run: () => fixCompany(row) }]);
  const readCustomers = () => {
    policies.retry();
    contracts.retry();
  };
  /** 停着的缺的那一样在这一页补得了的，开哪张表单；补不了的是空的。 */
  const fixOf = (stall: Stall): { label: string; run: () => void } | null => {
    const { fix } = stallCause(stall.cause);
    // 要开哪一户、要不要带价格范围都照合同看，没读到就先去读。
    if (missedCustomers && (fix === 'account' || fix === 'moment')) return { label: '再读合同', run: readCustomers };
    if (fix === 'account') {
      const rows = openingFor(customers, numbers(stall.parcel).customerAccountId ?? '');
      return rows.length ? { label: '去开户', run: () => (rows.length === 1 ? openForm({ kind: 'customer', rows }) : goTo({ show: 'customers', task: 'account', cause: '' })) } : null;
    }
    if (fix === 'moment' || fix === 'reweigh') {
      const row = customers.find(({ account }) => account && account === stall.account);
      const lacks = row && (fix === 'moment' ? !row.moment : row.reweigh === undefined);
      return row && lacks ? { label: fix === 'moment' ? '定几时计费' : '定调不调', run: () => openForm({ kind: 'customer', rows: [row], wanted: fix }) } : null;
    }
    if (fix === 'trigger') {
      const row = company.find(({ reason }) => reason === stall.moment);
      return row && !row.feeItem ? { label: '定记哪项费用', run: () => fixCompany(row) } : null;
    }
    return null;
  };
  /** 列表那一行上的一步：这一页补得了的开表单，补不了的去补它的那一页。 */
  const stepOf = (row: Stall): { label: string; run: () => void } | null => {
    const { fix } = stallCause(row.cause);
    const place = elsewhere[fix];
    if (place) return { label: place.short, run: () => leave(() => void (window.location.hash = place.href)) };
    // 缺的那一样已经定上了、却还停着：剩下的一步是续办。
    return fixOf(row) ?? (fix === 'none' ? null : { label: '续办', run: () => openForm({ kind: 'resume', rows: [row] }) });
  };
  const stallActs = (row: Stall): Action[] => {
    if (!mayWrite) return [];
    const fix = fixOf(row);
    return [
      { icon: CirclePlay, label: '续办', title: '缺的已经补上，让系统现在再算一次', main: !fix && stallCause(row.cause).fix !== 'none', run: () => openForm({ kind: 'resume', rows: [row] }) },
      ...(fix ? [{ icon: PencilLine, label: fix.label, title: stallCause(row.cause).text, main: true, run: fix.run }] : []),
    ];
  };

  const formOf = (open: OpenForm & { key: number }): ReactNode => {
    const sheet = {
      onDirty: guard.onDirty,
      onClose: () => leave(refreshed),
      onDone: (message: string) => {
        guard.settle();
        refreshed();
        addToast({ type: 'success', title: open.kind === 'resume' ? '续办了' : '登记好了', message, duration: message.length > 40 ? 6_000 : undefined });
        setTicked(noTicks);
        setForm(null);
      },
    };
    const { key } = open;
    switch (open.kind) {
      case 'customer':
        return <CustomerForm key={key} {...sheet} rows={open.rows} all={customers.filter(({ account }) => account)} accounts={accountIds(known)} payers={[...transport.parties].map(([value, label]) => ({ value, label }))} names={names} wanted={open.wanted} />;
      case 'cutoff':
        return <CutoffForm key={key} {...sheet} row={open.rows[0]} names={names} />;
      case 'supplier':
        return <SupplierForm key={key} {...sheet} row={open.row} all={suppliers} accounts={accountIds(known)} operators={operators} names={names} />;
      case 'resume':
        return <ResumeForm key={key} {...sheet} rows={open.rows} names={names} />;
      case 'company':
        if (open.row.kind === 'trigger') return <TriggerForm key={key} {...sheet} rows={open.rows} items={itemChoices(known, feeItemWithCode)} />;
        if (open.row.kind === 'basis') return <BasisForm key={key} {...sheet} row={open.row} />;
        if (open.row.kind === 'conversion') return <ConversionForm key={key} {...sheet} now={conversions} />;
        return <AdmitForm key={key} {...sheet} row={open.row} />;
    }
  };

  // ── 右栏 ──
  const close = () => setOpened(null);
  const sheetOf = (): ReactNode => {
    if (!opened) return null;
    if (show === 'customers') {
      const row = customers.find(({ key }) => key === opened);
      return row ? <CustomerSheet key={row.key} row={row} names={names} actions={customerActs(row)} onStalls={() => (goTo({ show: 'stalls', task: 'stalled', cause: '' }), setSearch(row.account ?? ''))} onClose={close} /> : null;
    }
    if (show === 'suppliers') {
      const row = suppliers.find(({ key }) => key === opened);
      return row ? <SupplierSheet key={row.key} row={row} names={names} actions={supplierActs(row)} onClose={close} /> : null;
    }
    if (show === 'company') {
      const row = company.find(({ key }) => key === opened);
      return row ? <CompanySheet key={row.key} row={row} bases={bases} conversions={conversions} names={names} actions={companyActs(row)} onClose={close} /> : null;
    }
    const row = stalls.find(({ key }) => key === opened);
    return row ? <StallSheet key={row.key} row={row} shipment={row.parcel ? (numbers(row.parcel).shipmentRequestId ?? '') : ''} names={names} now={now.getTime()} actions={stallActs(row)} onClose={close} /> : null;
  };
  const side = form ? formOf(form) : sheetOf();
  const pane = useSidePane('settlement-parameters.split.layout', { open: !!side, min: 440 });
  useSheetKeys({ sheet: !!side, blocked: !!menu || helping || guard.asking, onClose: () => (form ? leave(refreshed) : close()), onHelp: () => setHelping(true) });
  const actsOf = (id: string): Action[] => {
    const find = <Row extends { key: string }>(rows: readonly Row[], acts: (row: Row) => Action[]) => rows.flatMap((row) => (row.key === id ? acts(row) : []));
    return show === 'customers' ? find(customers, customerActs) : show === 'suppliers' ? find(suppliers, supplierActs) : show === 'company' ? find(company, companyActs) : find(stalls, stallActs);
  };
  const onMenu = (event: MouseEvent, { id, copies }: BookMenuRow) => {
    event.preventDefault();
    const acts = actsOf(id);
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
  const onTick = (each: readonly (readonly [string, unknown])[], on: boolean) =>
    setTicked((held) => {
      const next = new Map(held);
      for (const [key] of each) if (on) next.set(key, undefined as never);
      else next.delete(key);
      return next;
    });
  // 勾着的照册上此刻的办：勾了以后别人可能已经定过、已经不停着了。
  const chosenCustomers = customers.filter(({ key }) => ticked.has(key));
  const chosenStalls = stalls.filter(({ key }) => ticked.has(key));
  const chosen = show === 'stalls' ? chosenStalls.length : chosenCustomers.length;
  const unit = show === 'stalls' ? '笔' : '户';
  const tickable = mayWrite && !!read && (show === 'stalls' || show === 'customers');
  const batch =
    show === 'stalls'
      ? { label: '一起续办', able: chosenStalls.length > 0, title: '缺的已经补上，让系统现在再算一次', run: () => openForm({ kind: 'resume', rows: chosenStalls }) }
      : { label: '一起定', able: chosenCustomers.some(({ gaps }) => gaps.length), title: chosenCustomers.some(({ gaps }) => gaps.length) ? '勾着的几户定成一样' : '勾着的都定齐了', run: () => openForm({ kind: 'customer', rows: chosenCustomers }) };
  const bar = (parts: WorkbenchHeadParts, extra: ReactNode) => (
    <ListBar parts={parts} input={searchRef}>
      {chosen ? (
        <span role="group" aria-label="勾着的" className="flex flex-wrap items-center gap-2 type-body text-idpxyz-text">
          {`勾了 ${chosen} ${unit}`}
          <Button type="button" size="sm" className={primaryActionClass} disabled={!batch.able || !read} title={read ? batch.title : '结算参数没有读到，再读一次才能一起办'} onClick={batch.run}>
            {batch.label}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setTicked(noTicks)}>
            不勾了
          </Button>
        </span>
      ) : (
        <>
          {show === 'stalls' && (stalls.length || cause) ? <Only label="缺什么" all="全部停因" options={[...causeChoices(stalls), ...(cause && !stalls.some((stall) => sameCause(stall.cause, cause)) ? [{ value: cause, label: stallCause(cause).short }] : [])]} value={causeChoices(stalls).find(({ value }) => sameCause(value, cause))?.value ?? cause} onChange={(next) => goTo({ ...place, cause: next })} /> : null}
          {task ? <span className="type-body text-idpxyz-breadcrumb">{taskWords[task].why}</span> : null}
        </>
      )}
      {extra}
      {settled && !mayWrite && read ? (
        <span className="type-body text-idpxyz-breadcrumb" title="要有「登记册配置写」的权限，请管理员在「操作者与授予」里授予">
          你只能看，不能登记
        </span>
      ) : null}
    </ListBar>
  );
  const table = { search, onSearch: setSearch, picked: opened, onPick: pick, aside: !!side, blind: false, head: bar, onMenu, names, retry: parameters.retry, queued: !!task && keysOf(show).length > 0 };
  const customerMiss = missedCustomers ? (
    <ReadAgain what={!last.current.contracts ? '客户合同' : '结算政策'} retry={readCustomers} />
  ) : unsettled.length ? (
    <span className="type-body text-idpxyz-text">
      {`${unsettled.length} 份在用的合同还没有结算政策，开不了户：`}
      {unsettled.slice(0, 3).map(({ objectId, version }) => (
        <a key={`${objectId}@${version}`} className={`${linkClass} mr-1`} href={refHash('contract', objectId)}>
          {objectId}
        </a>
      ))}
      {unsettled.length > 3 ? '等，' : ''}
      <a className={linkClass} href={policiesHash('#/commercial-policies', { tab: 'registers', register: 'SETTLEMENT_POLICY' })}>
        去定怎么结
      </a>
    </span>
  ) : null;
  const agreementMiss = missedSuppliers ? <ReadAgain what="供应商协议" retry={agreements.retry} /> : null;
  // 要对着看的那几册还没答复，先不摆：摆出来的会少几行，也说不准缺不缺。
  const waits = (ready: boolean) => (ready || (parameters.answer && parameters.answer.kind !== 'outcome') ? parameters.answer : null);
  const ticks = tickable ? { ticked, onTick } : undefined;
  const summary = read && settledCustomers && settledSuppliers ? `${customers.filter(({ account }) => account).length} 户客户账户，${suppliers.length} 家供应商` : '';
  const fetching = [parameters, policies, contracts, agreements].some((register) => register.fetching);

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
        <WorkspaceHead title={info.title} hint={info.summary} views={views} view={show} onView={(next) => goTo({ show: next, task: '', cause: '' })} search={{ ref: searchRef, value: search, label: '检索', title: hints[show], placeholder: hints[show], onChange: setSearch }} onHelp={() => setHelping(true)} refresh={{ run: refreshed, busy: fetching }} />
        <TaskBar tasks={parameterTasks.flatMap((each) => (counts[each] || task === each ? [{ task: each, text: counts[each] ? taskWords[each].text(counts[each]) : taskWords[each].idle, why: taskWords[each].why }] : []))} task={task} onTask={(next) => goTo(next ? { show: showOfTask(next), task: next, cause: '' } : show === 'stalls' ? everyCustomer : { ...place, task: '', cause: '' })}>
          {summary && (customers.length || suppliers.length) ? <span className="text-idpxyz-text">{summary}</span> : null}
        </TaskBar>
        <WorkspaceBody pane={pane} label={form ? '登记' : '详情'} refreshing={false} side={side}>
          {show === 'customers' ? (
            <CustomersTable {...table} rows={shownCustomers} answer={waits(settledCustomers)} unsure={missedCustomers ? '合同和结算政策没有读到' : undefined} extra={customerMiss} unsettled={unsettled.length} onAll={() => goTo(everyCustomer)} ticks={ticks} onFix={mayWrite ? (row) => openForm({ kind: 'customer', rows: [row] }) : undefined} />
          ) : show === 'suppliers' ? (
            <SuppliersTable {...table} rows={shownSuppliers} answer={waits(settledSuppliers)} unsure={missedSuppliers ? '供应商协议没有读到' : undefined} extra={agreementMiss} onAll={() => goTo({ show, task: '', cause: '' })} onFix={mayWrite ? (row) => openForm({ kind: 'supplier', row }) : undefined} />
          ) : show === 'company' ? (
            <CompanyTable {...table} rows={shownCompany} answer={waits(settledSuppliers)} unsure={missedSuppliers ? '供应商协议没有读到' : undefined} extra={agreementMiss} onAll={() => goTo({ show, task: '', cause: '' })} onFix={mayWrite ? fixCompany : undefined} bases={bases} conversions={conversions} />
          ) : (
            <StallsTable {...table} rows={shownStalls} answer={waits(settledCustomers)} extra={missedCustomers ? customerMiss : undefined} onAll={() => goTo(everyCustomer)} ticks={ticks} narrowed={!!cause} onClear={() => goTo({ ...place, cause: '' })} now={now.getTime()} fixLabel={(row) => stepOf(row)?.label ?? ''} onFix={mayWrite ? (row) => stepOf(row)?.run() : undefined} />
          )}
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
