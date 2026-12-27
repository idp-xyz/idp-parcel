import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CircleHelp, Copy, Eye, FileText, MessageSquareReply, Send, Tag, Undo2 } from 'lucide-react';
import { Button, Dialog, DialogContent } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, NoResults } from '../../components/states';
import { statusToneText } from '../../components/status-tone';
import { moduleInfoById } from '../../navigation';
import { invalidateAnswers } from '../../query/answers';
import { StateSlot } from '../../templates/state-slot';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabScroll, useTabViewState } from '../../templates/workspace-view-state';
import { catalogueViewState } from '../catalogue-view';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { treeStep } from '../party/party-network';
import { contractForPriceHash, openAccountHash } from '../party/party-contracts-address';
import { DragCard, keysTaken, KeyTable, linkClass, useCopy } from '../party/party-workspace-parts';
import { personOf } from '../party/pending-publications';
import { pendingPublicationsHash } from '../party/publication-draft-flow';
import { useCommercialNameDirectory } from '../party/RefLink';
import { SupplyMenu, type SupplyMenuEntry, type SupplyMenuState } from '../party/SupplyMenu';
import { useDropDrag } from '../party/use-drop-drag';
import { TaskBar, useLeaveGuard, useSidePane, WorkspaceBody, WorkspaceHead } from '../party/WorkspaceFrame';
import type { NextStep } from '../party/WorkspaceTree';
import { useMayWriteRegistry } from '../use-operator-grants';
import { priceCardHash } from './price-card-address';
import { pricingAnswersDomain } from './pricing-writes';
import { quotationAskOf, quotationPlainHash, type QuotationAsk } from './quotation-address';
import { quotationAnswersDomain } from './quotation-api';
import { quoteStandingOf } from './quotation-reading';
import { lastOfDays, type QuotationSendDraft } from './quotation-send';
import { canQuote, cardRef, pastCount, quoteRows, quoteTasks, shownQuotes, type QuotableCard, type QuoteLine, type QuoteRow, type QuoteTask, type UseStep } from './quote-book';
import { QuoteCustomerSheet } from './QuoteCustomerSheet';
import { QuoteForm, quotingCompany } from './QuoteForm';
import { QuotePaper } from './QuotePaper';
import { QuoteSheet, type QuoteErrand } from './QuoteSheet';
import { QuoteTree } from './QuoteTree';
import { todayIn } from './rate-lines';
import { useQuoteBook } from './use-quote-book';

const taskWords: Record<QuoteTask, readonly [string, string]> = {
  use: ['条接受了还没用上', '客户点了头，新运单还没按这套价算'],
  soon: ['条快到期还没答复', '三天内到期，去催客户'],
  again: ['条要再报', '到期没答复，或价格撤下、不用了，客户手上没有能用的报价'],
  waiting: ['条等客户答复', '还在有效期里'],
};
/** 接受以后差的那一步在别处办的，行尾那一枚怎么写。 */
const useLabels: Partial<Record<UseStep, readonly [string, string]>> = {
  account: ['开账户', '开了客户账户才能签合同'],
  contract: ['签合同', '合同写明这套价，新运单才按它算'],
  products: ['改合同', '把这张价卡管的产品加进合同'],
  pending: ['看审批', '合同走到哪一步，去「审批与发布」看'],
  yield: ['去让位', '让旧版让位，只留新的那一版'],
  clash: ['看价格表', '同一个范围里只能留一张，或者各写明只用于哪几个产品'],
  behind: ['调先后', '到合同里把这套价排到前面'],
};
const defaultDays = 15;
const from = 'quotation-sends';

/**
 * 报价发出：每家客户报过哪几条，客户答没答复，接受以后还差哪一步才用到新运单上。手上能报的售价卡摆在上面，拖到客户身上就报。
 * 报出去只是记下，给客户的那一张打印或存成 PDF 自己发。
 */
export function QuotationSendsPage() {
  const activeTab = useWorkspaceTabPanel()?.isActiveTab ?? true;
  const { addToast } = useToast();
  const copy = useCopy();
  const operators = useOperatorNames();
  const mayWrite = useMayWriteRegistry();
  const directory = useCommercialNameDirectory();
  const data = useQuoteBook();
  const { book } = data;
  const asOf = new Date(data.now).toISOString();
  const person = useCallback((reference: string) => personOf(reference, operators), [operators]);
  const scopeName = useCallback((scope: string) => directory.scopes.get(scope) ?? scope, [directory.scopes]);

  const [phrase, setPhrase] = useAddressKeyword();
  const [task, setTask] = useTabViewState<QuoteTask | ''>('quotations.task', '', false);
  const [past, setPast] = useTabViewState('quotations.past', false);
  const [closed, setClosed] = useTabViewState<ReadonlySet<string>>('quotations.closed', () => new Set(), false);
  const [current, setCurrent] = useTabViewState<string | null>('quotations.row', null, false);
  const [selected, setSelected] = useTabViewState<string | null>('quotations.selected', null);
  const [errand, setErrand] = useState<QuoteErrand>('');
  const [compose, setCompose] = useState<{ key: number; initial: QuotationSendDraft } | null>(null);
  const [paper, setPaper] = useState<string | null>(null);
  const [menu, setMenu] = useState<SupplyMenuState | null>(null);
  const [helping, setHelping] = useState(false);
  const { leave, settle, onDirty, asking, dialog: leaving } = useLeaveGuard(() => {
    setCompose(null);
    setErrand('');
  });
  const serial = useRef(0);
  const tell = (title: string, message: string) => addToast({ type: 'info', title, message });

  // ── 左边 ──
  const said = useCallback(
    (line: QuoteLine) => {
      const { label, note } = quoteStandingOf(line, asOf);
      return `${label}\n${note ?? ''}\n${scopeName(line.scope)}\n${person(line.item.sender)}`;
    },
    [asOf, scopeName, person],
  );
  const shown = useMemo(() => (book ? shownQuotes(book, { phrase, task, past }, said) : []), [book, phrase, task, past, said]);
  const rows = useMemo(() => quoteRows(shown, closed), [shown, closed]);
  const hidden = useMemo(() => (book ? pastCount(book, phrase, said) : 0), [book, phrase, said]);
  const row = rows.find((r) => r.key === current);
  const line = selected ? book?.lines.get(selected) : undefined;
  const customer = selected ? book?.customers.find((c) => c.key === selected) : undefined;
  const papered = paper ? book?.lines.get(paper) : undefined;
  const digestOf = (l: QuoteLine) => book?.digests.get(cardRef(l.item)) ?? '';
  const folds = shown.filter((s) => s.quotes.length).map((s) => s.customer.key);
  const unfolded = folds.some((key) => !closed.has(key));
  const foldAll = (fold: boolean) => {
    setClosed(fold ? new Set(folds) : new Set());
    if (fold) setCurrent(shown[0]?.customer.key ?? null);
  };
  const show = (key: string | null, next: QuoteErrand = '') =>
    leave(() => {
      setSelected(key);
      setErrand(next);
    });
  const open = (key: string, next: QuoteErrand = '') => {
    setCurrent(key);
    show(key, next);
  };
  /** 报过的那一条收着、被筛掉了也要看得见：把它摆出来再打开。 */
  const reveal = (l: QuoteLine) => {
    setTask('');
    if (phrase) setPhrase('');
    if (l.past) setPast(true);
    setClosed((before) => new Set([...before].filter((key) => key !== 'customer:' + l.item.counterpartyPartyId)));
    open(l.key);
  };

  // ── 报价 ──
  const cards = book?.cards ?? [];
  const quote = (more: Partial<QuotationSendDraft> = {}) => {
    if (!cards.length) return data.unread.includes('价格表') ? tell('现在不能报价', '价格表没有读到，刷新以后再试') : tell('还没有能报的售价卡', '先到价格表录一张售价卡，批准以后就能报');
    const start = todayIn();
    leave(() => {
      setCompose({
        key: (serial.current += 1),
        initial: { customer: '', card: cards.length === 1 ? cards[0].key : '', legalEntity: quotingCompany(data.parties, more.customer ?? ''), from: start, to: lastOfDays(start, defaultDays), route: '', terms: '', ...more },
      });
    });
  };
  const mayAgain = (l: QuoteLine) => mayWrite && cards.length > 0 && canQuote(book?.customers.find((c) => c.id === l.item.counterpartyPartyId));
  /** 再报一次：客户、公司、线路、条款照旧；价格取同一张价卡最新能报的那一版，没有就留给人选。 */
  const again = ({ item }: QuoteLine) => {
    const own = cards.filter((c) => c.planId === item.planId);
    const card = own.find((c) => c.key === cardRef(item)) && item.reading !== 'REJECTED' ? cardRef(item) : (own[own.length - 1]?.key ?? '');
    quote({ customer: item.counterpartyPartyId, legalEntity: item.legalEntityId, route: item.route ?? '', terms: item.terms, card });
  };
  const sent = (quotationId: string) => {
    settle();
    setTask('');
    if (phrase) setPhrase('');
    setArrived(quotationId);
  };
  /** 刚报的、从别处点过来的那一条：手上这份册里没有的，重读一次再说找不到。重读什么时候开始要晚一拍才知道，所以分三段走。 */
  const [arrived, setArrived] = useState<string | null>(null);
  const reading = useRef<'' | 'asked' | 'running'>('');
  useEffect(() => {
    if (!arrived || !book) return;
    if (data.refreshing) {
      if (reading.current) reading.current = 'running';
      return;
    }
    const found = book.lines.get('quote:' + arrived);
    if (!found && reading.current !== 'running') {
      if (!reading.current) data.refresh();
      reading.current = 'asked';
      return;
    }
    reading.current = '';
    setArrived(null);
    if (found) reveal(found);
    else tell('没有找到这条报价', arrived);
  }, [arrived, book, data.refreshing]);

  // ── 接受以后差的那一步 ──
  const go = (hash: string) => leave(() => void (window.location.hash = hash));
  const useAt = (l: QuoteLine): { label: string; title: string; run: () => void } | null => {
    const step = l.use?.step;
    const words = step ? useLabels[step] : undefined;
    if (!words || (!mayWrite && step !== 'pending')) return null;
    const { item, scope, products, use } = l;
    const run = () => {
      if (step === 'account') return go(openAccountHash(item.counterpartyPartyId, from));
      if (step === 'yield' || step === 'clash') return go(priceCardHash(item.planId));
      if (step === 'pending') return go(pendingPublicationsHash(use?.draft ?? ''));
      go(contractForPriceHash(use?.accountId ?? '', scope, products, from));
    };
    return { label: words[0], title: words[1], run };
  };
  const nextOf = (r: QuoteRow): NextStep | null => {
    if (!mayWrite) return r.kind === 'quote' ? useAt(r.line) : null;
    if (r.kind === 'customer') return canQuote(r.customer) && cards.length ? { label: '报价', title: `给${r.customer.name}报一张价`, run: () => (setCurrent(r.key), quote({ customer: r.customer.id })) } : null;
    const l = r.line;
    if (l.item.reading === 'PENDING') return { label: '记答复', title: '客户接受还是拒绝，记下来', run: () => open(l.key, 'reply') };
    if (l.task === 'again' || l.use?.step === 'stopped') return !mayAgain(l) ? null : { label: '再报', title: '照这一条再报一次', run: () => (setCurrent(l.key), again(l)) };
    // 合同上谁先谁后可能就是这么谈的：不在行尾催，打开了再给。
    if (l.use?.step === 'behind') return null;
    if (l.use?.step === 'publish') return { label: '去发布', title: '合同写明了，发布以后新运单按它算', run: () => open(l.key) };
    return useAt(l);
  };

  // ── 拖：把一张售价卡放到客户身上 ──
  const scroll = useTabScroll('quotations.tree', book !== null);
  const stageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusStage = () => stageRef.current?.focus({ preventScroll: true });
  const drag = useDropDrag<QuotableCard, string, { tone: 'go' | 'no'; text: string; run?: () => void }>({
    scrollRef: scroll.ref,
    sticky: { top: 32 },
    skip: 'a',
    placeOf: (x, y) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-place]')?.dataset.place ?? null,
    keyOf: (place) => place ?? '',
    judge: (source, place) => {
      const to = book?.customers.find((c) => c.key === place);
      if (!to) return null;
      if (!canQuote(to)) return { tone: 'no', text: to.unit?.status === 'REGISTERED' ? '资料还没生效，不能报价' : '停用了，或不再是客户，不能报价' };
      return { tone: 'go', text: `报给${to.name}`, run: () => (setCurrent(to.key), quote({ customer: to.id, card: source.key })) };
    },
    onDrop: ({ run, text }) => (run ? run() : tell('放不到这里', text)),
  });
  const verdictAt = (key: string) => {
    if (!drag.view) return undefined;
    const verdict = drag.verdictAt(key);
    return verdict ? verdict.tone + (drag.view.over === key ? ' over' : '') : undefined;
  };

  // ── 从别的页带着一条报价、一张售价卡过来 ──
  const [ask, setAsk] = useState<QuotationAsk | null>(null);
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    const next = now && quotationAskOf(now);
    if (!next) return;
    setAsk(next);
    window.history.replaceState(window.history.state, '', quotationPlainHash(now));
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);
  useEffect(() => {
    if (!ask || !book || data.refreshing) return;
    setAsk(null);
    setPaper(null);
    if (ask.open === 'quotation') return setArrived(ask.id);
    if (!mayWrite) return tell('当前账号只能查看', '要给客户报价，请权限管理员授予登记权限');
    if (ask.card && !cards.some((c) => c.key === ask.card)) return tell('这一版现在报不出去', `${ask.card.replace('@', ' ')} 还没批准、已经停用，或者不是售价卡`);
    quote({ ...(ask.card ? { card: ask.card } : {}), ...(ask.customer ? { customer: ask.customer } : {}) });
  }, [ask, book, data.refreshing, mayWrite]);

  // ── 键盘与菜单 ──
  const toggle = (r: QuoteRow) => {
    setCurrent(r.key);
    if (r.open === undefined) return;
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(r.key)) after.add(r.key);
      return after;
    });
  };
  const pick = (r: QuoteRow) => open(r.key);
  const openMenu = (r: QuoteRow, x: number, y: number) => {
    setCurrent(r.key);
    const may = mayWrite && canQuote(r.customer) && cards.length > 0;
    const give: SupplyMenuEntry[] = may ? [{ icon: Send, label: '给它报价', hint: 'N', run: () => quote({ customer: r.customer.id }) }] : [];
    const entries: SupplyMenuEntry[] =
      r.kind === 'customer'
        ? [{ icon: Eye, label: '看报过的', hint: 'Enter', run: () => open(r.key) }, ...give]
        : [
            { icon: Eye, label: '打开', hint: 'Enter', run: () => open(r.key) },
            { icon: FileText, label: '看报价单', run: () => leave(() => setPaper(r.key)) },
            ...(mayWrite && r.line.item.reading === 'PENDING' ? [{ icon: MessageSquareReply, label: '记客户答复', run: () => open(r.key, 'reply') }] : []),
            ...(may ? [{ icon: Send, label: '照这一条再报', run: () => again(r.line) }] : []),
            ...(mayWrite && !r.line.item.reply && !r.line.item.void ? [{ icon: Undo2, label: '作废', run: () => open(r.key, 'void') }] : []),
            'separator' as const,
            { icon: Copy, label: '复制报价编号', run: () => copy('报价编号', r.line.item.quotationId) },
          ];
    setMenu({ x, y, label: '可以做的事', entries });
  };
  const onKey = (event: KeyboardEvent) => {
    if (!book || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || menu || helping || asking || drag.view) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const run = (then: () => void) => {
      event.preventDefault();
      then();
    };
    if (papered) return event.key === 'Escape' ? run(() => setPaper(null)) : undefined;
    if (keysTaken(target) && !(event.key === 'Escape' && target?.closest('[data-pane="detail"]'))) return;
    if (event.key === '/') return run(() => searchRef.current?.focus());
    if (event.key === '?') return run(() => setHelping(true));
    if (event.key.toLowerCase() === 'n' && mayWrite && !compose) return run(() => quote(row && canQuote(row.customer) ? { customer: row.customer.id } : {}));
    if (event.key === 'Escape') {
      if (compose || errand) return run(() => leave(focusStage));
      if (selected) return run(() => leave(() => (setSelected(null), focusStage())));
      return;
    }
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
      if (selected && !compose && !errand) show(step.focus);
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
  const pane = useSidePane('quotations.split.layout', { open: !!line || !!customer || !!compose, min: 440 });
  const reread = () => {
    data.refresh();
    invalidateAnswers([quotationAnswersDomain, 'quotation']);
    invalidateAnswers([pricingAnswersDomain, 'price-card-workbook']);
  };
  const info = moduleInfoById['quotation-sends'];
  const stateOf = (answer: Parameters<typeof catalogueViewState>[0]) => catalogueViewState<unknown>(answer, 0, reread, { module: info, endpoint: 'GET /commercial-quotation-sends', emptyTitle: '', emptyDescription: '' });
  const blocked = data.blocked ? stateOf(data.blocked) : null;
  const failed = data.failed ? stateOf(data.failed) : null;
  const all = book ? [...book.lines.values()] : [];
  const tasks = quoteTasks.flatMap((t) => {
    const n = all.filter((l) => l.task === t).length;
    return n ? [{ task: t, text: `${n} ${taskWords[t][0]}`, why: taskWords[t][1] }] : [];
  });
  const side = compose ? (
    <div key={compose.key} className="flex min-h-0 flex-1 flex-col">
      <QuoteForm initial={compose.initial} book={data.parties} customers={book!.customers} {...{ cards, scopeName, onDirty }} onClose={() => leave(focusStage)} onDone={sent} />
    </div>
  ) : line ? (
    <div key={line.key} className="flex min-h-0 flex-1 flex-col">
      <QuoteSheet
        {...{ line, asOf, errand, mayWrite, scopeName, person, onDirty }}
        digest={digestOf(line)}
        rivals={cards.find((c) => c.key === cardRef(line.item))?.rivals ?? []}
        use={useAt(line)}
        onErrand={(next) => leave(() => setErrand(next))}
        onAgain={mayAgain(line) ? () => again(line) : null}
        onPaper={() => leave(() => setPaper(line.key))}
        onClose={() => show(null)}
      />
    </div>
  ) : customer ? (
    <div key={customer.key} className="flex min-h-0 flex-1 flex-col">
      <QuoteCustomerSheet {...{ customer, asOf, scopeName }} onOpen={reveal} onQuote={mayWrite && canQuote(customer) && cards.length ? () => quote({ customer: customer.id }) : null} onClose={() => show(null)} />
    </div>
  ) : null;
  return (
    <>
      <div className={'min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg ' + (papered ? 'hidden' : 'flex')}>
        <WorkspaceHead
          title="报价发出"
          hint="给客户报过的价，客户答没答复，接受以后还差哪一步才用到新运单上"
          search={{
            ref: searchRef,
            value: phrase,
            label: '检索报价',
            title: '客户、价格编号、业务范围、状态、条款都能搜；空格隔开几个词，要同时满足',
            placeholder: '客户、价格编号或状态',
            onChange: setPhrase,
            onQuit: focusStage,
            onDown: rows.length
              ? () => {
                  setCurrent((rows.find((r) => r.kind === 'quote') ?? rows[0]).key);
                  focusStage();
                }
              : undefined,
          }}
          onHelp={() => setHelping(true)}
          refresh={{ run: reread, busy: data.refreshing, failure: failed ? { message: failed.kind === 'error' ? failed.description : undefined } : null }}
        >
          {mayWrite ? (
            <Button variant="default" className={primaryActionClass} title="选客户、选价格，报一条（N）" onClick={() => quote()}>
              <Send aria-hidden className="mr-1 h-3.5 w-3.5" />
              报价
            </Button>
          ) : null}
        </WorkspaceHead>
        {book ? (
          <TaskBar
            {...{ tasks, task }}
            onTask={setTask}
            ended={{ on: past, count: hidden, title: '拒绝、作废的，后来换了新价的，和早就过期的', onChange: setPast }}
            fold={folds.length ? { unfolded, titles: ['只留客户（Shift + ←）', '每一条都列出来（Shift + →）'], onFold: foldAll } : undefined}
          >
            {data.stale || data.unread.length ? (
              <span role="status" className="inline-flex items-center gap-1.5 text-idpxyz-text">
                <Ban aria-hidden className={'h-3.5 w-3.5 ' + statusToneText.warning} />
                {data.stale ? '没能刷新，显示的是上一次读到的内容' : `${data.unread.join('、')}没有读到，接受以后差哪一步说不准`}
              </span>
            ) : null}
          </TaskBar>
        ) : null}
        {book && mayWrite ? (
          <div role="group" aria-label="能报的售价卡" className="flex shrink-0 items-center gap-2 border-b border-idpxyz-border px-6 py-2 type-body">
            <span className="shrink-0 text-idpxyz-breadcrumb">能报的售价卡</span>
            {!cards.length && data.unread.includes('价格表') ? (
              <span className="text-idpxyz-text">价格表没有读到，刷新以后再报。</span>
            ) : cards.length ? (
              <span className="flex min-w-0 flex-1 gap-2 overflow-x-auto py-0.5">
                {cards.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    data-held={drag.view?.source === c ? '' : undefined}
                    className={'inline-flex shrink-0 cursor-grab items-center gap-1.5 rounded-md border bg-idpxyz-bg px-2 py-0.5 leading-5 text-idpxyz-text hover:border-idpxyz-accent data-[held]:opacity-50 ' + (c.note ? 'border-dashed border-idpxyz-border' : 'border-idpxyz-border')}
                    title={`${scopeName(c.scope)}${c.note ? `；${c.note}` : ''}。拖到客户身上，或点一下报价`}
                    onPointerDown={(e) => drag.start(e, c, `${c.planId} ${c.planVersion}`)}
                    onClick={() => quote({ card: c.key, ...(row && canQuote(row.customer) && selected ? { customer: row.customer.id } : {}) })}
                  >
                    <Tag aria-hidden className="h-3 w-3 text-idpxyz-breadcrumb" />
                    {c.planId} {c.planVersion}
                    <span className="text-idpxyz-breadcrumb">{c.note || scopeName(c.scope)}</span>
                  </button>
                ))}
              </span>
            ) : (
              <span className="text-idpxyz-text">
                还没有。
                <a className={linkClass} href="#/price-card-catalog">
                  去价格表录一张
                </a>
                ，批准以后就能报。
              </span>
            )}
          </div>
        ) : null}
        <WorkspaceBody pane={pane} label={compose ? '报价' : '详情'} refreshing={data.refreshing && !!book} side={side}>
          {!book ? (
            <StateSlot state={blocked && blocked.kind !== 'ready' ? blocked : { kind: 'loading', shape: 'table' }} />
          ) : !book.customers.length ? (
            <EmptyState title="还没有能报价的客户" description="先在往来单位里登记客户，建好合作关系，再来报价。" action={<Button onClick={() => go('#/business-parties')}>去往来单位</Button>} />
          ) : !rows.length ? (
            <NoResults
              message={phrase ? '没有匹配的报价' : '这一类已经办完了'}
              search={phrase ? { value: phrase, onChange: setPhrase } : undefined}
              onClear={() => {
                setPhrase('');
                setTask('');
              }}
            />
          ) : (
            <QuoteTree {...{ rows, current, asOf, scopeName, person, nextOf, stageRef, scroll, verdictAt }} selected={compose ? null : selected} count={shown.reduce((n, s) => n + s.quotes.length, 0)} width={pane.listWidth} onPick={pick} onToggle={toggle} onMenu={openMenu} />
          )}
        </WorkspaceBody>
      </div>
      {papered ? <QuotePaper key={papered.key} item={papered.item} digest={digestOf(papered)} products={papered.products.map((id) => directory.serviceProducts.get(id) ?? id)} onClose={() => (setPaper(null), focusStage())} /> : null}
      <DragCard drag={drag} hint="放到客户身上就报给它" />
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
                ['展开、收起一家客户', '→ ←'],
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
                <KeyTable title="报" lines={[['给光标所在的客户报价', 'N']]} />
                <p className="type-body text-idpxyz-text">把上面的售价卡拖到客户身上，客户和价格就填好了，只剩有效期和条款。</p>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
      {leaving}
    </>
  );
}
